#!/usr/bin/env python3
# Generates the Ondura app logos (apps/ondura/public/*.svg). One shared
# recipe: a pale tile in the app colour carrying the app's symbol, filled
# with a soft top-to-bottom gradient of the app colour, details cut out in
# white. Symbols are drawn on a 64 px grid with one stroke width.
#
#   python3 scripts/logos.py
#
# The desktop icons are rendered from these SVGs afterwards: the suite icon
# with `npx tauri icon <1024px ondura.png>`, the per-app icons
# (src-tauri/icons/apps/*.png|ico) at 256 px. The web app of Ondura Server
# carries the same set.
#
# Each logo also exists for the dark theme (public/dark/*.svg): a dark tile
# tinted with the app colour, a brighter symbol and cut-outs in the tile
# colour. The app swaps them in with CSS (html.dark, see styles.css).
import colorsys, os, sys
OUT = os.path.join(os.path.dirname(__file__), "..", "apps", "ondura", "public")

def hx(c): return tuple(int(c[i:i+2], 16) / 255 for i in (1, 3, 5))
def tohex(r): return '#%02x%02x%02x' % tuple(max(0, min(255, round(v * 255))) for v in r)
def mix(a, b, t): A, B = hx(a), hx(b); return tohex([x + (y - x) * t for x, y in zip(A, B)])
def lighten(c, d):
    h, l, s = colorsys.rgb_to_hls(*hx(c)); return tohex(colorsys.hls_to_rgb(h, max(0, min(1, l + d)), s))

PAGE = "M21 12h15l10 10v27a3 3 0 0 1-3 3H21a3 3 0 0 1-3-3V15a3 3 0 0 1 3-3z"
FOLD = '<path d="M36 12v7a3 3 0 0 0 3 3h7z"/>'
# Each symbol is a list of (role, shapes):
#   base  the silhouette, filled with the gradient
#   cut   details on top of it, stroked in white
#   out   strokes outside the silhouette, in the app colour
#   soft  a lighter part of the silhouette (folded corner)
#   dot   round dots, stroked in white
#   clip  a part laid over the silhouette with a white gap (clipboard clip)
SYMBOLS = {
    # The envelope's edges land on a 4 px grid of the tile (12..52 x 20..44
    # after the symbol is scaled into it), so they stay sharp at 16, 32, 48
    # and 64 px. The flap runs into the corners and is clipped to the
    # envelope: no thin slivers are left beside it.
    "mail": [("base", '<rect x="9.106" y="18.264" width="45.788" height="27.472" rx="5"/>'),
             ("cutclip", '<path d="M7.106 17.764l24.894 15.659 24.894 -15.659"/>')],
    "text": [("base", f'<path d="{PAGE}"/>'), ("soft", FOLD),
             ("cut", '<path d="M24 30h16M24 36h16M24 42h10"/>')],
    "sheets": [("base", '<rect x="13" y="15" width="38" height="34" rx="5"/>'),
               ("cut", '<path d="M13 26h38M13 37.5h38M26 26v23M38.5 26v23"/>')],
    "slides": [("base", '<rect x="11" y="14" width="42" height="28" rx="4"/>'),
               ("out", '<path d="M32 43v6M25 50h14"/>'),
               ("cut", '<path d="M23 35v-5M32 35v-12M41 35v-8"/>')],
    "pdf": [("base", f'<path d="{PAGE}"/>'), ("soft", FOLD),
            ("cut", '<path d="M24 29h11M23.5 42c2.5-7 5-7.5 6.5-2s3.5 4.5 5.5-.5 3 0 5 1.5"/>')],
    "notes": [("base", '<rect x="19" y="12" width="29" height="40" rx="4"/>'),
              ("out", '<path d="M14.5 20h7M14.5 28h7M14.5 36h7M14.5 44h7"/>'),
              ("cut", '<path d="M28 23h12M28 30h12M28 37h8"/>')],
    "planner": [("base", '<rect x="12.5" y="14" width="11" height="17" rx="3"/><rect x="12.5" y="35" width="11" height="12" rx="3"/>'
                         '<rect x="26.5" y="14" width="11" height="25" rx="3"/><rect x="40.5" y="14" width="11" height="11" rx="3"/>'
                         '<rect x="40.5" y="29" width="11" height="21" rx="3"/>')],
    "diagram": [("base", '<rect x="12" y="13" width="16" height="12" rx="3"/><rect x="36" y="13" width="16" height="12" rx="3"/>'
                         '<rect x="24" y="39" width="16" height="12" rx="3"/>'),
                ("out", '<path d="M20 25v7h24v-7M32 32v7"/>')],
    "meet": [("base", '<path d="M19 13h26a6 6 0 0 1 6 6v16a6 6 0 0 1-6 6H31l-9 8v-8h-3a6 6 0 0 1-6-6V19a6 6 0 0 1 6-6z"/>'),
             ("cut", '<rect x="22" y="22" width="13" height="10" rx="2.5"/><path d="M35 27l6-4v8z"/>')],
    "sites": [("base", '<rect x="11" y="14" width="42" height="36" rx="5"/>'),
              ("cut", '<path d="M11 23h42M18 31h13M18 37h13M18 43h8"/><rect x="36" y="31" width="10" height="12" rx="2"/>'),
              ("dot", '<path d="M17 18.5h0M22 18.5h0"/>')],
    "drive": [("base", '<path d="M20 46a9 9 0 0 1-1.5-17.9A13 13 0 0 1 43.6 25.4 10.3 10.3 0 0 1 44.5 46z"/>'),
              ("cut", '<path d="M32 41V30M26.5 35l5.5-5.5 5.5 5.5"/>')],
    # only in the web app of Ondura Server (Tasks, Bookings, Admin Center)
    "tasks": [("base", '<circle cx="32" cy="32" r="20"/>'), ("cut", '<path d="M22.5 32.5l6.5 6.5 12.5-13"/>')],
    "calendar": [("base", '<rect x="12" y="16" width="40" height="35" rx="5"/>'), ("out", '<path d="M22 12v7M42 12v7"/>'),
                 ("cut", '<path d="M12 26h40"/>'), ("dot", '<path d="M22 34h0M32 34h0M42 34h0M22 42.5h0M32 42.5h0"/>')],
    "shield": [("base", '<path d="M32 11l18 6.5V30c0 11.5-7.5 19.5-18 23.5C21.5 49.5 14 41.5 14 30V17.5z"/>'),
               ("cut", '<path d="M24 32l5.5 5.5L40.5 26"/>')],
    # the document archive: a filing box with its lid
    "archive": [("base", '<rect x="10" y="13" width="44" height="11" rx="3"/><path d="M13 27h38v19a5 5 0 0 1-5 5H18a5 5 0 0 1-5-5z"/>'),
                ("cut", '<path d="M27 35.5h10"/>')],
    "forms": [("base", '<rect x="16" y="15" width="32" height="37" rx="5"/>'),
              ("clip", '<rect x="25" y="11" width="14" height="8" rx="3"/>'),
              ("cut", '<path d="M22.5 30l3 3 5-5.5M22.5 41.5l3 3 5-5.5M35 30.5h7M35 42h7"/>')],
}
SW = 3.4  # stroke width on the 64 px grid
ROUND = 'stroke-linecap="round" stroke-linejoin="round"'

DARK_BASE = '#1f2128'

def symbol(name, color, dark=False, place='translate(32 32) scale(0.8736) translate(-32 -32)', cut=0.85):
    soft = mix(color, DARK_BASE, 0.35) if dark else mix(color, '#ffffff', 0.5)
    cutc = mix(color, DARK_BASE, 0.8) if dark else '#fff'
    line = lighten(color, 0.12) if dark else color
    out = []
    for role, el in SYMBOLS[name]:
        if role == "base": out.append(f'<g fill="url(#f)">{el}</g>')
        elif role == "soft": out.append(f'<g fill="{soft}">{el}</g>')
        elif role == "cut": out.append(f'<g fill="none" stroke="{cutc}" stroke-width="{SW * cut:g}" {ROUND}>{el}</g>')
        elif role == "cutclip":
            shape = "".join(e for r, e in SYMBOLS[name] if r == "base")
            out.append(f'<clipPath id="k">{shape}</clipPath><g clip-path="url(#k)" fill="none" stroke="{cutc}" stroke-width="{SW * cut:g}" {ROUND}>{el}</g>')
        elif role == "out": out.append(f'<g fill="none" stroke="{line}" stroke-width="{SW:g}" {ROUND}>{el}</g>')
        elif role == "dot": out.append(f'<g fill="none" stroke="{cutc}" stroke-width="{SW * 1.1:g}" stroke-linecap="round">{el}</g>')
        elif role == "clip": out.append(f'<g fill="{soft}" stroke="{cutc}" stroke-width="2.5">{el}</g>')
    # the symbol is drawn at full size and scaled into the tile
    return f'<g transform="{place}">{"".join(out)}</g>'

def ondura(color, dark=False):
    wave = lighten(color, 0.3) if dark else mix(color, "#ffffff", 0.45)
    return (f'<circle cx="32" cy="32" r="14" fill="none" stroke="url(#f)" stroke-width="6.5"/>'
            f'<path d="M18 33.5c4.7-4.5 9.3-4.5 14 0s9.3 4.5 14 0" fill="none" stroke="{wave}" stroke-width="4" stroke-linecap="round"/>')

def tile(color, name, dark=False, write=True):
    body = ondura(color, dark) if name == "ondura" else symbol(name, color, dark)
    top, bottom = (lighten(color, 0.22), lighten(color, 0.06)) if dark else (lighten(color, 0.10), lighten(color, -0.07))
    ground = mix(color, DARK_BASE, 0.8) if dark else mix(color, '#ffffff', 0.9)
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="f" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="{top}"/>
      <stop offset="1" stop-color="{bottom}"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="56" height="56" rx="15" fill="{ground}"/>
  {body}
</svg>
'''
    if write:
        os.makedirs(os.path.join(OUT, 'dark'), exist_ok=True)
        open(os.path.join(OUT, 'dark' if dark else '', f'{name}.svg'), 'w').write(svg)
    return svg


# Tray icons (src-tauri/icons/tray/*.svg, rendered to 64 px PNGs): the bare
# symbol without a tile, filling the square, so it reads at 16-24 px next to
# the other icons in the notification area. Drive's states add a badge.
TRAY_BOX = {"mail": (9.106, 18.264, 54.894, 45.736), "drive": (11, 15.5, 55, 46), "meet": (13, 13, 51, 49)}
TRAY = os.path.join(os.path.dirname(__file__), "..", "apps", "ondura", "src-tauri", "icons", "tray")
BADGES = {
    "sync": '<circle cx="49" cy="49" r="13.5" fill="#0f6cbd" stroke="#fff" stroke-width="3"/>'
            '<g fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">'
            '<path d="M43.2 48a6 6 0 0 1 10.3-3.6"/><path d="M54.2 41.4v3.8h-3.8"/><path d="M54.8 50a6 6 0 0 1-10.3 3.6"/><path d="M43.8 56.6v-3.8h3.8"/></g>',
    "paused": '<circle cx="49" cy="49" r="13.5" fill="#4b5563" stroke="#fff" stroke-width="3"/>'
              '<path d="M45.5 44v10M52.5 44v10" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/>',
    # new mail: a dot in the corner, cut free from the envelope
    "unread": '<circle cx="51" cy="13" r="10" fill="#d13438"/>',
    "error": '<circle cx="49" cy="49" r="13.5" fill="#d13438" stroke="#fff" stroke-width="3"/>'
             '<path d="M49 42.5v8" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/><circle cx="49" cy="55.6" r="2" fill="#fff"/>',
    # Ondura Meet's presence: a dot in the lower corner, cut free from the bubble
    "online": '<circle cx="51" cy="51" r="11" fill="#13a10e"/>',
    "busy": '<circle cx="51" cy="51" r="11" fill="#d13438"/>',
    "dnd": '<circle cx="51" cy="51" r="11" fill="#d13438"/><path d="M45.5 51h11" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/>',
    "brb": '<circle cx="51" cy="51" r="11" fill="#eaa300"/><path d="M51 45.5V51l3.5 2.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
    "away": '<circle cx="51" cy="51" r="11" fill="#eaa300"/><path d="M51 45.5V51l3.5 2.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
    "offline": '<circle cx="51" cy="51" r="9" fill="#fff" stroke="#8a8886" stroke-width="3.4"/>',
}
PRESENCE = ("online", "busy", "dnd", "brb", "away", "offline")
PRESENCE_MASK = '\n    <mask id="p"><rect width="64" height="64" fill="#fff"/><circle cx="51" cy="51" r="14.5" fill="#000"/></mask>'

def tray_icon(name, color, file, badge=None, grey=False):
    x0, y0, x1, y1 = TRAY_BOX[name]
    k = 60 / max(x1 - x0, y1 - y0)
    place = f"translate(32 32) scale({k:.4f}) translate({-(x0 + x1) / 2:g} {-(y0 + y1) / 2:g})"
    body = symbol(name, color, place=place, cut=1.15)
    if grey: body = f'<g filter="url(#g)">{body}</g>'
    if badge == "unread": body = f'<g mask="url(#m)">{body}</g>'
    if badge in PRESENCE: body = f'<g mask="url(#p)">{body}</g>'
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="f" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="{lighten(color, 0.10)}"/>
      <stop offset="1" stop-color="{lighten(color, -0.07)}"/>
    </linearGradient>
    <filter id="g"><feColorMatrix type="saturate" values="0"/></filter>
    <mask id="m"><rect width="64" height="64" fill="#fff"/><circle cx="51" cy="13" r="14" fill="#000"/></mask>{PRESENCE_MASK if badge in PRESENCE else ""}
  </defs>
  {body}{BADGES.get(badge, "")}
</svg>
'''
    open(os.path.join(TRAY, f"{file}.svg"), "w").write(svg)

if len(sys.argv) > 1 and sys.argv[1] == "--web":
    # The APP_LOGO / APP_LOGO_DARK tables of Ondura Server's web app
    # (crates/server/src/webmail/index.html), keyed by its app ids.
    from urllib.parse import quote
    web = [("mail", "mail", "#3b5bdb"), ("files", "drive", "#0f6cbd"), ("sharepoint", "sites", "#038387"),
           ("tasks", "tasks", "#0e7a8a"), ("notes", "notes", "#7719aa"), ("chat", "meet", "#5b5fc7"),
           ("forms", "forms", "#c27c0e"), ("bookings", "calendar", "#4f52b2"), ("dms", "archive", "#8b5e34"),
           ("admin", "shield", "#566479"),
           ("text", "text", "#2b5bd7"), ("sheets", "sheets", "#107c41"), ("slides", "slides", "#c43e1c")]
    for table, dark in (("APP_LOGO", False), ("APP_LOGO_DARK", True)):
        print(f"const {table} = {{")
        for key, sym, color in web:
            svg = " ".join(tile(color, sym, dark, write=False).split()).replace('"', "'")
            print(f'  {key}: "data:image/svg+xml,{quote(svg, safe=" =:/;,()\'.-")}",')
        print("};")
    sys.exit()

for color, name in [('#2b5bd7', 'text'), ('#107c41', 'sheets'), ('#c43e1c', 'slides'), ('#3b5bdb', 'mail'),
                    ('#c4314b', 'pdf'), ('#3b5bdb', 'ondura'), ('#7719aa', 'notes'), ('#0b7a75', 'planner'),
                    ('#4f52b2', 'diagram'), ('#c27c0e', 'forms'), ('#5b5fc7', 'meet'), ('#0f6cbd', 'drive'),
                    ('#038387', 'sites'), ('#8b5e34', 'archive')]:
    tile(color, name)
    tile(color, name, dark=True)

tray_icon("mail", "#3b5bdb", "mail")
tray_icon("mail", "#3b5bdb", "mail-unread", "unread")
tray_icon("drive", "#0f6cbd", "drive")
tray_icon("drive", "#0f6cbd", "drive-sync", "sync")
tray_icon("drive", "#0f6cbd", "drive-paused", "paused", grey=True)
tray_icon("drive", "#0f6cbd", "drive-error", "error")
tray_icon("meet", "#5b5fc7", "meet")
for state in PRESENCE:
    tray_icon("meet", "#5b5fc7", f"meet-{state}", state)
