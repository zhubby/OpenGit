/**
 * [INPUT]: 组织名称和可选的组织图标种子。
 * [OUTPUT]: 配色、楼层和亮灯位置稳定的像素建筑图标。
 * [POS]: 组织目录、首页、组织详情与建仓表单共用，不查询个人头像。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { pixelSeed } from "@/lib/pixel-seed";

export function OrganizationIcon({ name, seed }: { name: string; seed?: string }) {
  const hash = pixelSeed(seed || name.toLowerCase());
  const hue = hash % 360;
  const sky = `hsl(${hue} 45% 17%)`;
  const wall = `hsl(${hue} 61% 72%)`;
  const shade = `hsl(${hue} 42% 44%)`;
  const wingTop = 6 + 2 * ((hash >>> 8) % 3);
  const windows = [];
  for (let y = 5; y <= 11; y += 2) {
    for (const x of [3, 5, 7, 10, 12]) {
      if (x >= 10 && y <= wingTop) continue;
      const lit = (hash >>> (12 + windows.length)) & 1;
      windows.push(<rect key={windows.length} x={x} y={y} width="1" height="1" fill={lit ? "#fff5b8" : sky} />);
    }
  }
  return <svg viewBox="0 0 16 16" shapeRendering="crispEdges" className="size-8" data-icon="organization" aria-hidden>
    <path fill={sky} d="M0 0h16v16H0z" />
    <path fill={shade} d="M3 2h4v1H3zM9 3h1v11H9z" />
    <path fill={wall} d="M2 3h7v11H2z" />
    <rect fill={shade} x="9" y={wingTop} width="5" height={14 - wingTop} />
    <rect fill={wall} x="9" y={wingTop} width="5" height="1" />
    {windows}
    <path fill={sky} d="M4 12h3v2H4z" />
    <path fill="#fff5b8" d="M4 1h1v1H4zM11 3h1v1h-1zM13 2h1v1h-1z" />
    <path fill={wall} d="M1 14h14v1H1z" />
  </svg>;
}
