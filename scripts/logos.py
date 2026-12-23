#!/usr/bin/env python3
"""Draws the Ondura logo and the logos of the apps (SVG, on a 64 px grid).

The recipe is frosted glass: a solid shape in the app's colour stands behind,
in front of it a frosted pane with the app's symbol, through which the shape
shines blurred. The Ondura logo is an O whose lower half lies under a frosted
wave.

    python3 scripts/logos.py                 the logos of this repository
    python3 scripts/logos.py --server <dir>  the same set for the web app, in a
                                             checkout of Ondura Server

Every logo has a variant for the dark theme (public/dark), which the app swaps
in with CSS (html.dark, see styles.css). Up to 26 px a logo shows a second,
plainer drawing with its lines on whole pixels (SMALL below); a media query in
the file picks it. The bitmaps (window, taskbar and tray icons, installer) are
rendered from these files: run scripts/icon-files.cjs afterwards.
"""
import math
import os
import re
import sys
from collections import namedtuple

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")

# ---------------------------------------------------------------- colours

# One ramp per app, from light to deep: (lightness, chroma, hue) in OKLCH.
RAMPS = {
    "ondura": [(.87, .10, 215), (.73, .15, 243), (.56, .21, 264), (.40, .21, 269), (.25, .14, 271)],
    "mail": [(.88, .09, 222), (.73, .16, 242), (.59, .20, 256), (.44, .20, 264), (.28, .13, 266)],
    "text": [(.83, .10, 250), (.68, .17, 260), (.55, .21, 264), (.41, .20, 267), (.26, .13, 268)],
    "sheets": [(.90, .15, 130), (.77, .18, 148), (.62, .16, 154), (.46, .12, 160), (.30, .07, 165)],
    "slides": [(.88, .11, 72), (.76, .17, 53), (.66, .21, 38), (.53, .20, 30), (.32, .12, 28)],
    "pdf": [(.84, .10, 22), (.70, .18, 20), (.60, .22, 21), (.46, .19, 18), (.28, .11, 18)],
    "notes": [(.87, .10, 325), (.73, .18, 320), (.58, .23, 314), (.42, .20, 306), (.27, .13, 304)],
    "planner": [(.91, .10, 172), (.79, .13, 177), (.65, .12, 184), (.48, .09, 192), (.31, .06, 195)],
    "diagram": [(.84, .08, 278), (.69, .14, 278), (.55, .17, 278), (.41, .16, 280), (.26, .11, 280)],
    "meet": [(.85, .09, 300), (.71, .17, 297), (.58, .23, 294), (.43, .22, 290), (.27, .14, 288)],
    "sites": [(.91, .09, 192), (.78, .12, 200), (.64, .11, 209), (.47, .09, 217), (.30, .06, 222)],
    "drive": [(.91, .09, 205), (.78, .14, 225), (.64, .16, 241), (.48, .15, 249), (.30, .09, 250)],
    "forms": [(.93, .11, 95), (.84, .16, 82), (.75, .17, 68), (.62, .16, 54), (.38, .09, 50)],
    "archive": [(.87, .06, 75), (.74, .09, 66), (.59, .10, 58), (.43, .08, 50), (.28, .05, 48)],
    # only in the web app of Ondura Server
    "tasks": [(.87, .09, 355), (.73, .17, 355), (.61, .22, 357), (.46, .19, 355), (.29, .12, 353)],
    "bookings": [(.92, .13, 115), (.82, .18, 122), (.67, .17, 128), (.50, .13, 134), (.32, .08, 138)],
    "admin": [(.87, .03, 250), (.72, .045, 255), (.56, .05, 258), (.40, .05, 262), (.25, .04, 264)],
}
WHITE = "#ffffff"


def srgb(light, chroma, hue):
    """OKLCH as #rrggbb; colours outside sRGB lose chroma until they fit."""
    a, b = math.cos(math.radians(hue)), math.sin(math.radians(hue))

    def linear(c):
        l = (light + .3963377774 * a * c + .2158037573 * b * c) ** 3
        m = (light - .1055613458 * a * c - .0638541728 * b * c) ** 3
        s = (light - .0894841775 * a * c - 1.2914855480 * b * c) ** 3
        return (4.0767416621 * l - 3.3077115913 * m + .2309699292 * s,
                -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
                -.0041960863 * l - .7034186147 * m + 1.7076147010 * s)

    def fits(c):
        return all(-1e-4 <= v <= 1.0001 for v in linear(c))

    if not fits(chroma):
        low, high = 0, chroma
        for _ in range(24):
            mid = (low + high) / 2
            low, high = (mid, high) if fits(mid) else (low, mid)
        chroma = low
    out = "#"
    for v in linear(chroma):
        v = max(0, min(1, v))
        out += "%02x" % round(255 * (12.92 * v if v <= .0031308 else 1.055 * v ** (1 / 2.4) - .055))
    return out


def tone(app, step, chroma=1.0):
    """A colour of the app's ramp; `step` may lie between two entries."""
    ramp = RAMPS[app]
    i = min(int(step), len(ramp) - 2)
    l, c, h = (p + (q - p) * (step - i) for p, q in zip(ramp[i], ramp[i + 1]))
    return srgb(l, c * chroma, h)


# ---------------------------------------------------------------- shapes

def num(v):
    return f"{v:.2f}".rstrip("0").rstrip(".")


def box(x, y, w, h, r):
    """Rounded rectangle."""
    x, y, right, bottom, r = float(x), float(y), x + w, y + h, r
    n = num
    return (f"M{n(x + r)} {n(y)}H{n(right - r)}A{n(r)} {n(r)} 0 0 1 {n(right)} {n(y + r)}V{n(bottom - r)}"
            f"A{n(r)} {n(r)} 0 0 1 {n(right - r)} {n(bottom)}H{n(x + r)}A{n(r)} {n(r)} 0 0 1 {n(x)} {n(bottom - r)}"
            f"V{n(y + r)}A{n(r)} {n(r)} 0 0 1 {n(x + r)} {n(y)}Z")


def disc(x, y, r):
    n = num
    return f"M{n(x - r)} {n(y)}A{n(r)} {n(r)} 0 1 1 {n(x + r)} {n(y)}A{n(r)} {n(r)} 0 1 1 {n(x - r)} {n(y)}Z"


def block(x, y, w, h, r):
    """A rounded rectangle and the box its gradient runs across."""
    return box(x, y, w, h, r), (x, y, x + w, y + h)


def ball(x, y, r):
    return disc(x, y, r), (x - .72 * r, y - .9 * r, x + .77 * r, y + .95 * r)


# A logo: the shapes behind, the pane in front (each a path and the box its
# gradient runs across) and the white symbol on it: lines (path, width),
# filled shapes, a grid (lines that end at the pane's edge) and the pane's
# turned-up corner.
Glass = namedtuple("Glass", "behind pane lines fills grid corner", defaults=((), (), (), None))

BUBBLE = ("M16 19H40A12 12 0 0 1 52 31V39A12 12 0 0 1 40 51H28.5L18.7 59.2C17.2 60.4 15 59.4 15 57.5V51"
          "A12 12 0 0 1 4 39V31A12 12 0 0 1 16 19Z")
CLOUD = "M25 38A13.5 13.5 0 0 1 22 11.5A17.5 17.5 0 0 1 50.5 13.5A12.8 12.8 0 0 1 49 38Z"
FOLDER = ("M4 32A9 9 0 0 1 13 23H20.5C22.8 23 24.5 23.7 26 25.2L27.8 27C29.2 28.4 30.8 29 32.8 29H44"
          "A9 9 0 0 1 53 38V50A9 9 0 0 1 44 59H13A9 9 0 0 1 4 50Z")
SHIELD = ("M36.5 4.7Q39 3.7 41.5 4.7L56 10.3A5 5 0 0 1 59 15V25C59 37 52 44.5 41.5 49.6Q39 50.8 36.5 49.6"
          "C26 44.5 19 37 19 25V15A5 5 0 0 1 22 10.3Z")
DIAMOND = ("M36.9 7.1A6.5 6.5 0 0 1 46.1 7.1L57.9 18.9A6.5 6.5 0 0 1 57.9 28.1L46.1 39.9A6.5 6.5 0 0 1 36.9 39.9"
           "L25.1 28.1A6.5 6.5 0 0 1 25.1 18.9Z")
LENS = "M34.5 33.97 41.1 29.76A.9 .9 0 0 1 42.5 30.5V39.5A.9 .9 0 0 1 41.1 40.24L34.5 36.03A1.2 1.2 0 0 1 34.5 33.97Z"

LOGOS = {
    "mail": Glass([block(15, 6, 45, 35, 9)], block(4, 19, 49, 38, 9.5),
                  [("M12.5 28.5 26.3 39.3Q28.5 41 30.7 39.3L44.5 28.5", 4.2)]),
    "text": Glass([block(21, 4, 35, 45, 8)], block(8, 14, 36, 46, 9),
                  [("M17.5 27H34.5M17.5 37H34.5M17.5 47H26.5", 4.2)]),
    "sheets": Glass([block(19, 4, 41, 41, 10)], block(4, 18, 42, 42, 10),
                    grid=[("M4 32.2H46M4 46.2H46M18.2 32.2V60M32.2 32.2V60", 3.2)]),
    "slides": Glass([ball(41, 23.5, 19.5)], block(4, 21, 47, 34, 9.5),
                    [("M16.5 45V40M27.5 45V31M38.5 45V36", 5)]),
    "pdf": Glass([block(18, 4, 38, 50, 9)], block(6, 25, 42, 34, 9.5),
                 [("M14.5 46.5C19.5 33 24.5 33.5 24.5 41.5S29.5 47.5 32 42.5 35.5 42 39.5 45.5", 3.9)]),
    "notes": Glass([block(16, 4, 42, 44, 9)],
                   ("M15 16H37A9 9 0 0 1 46 25V45L31.5 60H15A9 9 0 0 1 6 51V25A9 9 0 0 1 15 16Z", (6, 16, 46, 60)),
                   [("M16 28.5H36M16 38.5H28", 4.2)],
                   corner="M46 45H37A5.5 5.5 0 0 0 31.5 50.5V60Z"),
    "planner": Glass([block(38, 5, 22, 50, 8), (box(13, 5, 22, 26, 8), (13, 5, 40, 40))], block(4, 17, 44, 42, 10),
                     [("M15 28.5V47.5M26 28.5V36.5M37 28.5V42", 5.4)]),
    "diagram": Glass([(DIAMOND, (28, 6, 54, 42))], block(4, 19, 41, 40, 10.5),
                     [("M17.5 38V42A4 4 0 0 0 21.5 46H27", 3.2)],
                     [box(12, 27, 11, 11, 3.5), disc(32, 46, 5.8)]),
    "meet": Glass([block(21, 5, 39, 33, 12)], (BUBBLE, (4, 19, 52, 58)),
                  fills=[box(14, 28, 17.5, 14, 4.2), LENS]),
    "sites": Glass([ball(41, 23.5, 19.5)], block(4, 18, 46, 41, 10),
                   [("M32 38H42M32 48.5H38", 4)],
                   [disc(13, 27, 2.3), disc(20.3, 27, 2.3), box(11, 35.5, 14, 15.5, 4)]),
    "drive": Glass([(CLOUD, (20, 4, 58, 38))], (FOLDER, (4, 23, 53, 59)),
                   [("M28.5 51V40M22.8 44.5 28.5 38.8 34.2 44.5", 4)]),
    "forms": Glass([block(20, 4, 37, 46, 9)], block(6, 17, 42, 42, 10),
                   [("M14.5 30.5 18.5 34.5 25.5 26.5M32.5 30.5H39.5M32.5 46.5H39.5", 4), (disc(19.5, 46.5, 4.3), 3.6)]),
    "archive": Glass([block(12, 5, 28, 36, 7), (box(28, 9, 26, 34, 7), (22, 5, 54, 43))],
                     ("M12 22H52A8 8 0 0 1 60 30V49A10 10 0 0 1 50 59H14A10 10 0 0 1 4 49V30A8 8 0 0 1 12 22Z", (4, 22, 60, 59)),
                     [("M25 38.5H39", 5)]),
    "tasks": Glass([ball(40, 24, 20)], block(4, 17, 42, 42, 12),
                   [("M14.5 39 22 46.5 35.5 31", 5.2)]),
    "bookings": Glass([block(14, 5, 46, 42, 10)], block(4, 16, 45, 43, 10.5),
                      [("M14 27H39", 4.2)],
                      [disc(15, 38, 2.9), disc(26.5, 38, 2.9), disc(15, 48.5, 2.9), disc(26.5, 48.5, 2.9), box(33.5, 33.5, 9, 9, 3)]),
    "admin": Glass([(SHIELD, (20, 4, 58, 50))], block(4, 20, 44, 39, 10.5),
                   [("M12.5 33H39.5M12.5 46.5H39.5", 3.6)],
                   [disc(32, 33, 5.2), disc(20.5, 46.5, 5.2)]),
}

# The same for 16 to 26 px. Edges and lines lie on multiples of 4, the pixels
# of a 16 px icon.
SMALL = {
    "mail": Glass([block(16, 8, 44, 32, 7)], block(4, 20, 48, 36, 7),
                  [("M11.5 28.5 26 40Q28 41.5 30 40L44.5 28.5", 5)]),
    "text": Glass([block(20, 4, 36, 44, 7)], block(8, 16, 36, 44, 7),
                  [("M18 26H34M18 38H34M18 50H26", 4)]),
    "sheets": Glass([block(20, 4, 40, 40, 7)], block(4, 20, 40, 40, 7),
                    grid=[("M4 34H44M4 46H44M18 34V60M30 34V60", 4)]),
    "slides": Glass([ball(42, 22, 18)], block(4, 20, 48, 36, 7),
                    fills=[box(12, 40, 8, 8, 1.5), box(24, 28, 8, 20, 1.5), box(36, 36, 8, 12, 1.5)]),
    "pdf": Glass([block(20, 4, 36, 48, 7)], block(4, 24, 44, 36, 7),
                 [("M13 48C18 34 23 34 23.5 42.5S29 49 31.5 44 35 43 39 47", 5)]),
    "notes": Glass([block(20, 4, 40, 44, 7)],
                   ("M11 16H41A7 7 0 0 1 48 23V44L32 60H11A7 7 0 0 1 4 53V23A7 7 0 0 1 11 16Z", (4, 16, 48, 60)),
                   [("M14 30H38M14 42H26", 4)],
                   corner="M48 44H38A6 6 0 0 0 32 50V60Z"),
    "planner": Glass([block(40, 4, 20, 52, 7), (box(12, 4, 24, 24, 7), (12, 4, 40, 40))], block(4, 16, 40, 44, 7),
                     fills=[box(8, 24, 8, 28, 1.5), box(20, 24, 8, 12, 1.5), box(32, 24, 8, 20, 1.5)]),
    "diagram": Glass([(DIAMOND, (28, 6, 54, 42))], block(4, 20, 40, 40, 7),
                     [("M18 38V46A4 4 0 0 0 22 50H30", 4)],
                     [box(12, 28, 12, 12, 2.5), disc(34, 50, 6)]),
    "meet": Glass([block(20, 4, 40, 36, 10)],
                  ("M14 16H42A10 10 0 0 1 52 26V38A10 10 0 0 1 42 48H28L18.5 56.8C17.5 57.7 16 57 16 55.6V48H14"
                   "A10 10 0 0 1 4 38V26A10 10 0 0 1 14 16Z", (4, 16, 52, 58)),
                  fills=[box(12, 24, 20, 16, 3), "M34.5 32 42.4 25.6A1 1 0 0 1 44 26.4V37.6A1 1 0 0 1 42.4 38.4Z"]),
    "sites": Glass([ball(42, 22, 18)], block(4, 20, 44, 40, 7),
                   [("M14 30H38M34 42H38M34 50H38", 4)],
                   [box(12, 40, 12, 12, 2)]),
    "drive": Glass([(CLOUD, (20, 4, 58, 38))],
                   ("M4 31A7 7 0 0 1 11 24H19C21 24 22.6 24.6 24 26 25.4 27.4 27 28 29 28H41A7 7 0 0 1 48 35V53"
                    "A7 7 0 0 1 41 60H11A7 7 0 0 1 4 53Z", (4, 24, 48, 60)),
                   [("M26 52V41M18 46 26 38 34 46", 4.6)]),
    "forms": Glass([block(20, 4, 40, 44, 7)], block(4, 16, 44, 44, 7),
                   [("M11.5 29.5 16.5 34.5 24.5 25.5", 4.6), ("M34 30H38M34 50H38", 4)],
                   [disc(18, 50, 5)]),
    "archive": Glass([block(12, 4, 28, 36, 6), (box(28, 8, 24, 32, 6), (22, 4, 52, 40))],
                     ("M11 24H53A7 7 0 0 1 60 31V50A10 10 0 0 1 50 60H14A10 10 0 0 1 4 50V31A7 7 0 0 1 11 24Z", (4, 24, 60, 60)),
                     [("M26 42H38", 4.6)]),
    "tasks": Glass([ball(41, 23, 19)], block(4, 16, 44, 44, 9),
                   [("M14 39 22 47 37.5 30", 6)]),
    "bookings": Glass([block(16, 4, 44, 44, 7)], block(4, 16, 40, 44, 7),
                      [("M14 26H34", 4)],
                      [box(x, y, 8, 8, 1.5) for x, y in ((8, 36), (20, 36), (32, 36), (8, 48), (20, 48))]),
    "admin": Glass([(SHIELD, (20, 4, 58, 50))], block(4, 20, 44, 40, 7),
                   [("M14 34H38M14 46H38", 4)],
                   [disc(32, 34, 5.5), disc(20, 46, 5.5)]),
}

# The water line in the Ondura logo.
WAVE = "M2 33.5C9.5 26 18.5 25.3 30 31.2S51 38.7 62 30.5"

# The word "Ondura" beside the logo: outlines of Figtree SemiBold (SIL OFL 1.1).
INK = "#10162e"
WORD = (
    "M91.74 51.13Q86.26 51.13 82.03 48.69Q77.8 46.25 75.4 41.93Q73 37.61 73 32.03Q73 26.39 75.39 22.08Q77.77 17.77 81.96 15.33"
    "Q86.14 12.89 91.61 12.89Q97.08 12.89 101.28 15.35Q105.48 17.8 107.85 22.11Q110.22 26.42 110.22 32.02Q110.22 37.61 107.86 41.93"
    "Q105.5 46.25 101.34 48.69Q97.18 51.13 91.74 51.13ZM91.74 45.52Q95.34 45.52 98.1 43.79Q100.85 42.06 102.42 39.02"
    "Q103.98 35.97 103.98 32.02Q103.98 28.07 102.39 25.02Q100.79 21.97 98.02 20.24Q95.25 18.5 91.61 18.5Q88.02 18.5 85.22 20.23"
    "Q82.43 21.97 80.84 25.01Q79.25 28.06 79.25 32.02Q79.25 35.98 80.85 39.02Q82.45 42.06 85.27 43.79Q88.1 45.52 91.74 45.52Z"
    "M114.54 50.5V24.07H120.09L120.34 27.81Q121.64 25.69 123.67 24.56Q125.7 23.44 128.34 23.44Q131.47 23.44 133.72 24.7"
    "Q135.97 25.97 137.19 28.64Q138.4 31.31 138.37 35.59V50.5H132.47V36.97Q132.47 33.81 131.73 32.09Q131 30.38 129.7 29.68"
    "Q128.41 28.99 126.71 28.97Q123.71 28.92 122.07 30.93Q120.44 32.95 120.44 36.71V50.5ZM153.77 51.13Q150.16 51.13 147.48 49.42"
    "Q144.79 47.71 143.31 44.57Q141.82 41.44 141.82 37.29Q141.82 33.08 143.31 29.97Q144.79 26.86 147.48 25.15"
    "Q150.16 23.44 153.77 23.44Q156.48 23.44 158.62 24.63Q160.75 25.82 162.09 27.97V13.5H167.99V50.5H162.39L162.18 46.49"
    "Q160.84 48.68 158.68 49.91Q156.53 51.13 153.77 51.13ZM155.22 45.73Q157.19 45.73 158.71 44.71Q160.23 43.68 161.13 41.85"
    "Q162.02 40.01 162.09 37.68V36.92Q162.02 34.56 161.13 32.74Q160.23 30.91 158.7 29.89Q157.16 28.86 155.17 28.86"
    "Q153.05 28.86 151.4 29.93Q149.76 31 148.83 32.91Q147.9 34.81 147.9 37.29Q147.9 39.76 148.85 41.66Q149.81 43.57 151.46 44.65"
    "Q153.11 45.73 155.22 45.73ZM182.93 51.13Q179.83 51.13 177.58 49.87Q175.33 48.6 174.12 45.92Q172.91 43.23 172.91 38.98V24.07"
    "H178.81V37.6Q178.81 40.74 179.54 42.47Q180.28 44.19 181.59 44.89Q182.89 45.58 184.56 45.61Q187.56 45.63 189.2 43.62"
    "Q190.84 41.6 190.84 37.86V24.07H196.74V50.5H191.19L190.94 46.76Q189.64 48.85 187.61 49.99Q185.58 51.13 182.93 51.13ZM202.23 50.5"
    "V24.07H208.13V28.86Q209.73 26.37 212.25 25.17Q214.78 23.97 217.48 23.97V29.62Q215.09 29.62 212.95 30.28"
    "Q210.81 30.94 209.47 32.43Q208.13 33.92 208.13 36.36V50.5ZM228.85 51.13Q224.12 51.13 221.5 49.01Q218.89 46.89 218.89 43.05"
    "Q218.89 38.91 221.65 36.76Q224.42 34.61 229.41 34.61H236.1Q235.78 31.67 234.45 30.14Q233.12 28.62 230.55 28.62"
    "Q228.66 28.62 227.22 29.42Q225.78 30.22 224.8 31.88L219.59 30.01Q220.44 28.26 221.86 26.76Q223.28 25.26 225.42 24.35"
    "Q227.56 23.44 230.55 23.44Q234.43 23.44 237 24.94Q239.57 26.44 240.83 29.24Q242.09 32.04 242.05 35.99L241.94 50.5H236.46"
    "L236.3 47.25Q235.24 49.13 233.36 50.13Q231.49 51.13 228.85 51.13ZM229.62 46.14Q231.55 46.14 233.05 45.28"
    "Q234.55 44.42 235.39 42.94Q236.23 41.47 236.23 39.64V39.15H231.28Q227.74 39.15 226.32 40.13Q224.9 41.12 224.9 42.9"
    "Q224.9 44.42 226.14 45.28Q227.39 46.14 229.62 46.14Z"
)

# ---------------------------------------------------------------- drawing

ROUND = 'fill="none" stroke-linecap="round" stroke-linejoin="round"'
WHOLE = 'maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"'


class Drawing:
    """The gradients and clips of one file."""

    def __init__(self):
        self.defs = []

    def add(self, tag, attributes, inner):
        name = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"[len(self.defs)]
        self.defs.append(f'<{tag} id="{name}"{attributes}>{inner}</{tag}>')
        return f"url(#{name})"

    def gradient(self, area, *stops):
        """Stops are (offset, colour) or (offset, colour, opacity)."""
        x0, y0, x1, y1 = map(num, area)
        inner = "".join(f'<stop offset="{num(s[0])}" stop-color="{s[1]}"' + (f' stop-opacity="{num(s[2])}"' if len(s) > 2 else "") + "/>" for s in stops)
        return self.add("linearGradient", f' gradientUnits="userSpaceOnUse" x1="{x0}" y1="{y0}" x2="{x1}" y2="{y1}"', inner)

    def clip(self, path):
        return self.add("clipPath", "", f'<path d="{path}"/>')

    def blur(self, amount):
        return self.add("filter", ' filterUnits="userSpaceOnUse" x="-16" y="-16" width="96" height="96" color-interpolation-filters="sRGB"',
                        f'<feGaussianBlur stdDeviation="{num(amount)}"/>')

    def file(self, body):
        return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs>{"".join(self.defs)}</defs>{body}</svg>\n'


def glass(d, app, g, dark, small):
    """An app's logo as SVG elements."""
    top, middle, bottom = (1.5, 2.3, 3.1) if small else (1, 1.9, 2.9)
    solid = "".join(f'<path d="{path}" fill="{d.gradient(area, (0, tone(app, top)), (.5, tone(app, middle)), (1, tone(app, bottom)))}"/>'
                    for path, area in g.behind)
    pane, area = g.pane
    if small:  # deeper, so that thin white lines stand out
        base = d.gradient(area, (0, tone(app, 1)), (1, tone(app, 1.6)))
        veil = d.gradient(area, (0, WHITE, .14), (.6, WHITE, 0))
    elif dark:
        base = d.gradient(area, (0, tone(app, 2.6, .8)), (1, tone(app, 3.3, .7)))
        veil = d.gradient(area, (0, WHITE, .34), (1, WHITE, .08))
        rim = d.gradient(area, (0, WHITE, .85), (.45, WHITE, .25), (1, WHITE, .5))
    else:
        base = d.gradient(area, (0, tone(app, .75, .9)), (1, tone(app, 1.4)))
        veil = d.gradient(area, (0, WHITE, .34), (.6, WHITE, .06), (1, WHITE, .02))
        rim = d.gradient(area, (0, WHITE, .95), (.45, WHITE, .4), (1, WHITE, .75))
    out = [solid, f'<g clip-path="{d.clip(pane)}"><path d="M0 0H64V64H0z" fill="{base}"/><g filter="{d.blur(3.6)}" opacity="{.35 if small else .92}">{solid}</g>'
                  f'<path d="{pane}" fill="{veil}"/></g>']
    if not small:
        out.append(f'<path d="{pane}" fill="none" stroke="{rim}" stroke-width="1.2"/>')
    if g.corner:
        out.append(f'<path d="{g.corner}" fill="{d.gradient((31, 45, 44, 58), (0, WHITE, .95), (1, WHITE, .6))}"/>')
    if g.grid:
        out.append("".join(f'<path d="{path}" stroke="#fff" stroke-width="{num(w)}"/>' for path, w in g.grid))
    if g.fills:
        out.append(f'<path d="{"".join(g.fills)}" fill="#fff"/>')
    out += [f'<path d="{path}" {ROUND} stroke="#fff" stroke-width="{num(w)}"/>' for path, w in g.lines]
    return "".join(out)


def ondura(d, dark, small):
    """The Ondura logo as SVG elements: a ring, its lower half under water."""
    outer, inner = (28, 12) if small else (26, 11.4)
    vivid = d.gradient((14, 6, 50, 58), (0, tone("ondura", 1)), (.5, tone("ondura", 2)), (1, tone("ondura", 3)))
    ring = f'<circle cx="32" cy="32" r="{num((outer + inner) / 2)}" fill="none" stroke="{vivid}" stroke-width="{num(outer - inner)}"/>'
    if dark:
        base, veil, edge, line = tone("ondura", 2.1), (.4, .2, .1), (.95, .5, .7), 1.7
    else:
        base, veil, edge, line = tone("ondura", .6), (.4, .16, .04), (.55, .3, .45), 1.5
    across = lambda area, a, b, c: d.gradient(area, (0, WHITE, a), (.5, WHITE, b), (1, WHITE, c))
    crest = across((6, 22, 48, 58), .95, .5, .7)
    return (f'{ring}<g clip-path="{d.clip(disc(32, 32, outer))}"><g clip-path="{d.clip(WAVE + "V66H2Z")}">'
            f'<path d="M0 0H64V64H0z" fill="{base}"/><g filter="{d.blur(3.4)}" opacity=".92">{ring}</g>'
            f'<path d="M0 0H64V64H0z" fill="{across((8, 24, 50, 58), *veil)}"/>'
            + ("" if small else f'<circle cx="32" cy="32" r="{outer}" fill="none" stroke="{across((6, 22, 48, 58), *edge)}" stroke-width="{line}"/>')
            + f'</g><path d="{WAVE}" fill="none" stroke="{crest}" stroke-width="{2.4 if small else 1.3}"/></g>')


def logo(name, dark=False):
    """The logo of an app, or of Ondura itself, as a file with both drawings."""
    d = Drawing()

    def draw(is_small):
        if name == "ondura":
            return ondura(d, dark, is_small)
        return glass(d, name, (SMALL if is_small else LOGOS)[name], dark, is_small)

    return d.file('<style>@media(max-width:26px){.l{display:none}.s{display:inline}}</style>'
                  f'<g class="l">{draw(False)}</g><g class="s" display="none">{draw(True)}</g>')


def mono(color):
    """The Ondura logo in one colour, as SVG elements."""
    return (f'<mask id="m" {WHOLE}><path d="M0 0H64V64H0z" fill="#fff"/><path d="{WAVE}V66H2Z" stroke="#000" stroke-width="3"/></mask>'
            f'<clipPath id="w"><path d="{WAVE}V66H2Z"/></clipPath>'
            f'<circle cx="32" cy="32" r="18.7" fill="none" stroke="{color}" stroke-width="14.6" mask="url(#m)"/>'
            f'<circle cx="32" cy="32" r="26" fill="{color}" clip-path="url(#w)"/>')


def wordmark(dark=False, color=None):
    """The Ondura logo with the name beside it; `color`: all in that colour."""
    d = Drawing()
    mark = mono(color) if color else ondura(d, dark, False)
    svg = d.file(f'{mark}<path d="{WORD}" fill="{color or (WHITE if dark else INK)}"/>')
    return svg.replace('viewBox="0 0 64 64"', 'viewBox="0 0 246 64"').replace("<defs></defs>", "")


def flat():
    """The Ondura logo on a white square, only with what SVG Tiny PS allows
    (BIMI: no clips, masks or filters)."""
    # Where the wave cuts the disc (radius 26), as points of its two curves.
    first = [(2, 33.5), (9.5, 26), (18.5, 25.3), (30, 31.2)]
    second = [(30, 31.2), (41.5, 37.1), (51, 38.7), (62, 30.5)]

    def split(p, t):
        rows = [p]
        while len(rows[-1]) > 1:
            rows.append([(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) for a, b in zip(rows[-1], rows[-1][1:])])
        return [r[0] for r in rows], [r[-1] for r in reversed(rows)]

    def cut(p, inside_first):
        low, high = 0, 1
        for _ in range(40):
            t = (low + high) / 2
            x, y = split(p, t)[0][-1]
            inside = math.hypot(x - 32, y - 32) < 26
            low, high = (t, high) if inside == inside_first else (low, t)
        return split(p, low)

    left, right = cut(first, False)[1], cut(second, True)[0]
    at = lambda *points: " ".join(f"{num(x)} {num(y)}" for x, y in points)
    wave = f"M{at(left[0])}C{at(*left[1:])}C{at(*right[1:])}"
    d = Drawing()
    vivid = d.gradient((14, 6, 50, 58), (0, tone("ondura", 1)), (.5, tone("ondura", 2)), (1, tone("ondura", 3)))
    light = tone("ondura", .6)
    glow = d.add("radialGradient", ' gradientUnits="userSpaceOnUse" cx="32" cy="32" r="22"',
                 f'<stop offset="0" stop-color="{light}"/><stop offset=".4" stop-color="{light}" stop-opacity=".85"/><stop offset="1" stop-color="{light}" stop-opacity="0"/>')
    veil = d.gradient((8, 24, 50, 58), (0, WHITE, .4), (.5, WHITE, .16), (1, WHITE, .04))
    water = f"{wave}A26 26 0 0 1 {at(left[0])}Z"
    body = (f'<path d="M0 0H64V64H0z" fill="#fff"/><g transform="translate(6.4 6.4) scale(.8)">'
            f'<circle cx="32" cy="32" r="18.7" fill="none" stroke="{vivid}" stroke-width="14.6"/>'
            + "".join(f'<path d="{water}" fill="{fill}"/>' for fill in (vivid, glow, veil))
            + f'<path d="{wave}" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width="1.3"/></g>')
    return ('<?xml version="1.0" encoding="UTF-8"?>\n' + d.file(body)
            .replace('viewBox=', 'xmlns:xlink="http://www.w3.org/1999/xlink" version="1.2" baseProfile="tiny-ps" viewBox=').replace("<defs>", "<title>Ondura</title><defs>"))


# ---------------------------------------------------------------- tray icons

# The small drawing without margins, so that it reads at 16 px next to the
# other icons of the notification area. Badges tell the state, cut free from
# the logo with a gap.
STATE = 'stroke="#fff" stroke-width="{}" stroke-linecap="round" stroke-linejoin="round" fill="none"'
CLOCK = f'<path d="M50 44.5V50l3.5 2.5" {STATE.format(3)}/>'
BADGES = {
    # Drive
    "sync": (49, 49, 13, "#0f6cbd", f'<path d="M43.2 48a6 6 0 0 1 10.3-3.6M54.2 41.4v3.8h-3.8M54.8 50a6 6 0 0 1-10.3 3.6M43.8 56.6v-3.8h3.8" {STATE.format(2.8)}/>'),
    "paused": (49, 49, 13, "#4b5563", f'<path d="M45.5 44.5v9M52.5 44.5v9" {STATE.format(3.4)}/>'),
    "error": (49, 49, 13, "#d13438", f'<path d="M49 42.5v7.5M49 55.6v0" {STATE.format(3.8)}/>'),
    # Mail
    "unread": (51, 13, 10.5, "#d13438", ""),
    # Meet: the presence
    "online": (50, 50, 11.5, "#13a10e", ""),
    "busy": (50, 50, 11.5, "#d13438", ""),
    "dnd": (50, 50, 11.5, "#d13438", f'<path d="M44.5 50h11" {STATE.format(3.6)}/>'),
    "brb": (50, 50, 11.5, "#eaa300", CLOCK),
    "away": (50, 50, 11.5, "#eaa300", CLOCK),
    "offline": (50, 50, 11.5, "#8a8886", '<circle cx="50" cy="50" r="6.5" fill="#fff"/>'),
}
TRAY = {
    "mail": ("mail", None), "mail-unread": ("mail", "unread"),
    "drive": ("drive", None), "drive-sync": ("drive", "sync"), "drive-paused": ("drive", "paused"), "drive-error": ("drive", "error"),
    "meet": ("meet", None), **{f"meet-{state}": ("meet", state) for state in ("online", "busy", "dnd", "brb", "away", "offline")},
}


def tray(app, badge):
    d = Drawing()
    body = f'<g transform="translate(-2.3 -2.3) scale(1.07)">{glass(d, app, SMALL[app], False, True)}</g>'
    if badge == "paused":
        grey = d.add("filter", "", '<feColorMatrix type="saturate" values="0"/>')
        body = f'<g filter="{grey}">{body}</g>'
    if badge:
        x, y, r, color, sign = BADGES[badge]
        gap = d.add("mask", " " + WHOLE, f'<path d="M0 0H64V64H0z" fill="#fff"/><circle cx="{x}" cy="{y}" r="{r + 3.5}"/>')
        body = f'<g mask="{gap}">{body}</g><circle cx="{x}" cy="{y}" r="{r}" fill="{color}"/>{sign}'
    return d.file(body)


# ---------------------------------------------------------------- files

def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def core():
    app = os.path.join(ROOT, "apps", "ondura")
    for name in ["ondura", *(a for a in LOGOS if a not in ("tasks", "bookings", "admin"))]:
        write(f"{app}/public/{name}.svg", logo(name))
        write(f"{app}/public/dark/{name}.svg", logo(name, dark=True))
        write(f"{ROOT}/apps/setup/ui/{name}.svg", logo(name))
    write(f"{app}/branding/ondura.svg", logo("ondura"))
    write(f"{app}/branding/wordmark.svg", wordmark())
    write(f"{app}/branding/wordmark-dark.svg", wordmark(dark=True))
    write(f"{app}/branding/wordmark-white.svg", wordmark(color=WHITE))
    for file, (name, badge) in TRAY.items():
        write(f"{app}/src-tauri/icons/tray/{file}.svg", tray(name, badge))


def server(checkout):
    """APP_LOGO and APP_LOGO_DARK of the web app (keyed by its app ids), the
    Ondura logo of its pages and the default BIMI logo."""
    from urllib.parse import quote
    src = os.path.join(checkout, "crates", "server", "src")
    keys = {"mail": "mail", "files": "drive", "sharepoint": "sites", "tasks": "tasks", "notes": "notes", "chat": "meet", "forms": "forms",
            "bookings": "bookings", "dms": "archive", "admin": "admin", "text": "text", "sheets": "sheets", "slides": "slides"}
    page = os.path.join(src, "webmail", "index.html")
    with open(page, encoding="utf-8", newline="") as f:
        html = f.read()
    for table, dark in (("APP_LOGO", False), ("APP_LOGO_DARK", True)):
        rows = "".join('  %s: "data:image/svg+xml,%s",\n' % (key, quote(logo(name, dark).strip().replace('"', "'"), safe=" =:/;,()'.-"))
                       for key, name in keys.items())
        html, found = re.subn(r"const %s = \{\n.*?\n\};" % table, lambda _: "const %s = {\n%s};" % (table, rows), html, flags=re.S)
        if found != 1:
            sys.exit(f"{page}: {table} not found")
    write(page, html)
    write(f"{src}/admin/logo.svg", logo("ondura"))
    write(f"{src}/admin/logo-dark.svg", logo("ondura", dark=True))
    write(f"{src}/bimi-default.svg", flat())


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--server":
        server(sys.argv[2])
    elif len(sys.argv) == 1:
        core()
    else:
        sys.exit(__doc__)
