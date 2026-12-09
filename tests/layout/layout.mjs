// Layout test: for every page at four screen widths, records which headings a visitor can
// see and in what order, and fails when that changes. It catches a page showing sections
// that belong to another page, a section going missing, or sections swapping places, the
// kind of mistake that unit tests and feature checks miss.
//
// It also holds each page to a height budget (tests/layout/heights.json), so the pages
// don't slowly grow back into a long scroll. A page that gets taller than its budget fails.
//
//   npm run layout            compare against tests/layout/baseline.json
//   npm run layout:update     accept the current layout as the new baseline (after a deliberate change)
//
// Every run also saves a full-page screenshot of each page to tests/layout/screens/ for review;
// CI uploads them as an artifact.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { ROOT, startServer } from '../smoke/server.mjs';

const UPDATE = process.argv.includes('--update');
const DIR = path.join(ROOT, 'tests', 'layout');
const BASELINE = path.join(DIR, 'baseline.json');
const HEIGHTS = path.join(DIR, 'heights.json');
const HEADROOM = 1.1;   // budgets sit 10% above the accepted height, rounded up to 100 px
const SCREENS = path.join(DIR, 'screens');
fs.mkdirSync(SCREENS, { recursive: true });

const PAGES = [
  ['home', '/index.html'],
  ['lease-analyzer', '/index.html#analyzer'],
  ['methodology', '/index.html#education'],
  ['how-its-built', '/index.html#how'],
  ['exchange', '/exchange/'],
  ['counties', '/county/'],
  ['county-grady', '/county/grady/'],
  ['legal', '/legal.html'],
  ['not-found', '/404.html'],
];
const WIDTHS = [['desktop', 1360, 900], ['tablet', 768, 1000], ['phone', 390, 844], ['small-phone', 320, 700]];

const { server, base } = await startServer();
const browser = await chromium.launch();
const current = {};
const heights = {};
for (const [wName, width, height] of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 1000, hasTouch: width < 1000 });
  for (const [pName, url] of PAGES) {
    const page = await ctx.newPage();
    await page.goto(base + url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    current[`${pName} @ ${wName}`] = await page.evaluate(() => {
      const visible = el => {
        if (!el.getClientRects().length) return false;
        for (let e = el; e && e !== document.body; e = e.parentElement) {
          const cs = getComputedStyle(e);
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      return [...document.querySelectorAll('h1, h2, h3')].filter(visible)
        .map(h => `${h.tagName.toLowerCase()}  ${h.innerText.replace(/\s+/g, ' ').trim().slice(0, 70)}`);
    });
    heights[`${pName} @ ${wName}`] = { px: await page.evaluate(() => document.scrollingElement.scrollHeight), screen: height };
    await page.screenshot({ path: path.join(SCREENS, `${pName}-${wName}.png`), fullPage: true });
    await page.close();
  }
  await ctx.close();
}
await browser.close();
server.close();

if (UPDATE || !fs.existsSync(BASELINE)) {
  fs.writeFileSync(BASELINE, JSON.stringify(current, null, 1) + '\n');
  const budgets = Object.fromEntries(Object.entries(heights).map(([k, h]) => [k, Math.ceil(h.px * HEADROOM / 100) * 100]));
  fs.writeFileSync(HEIGHTS, JSON.stringify(budgets, null, 1) + '\n');
  console.log(`Saved the layout baseline and height budgets for ${Object.keys(current).length} page and width combinations.`);
  process.exit(0);
}

const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
let failed = 0;
for (const key of new Set([...Object.keys(baseline), ...Object.keys(current)])) {
  const a = baseline[key] || [], b = current[key] || [];
  if (JSON.stringify(a) === JSON.stringify(b)) { console.log(`✓ ${key}`); continue; }
  failed++;
  console.log(`✗ ${key}: the visible headings changed`);
  const gone = a.filter(x => !b.includes(x)), added = b.filter(x => !a.includes(x));
  gone.forEach(x => console.log(`    - no longer visible: ${x}`));
  added.forEach(x => console.log(`    + newly visible:     ${x}`));
  if (!gone.length && !added.length) console.log('    order changed:\n      was: ' + a.join(' | ') + '\n      now: ' + b.join(' | '));
}
// Height budgets: a page may get shorter freely, but not taller than its budget
const budgets = fs.existsSync(HEIGHTS) ? JSON.parse(fs.readFileSync(HEIGHTS, 'utf8')) : {};
let tooTall = 0;
console.log('');
for (const [key, h] of Object.entries(heights)) {
  const max = budgets[key];
  const screens = (h.px / h.screen).toFixed(1);
  if (!max) { console.log(`? ${key}: ${h.px} px (${screens} screens), no budget yet`); continue; }
  if (h.px <= max) { console.log(`✓ ${key}: ${h.px} px (${screens} screens), budget ${max}`); continue; }
  tooTall++;
  console.log(`✗ ${key}: ${h.px} px (${screens} screens) is over its ${max} px budget`);
}
if (failed || tooTall) {
  if (failed) console.error(`\n${failed} page layout(s) changed.`);
  if (tooTall) console.error(`\n${tooTall} page(s) grew past their height budget. \`npm run layout:heights\` shows which sections take the height.`);
  console.error('If the change is deliberate, run `npm run layout:update` and commit the baseline and budgets.');
  process.exit(1);
}
console.log('\nAll page layouts match the baseline and fit their height budgets');
