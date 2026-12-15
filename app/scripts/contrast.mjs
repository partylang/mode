// Checks every theme in src/themes.js for text contrast (WCAG): node scripts/contrast.mjs
import { THEMES } from "../src/themes.js";
const lum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const PAIRS = [["ink", "paper", 7], ["ink", "side", 7], ["ink", "row", 7], ["ink", "selection", 4.5], ["muted", "paper", 4.5], ["muted", "side", 4.5], ["muted", "row", 4.5], ["muted", "chip", 4.5], ["faint", "paper", 4.5], ["faint", "side", 4.0], ["accent-ink", "accent", 4.5], ["link", "paper", 4.5], ["link", "side", 4.5], ["link", "row", 4.5], ["bad", "paper", 4.5], ["code-ink", "code", 7], ["muted", "code", 4.5], ["faint", "code", 4.0], ["bad", "code", 4.5], ["link", "code", 4.5], ["syntax-keyword", "paper", 4.5], ["syntax-string", "paper", 4.5], ["syntax-number", "paper", 4.5], ["syntax-name", "paper", 7], ["syntax-keyword", "row", 4.5], ["syntax-string", "row", 4.5], ["syntax-number", "row", 4.5]];
let bad = 0;
for (const t of THEMES) for (const [fg, bg, min] of PAIRS) { const r = ratio(t.vars[fg], t.vars[bg]); if (r < min) { bad += 1; console.log(`${t.id}: ${fg} on ${bg} = ${r.toFixed(2)} (needs ${min})`); } }
// the race lanes against each surface (graphics: 3:1)
for (const t of THEMES) for (const c of ["#e81ca2", "#008ee6"]) for (const bg of ["paper", "chip"]) { const r = ratio(c, t.vars[bg]); if (r < 3) { bad += 1; console.log(`${t.id}: lane ${c} on ${bg} = ${r.toFixed(2)} (needs 3)`); } }
// the terminal's 16 colours on the bottom surface of each theme
const DARK = ["#ff5c7a", "#3ddc97", "#ffcb4b", "#008ee6", "#e81ca2", "#2ec4d6", "#d9cfe0", "#9a8ea3", "#ff8a80", "#7ee787", "#ffe08a", "#80dafe", "#ff40bf", "#8be9f5", "#ffffff"];
const LIGHT = ["#150a1f", "#c62828", "#1a7f37", "#8a5a00", "#0067b8", "#b80f78", "#0a7285", "#5a4666", "#6b5a78", "#b3261e", "#116329", "#7a4f00", "#0550ae", "#7000a3", "#0b6170", "#2a1c36"];
for (const t of THEMES) for (const c of t.scheme === "dark" ? DARK : LIGHT) { const r = ratio(c, t.vars.code); if (r < 4.5) { bad += 1; console.log(`${t.id}: terminal ${c} on code = ${r.toFixed(2)} (needs 4.5)`); } }
console.log(bad ? `${bad} below the line` : "every pair passes");
