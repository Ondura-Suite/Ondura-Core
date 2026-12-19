// Screenshots for the Microsoft Store listings (docs/store/README.md says which
// product uses which). Runs the frontend's browser demo (`npm run dev` in
// apps/ondura, demo data from src/lib/mock.ts and the apps' sample documents)
// and writes docs/store/screenshots/<lang>/<name>.png at 1920 x 1080 (a
// 1536 x 864 window at 125 %). Needs Playwright (npx playwright).
// Usage: node scripts/store-screenshots.cjs <de|en|fr> [names...]   (URL: ONDURA_DEV_URL, default http://localhost:1420/)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const URL = process.env.ONDURA_DEV_URL || 'http://localhost:1420/';
const LOC = path.join(ROOT, 'apps/ondura/src/locales/');
const OUT = path.join(ROOT, 'docs/store/screenshots');
const lang = process.argv[2];
const only = process.argv.slice(3);
const cat = lang === 'de' ? {} : JSON.parse(fs.readFileSync(LOC + lang + '.json', 'utf8'));
const T = (s) => cat[s] || s;
const locale = { de: 'de-DE', en: 'en-US', fr: 'fr-FR' }[lang];
const esc = async (p) => { await p.keyboard.press('Escape'); await p.waitForTimeout(2500); };
const SHOTS = [
  ['launcher', 'home', 0, null],
  ['launcher-office', 'home', 0, null],
  ['mail', 'mail', 0, async (p) => { await p.locator('[role=option]', { hasText: 'Sophie Berger' }).first().click(); }],
  ['mail-dark', 'mail', 1, async (p) => { await p.locator('[role=option]', { hasText: 'Sophie Berger' }).first().click(); }],
  ['calendar', 'mail/calendar', 0, null],
  ['contacts', 'mail/contacts', 0, async (p) => { await p.getByText('Max Becker', { exact: true }).first().click(); }],
  ['tasks', 'mail/tasks', 0, null],
  ['text', 'text', 0, esc],
  ['sheets', 'sheets', 0, async (p) => { await p.getByText(T('Zurück'), { exact: true }).first().click(); }],
  ['slides', 'slides', 0, esc],
  ['pdf', 'pdf', 0, esc],
  ['pdf-comment', 'pdf', 0, async (p) => { await esc(p); await p.getByRole('tab', { name: T('Kommentieren'), exact: true }).first().click(); }],
  ['pdf-form', 'pdf', 0, async (p) => { await esc(p); await p.mouse.move(800, 600); for (let i = 0; i < 5; i++) { await p.mouse.wheel(0, 110); await p.waitForTimeout(150); } await p.waitForTimeout(800); const ins = p.locator('input[type=text], input:not([type])'); await ins.nth(1).fill(FORM[0]); await ins.nth(2).fill(FORM[1]); const cb = p.locator('input[type=checkbox]'); if (await cb.count()) await cb.first().check({ force: true }); await p.mouse.click(1400, 750); }],
  ['pdf-dark', 'pdf', 1, esc],
  ['diagram', 'diagram', 0, async (p) => { await p.getByRole('button', { name: T('Flussdiagramm'), exact: true }).first().click(); await p.waitForTimeout(1000); await p.mouse.click(760, 700); }],
  ['notes', 'notes', 0, null],
  ['planner', 'planner', 0, null],
];
const DOCS = { de: 'C:\\Users\\Demo\\Dokumente\\', en: 'C:\\Users\\Demo\\Documents\\', fr: 'C:\\Users\\Demo\\Documents\\' }[lang];
const N = {
  de: ['Projektbericht Ondura.docx', 'Umsatz 2026.xlsx', 'Ondura 2027.pptx', 'Angebot 2026-117.pdf', 'Protokoll Kick-off.docx', 'Budget 2027.xlsx'],
  en: ['Ondura project report.docx', 'Revenue 2026.xlsx', 'Ondura 2027.pptx', 'Quote 2026-117.pdf', 'Kick-off minutes.docx', 'Budget 2027.xlsx'],
  fr: ['Rapport de projet Ondura.docx', 'Chiffre d’affaires 2026.xlsx', 'Ondura 2027.pptx', 'Devis 2026-117.pdf', 'Compte rendu lancement.docx', 'Budget 2027.xlsx'],
}[lang];
const FORM = { de: ['Anna Becker', '18.12.2026'], en: ['Anna Becker', '12/18/2026'], fr: ['Anna Becker', '18/12/2026'] }[lang];
const now = Date.now();
const R = (i, hrs) => ({ path: DOCS + N[i], name: N[i], opened: now - hrs * 3600e3 });
const RECENT = {
  'ondura.recent.text': [R(0, 0.5), R(4, 30)],
  'ondura.recent.sheets': [R(1, 2), R(5, 52)],
  'ondura.recent.slides': [R(2, 5)],
  'ondura.recent.pdf': [R(3, 20)],
};
(async () => {
  const b = await chromium.launch();
  fs.mkdirSync(path.join(OUT, lang), { recursive: true });
  for (const [name, route, dark, steps] of SHOTS) {
    if (only.length && !only.includes(name)) continue;
    const ctx = await b.newContext({ viewport: { width: 1536, height: 864 }, deviceScaleFactor: 1.25, locale, colorScheme: dark ? 'dark' : 'light', timezoneId: 'Europe/Berlin' });
    await ctx.addInitScript((r) => { if (!localStorage.getItem('ondura.recent.text')) for (const [k, v] of Object.entries(r)) localStorage.setItem(k, JSON.stringify(v)); }, RECENT);
    // Ondura Office: the start page with only its apps.
    if (name === 'launcher-office') await ctx.addInitScript(() => localStorage.setItem('ondura.demo.apps', JSON.stringify(['home', 'text', 'sheets', 'slides', 'pdf', 'notes', 'diagram'])));
    const p = await ctx.newPage();
    p.on('pageerror', (e) => console.log(name, 'ERR', e.message.slice(0, 200)));
    await p.goto(URL + '#/' + route);
    await p.waitForTimeout(3000);
    try { if (steps) await steps(p); } catch (e) { console.log(name, 'STEP FAIL', e.message.split('\n')[0]); }
    await p.waitForTimeout(2000);
    await p.mouse.move(1535, 863);
    await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(OUT, lang, name + '.png') });
    await ctx.close();
  }
  await b.close();
})();
