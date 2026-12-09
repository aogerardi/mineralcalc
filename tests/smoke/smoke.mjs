// Browser smoke test: serves the site locally and checks the pages a visitor
// actually uses, on a desktop and a phone. Run with `npm run smoke`.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { ROOT, startServer } from './server.mjs';
const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const { server, base: BASE } = await startServer();
const LEASE = fs.readFileSync(path.join(ROOT, 'tests/fixtures/leases/01-paid-up-form-grady.txt'), 'utf8');

const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); console.log(`${ok ? '✓' : '✗'} ${msg}`); };

const browser = await chromium.launch();
for (const vp of [{ name: 'desktop', width: 1360, height: 900 }, { name: 'tablet', width: 768, height: 1000, mobile: true },
                  { name: 'phone', width: 390, height: 844, mobile: true }, { name: 'small phone', width: 320, height: 640, mobile: true }]) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: !!vp.mobile, hasTouch: !!vp.mobile });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { const where = (m.location() && m.location().url) || ''; if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.text() + ' ' + where)) errors.push(m.text() + (where ? ' @ ' + where : '')); });
  page.on('requestfailed', r => { if (!/fonts\.(googleapis|gstatic)/.test(r.url())) errors.push('request failed: ' + r.url()); });

  for (const hash of ['', '#analyzer', '#education', '#how']) {
    await page.goto(BASE + '/index.html' + hash, { waitUntil: 'networkidle' });
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    check(w <= vp.width, `${vp.name} ${hash || 'home'}: page fits the screen (${w}px ≤ ${vp.width}px)`);
  }

  await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle' });
  // Chain of title: the example works out to exact shares, and Use puts an owner's NMA into the calculator
  await page.evaluate(() => { resetTitleChain(); toggleTitleTool(); });
  const titleRows = await page.locator('#titleOut tbody tr').count();
  await page.evaluate(() => useTitleNMA(20));
  check(titleRows === 4 && await page.inputValue('#nma') === '20', `${vp.name}: chain of title lists 4 owners and sends 20 NMA to the calculator`);
  await page.evaluate(() => { toggleTitleTool(); S.nma = 80; document.getElementById('nma').value = 80; update(); });

  // Pooling order: options are valued, and pasted order text fills them in
  check(await page.locator('#poolBody tr').count() === 4, `${vp.name}: pooling compares 3 royalty options and participating`);
  check(/worth the most/.test(await page.textContent('#poolVerdict')), `${vp.name}: pooling names the option worth the most`);
  await page.evaluate(() => {
    document.querySelector('.pool-paste').open = true;
    document.getElementById('poolPasteText').value = 'Completed for production - $8,750,000.00. (ii) $1,200.00 per acre Cash Bonus plus a 3/16ths Total Royalty; (iii) In Lieu of Cash Bonus, a 1/5th Total Royalty.';
    readPoolingOrder();
  });
  check(await page.locator('#poolOptions .pool-row').count() === 2 && await page.inputValue('#poolWellCost') === '8750000',
    `${vp.name}: pooling reads options and well cost from pasted order text`);
  const hvs = await page.textContent('#hvsSummary');
  check(/Holding|Selling/.test(hvs), `${vp.name}: hold-vs-sell comparison renders`);

  // Lease, sell or hold tabs: one tool shows at a time, clicks and arrow keys switch, charts fit their tab
  const shown = () => page.evaluate(() => ['bonus', 'pooling', 'sell'].filter(id => !document.getElementById(id).hidden));
  check(JSON.stringify(await shown()) === '["bonus"]', `${vp.name}: only the lease bonus tool shows at first`);
  await page.click('#tab-pooling');
  const chartFit = sel => page.evaluate(s => {
    const el = document.querySelector(s), svg = el && el.querySelector('svg');
    return !!svg && Math.abs(+svg.getAttribute('viewBox').split(' ')[2] - Math.max(320, el.clientWidth)) < 2;
  }, sel);
  check(JSON.stringify(await shown()) === '["pooling"]' && await chartFit('#poolChart'),
    `${vp.name}: the Pooling tab shows its tool with the chart drawn to fit`);
  await page.focus('#tab-pooling');
  await page.keyboard.press('ArrowRight');
  check(JSON.stringify(await shown()) === '["sell"]' && await page.evaluate(() => document.activeElement.id) === 'tab-sell'
    && await page.getAttribute('#tab-sell', 'aria-selected') === 'true' && await chartFit('#hvsChart'),
    `${vp.name}: the arrow key moves to the Offer to buy tab and draws its chart`);
  await page.click('#hvsTableBtn');
  check(await page.locator('#hvsTableWrap:not([hidden]) tbody tr').count() > 0, `${vp.name}: hold-vs-sell table opens on request`);
  await page.addScriptTag({ content: AXE });
  for (const tab of ['pooling', 'sell']) {
    await page.click('#tab-' + tab);
    const v = await page.evaluate(() => axe.run(document.getElementById('decisions'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })
      .then(r => r.violations.map(x => `${x.id} (${x.nodes.length})`)));
    check(v.length === 0, `${vp.name}: the ${tab} tab has no accessibility violations${v.length ? ' — ' + v.join(', ') : ''}`);
  }
  await page.click('#tab-bonus');
  await page.goto(BASE + '/index.html#sell', { waitUntil: 'networkidle' });
  check(JSON.stringify(await shown()) === '["sell"]', `${vp.name}: a #sell link opens the Offer to buy tab`);
  await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.removeItem('mc_choice'));
  const monthly = await page.textContent('#r-monthly');
  check(/^\$\d/.test(monthly.trim()), `${vp.name}: calculator shows a monthly royalty (${monthly.trim()})`);

  if (vp.mobile) {
    const toggle = page.locator('.nav-toggle');
    const box = await toggle.boundingBox();
    check(box && box.x + box.width <= vp.width, `${vp.name}: menu button is on screen`);
    await toggle.click();
    check(await page.evaluate(() => document.getElementById('navLinks').classList.contains('open')), `${vp.name}: menu opens`);
    await toggle.click();
  }

  // Oklahoma well lookup
  await page.evaluate(() => toggleWellLookup());
  await page.waitForFunction(() => document.getElementById('wellLookupCounty').options.length > 10);
  await page.selectOption('#wellLookupCounty', 'grady.json');
  await page.fill('#wellLookupInput', '18-10N-5W');
  await page.evaluate(() => runWellLookup());
  await page.waitForSelector('#wellLookupResults .wl-table', { timeout: 10000 }).catch(() => {});
  check(await page.locator('#wellLookupResults .wl-table tbody tr').count() > 0, `${vp.name}: well lookup returns wells for 18-10N-5W Grady`);

  // Lease Analyzer (pasted text)
  await page.goto(BASE + '/index.html#analyzer', { waitUntil: 'networkidle' });
  await page.evaluate(t => { document.getElementById('leasePasteText').value = t; analyzePastedLease(); }, LEASE);
  check(await page.locator('#leaseFindings > *').count() >= 8, `${vp.name}: lease analyzer returns clause findings`);

  // Accessibility (WCAG 2.1 AA) on the calculator and the analyzer results
  for (const hash of ['', '#analyzer']) {
    if (hash === '') { await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' }); }
    await page.addScriptTag({ content: AXE });
    const v = await page.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })
      .then(r => r.violations.map(x => `${x.id} (${x.nodes.length})`)));
    check(v.length === 0, `${vp.name} ${hash || 'home'}: no accessibility violations${v.length ? ' — ' + v.join(', ') : ''}`);
    if (hash === '') {
      await page.goto(BASE + '/index.html#analyzer', { waitUntil: 'networkidle' });
      await page.evaluate(t => { document.getElementById('leasePasteText').value = t; analyzePastedLease(); showLeaseRider(); }, LEASE);
    }
  }

  // Check stub: the example flags the short decimal, and the lease's cost-free clause turns deductions into a question
  await page.evaluate(() => { fillStubExample(); });
  const stubSum = await page.textContent('#stubSummary');
  check(/to raise with the operator/.test(stubSum), `${vp.name}: check stub flags the example's problems`);
  check(await page.locator('#stubChecks li.stub-warn').count() >= 1 && (await page.textContent('#stubLetter')).includes('decimal paid'),
    `${vp.name}: check stub writes questions for the operator`);

  // Switching pages from the menu shows only that page: nothing from the home page may stay visible above it
  await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  for (const [view, link] of [['analyzer', '#nav-analyzer'], ['education', '#nav-edu'], ['how', '#nav-how']]) {
    if (vp.mobile) await page.click('.nav-toggle');
    await page.click(link);
    const leak = await page.evaluate(v => [...document.querySelectorAll('body > *:not(nav):not(footer):not(script):not(dialog):not(#' + v + '-view)')]
      .filter(e => e.offsetParent !== null && e.getBoundingClientRect().height > 0 && !e.classList.contains('skip-link') && !e.classList.contains('mobile-result-bar'))
      .map(e => e.id || e.className), view);
    check(leak.length === 0, `${vp.name}: ${view} page shows nothing from the home page${leak.length ? ' — visible: ' + leak.join(', ') : ''}`);
    await page.click('.nav-logo');
  }

  // Exchange demo: market renders, a sell-in offer comes back, tract wells expand, page passes the audit
  await page.goto(BASE + '/exchange/?nma=40&roy=.25&sec=18&twp=10&ns=N&rng=5&ew=W&county=grady.json#sell', { waitUntil: 'networkidle' });
  check(await page.locator('#mkt tr').count() === 5, `${vp.name}: Exchange lists 5 pools`);
  await page.click('#sell-form button[type=submit]');
  check(/cash offer[\s\S]*\$\d/i.test(await page.innerText('#sell-out')), `${vp.name}: Exchange returns a sell-in offer`);
  await page.click('#tracts .t-toggle');
  check(await page.locator('#tracts tr.wells:not([hidden]) tbody tr').count() > 0, `${vp.name}: Exchange tract shows its sample wells`);
  {
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    check(w <= vp.width, `${vp.name} Exchange: page fits the screen (${w}px ≤ ${vp.width}px)`);
    await page.addScriptTag({ content: AXE });
    const v = await page.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })
      .then(r => r.violations.map(x => `${x.id} (${x.nodes.length})`)));
    check(v.length === 0, `${vp.name} Exchange: no accessibility violations${v.length ? ' — ' + v.join(', ') : ''}`);
  }

  check(errors.length === 0, `${vp.name}: no console errors${errors.length ? ' — ' + errors.slice(0, 3).join(' | ') : ''}`);
  await ctx.close();
}
// Offline: after one visit, the calculator and the Lease Analyzer work with no connection (sw.js)
{
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  const controlled = await page.evaluate(() => Promise.race([
    navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller ? true
      : new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', () => r(true)))),
    new Promise(r => setTimeout(() => r(false), 10000)),
  ]));
  check(controlled, 'offline: the service worker installs and takes control');
  await ctx.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  check(/^\$\d/.test(((await page.textContent('#r-monthly')) || '').trim()), 'offline: the calculator opens and calculates with no connection');
  await page.evaluate(t => { showView('analyzer'); document.getElementById('leasePasteText').value = t; analyzePastedLease(); }, LEASE);
  check(await page.locator('#leaseFindings > *').count() >= 8, 'offline: the Lease Analyzer still reads a pasted lease');
  await ctx.close();
}

await browser.close();
server.close();
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log('\nAll smoke checks passed');
