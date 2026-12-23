// Store images (Partner Center › Store listings › Store logos / Super hero art)
// for the Store products, drawn from the app logos in apps/ondura/public.
// Writes docs/store/images/<product>/*.png. Needs Playwright (npx playwright)
// and, for the product names, the font of the Ondura wordmark (Figtree).
// Usage: node scripts/store-images.cjs
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUB = path.join(ROOT, 'apps/ondura/public');
const OUT = path.join(ROOT, 'docs/store/images');
const svg = (name) => 'data:image/svg+xml;base64,' + Buffer.from(fs.readFileSync(path.join(PUB, name + '.svg'))).toString('base64');

// Colours as in scripts/logos.py.
const PRODUCTS = {
  ondura: { name: 'Ondura', logo: 'ondura', color: '#3167ed', ring: ['text', 'sheets', 'slides', 'mail', 'pdf', 'notes', 'planner', 'diagram', 'forms', 'meet', 'drive', 'sites', 'archive'] },
  mail: { name: 'Ondura Mail', logo: 'mail', color: '#0379f0', ring: [] },
  pdf: { name: 'Ondura PDF', logo: 'pdf', color: '#e62942', ring: [] },
};

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const mix = (a, b, t) => { const x = hex(a), y = hex(b); return 'rgb(' + x.map((v, i) => Math.round(v * (1 - t) + y[i] * t)).join(',') + ')'; };

const FONT = "Figtree, 'Segoe UI Variable Display', 'Segoe UI', Inter, 'Noto Sans', sans-serif";

/** Pale background in the product colour, with two soft glows. */
function ground(p) {
  return `background:
    radial-gradient(60% 55% at 78% 18%, ${mix(p.color, '#ffffff', 0.72)} 0%, transparent 70%),
    radial-gradient(55% 60% at 12% 92%, ${mix(p.color, '#ffffff', 0.8)} 0%, transparent 70%),
    linear-gradient(160deg, ${mix(p.color, '#ffffff', 0.94)} 0%, ${mix(p.color, '#ffffff', 0.86)} 100%);`;
}

const logo = (name, size, extra = '') => `<img src="${svg(name)}" style="width:${size}px;height:${size}px;filter:drop-shadow(0 ${size * 0.04}px ${size * 0.08}px rgba(20,30,60,.16));${extra}">`;

/** Logo with the product name below (box art, poster art: name in the top two thirds). */
function titled(p, w, h) {
  const s = Math.min(w, h) * 0.38;
  return `<div style="width:${w}px;height:${h}px;${ground(p)};display:flex;flex-direction:column;align-items:center;justify-content:center;gap:${s * 0.22}px;padding-bottom:${h * 0.14}px;box-sizing:border-box">
    ${logo(p.logo, s)}
    <div style="font:600 ${s * 0.3}px/1 ${FONT};color:${mix(p.color, '#10131c', 0.72)};letter-spacing:-0.01em">${p.name}</div>
  </div>`;
}

/** Super hero art: no text. Suite: the app logos around the Ondura logo; single apps: the logo with page shapes. */
function hero(p, w, h) {
  const s = h * 0.34;
  let around = '';
  if (p.ring.length) {
    const n = p.ring.length, rx = w * 0.3, ry = h * 0.36, c = s * 0.5;
    // Even distances along the ellipse, starting at the top.
    const steps = 3600, way = [0];
    for (let k = 1; k <= steps; k++) {
      const t = (k / steps) * Math.PI * 2;
      way.push(way[k - 1] + Math.hypot(rx * Math.cos(t), ry * Math.sin(t)));
    }
    around = p.ring.map((a, i) => {
      const t = (way.findIndex((d) => d >= (i / n) * way[steps]) / steps) * Math.PI * 2;
      const x = w / 2 + rx * Math.sin(t) - c / 2, y = h / 2 - ry * Math.cos(t) - c / 2;
      return `<div style="position:absolute;left:${x}px;top:${y}px">${logo(a, c)}</div>`;
    }).join('');
  } else {
    // Soft, blank document sheets behind the logo.
    const sheet = (x, y, r, o) => `<div style="position:absolute;left:${x}px;top:${y}px;width:${h * 0.42}px;height:${h * 0.56}px;border-radius:${h * 0.02}px;background:#fff;opacity:${o};transform:rotate(${r}deg);box-shadow:0 ${h * 0.01}px ${h * 0.04}px rgba(20,30,60,.08)"></div>`;
    around = sheet(w * 0.56, h * 0.2, 8, 0.75) + sheet(w * 0.22, h * 0.26, -9, 0.6) + sheet(w * 0.66, h * 0.46, -4, 0.5);
  }
  return `<div style="width:${w}px;height:${h}px;${ground(p)};position:relative;overflow:hidden">
    ${around}
    <div style="position:absolute;left:${w / 2 - s / 2}px;top:${h / 2 - s / 2}px">${logo(p.logo, s)}</div>
  </div>`;
}

const IMAGES = [
  // [file, width, height, html]
  ['app-tile-icon-300x300.png', 300, 300, (p) => `<img src="${svg(p.logo)}" style="width:300px;height:300px;display:block">`, true],
  ['box-art-2160x2160.png', 2160, 2160, (p) => titled(p, 2160, 2160)],
  ['poster-art-1440x2160.png', 1440, 2160, (p) => titled(p, 1440, 2160)],
  ['super-hero-art-3840x2160.png', 3840, 2160, (p) => hero(p, 3840, 2160)],
];

(async () => {
  const b = await chromium.launch();
  for (const [id, p] of Object.entries(PRODUCTS)) {
    fs.mkdirSync(path.join(OUT, id), { recursive: true });
    for (const [file, w, h, html, transparent] of IMAGES) {
      const page = await b.newPage({ viewport: { width: w, height: h } });
      await page.setContent(`<!doctype html><body style="margin:0;background:transparent">${html(p)}</body>`);
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(OUT, id, file), omitBackground: !!transparent });
      await page.close();
    }
  }
  await b.close();
})();
