/**
 * [INPUT]: 客户端按稳定错误码或固定场景选出的本地翻译。
 * [OUTPUT]: 可安全显示的表单失败类型，网络及解析异常使用通用翻译。
 * [POS]: 展示错误边界，不输出任意上游或浏览器异常文本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export class FormFailure extends Error {}
