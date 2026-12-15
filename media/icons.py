#!/usr/bin/env python3
"""Draws Mode's icons from the party popper (popper.svg, public domain, by Sensa).
The small ones come from the flat popper (popper-flat.svg and popper-mono.svg,
Twemoji's, recoloured): see ATTRIBUTION.txt.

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


def mono():
    """The side bar tab: the flat popper (popper-mono.svg, from Twemoji) in one colour."""
    with open(os.path.join(HERE, "popper-mono.svg"), encoding="utf-8") as f:
        return f.read()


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
        f.write(mono())
    if not os.path.exists(CHROME):
        print("wrote the SVGs; Google Chrome is not installed, so no PNGs")
        return
    rasterise(svg, os.path.join(HERE, "mode-icon-1024.png"), 1024)
    rasterise(svg, os.path.join(HERE, "icon.png"), 256)
    print("wrote mode-icon.svg, mode-icon-1024.png, icon.png, mode.svg")


if __name__ == "__main__":
    main()
