// [INPUT]: 测试进程内的 OpenGit 服务、独立调用上下文和临时证书。
// [OUTPUT]: 验证默认 TLS、受信连接、令牌隔离及关闭行为。
// [POS]: 使用完整的生成客户端和服务端进行回归。
// [PROTOCOL]: Update this header on change, then check AGENTS.md
package opengit_test

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	opengit "github.com/zhubby/OpenGit/sdk/go"
	v1 "github.com/zhubby/OpenGit/sdk/go/opengit/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/metadata"
)

type server struct{ v1.UnimplementedOpenGitServer }

func (server) Health(ctx context.Context, _ *v1.Empty) (*v1.HealthInfo, error) {
	md, _ := metadata.FromIncomingContext(ctx)
	return &v1.HealthInfo{Ready: len(md.Get("authorization")) == 0}, nil
}

func (server) GetTokenIdentity(ctx context.Context, _ *v1.Empty) (*v1.TokenIdentity, error) {
	md, _ := metadata.FromIncomingContext(ctx)
	if reflect.DeepEqual(md.Get("authorization"), []string{"Bearer fixture"}) &&
		reflect.DeepEqual(md.Get("idempotency-key"), []string{"request"}) {
		return &v1.TokenIdentity{Login: "reader"}, nil
	}
	return &v1.TokenIdentity{}, nil
}

func TestClient(t *testing.T) {
	s := grpc.NewServer()
	v1.RegisterOpenGitServer(s, server{})
	http := httptest.NewUnstartedServer(s)
	http.EnableHTTP2 = true
	http.StartTLS()
	defer http.Close()
	addr := http.Listener.Addr().String()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	untrusted, err := opengit.NewClient(addr)
	if err != nil {
		t.Fatal(err)
	}
	defer untrusted.Close()
	if _, err := untrusted.Health(ctx, &v1.Empty{}); err == nil {
		t.Fatal("accepted unknown root")
	}
	pool := x509.NewCertPool()
	pool.AddCert(http.Certificate())
	client, err := opengit.NewClient(addr, grpc.WithTransportCredentials(credentials.NewTLS(&tls.Config{RootCAs: pool})))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	base := metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer old", "idempotency-key", "request")
	auth, err := opengit.WithToken(base, "fixture")
	if err != nil {
		t.Fatal(err)
	}
	id, err := client.GetTokenIdentity(auth, &v1.Empty{})
	if err != nil || id.GetLogin() != "reader" {
		t.Fatalf("unexpected identity: %v", err)
	}
	md, _ := metadata.FromOutgoingContext(base)
	if !reflect.DeepEqual(md.Get("authorization"), []string{"Bearer old"}) {
		t.Fatal("modified original context")
	}
	health, err := client.Health(ctx, &v1.Empty{})
	if err != nil || !health.GetReady() {
		t.Fatalf("anonymous call after authenticated call: %v", err)
	}
	if err := client.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Health(ctx, &v1.Empty{}); err == nil {
		t.Fatal("closed client still usable")
	}
}

func TestInvalidInputs(t *testing.T) {
	if _, err := opengit.NewClient(" "); err == nil {
		t.Fatal("accepted empty target")
	}
	for _, tok := range []string{"", "private fixture", "private\n", "private\x7f"} {
		ctx, err := opengit.WithToken(t.Context(), tok)
		if err == nil || ctx != nil || strings.Contains(err.Error(), "private") {
			t.Fatal("invalid credential was accepted or disclosed")
		}
	}
}
