// Choosing a theme: a card for each, drawn from the theme's own colours.
import { Check } from "lucide-react";
import { AUTO, THEMES, themeOf } from "./themes.js";

function Swatch({ theme }) {
  const v = theme.vars;
  return (
    <span className="swatch" style={{ background: v.paper }} aria-hidden="true">
      <span className="s" style={{ background: v.side }}><i style={{ background: v.muted, width: "80%" }} /><i style={{ background: v.muted, width: "55%" }} /><i style={{ background: v.accent, width: "70%", opacity: 1 }} /><i style={{ background: v.muted, width: "45%" }} /></span>
      <span className="p">
        <i style={{ background: v["syntax-keyword"], width: "34%" }} /><i style={{ background: v.ink, width: "62%", opacity: 0.8 }} /><i style={{ background: v["syntax-string"], width: "46%" }} /><i style={{ background: v["syntax-number"], width: "28%" }} />
        <b style={{ background: v.accent }} />
      </span>
    </span>
  );
}

/** A radio group of themes. `value` is a theme id or "auto". */
export function ThemeGrid({ value, onPick }) {
  const options = [{ id: AUTO, name: "System", note: "auto", theme: themeOf(AUTO) }, ...THEMES.map((t) => ({ id: t.id, name: t.name, note: t.scheme, theme: t }))];
  const move = (e) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = options[(options.findIndex((o) => o.id === value) + step + options.length) % options.length];
    onPick(next.id);
    e.currentTarget.querySelector(`[data-id="${next.id}"]`)?.focus();
  };
  return (
    <div className="themes" role="radiogroup" aria-label="Theme" onKeyDown={move}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} data-id={o.id} tabIndex={value === o.id ? 0 : -1} className="theme-card" onClick={() => onPick(o.id)}>
          <Swatch theme={o.theme} />
          <span className="nm"><span>{o.name}</span>{value === o.id ? <Check size={15} aria-hidden="true" /> : <small>{o.note}</small>}</span>
        </button>
      ))}
    </div>
  );
}

export default function ThemeSheet({ value, onPick, close }) {
  return (
    <div className="modal" role="dialog" aria-label="Theme" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="sheet theme-sheet">
        <h2>Theme</h2>
        <ThemeGrid value={value} onPick={onPick} />
        <div className="row" style={{ justifyContent: "flex-end" }}><button className="primary" autoFocus onClick={close}>Done</button></div>
      </div>
    </div>
  );
}
