//go:build integration

// [INPUT]: 本地编译的 OpenGit 服务和 Go 生成客户端。
// [OUTPUT]: 跨语言验证元数据、身份、系统限流配置、能力、零项目工号匹配与自动开户、按人读写、撤权、幂等回执和 Raw 流。
// [POS]: 独立临时 SQLite 与回环端口，不读取开发机实例配置。
// [PROTOCOL]: Update this header on change, then check AGENTS.md
package opengit_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"io"
	"net/netip"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
	"time"

	opengit "github.com/zhubby/OpenGit/sdk/go"
	v1 "github.com/zhubby/OpenGit/sdk/go/opengit/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func TestCoreProtocol(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	binary := os.Getenv("OPENGIT_TEST_BINARY")
	if binary == "" {
		binary = "../../target/debug/opengit"
	}
	bootstrap := rand.Text() + rand.Text()
	command := exec.CommandContext(ctx, binary)
	command.Env = []string{"OPENGIT_LISTEN=127.0.0.1:0", "OPENGIT_DATA=" + t.TempDir(), "OPENGIT_BOOTSTRAP=" + bootstrap}
	output, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = command.Process.Kill()
		_ = command.Wait()
	}()
	line, err := bufio.NewReader(output).ReadString('\n')
	if err != nil {
		t.Fatalf("OpenGit startup: %v", err)
	}
	fields := strings.Fields(line)
	if len(fields) < 2 || fields[0] != "opengit" {
		t.Fatal("missing OpenGit address")
	}
	addr, err := netip.ParseAddrPort(fields[1])
	if err != nil || !addr.Addr().IsLoopback() {
		t.Fatal("expected loopback server")
	}
	client, err := opengit.NewClient(addr.String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	var header, trailer metadata.MD
	trace := metadata.AppendToOutgoingContext(ctx, "x-request-id", "sdk.health")
	health, err := client.Health(trace, &v1.Empty{}, grpc.Header(&header))
	if err != nil || !health.GetReady() || health.GetInstanceFingerprint() == "" || health.GetVersion() == "" {
		t.Fatalf("Health: %v", err)
	}
	if !slices.Equal(header.Get("x-request-id"), []string{"sdk.health"}) ||
		!slices.Equal(header.Get("x-opengit-server-version"), []string{health.Version}) {
		t.Fatal("missing or inconsistent Health response metadata")
	}
	trace = metadata.AppendToOutgoingContext(ctx, "x-request-id", "sdk.identity")
	_, err = client.GetTokenIdentity(trace, &v1.Empty{}, grpc.Trailer(&trailer))
	if status.Code(err) != codes.Unauthenticated ||
		!slices.Equal(trailer.Get("x-request-id"), []string{"sdk.identity"}) ||
		!slices.Equal(trailer.Get("x-opengit-error-code"), []string{"UNAUTHENTICATED"}) ||
		!slices.Equal(trailer.Get("x-opengit-retryable"), []string{"false"}) {
		t.Fatalf("unexpected anonymous status or metadata: %v", status.Code(err))
	}

	credential, err := client.Activate(ctx, &v1.Signup{Login: "alice", Email: "alice@example.com", Secret: bootstrap})
	if err != nil {
		t.Fatal(err)
	}
	auth, err := opengit.WithToken(ctx, credential.Token)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := client.GetTokenIdentity(auth, &v1.Empty{})
	if err != nil || identity.GetTokenStatus() != "active" || identity.GetInstanceFingerprint() != health.InstanceFingerprint {
		t.Fatalf("identity mismatch: %v", err)
	}

	t.Run("SystemSettings", func(t *testing.T) {
		settings, err := client.GetSystemSettings(auth, &v1.Empty{})
		if err != nil {
			t.Fatal(err)
		}
		settings.GitTransfers = 24
		settings.TransferWaitMs = 0
		settings.WebReaders = 512
		saved, err := client.UpdateSystemSettings(auth, settings)
		if err != nil || saved.GetRevision() != settings.Revision+1 {
			t.Fatalf("UpdateSystemSettings: %v", err)
		}
		if _, err := client.UpdateSystemSettings(auth, settings); status.Code(err) != codes.Aborted {
			t.Fatalf("stale update: %v", err)
		}
		settings.Revision = saved.Revision
		current, err := client.GetSystemSettings(auth, &v1.Empty{})
		if err != nil || !proto.Equal(current, settings) || !proto.Equal(current, saved) {
			t.Fatalf("settings readback mismatch: %v", err)
		}
		limits, err := client.GetEventStreamLimits(auth, &v1.Empty{})
		if err != nil || limits.GetWebReaders() != settings.WebReaders ||
			limits.GetWebSubscriptions() != settings.WebSubscriptions || limits.GetRetrySeconds() != settings.RetrySeconds {
			t.Fatalf("event stream limits mismatch: %v", err)
		}
	})

	site, err := client.MintToken(auth, &v1.TokenSpec{Name: "codehub", Role: 1, Service: true, Scopes: []string{"site:manage", "code:read"}})
	if err != nil {
		t.Fatal(err)
	}
	manager, err := opengit.WithToken(ctx, site.Token)
	if err != nil {
		t.Fatal(err)
	}
	info, err := client.GetSiteIntegration(manager, &v1.Empty{})
	if err != nil || info.GetId() != "codehub" || !info.GetEmployeeIdMatching() || info.GetInstanceFingerprint() != health.InstanceFingerprint {
		t.Fatalf("site identity mismatch: %v", err)
	}
	employee, err := client.ResolveSiteUser(manager, &v1.SiteUserRequest{UserId: "staff", EmployeeId: "ALICE"})
	if err != nil || employee.GetLogin() != "alice" || employee.GetMatchType() != "employee_id" {
		t.Fatalf("employee login mismatch: %v", err)
	}
	subject := &v1.SiteUserRequest{UserId: "subject", DisplayName: "Developer"}
	user, err := client.ResolveSiteUser(manager, subject)
	if err != nil || user.GetMatchType() != "provisioned" || user.GetLogin() == "" {
		t.Fatalf("site account missing: %v", err)
	}

	write := metadata.AppendToOutgoingContext(auth, "idempotency-key", "sdk-create")
	input := &v1.NewRepo{Name: "contract", Readme: true}
	repo, err := client.CreateRepository(write, input)
	if err != nil || repo.GetId() == "" {
		t.Fatalf("CreateRepository: %v", err)
	}
	replay, err := client.CreateRepository(write, input)
	if err != nil || !proto.Equal(replay, repo) {
		t.Fatalf("replay mismatch: %v", err)
	}
	receipt, err := client.GetOperationReceipt(auth, &v1.OperationReceiptQuery{Method: "create_repository", Key: "sdk-create"})
	if err != nil || receipt.GetResultType() != "opengit.v1.Repository" || receipt.GetState() != "committed" {
		t.Fatalf("invalid receipt: %v", err)
	}
	var stored v1.Repository
	if err := proto.Unmarshal(receipt.Result, &stored); err != nil || !proto.Equal(&stored, repo) {
		t.Fatalf("receipt mismatch: %v", err)
	}
	caps, err := client.GetCapabilities(auth, &v1.CapabilityQuery{Repo: "alice/contract"})
	if err != nil || caps.GetProtocolVersion() != "opengit.v1" || caps.GetRepo() != repo.Id ||
		caps.GetInstanceFingerprint() != health.InstanceFingerprint || !slices.Contains(caps.GetCapabilities(), "code.read") {
		t.Fatalf("repository capability mismatch: %v", err)
	}

	member := &v1.SiteProjectMember{Repo: repo.Id, Owner: repo.Owner, UserId: subject.UserId, Login: user.Login, Role: 3}
	if _, err := client.SyncProjectMember(manager, member); err != nil {
		t.Fatal(err)
	}
	token, err := client.ExchangeUserToken(manager, &v1.UserTokenRequest{Repo: repo.Id, Owner: repo.Owner, UserId: subject.UserId, Login: user.Login, Role: 3, Scopes: []string{"code:read", "issues:write"}})
	if err != nil {
		t.Fatal(err)
	}
	personal, err := opengit.WithToken(ctx, token.Token)
	if err != nil {
		t.Fatal(err)
	}
	issue, err := client.CreateIssue(personal, &v1.NewItem{Repo: repo.Id, Title: "site test"})
	if err != nil || issue.GetAuthor() != user.Login {
		t.Fatalf("unexpected issue author: %v", err)
	}
	if _, err = client.UnbindSiteUser(manager, &v1.SiteUserRequest{UserId: subject.UserId, Login: user.Login}); err != nil {
		t.Fatal(err)
	}
	if _, err = client.GetTokenIdentity(personal, &v1.Empty{}); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("site token still active: %v", err)
	}

	file, err := client.ReadCode(auth, &v1.CodeQuery{Repo: repo.Id, Action: "file", Revision: repo.Branch, Path: "README.md"})
	if err != nil || len(file.GetData()) == 0 || file.GetTruncated() {
		t.Fatalf("ReadCode: %v", err)
	}
	stream, err := client.ReadRaw(auth, &v1.RawFileQuery{Repo: repo.Id, Revision: repo.Branch, Path: "README.md"})
	if err != nil {
		t.Fatal(err)
	}
	first, err := stream.Recv()
	if err != nil || first.GetMeta().GetSize() != int64(len(file.Data)) || len(first.Data) != 0 {
		t.Fatalf("invalid Raw header: %v", err)
	}
	var body []byte
	for {
		chunk, err := stream.Recv()
		if err == io.EOF {
			break
		}
		if err != nil || chunk.GetMeta() != nil || len(chunk.GetData()) == 0 || len(body)+len(chunk.Data) > len(file.Data) {
			t.Fatalf("invalid Raw chunk: %v", err)
		}
		body = append(body, chunk.Data...)
	}
	if !bytes.Equal(body, file.Data) {
		t.Fatal("Raw stream differs from ReadCode bytes")
	}
}
