/**
 * [INPUT]: 本人会话、同源 CSRF 及有界的标题和 OpenSSH Ed25519 公钥。
 * [OUTPUT]: 脱敏的个人密钥列表或新增记录。
 * [POS]: 个人 SSH 密钥集合 BFF，仅调用 ListKeyUsage 和 AddSshKey。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { projectSshKey, readSshKeys } from "@/lib/account/ssh-keys";
import { validSshKeyTitle, validSshPublicKey } from "@/lib/account/ssh-key-validation";
import { jsonFailure, jsonSuccess, requestId } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { objectBody } from "@/lib/api/validation";
import { sshKeySession } from "./access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await sshKeySession(request);
  if (!isSession(session)) return session;
  try {
    const keys = await readSshKeys(session.token, requestId(request));
    return jsonSuccess(request, { keys });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request) {
  const session = await sshKeySession(request);
  if (!isSession(session)) return session;
  const body = await objectBody(request, ["title", "publicKey"]);
  if (body instanceof Response) return body;
  const { title, publicKey } = body;
  if (!validSshKeyTitle(title) || !validSshPublicKey(publicKey)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid SSH key or title.");
  }
  try {
    const input = { title: title.trim(), publicKey: publicKey.trim() };
    const result = await requestClient(request).addSshKey(session.token, input, requestId(request));
    return jsonSuccess(request, { key: projectSshKey(result) }, 201);
  } catch (error) { return upstreamFailure(request, error); }
}
