"""The Mandelbrot set, drawn with letters."""


def escape(cr, ci, limit):
    zr = zi = 0.0
    for step in range(limit):
        zr, zi = zr * zr - zi * zi + cr, 2 * zr * zi + ci
        if zr * zr + zi * zi > 4.0:
            return step
    return limit


def row(y, width, height, limit):
    line = ""
    for x in range(width):
        n = escape(3.0 * x / width - 2.2, 2.4 * y / height - 1.2, limit)
        line += " ..::--==+++***###%"[min(n, 18)] if n < limit else "@"
    return line


for y in range(24):
    print(row(y, 64, 24, 40000))
