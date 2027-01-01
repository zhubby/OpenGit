/**
 * [INPUT]: Next.js 服务端运行环境、Web 部署配置及平台后台任务注册入口。
 * [OUTPUT]: 启动时加载对外入口。会话卷暂不可用时保留存活探针，由就绪检查重试。
 * [POS]: Web 进程启动钩子，不在 Edge 或浏览器加载 SQLite 和本地任务依赖。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.OPENGIT_WEB_DATA_SOURCE === "remote") {
    const { ensureWebDeployment } = await import("./lib/admin/web-deployment");
    ensureWebDeployment();
    if (process.env.WEB_IMPORT_SOCKET) {
      const { startImports } = await import("./lib/imports/scheduler");
      startImports();
    }
  }
}
