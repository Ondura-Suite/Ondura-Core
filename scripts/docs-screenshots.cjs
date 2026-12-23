// Screenshots for the README (docs/screenshots/<name>.png, German, 1440 x 900
// unless noted). Runs the frontend's browser demo like store-screenshots.cjs:
// start `npm run dev` in apps/ondura first. Needs Playwright.
// Usage: node scripts/docs-screenshots.cjs [names...]   (URL: ONDURA_DEV_URL, default http://localhost:1420/)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const URL = process.env.ONDURA_DEV_URL || 'http://localhost:1420/';
const OUT = path.join(ROOT, 'docs/screenshots');
const only = process.argv.slice(2);
const wait = (p, ms = 1500) => p.waitForTimeout(ms);
const esc = async (p) => { await p.keyboard.press('Escape'); await wait(p, 2500); };
const click = async (p, role, name) => { await p.getByRole(role, { name, exact: true }).first().click(); await wait(p); };
const text = async (p, t) => { await p.getByText(t, { exact: true }).first().click(); await wait(p); };
// Ondura Setup (apps/setup) with a stand-in for its commands.
const SETUP = 'file://' + path.join(ROOT, 'apps/setup/ui/index.html');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/ondura/package.json'), 'utf8')).version;
const setup = (version) => {
  const info = { version, installed: null, compare: 1, installDir: 'C:\\Program Files\\Ondura', components: { mail: true, office: true, server: true, desktop: true }, running: false, supported: true, hasPayload: true };
  window.__TAURI__ = { core: { invoke: async (command) => (command === 'setup_info' ? info : null) }, event: { listen: async () => () => {} }, window: { getCurrentWindow: () => ({}) } };
};
// Two versions of a document as PDF files, to compare them.
const report = (year, budget, app, cost, more) => `<style>@page { size: A4; margin: 22mm } body { font: 11pt/1.5 Arial, 'Liberation Sans', sans-serif } h1 { font-size: 20pt } h2 { font-size: 13pt } td { padding: 1mm 14mm 1mm 0 }</style>
<h1>Projektbericht ${year}</h1><p>Dieses Dokument beschreibt den Stand des Projekts Ondura. Die Arbeiten liegen im Plan und das Budget wurde ${budget} Im nächsten Quartal folgen weitere Apps.</p>
<h2>Ergebnisse</h2><ul><li>Mail-Client fertig</li><li>${app}</li><li>Planer in Arbeit</li></ul>
<table><tr><td>Monat<td>Umsatz<td>Kosten<tr><td>Januar<td>12.000<td>8.000<tr><td>Februar<td>14.500<td>${cost}<tr><td>März<td>15.200<td>9.400</table>
<div style="break-before: page">Diese Seite ist unverändert. ${more}</div>`;
const versions = async (p) => {
  const page = await p.context().newPage();
  const files = [];
  for (const [name, html] of [['Projektbericht 2026.pdf', report(2026, 'eingehalten.', 'PDF-App fertig', '9.100', '')], ['Projektbericht 2027.pdf', report(2027, 'leicht überschritten.', 'PDF-App mit Texterkennung fertig', '9.900', 'Dieser Satz ist neu hinzugekommen.')]]) {
    await page.setContent(html);
    files.push({ name, mimeType: 'application/pdf', buffer: await page.pdf({ preferCSSPageSize: true }) });
  }
  await page.close();
  return files;
};
const pick = async (p, file, open) => { const [chooser] = await Promise.all([p.waitForEvent('filechooser'), open()]); await chooser.setFiles(file); await wait(p, 3000); };
const compare = async (p) => {
  const [before, after] = await versions(p);
  await click(p, 'button', 'Öffnen');
  await text(p, 'Dieser PC');
  await pick(p, before, () => p.getByRole('button', { name: /^Durchsuchen/ }).first().click());
  await click(p, 'tab', 'Werkzeuge');
  await pick(p, after, () => p.getByRole('button', { name: 'Dateien vergleichen', exact: true }).first().click());
  await click(p, 'button', 'Nächste Änderung');
};
const sophie = async (p) => { await p.locator('[role=option]', { hasText: 'Sophie Berger' }).first().click(); };
// name, route (or address), dark, steps, [width, height]
const SHOTS = [
  ['launcher', 'home', 0, null],
  ['mail-light', 'mail', 0, sophie],
  ['mail-dark', 'mail', 1, sophie],
  ['mail-security', 'mail', 0, async (p) => { await p.locator('[role=option]', { hasText: 'Hosting Service' }).first().click().catch(async () => { await text(p, 'Sonstige'); await p.locator('[role=option]', { hasText: 'Hosting Service' }).first().click(); }); }],
  ['message-window', 'message/m2', 0, null, [1040, 760]],
  ['calendar', 'mail/calendar', 0, null],
  ['contacts', 'mail/contacts', 0, async (p) => { await text(p, 'Sophie Berger'); }],
  ['tasks', 'mail/tasks', 0, null],
  ['text', 'text', 0, esc],
  ['start', 'text', 0, null],
  ['sheets', 'sheets', 0, async (p) => { await text(p, 'Zurück'); }],
  ['macros', 'sheets', 0, async (p) => { await text(p, 'Zurück'); await click(p, 'tab', 'Ansicht'); await click(p, 'button', 'Makros'); await text(p, 'Neues Makro'); }],
  ['slides', 'slides', 0, esc],
  ['accessibility', 'slides', 0, async (p) => { await esc(p); await click(p, 'tab', 'Überprüfen'); await click(p, 'button', 'Barrierefreiheit überprüfen'); }],
  ['pdf', 'pdf', 0, esc],
  ['pdf-compare', 'pdf', 0, compare],
  ['notes', 'notes', 0, null],
  ['planner', 'planner', 0, null],
  ['planner-timeline', 'planner', 0, async (p) => { await text(p, 'Zeitachse'); }],
  ['diagram', 'diagram', 0, async (p) => { await click(p, 'button', 'Flussdiagramm'); await p.mouse.click(700, 760); }],
  ['forms', 'forms', 0, async (p) => { await text(p, 'Wie zufrieden sind Sie?'); await p.getByRole('tab', { name: 'Fragen' }).first().click(); await wait(p); }],
  ['forms-responses', 'forms', 0, async (p) => { await text(p, 'Wie zufrieden sind Sie?'); await p.getByRole('tab', { name: /^Antworten/ }).first().click(); await wait(p); }],
  ['meet', 'meet', 0, async (p) => { await text(p, 'Anna Becker'); }],
  ['sites', 'sites', 0, null],
  ['sites-library', 'sites', 0, async (p) => { await click(p, 'tab', 'Dokumente'); }],
  ['archive', 'archive', 0, null],
  ['drive', '?panel#/drive', 0, async (p) => { await click(p, 'button', 'Synchronisierung starten'); }, [380, 600]],
  ['setup', SETUP, 0, null, [700, 540]],
];
const DOCS = 'C:\\Users\\Demo\\Dokumente\\';
const N = ['Projektbericht Ondura.docx', 'Umsatz 2026.xlsx', 'Ondura 2027.pptx', 'Angebot 2026-117.pdf', 'Protokoll Kick-off.docx', 'Budget 2027.xlsx'];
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
  for (const [name, route, dark, steps, size] of SHOTS) {
    if (only.length && !only.includes(name)) continue;
    const [width, height] = size || [1440, 900];
    const ctx = await b.newContext({ viewport: { width, height }, locale: 'de-DE', colorScheme: dark ? 'dark' : 'light', timezoneId: 'Europe/Berlin' });
    await ctx.addInitScript((r) => { if (!localStorage.getItem('ondura.recent.text')) for (const [k, v] of Object.entries(r)) localStorage.setItem(k, JSON.stringify(v)); }, RECENT);
    if (route === SETUP) await ctx.addInitScript(setup, VERSION);
    const p = await ctx.newPage();
    p.on('pageerror', (e) => console.log(name, 'ERR', e.message.slice(0, 200)));
    await p.goto(route === SETUP ? route : URL + (route.startsWith('?') ? '' : '#/') + route);
    await wait(p, 3500);
    try { if (steps) await steps(p); } catch (e) { console.log(name, 'STEP FAIL', e.message.split('\n')[0]); }
    await wait(p, 2000);
    await p.mouse.move(width - 1, height - 1);
    await wait(p, 300);
    await p.screenshot({ path: path.join(OUT, name + '.png') });
    await ctx.close();
  }
  await b.close();
})();
