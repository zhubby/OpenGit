// [INPUT]: gRPC 目标、可选连接配置与每次调用的个人或服务令牌。
// [OUTPUT]: 默认使用 TLS 的完整 OpenGit 客户端和独立的请求身份。
// [POS]: Go SDK 的连接入口。消息与 RPC 由 opengit/v1 从上游协议生成。
// [PROTOCOL]: Update this header on change, then check AGENTS.md

// Package opengit provides a TLS client for the opengit.v1.OpenGit service.
package opengit

import (
	"context"
	"crypto/tls"
	"errors"
	"strings"

	v1 "github.com/zhubby/OpenGit/sdk/go/opengit/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/metadata"
)

// Client owns its gRPC channel. It can be shared by concurrent callers.
type Client struct {
	v1.OpenGitClient
	conn *grpc.ClientConn
}

// NewClient creates a lazy channel using system roots by default. Pass
// grpc.WithTransportCredentials to supply a private CA or client certificate.
// Use Health with a deadline to verify connectivity before sending credentials.
func NewClient(target string, opts ...grpc.DialOption) (*Client, error) {
	if strings.TrimSpace(target) == "" {
		return nil, errors.New("opengit: empty gRPC target")
	}
	defaults := []grpc.DialOption{
		grpc.WithTransportCredentials(credentials.NewTLS(&tls.Config{MinVersion: tls.VersionTLS12})),
	}
	conn, err := grpc.NewClient(target, append(defaults, opts...)...)
	if err != nil {
		return nil, err
	}
	return &Client{OpenGitClient: v1.NewOpenGitClient(conn), conn: conn}, nil
}

// Close releases the channel and cancels outstanding calls.
func (c *Client) Close() error { return c.conn.Close() }

// WithToken replaces outgoing authorization for this call only. Other metadata,
// including idempotency keys, is preserved. The original context is unchanged.
func WithToken(ctx context.Context, token string) (context.Context, error) {
	if token == "" || strings.IndexFunc(token, func(r rune) bool { return r < 33 || r > 126 }) >= 0 {
		return nil, errors.New("opengit: invalid bearer token")
	}
	md, _ := metadata.FromOutgoingContext(ctx)
	if md == nil {
		md = metadata.MD{}
	}
	md.Set("authorization", "Bearer "+token)
	return metadata.NewOutgoingContext(ctx, md), nil
}
