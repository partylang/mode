// A speedup and a time the way people say them: 17×, 2.4×, 0.044 s.
export function times(speedup) {
  if (speedup >= 10) return Math.round(speedup) + "×";
  if (speedup >= 1.1) return speedup.toFixed(1) + "×";
  return speedup.toFixed(2) + "×";
}
export function seconds(s) {
  if (s < 0.01) return (s * 1000).toFixed(1) + " ms";
  if (s < 1) return s.toFixed(3) + " s";
  return s.toFixed(2) + " s";
}
export const megabytes = (mb) => (mb === null || mb === undefined ? "–" : mb.toFixed(1) + " MB");
export const tail = (text, limit) => (text.length > limit ? "…" + text.slice(-limit) : text);
export const basename = (p) => p.replace(/\/+$/, "").split("/").pop() || p;
export const dirname = (p) => { const c = p.replace(/\/+$/, ""); const i = c.lastIndexOf("/"); return i > 0 ? c.slice(0, i) : ""; };
