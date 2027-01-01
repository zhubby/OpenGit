// [INPUT]: 由 opengit.v1 生成的消息与 64 位整数、系统配置版本、资源文件路径和登记数、二进制和时间边界值。
// [OUTPUT]: 确认 Go 原生值经过 ProtoJSON 往返仍完整。
// [POS]: 独立 SDK 的协议投影测试，无需服务进程。
// [PROTOCOL]: Update this header on change, then check AGENTS.md
package opengit_test

import (
	"encoding/json"
	"math"
	"testing"

	v1 "github.com/zhubby/OpenGit/sdk/go/opengit/v1"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

func TestProtocolJSON(t *testing.T) {
	for _, tc := range []struct {
		message proto.Message
		fields  map[string]string
	}{
		{&v1.HealthInfo{Bytes: math.MaxInt64, FreeBytes: math.MaxUint64}, map[string]string{
			"bytes": "9223372036854775807", "freeBytes": "18446744073709551615",
		}},
		{&v1.Event{Id: 9007199254740993, Created: 1700000000}, map[string]string{
			"id": "9007199254740993", "created": "1700000000",
		}},
		{&v1.SystemSettings{Revision: math.MaxUint64}, map[string]string{
			"revision": "18446744073709551615",
		}},
		{&v1.ObjectStoragePatch{Revision: 3, LocalPath: "/srv/opengit/resources"}, map[string]string{
			"revision": "3", "localPath": "/srv/opengit/resources",
		}},
		{&v1.ObjectStorageSettings{LocalPath: "/srv/opengit/resources", RemoteAttachments: 1, RemoteResources: math.MaxUint64}, map[string]string{
			"localPath": "/srv/opengit/resources", "remoteAttachments": "1", "remoteResources": "18446744073709551615",
		}},
		{&v1.CodeData{Data: []byte{0, 0xff, 0x80, 1}}, map[string]string{"data": "AP+AAQ=="}},
	} {
		t.Run(string(tc.message.ProtoReflect().Descriptor().Name()), func(t *testing.T) {
			wire, err := protojson.Marshal(tc.message)
			if err != nil {
				t.Fatal(err)
			}
			var got map[string]string
			if err := json.Unmarshal(wire, &got); err != nil {
				t.Fatal(err)
			}
			for key, want := range tc.fields {
				if got[key] != want {
					t.Fatalf("%s = %q, want %q", key, got[key], want)
				}
			}
			decoded := tc.message.ProtoReflect().New().Interface()
			if err := protojson.Unmarshal(wire, decoded); err != nil || !proto.Equal(decoded, tc.message) {
				t.Fatalf("ProtoJSON round trip failed: %v", err)
			}
		})
	}
}
