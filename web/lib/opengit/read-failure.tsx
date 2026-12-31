/**
 * [INPUT]: 页面读取时产生的 BFF 错误、gRPC 异常或框架控制信号。
 * [OUTPUT]: 仅向客户端传递可序列化的受控状态和有效请求标识。
 * [POS]: 服务端局部恢复边界，保留 Next 的重定向、404 和未知异常。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { ReadFailure } from "@/components/ui/request-failure";
import { projectFailure, type WriteFailure } from "@/lib/api/browser-write";
import { upstreamProblem } from "@/lib/api/opengit";
import { OpenGitConfigError, OpenGitGrpcError } from "./grpc";
import { WebDataSourceError } from "./data-source";

export async function readProblem(error: unknown) {
  let failure: WriteFailure;
  if (error instanceof WebDataSourceError) {
    failure = error.failure ?? projectFailure(error.status, undefined, { retryable: error.status === 503 });
  } else if (error instanceof OpenGitGrpcError || error instanceof OpenGitConfigError) {
    const { status, code, ...details } = upstreamProblem(error);
    failure = projectFailure(status, code, details);
  } else throw error;
  return <ReadFailure failure={{ ...failure }} />;
}
