/**
 * [INPUT]: 服务端会话与组织或仓库路径。
 * [OUTPUT]: 已授权页面数据，匿名转登录，无权资源隐藏，其他故障交给错误边界。
 * [POS]: 组织权限页面的服务端门禁，拒绝降级到演示数据。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { status } from "@grpc/grpc-js";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
export async function accessPage<T>(load: (token: string) => Promise<T>): Promise<T> {
  const session = await currentSession();
  if (!session) redirect("/login");
  try { return await load(session.token); }
  catch (error) {
    if (error instanceof OpenGitGrpcError) {
      if (error.code === status.UNAUTHENTICATED) redirect("/login");
      if ([status.PERMISSION_DENIED, status.NOT_FOUND].includes(error.code)) notFound();
    }
    throw error;
  }
}
