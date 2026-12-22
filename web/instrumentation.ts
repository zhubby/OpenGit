/**
 * [INPUT]: Next.js 服务端运行环境及平台后台任务注册入口。
 * [OUTPUT]: Node 服务启动后自动恢复已启用的任务，无需等待页面请求。
 * [POS]: Web 进程启动钩子，不在 Edge 或浏览器加载本地任务依赖。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.OPENGIT_WEB_DATA_SOURCE === "remote" && process.env.WEB_IMPORT_SOCKET) {
    const { startImports } = await import("./lib/imports/scheduler");
    startImports();
  }
}
