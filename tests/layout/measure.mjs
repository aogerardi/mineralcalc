// Shows how tall each page is, in screens, and which sections take the height. Use it when
// the layout test says a page grew past its budget.
//   npm run layout:heights                   page heights plus a section-by-section breakdown
//   node tests/layout/measure.mjs            page heights only
import { chromium } from 'playwright';
import { startServer } from '../smoke/server.mjs';

const BLOCKS = process.argv.includes('--blocks');
const PAGES = [
  ['home', '/index.html', '#main-view'],
  ['lease-analyzer', '/index.html#analyzer', '#analyzer-view'],
  ['methodology', '/index.html#education', '#education-view'],
  ['how-its-built', '/index.html#how', '#how-view'],
  ['exchange', '/exchange/', 'main, body'],
  ['counties', '/county/', 'main, body'],
  ['county-grady', '/county/grady/', 'main, body'],
  ['legal', '/legal.html', 'main, body'],
];
const WIDTHS = [['desktop', 1360, 900], ['tablet', 768, 1000], ['phone', 390, 844]];

const { server, base } = await startServer();
const browser = await chromium.launch();
const rows = [];
const detail = [];
for (const [wName, width, height] of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 1000, hasTouch: width < 1000 });
  for (const [pName, url, root] of PAGES) {
    const page = await ctx.newPage();
    await page.goto(base + url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    const r = await page.evaluate(({ root, deep }) => {
      const H = document.scrollingElement.scrollHeight;
      const label = el => {
        const h = el.querySelector('h1, h2, h3, legend, summary');
        const id = el.id ? '#' + el.id : '.' + (el.className || el.tagName).toString().split(' ')[0];
        return (id + '  ' + (h ? h.innerText.replace(/\s+/g, ' ').trim().slice(0, 48) : '')).trim();
      };
      const vis = el => el.getClientRects().length && getComputedStyle(el).display !== 'none';
      const kids = el => [...el.children].filter(vis).map(c => ({ label: label(c), h: Math.round(c.getBoundingClientRect().height) }));
      const rootEl = document.querySelector(root);
      const out = { H, blocks: rootEl ? kids(rootEl) : [] };
      if (deep) {
        out.sub = {};
        for (const sel of ['#calculator .calc-grid, #calculator > *', '#decisions', '#projection', '#analyzer-view .wrap', '#education-view', '#how-view']) {
          const el = document.querySelector(sel.split(',')[0].trim()) || document.querySelector(sel.split(',').pop().trim());
          if (el && vis(el)) out.sub[sel] = kids(el).filter(k => k.h > 40);
        }
      }
      return out;
    }, { root, deep: BLOCKS });
    rows.push({ page: pName, width: wName, px: r.H, screens: +(r.H / height).toFixed(1) });
    if (BLOCKS && (wName === 'desktop' || wName === 'phone') && ['home', 'lease-analyzer', 'methodology', 'how-its-built'].includes(pName))
      detail.push({ key: `${pName} @ ${wName}`, ...r });
    await page.close();
  }
  await ctx.close();
}
await browser.close();
server.close();

const pages = [...new Set(rows.map(r => r.page))];
console.log('page'.padEnd(16) + WIDTHS.map(w => w[0].padStart(18)).join(''));
for (const p of pages) {
  console.log(p.padEnd(16) + WIDTHS.map(([w]) => {
    const r = rows.find(x => x.page === p && x.width === w);
    return `${r.px} px ${String(r.screens).padStart(5)}×`.padStart(18);
  }).join(''));
}
for (const d of detail) {
  console.log(`\n== ${d.key}: ${d.H} px`);
  d.blocks.forEach(b => console.log(`  ${String(b.h).padStart(6)}  ${b.label}`));
  for (const [sel, ks] of Object.entries(d.sub || {})) {
    if (!ks.length) continue;
    console.log(`  -- inside ${sel}`);
    ks.forEach(b => console.log(`    ${String(b.h).padStart(6)}  ${b.label}`));
  }
}
