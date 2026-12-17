// Tooltips in the theme's colours, for everything on the page that has a `title`. While the pointer is on such a
// thing its title is taken off it, so that the system's own tooltip does not come as well, and is put back afterwards.
const DELAY = 450, GAP = 7, EDGE = 6;

let tip = null, on = null, text = "", timer = 0, last = 0;

function place() {
  const at = on.getBoundingClientRect(), own = tip.getBoundingClientRect();
  const side = on.closest(".stripe");                                       // beside the buttons of a side bar, under everything else
  let left, top;
  if (side) {
    left = side.classList.contains("right-stripe") ? at.left - own.width - GAP - 4 : at.right + GAP + 4;
    top = at.top + (at.height - own.height) / 2;
  } else {
    left = at.left + (at.width - own.width) / 2;
    top = at.bottom + GAP;
    if (top + own.height > window.innerHeight - EDGE) top = at.top - own.height - GAP;
  }
  tip.style.left = Math.max(EDGE, Math.min(left, window.innerWidth - own.width - EDGE)) + "px";
  tip.style.top = Math.max(EDGE, Math.min(top, window.innerHeight - own.height - EDGE)) + "px";
}

function show() {
  if (!on?.isConnected) return hide();
  if (!tip) { tip = document.createElement("div"); tip.className = "tip"; tip.setAttribute("aria-hidden", "true"); document.body.append(tip); }
  tip.textContent = text;
  tip.classList.add("shown");
  place();
}

function hide() {
  clearTimeout(timer);
  if (tip?.classList.contains("shown")) { tip.classList.remove("shown"); last = Date.now(); }
  if (on && !on.hasAttribute("title")) on.setAttribute("title", text);      // (the page may have given it a new one meanwhile)
  on = null;
}

/** A title that only says again what can be read on the thing itself. */
const repeats = (el, title) => el.textContent.trim() === title.trim() && el.scrollWidth <= el.clientWidth;

export function watchTips() {
  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const el = e.target.closest?.("[title]");
    if (on && (el ? el !== on : !on.contains(e.target))) hide();
    if (!el || el === on || e.buttons) return;
    const title = el.getAttribute("title");
    if (!title) return;
    on = el; text = title;
    el.removeAttribute("title");
    if (!repeats(el, title)) timer = setTimeout(show, Date.now() - last < 300 ? 0 : DELAY);     // from one button to the next: at once
  });
  document.documentElement.addEventListener("pointerleave", hide);
  for (const name of ["pointerdown", "keydown", "wheel", "blur"]) window.addEventListener(name, hide, { capture: true, passive: true });
}
