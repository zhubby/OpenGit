/**
 * [INPUT]: ridge.svg 的 280 × 72 像素坐标与固定星位。
 * [OUTPUT]: 从夕阳上方扩散的一次星光波和一颗划过山脊的流星。
 * [POS]: 个人主页欢迎栏的装饰层，按 React Bits PixelCard 的距离和扰动分配延迟。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import styles from "./pixel-sky.module.css";

// 复用原画中四颗十字星，其余光点避开太阳、树梢和山脊。
const stars = [
  [152, 8], [229, 15], [89, 17], [258, 7],
  [101, 12], [115, 17], [124, 6], [129, 23], [139, 12], [147, 19],
  [159, 26], [166, 11], [170, 18], [179, 6], [189, 7], [206, 5],
  [215, 15], [218, 22], [224, 5], [238, 10], [241, 19], [248, 6], [264, 12],
];

export function PixelSky() {
  return (
    <svg className={styles.sky} aria-hidden="true" viewBox="0 0 280 72" shapeRendering="crispEdges">
      {stars.map(([x, y], index) => {
        // 固定扰动让服务端和浏览器生成同一帧，不需要计时器或逐帧重绘。
        const distance = Math.hypot(x - 195, y - 12) / 110;
        const jitter = ((index * 17) % 23) / 23;
        const delay = 280 + Math.round(1400 * (distance * 0.82 + jitter * 0.18));
        return (
          <g key={x} transform={`translate(${x} ${y})`}>
            <path className={styles.star} style={{ animationDelay: `${delay}ms` }}
              d={index < 4 || index % 5 === 0 ? "M0 -2h1v2h2v1H1v2H0V1h-2V0h2z" : "M0 0h1v1H0z"} />
          </g>
        );
      })}
      <g className={styles.meteor}>
        <path fill="#fffadd" d="M176 4h2v2h-2z" />
        <path fill="#ffdc89" d="M178 4h3v1h-3zM181 3h3v1h-3z" />
        <path fill="#ffce78" opacity=".65" d="M184 2h3v1h-3zM188 1h2v1h-2z" />
        <path fill="#ffce78" opacity=".35" d="M192 0h2v1h-2zM185 4h1v1h-1z" />
      </g>
    </svg>
  );
}
