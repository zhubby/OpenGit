/**
 * [INPUT]: 星标成功后挂载的图标中心装饰与结束回调。
 * [OUTPUT]: 八个等角分布的金色像素，动画结束或系统启用减少动态效果后立即移除。
 * [POS]: 精简自 React Bits ClickSpark，以 CSS 关键帧替代画布和逐帧重绘。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, type CSSProperties } from "react";
import styles from "./click-spark.module.css";

const count = 8;
const sparks = Array.from({ length: count }, (_, index) => {
  const angle = -Math.PI / 2 + index * (2 * Math.PI / count);
  const reach = index % 2 ? 17 : 14;
  return {
    "--x": `${Math.round(Math.cos(angle) * reach)}px`,
    "--y": `${Math.round(Math.sin(angle) * reach)}px`,
  } as CSSProperties;
});

export function ClickSpark({ onComplete }: { onComplete: () => void }) {
  useEffect(() => {
    // 在首帧前切换偏好时，浏览器可能根本不会创建动画或派发 animationcancel。
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduce.matches) return onComplete();
    reduce.addEventListener("change", onComplete, { once: true });
    return () => reduce.removeEventListener("change", onComplete);
  }, [onComplete]);

  return <span data-click-spark="" aria-hidden className={styles.burst}>
    {sparks.map((style, index) => <span key={index} style={style} onAnimationEnd={index === 0 ? onComplete : undefined} />)}
  </span>;
}
