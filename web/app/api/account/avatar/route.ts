/**
 * [INPUT]: 同源本人会话、空的随机生成请求或一批账号名。
 * [OUTPUT]: 服务端生成的本人头像种子或已选择头像的账号映射。
 * [POS]: 不接受图片、网址、指定种子及代他人写入，演示模式仅设置演示 Cookie。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { randomBytes } from "node:crypto";
import { jsonFailure, jsonSuccess, requestId } from "@/lib/api/errors";
import { isSession, pathPart, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const failure = await csrfFailure(request);
  if (failure) return failure;
  const body = await objectBody(request, [], 128);
  if (body instanceof Response) return body;
  if (process.env.OPENGIT_WEB_DATA_SOURCE !== "remote") {
    const avatarSeed = randomBytes(16).toString("hex");
    const response = jsonSuccess(request, { avatarSeed });
    response.cookies.set("opengit_demo_avatar", avatarSeed, { path: "/", httpOnly: true, sameSite: "lax" });
    return response;
  }
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  try {
    const { avatarSeed } = await requestClient(request).randomizeAvatar(session.token, requestId(request));
    if (typeof avatarSeed !== "string" || !/^[a-f0-9]{32}$/.test(avatarSeed)) throw new Error("Invalid avatar");
    return jsonSuccess(request, { avatarSeed });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const logins = new URL(request.url).searchParams.getAll("login");
  if (!logins.length || logins.length > 80 || logins.some(login => !pathPart(login))) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid account names.");
  }
  try {
    const { seeds } = await requestClient(request).getAvatars(session.token, { logins }, requestId(request));
    return jsonSuccess(request, { seeds });
  } catch (error) { return upstreamFailure(request, error); }
}
