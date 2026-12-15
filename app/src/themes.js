// Mode's themes. Each one is a full set of the page's colour variables; the
// editor, the terminal and every panel read those, so a theme is only this.
// "party" and "cpython" (the two lanes of a race) are the same in every theme.
// "code" is the surface of the bottom tool window, the terminal and a cell's
// output: light in a light theme, dark in a dark one.
const DATA = { party: "#e81ca2", cpython: "#008ee6" };

export const THEMES = [
  { id: "light", name: "Party Light", scheme: "light", vars: { paper: "#ffffff", side: "#fffaf0", ink: "#150a1f", muted: "#5a4666", faint: "#7d6b89", line: "#eadcf2", row: "#f6eefb", accent: "#7000a3", "accent-ink": "#ffffff", link: "#7000a3", selection: "#e9d5f5", chip: "#f1ecf4", code: "#faf5fd", "code-ink": "#150a1f", bad: "#c62828", "syntax-keyword": "#7000a3", "syntax-string": "#a3360a", "syntax-number": "#006fb8", "syntax-name": "#150a1f" } },
  { id: "dark", name: "Party Dark", scheme: "dark", vars: { paper: "#150a1f", side: "#1b0e28", ink: "#f3ecf7", muted: "#c9bfd1", faint: "#9a8ea3", line: "#36244a", row: "#22132f", accent: "#9f00e8", "accent-ink": "#ffffff", link: "#ff40bf", selection: "#4a2568", chip: "#2c1a3d", code: "#0d0614", "code-ink": "#efe7f4", bad: "#ff8a80", "syntax-keyword": "#ff40bf", "syntax-string": "#ffcb4b", "syntax-number": "#80dafe", "syntax-name": "#ffffff" } },
  { id: "confetti", name: "Confetti", scheme: "light", vars: { paper: "#fffdf8", side: "#fff3d6", ink: "#2a1420", muted: "#6b4a55", faint: "#8a6672", line: "#f0d9a8", row: "#fdeccb", accent: "#b80f78", "accent-ink": "#ffffff", link: "#b80f78", selection: "#ffd3ec", chip: "#fdf1d8", code: "#fff8e8", "code-ink": "#2a1420", bad: "#b3261e", "syntax-keyword": "#b80f78", "syntax-string": "#9a3a00", "syntax-number": "#00639f", "syntax-name": "#2a1420" } },
  { id: "paper", name: "Paper", scheme: "light", vars: { paper: "#ffffff", side: "#f6f7f9", ink: "#16181d", muted: "#4d5562", faint: "#6d7685", line: "#e2e5ea", row: "#eef1f5", accent: "#1a64d6", "accent-ink": "#ffffff", link: "#1a64d6", selection: "#cfe1ff", chip: "#eceff3", code: "#f6f7f9", "code-ink": "#16181d", bad: "#c62828", "syntax-keyword": "#7a3fd1", "syntax-string": "#9a3412", "syntax-number": "#0550ae", "syntax-name": "#16181d" } },
  { id: "disco", name: "Disco", scheme: "dark", vars: { paper: "#0a0612", side: "#100a1c", ink: "#f6f0ff", muted: "#c4b8d8", faint: "#9488ab", line: "#2b1d45", row: "#1a1030", accent: "#ff5ce0", "accent-ink": "#14061c", link: "#ff7ae3", selection: "#4b1d63", chip: "#231538", code: "#050309", "code-ink": "#f0e8ff", bad: "#ff8a80", "syntax-keyword": "#ff5ce0", "syntax-string": "#7dffb0", "syntax-number": "#6fe3ff", "syntax-name": "#ffe066" } },
  { id: "midnight", name: "Midnight", scheme: "dark", vars: { paper: "#0b1220", side: "#0f1829", ink: "#e8eefc", muted: "#b3c0d9", faint: "#8595b3", line: "#1f2c47", row: "#14203a", accent: "#4aa5ff", "accent-ink": "#06101f", link: "#7cc0ff", selection: "#1d3f6e", chip: "#182641", code: "#070c17", "code-ink": "#e2eaf9", bad: "#ff8a80", "syntax-keyword": "#c792ea", "syntax-string": "#ffcb6b", "syntax-number": "#80dafe", "syntax-name": "#e8eefc" } },
  { id: "sunset", name: "Sunset", scheme: "dark", vars: { paper: "#1c0f14", side: "#24131a", ink: "#fff1e6", muted: "#dcc3b8", faint: "#ab8f85", line: "#422531", row: "#2e1822", accent: "#ffb347", "accent-ink": "#2a1200", link: "#ffb347", selection: "#5c2a3a", chip: "#37202a", code: "#140a0e", "code-ink": "#ffeede", bad: "#ff8a80", "syntax-keyword": "#ff7eb6", "syntax-string": "#ffcb4b", "syntax-number": "#8fd3ff", "syntax-name": "#fff1e6" } },
];

export const AUTO = "auto";
const systemDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

/** The theme an id stands for; "auto" is Party Light or Party Dark, whichever the system is on. */
export function themeOf(id) {
  if (id === AUTO) return THEMES[systemDark() ? 1 : 0];
  return THEMES.find((t) => t.id === id) || THEMES[0];
}

/** Puts a theme on the page. */
export function applyTheme(id) {
  const theme = themeOf(id), root = document.documentElement;
  root.dataset.theme = theme.id;
  root.dataset.scheme = theme.scheme;
  root.style.colorScheme = theme.scheme;
  for (const [name, value] of Object.entries({ ...DATA, ...theme.vars })) root.style.setProperty("--" + name, value);
  return theme;
}

/** Calls `changed` when the system switches between light and dark; returns a function that stops. */
export function watchSystem(changed) {
  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia("(prefers-color-scheme: dark)");
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}
