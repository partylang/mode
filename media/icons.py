#!/usr/bin/env python3
"""Draws Mode's icons from the party popper (popper.svg, public domain, by Sensa).

    python3 media/icons.py

mode-icon.svg / mode-icon-1024.png   the app icon: the popper on a rounded square of Party's dark purple,
                                     with the margin macOS app icons have (give it to `tauri icon`)
icon.png                             the same at 256 px, for the extension's page
mode.svg                             one-colour outline for the editor's side bar tab
The PNGs are made with headless Google Chrome.
"""
import os
import re
import subprocess
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
INK, DEEP, PURPLE = "#150a1f", "#2a0f3f", "#9f00e8"


def popper(x, y, size):
    with open(os.path.join(HERE, "popper.svg"), encoding="utf-8") as f:
        inner = re.search(r"<svg[^>]*>(.*)</svg>", f.read(), re.S).group(1).strip()
    return f'<g transform="translate({x},{y}) scale({size / 24:.5f})">{inner}</g>'


def app_icon():
    # 1024 canvas, an 824 rounded square in the middle: the grid of a macOS app icon
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" role="img" aria-label="Mode">'
            f'<defs><linearGradient id="ground" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{DEEP}"/>'
            f'<stop offset="1" stop-color="{INK}"/></linearGradient>'
            f'<radialGradient id="glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="{PURPLE}" stop-opacity="0.55"/>'
            f'<stop offset="1" stop-color="{PURPLE}" stop-opacity="0"/></radialGradient>'
            '<clipPath id="tile"><rect x="100" y="100" width="824" height="824" rx="185"/></clipPath></defs>'
            '<g clip-path="url(#tile)"><rect x="100" y="100" width="824" height="824" fill="url(#ground)"/>'
            '<ellipse cx="760" cy="230" rx="520" ry="420" fill="url(#glow)"/></g>'
            f'{popper(212, 212, 600)}</svg>\n')


MONO = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" '
        'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
        '<path d="M2.4 21.6 8 7.2l8.8 8.8z"/><path d="M5.5 13.6c1.2 2.2 2.9 3.9 5 5"/>'
        '<path d="M13 6.5c.6-1.6.2-2.9-1-4"/><path d="M15.5 9.5c1.8-1.2 3.6-1.3 5.5-.5"/>'
        '<path d="M17.5 4.5l.01 0"/><path d="M20.5 13.5l.01 0"/><path d="M9.5 3.5l.01 0"/></svg>\n')


def rasterise(svg_path, png_path, size):
    with tempfile.NamedTemporaryFile("w", suffix=".html", delete=False) as page:
        page.write(f'<html><body style="margin:0;background:transparent"><img src="file://{svg_path}" '
                   f'style="width:{size}px;height:{size}px;display:block"></body></html>')
    try:
        subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--default-background-color=00000000",
                        f"--window-size={size},{size}", f"--screenshot={png_path}", "file://" + page.name],
                       capture_output=True, timeout=120)
    finally:
        os.unlink(page.name)


def main():
    svg = os.path.join(HERE, "mode-icon.svg")
    with open(svg, "w") as f:
        f.write(app_icon())
    with open(os.path.join(HERE, "mode.svg"), "w") as f:
        f.write(MONO)
    if not os.path.exists(CHROME):
        print("wrote the SVGs; Google Chrome is not installed, so no PNGs")
        return
    rasterise(svg, os.path.join(HERE, "mode-icon-1024.png"), 1024)
    rasterise(svg, os.path.join(HERE, "icon.png"), 256)
    print("wrote mode-icon.svg, mode-icon-1024.png, icon.png, mode.svg")


if __name__ == "__main__":
    main()
