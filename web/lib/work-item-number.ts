/**
 * [INPUT]: Issue 或 MR 详情路径中的原始编号。
 * [OUTPUT]: 仅接受无前导零的十进制正 int64。
 * [POS]: 工作项页面与 MR 接口共用的路径校验，保留大整数精度。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
export function isWorkItemNumber(value: string): boolean {
  return /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= BigInt("9223372036854775807");
}
