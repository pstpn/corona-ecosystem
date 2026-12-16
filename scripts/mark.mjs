// The same silhouette works in a title bar, a document and the app icon.
export const pearl = { tint: '#e5e9f4', beam: '#929db5', coal: '#09090e', ink: '#36445f' };
export const pearlFill = (i) => (i < 8 ? pearl.tint : pearl.beam);
export function halo(cx, cy, r, color = pearlFill, inner = 0.54) {
  const count = 16;
  const point = (ratio, deg) => {
    const a = (deg * Math.PI) / 180;
    return [cx + Math.cos(a) * r * ratio, cy + Math.sin(a) * r * ratio]
      .map((n) => Number(n.toFixed(3)))
      .join(' ');
  };
  return Array.from({ length: count }, (_, i) => {
    const angle = (i * 360) / count - 86;
    const p = (s, d) => point(s, angle + d);
    const d = `M${p(inner, 0)}Q${p(0.77, 5)} ${p(1, 28)}Q${p(1, 35)} ${p(0.974, 43)}Q${p(0.77, 21)} ${p(inner, 19)}Q${p(inner - 0.012, 11)} ${p(inner, 0)}Z`;
    return `<path fill="${typeof color === 'function' ? color(i, count) : color}" d="${d}"/>`;
  }).join('\n');
}
