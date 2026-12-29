/**
 * [INPUT]: 用户名或邮箱、密码、可选保持登录标记及 CSRF 证明。
 * [OUTPUT]: 密码认证后的 HttpOnly 会话。
 * [POS]: 显式认证 BFF，身份权限由后端决定，不返回上游 Token。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { passwordSession } from "@/lib/auth/credentials";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return passwordSession(request, false); }
