// The icon files of the programs, the tray and the installers, rendered from
// the logos that scripts/logos.py draws. Needs Playwright (npx playwright);
// with Python's oxipng module (pip install pyoxipng) the files get smaller.
// Usage: node scripts/icon-files.cjs
//
// Windows and Linux show the bare logo. macOS puts every icon on a rounded
// tile, so icon.icns brings its own.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'apps/ondura');
const ICONS = path.join(APP, 'src-tauri/icons');
const SETUP = path.join(ROOT, 'apps/setup/src-tauri/icons');
const APPS = ['mail', 'text', 'sheets', 'slides', 'pdf', 'notes', 'planner', 'diagram', 'forms', 'meet', 'drive', 'sites', 'archive'];
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
// Sizes `tauri icon` writes for the suite icon.
const PNG_SIZES = { '32x32': 32, '64x64': 64, '128x128': 128, '128x128@2x': 256, icon: 512, StoreLogo: 50 };
for (const n of [30, 44, 71, 89, 107, 142, 150, 284, 310]) PNG_SIZES[`Square${n}x${n}Logo`] = n;
const ICNS_TYPES = { ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512 };

const read = (file) => fs.readFileSync(file, 'utf8');
const uri = (svg) => 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
const logo = (name) => uri(read(path.join(APP, 'public', name + '.svg')));
const img = (src, size, style = '') => `<img src="${src}" style="display:block;width:${size}px;height:${size}px;${style}">`;

/** The Ondura logo on macOS' icon grid: a tile of 824 in a square of 1024. */
const macTile = (size) => `<div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center">
  <div style="width:80.47%;height:80.47%;border-radius:18.1%;background:linear-gradient(#fff,#eef2fa);box-shadow:0 ${size * 0.01}px ${size * 0.02}px rgba(16,22,46,.24);display:flex;align-items:center;justify-content:center">
    ${img(logo('ondura'), size * 0.64)}</div></div>`;

const white = read(path.join(APP, 'branding/wordmark-white.svg'));
const part = (viewBox) => uri(white.replace(/viewBox="[^"]+"/, `viewBox="${viewBox}"`));
/** Pictures of the NSIS installer: a strip on top of its pages and the side of the first and last one. */
const HEADER = `<div style="width:150px;height:57px;background:#fff;display:flex;align-items:center;justify-content:flex-end;padding-right:8px;box-sizing:border-box">${img(logo('ondura'), 46)}</div>`;
const SIDEBAR = `<div style="width:164px;height:314px;position:relative;background:linear-gradient(155deg,#40b1fe 0%,#3167ed 48%,#212cb6 100%)">
  <svg width="164" height="314" style="position:absolute;left:0;top:0"><path d="M0 206C34 178 62 178 90 194S140 214 164 190V314H0Z" fill="#fff" opacity=".1"/><path d="M0 246C30 226 58 222 86 236S136 254 164 236V314H0Z" fill="#fff" opacity=".1"/></svg>
  <img src="${part('4 4 56 56')}" style="position:absolute;left:46px;top:66px;width:72px;height:72px">
  <img src="${part('73 12 171 40')}" style="position:absolute;left:29px;top:156px;width:106px;height:25px"></div>`;

/** Windows icon file; every size as PNG. */
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(([size, png], i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size % 256, at);
    head.writeUInt8(size % 256, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...pngs.map(([, png]) => png)]);
}

/** Icon file of macOS. */
function icns(pngs) {
  const parts = pngs.map(([type, png]) => {
    const head = Buffer.alloc(8);
    head.write(type, 'latin1');
    head.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([head, png]);
  });
  const head = Buffer.alloc(8);
  head.write('icns', 'latin1');
  head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

/** Bitmap with 24 bits per pixel, as NSIS wants it. */
function bmp(width, height, rgba) {
  const row = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + row * height);
  out.write('BM', 'latin1');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(row * height, 34);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = 4 * (y * width + x), to = 54 + row * (height - 1 - y) + 3 * x;
      out[to] = rgba[from + 2];
      out[to + 1] = rgba[from + 1];
      out[to + 2] = rgba[from];
    }
  }
  return out;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ondura-icons-'));
  const shot = async (html, width, height = width) => {
    await page.setViewportSize({ width, height });
    await page.setContent(`<!doctype html><body style="margin:0;background:transparent">${html}</body>`);
    await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
    return page.screenshot({ omitBackground: true });
  };
  const files = new Map(); // name in the temporary folder -> picture
  const render = async (name, html, size) => {
    const file = path.join(temp, name + '.png');
    fs.writeFileSync(file, await shot(html, size));
    files.set(name, file);
  };

  for (const name of ['ondura', ...APPS]) for (const size of ICO_SIZES) await render(`${name}-${size}`, img(logo(name), size), size);
  for (const size of new Set(Object.values(PNG_SIZES))) if (!files.has(`ondura-${size}`)) await render(`ondura-${size}`, img(logo('ondura'), size), size);
  for (const size of new Set(Object.values(ICNS_TYPES))) await render(`mac-${size}`, macTile(size), size);
  const tray = fs.readdirSync(path.join(ICONS, 'tray')).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4));
  for (const name of tray) await render(`tray-${name}`, img(uri(read(path.join(ICONS, 'tray', name + '.svg'))), 64), 64);
  const pixels = async (html, width, height) => {
    const png = await shot(html, width, height);
    const rgba = await page.evaluate(async (src) => {
      const picture = new Image();
      picture.src = src;
      await picture.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: picture.width, height: picture.height });
      const c = canvas.getContext('2d');
      c.drawImage(picture, 0, 0);
      return [...c.getImageData(0, 0, picture.width, picture.height).data];
    }, 'data:image/png;base64,' + png.toString('base64'));
    return bmp(width, height, rgba);
  };
  fs.writeFileSync(path.join(APP, 'src-tauri/windows/header.bmp'), await pixels(HEADER, 150, 57));
  fs.writeFileSync(path.join(APP, 'src-tauri/windows/sidebar.bmp'), await pixels(SIDEBAR, 164, 314));
  await browser.close();

  try {
    // Always RGBA: Tauri takes nothing else for the window icon.
    const keep = 'bit_depth_reduction=False, color_type_reduction=False, palette_reduction=False, grayscale_reduction=False';
    execFileSync('python3', ['-c', `import oxipng, pathlib, sys\nfor f in pathlib.Path(sys.argv[1]).glob("*.png"): oxipng.optimize(f, level=4, ${keep})`, temp], { stdio: 'pipe' });
  } catch {
    console.warn('PNG files not optimized (needs pip install pyoxipng)');
  }
  const png = (name) => fs.readFileSync(files.get(name));
  const icon = (name) => ico(ICO_SIZES.map((size) => [size, png(`${name}-${size}`)]));
  for (const [file, size] of Object.entries(PNG_SIZES)) fs.writeFileSync(path.join(ICONS, file + '.png'), png(`ondura-${size}`));
  fs.writeFileSync(path.join(ICONS, 'icon.ico'), icon('ondura'));
  fs.writeFileSync(path.join(ICONS, 'icon.icns'), icns(Object.entries(ICNS_TYPES).map(([type, size]) => [type, png(`mac-${size}`)])));
  for (const name of APPS) {
    fs.writeFileSync(path.join(ICONS, 'apps', name + '.png'), png(`${name}-256`));
    fs.writeFileSync(path.join(ICONS, 'apps', name + '.ico'), icon(name));
  }
  for (const name of tray) fs.writeFileSync(path.join(ICONS, 'tray', name + '.png'), png(`tray-${name}`));
  for (const size of [32, 128]) fs.writeFileSync(path.join(SETUP, `${size}x${size}.png`), png(`ondura-${size}`));
  fs.writeFileSync(path.join(SETUP, 'icon.ico'), icon('ondura'));
  fs.rmSync(temp, { recursive: true });
})();
