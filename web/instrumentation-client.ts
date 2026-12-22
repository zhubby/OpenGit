/**
 * [INPUT]: Next.js App Router 开始处理的站内跳转。
 * [OUTPUT]: 在当前路由过渡内同步通知顶部进度条。
 * [POS]: 浏览器导航入口，不拦截链接或修改历史记录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const navigationStart = "opengit:navigation-start";

export function isPageNavigation(url: URL, traverse = false) {
  if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return false;
  // 前进、后退触发回调时，地址栏已经指向目标页面。
  return traverse || url.pathname !== location.pathname || url.search !== location.search;
}

export function onRouterTransitionStart(href: string, type: "push" | "replace" | "traverse") {
  if (isPageNavigation(new URL(href, location.href), type === "traverse")) {
    window.dispatchEvent(new Event(navigationStart));
  }
}
