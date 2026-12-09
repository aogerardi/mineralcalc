# MineralCalc

**A free royalty calculator, lease analyzer and Oklahoma well lookup for mineral owners and the landmen who work with them.**
Live at [mineralcalc.com](https://mineralcalc.com/).

![MineralCalc home page: the headline beside a plat of a 640-acre section with the owner's 80 net mineral acres filled in](docs/hero.png)

When a landman calls with a lease offer, most mineral owners have no quick way to judge it. MineralCalc puts the operator's math in the owner's hands: real Oklahoma well data, the decline curves reserve engineers use, and a plain-English read of the lease. Every formula is on the page, and nothing a visitor enters leaves their browser.

## What it does

| | |
|---|---|
| **Royalty estimate** | Monthly, yearly, total and present-value royalty from acreage, royalty, wells, decline, price and taxes. Production is integrated month by month along an exponential or Arps hyperbolic decline curve. |
| **Oklahoma well lookup** | Enter a section-township-range to see the wells and permits on record with the Corporation Commission, calibrate the calculator to real initial test rates, and browse the whole township on a 36-section map. |
| **Planned wells** | Add wells that come online in later years, or add a section's pending permits in one click. Each well gets its own 36-month Oklahoma tax tier. |
| **Lease Analyzer** | Reads a lease PDF on the device (pdf.js, with tesseract.js OCR for scanned county records), extracts the royalty, term, acreage and legal description, reviews ten clauses that most often cost owners money, and drafts a sample rider with the changes to ask for. |
| **Check stub checker** | Reviews one line of a royalty check stub: whether the decimal matches the owner's interest, whether volume × price × decimal gives the gross, whether taxes match Oklahoma's 5% / 7% rates, how much deductions take (flagged when the analyzed lease is cost-free), and whether the net adds up. Writes the questions to send the operator. |
| **Chain of title** | Works out each current owner's net mineral acres from a chain of deeds (a fraction of the grantor's interest or of the whole tract) and inheritances, in exact fractions, flags a deed that conveys more than its grantor owned, and sends an owner's NMA to the calculator. |
| **County pages** | A page for each of the 68 Oklahoma counties with OCC data: completions by year, the most active operators and formations, permits not yet completed, and the busiest sections, each linked into the calculator. Rebuilt with the data every month by `tools/build_county_pages.py`, along with the sitemap. |
| **Works offline** | After one visit, the calculator and the Lease Analyzer open with no connection and can be installed to a phone's home screen (`sw.js`, `manifest.webmanifest`). The service worker goes to the network first, so anyone online always gets the current version. |
| **Lease, pool, sell or hold** | Compares a lease bonus with the royalty it trades away; values each option in an Oklahoma pooling order (cash bonus and royalty tiers, or participating in the well's cost) and shows which comes out ahead as the wells do better or worse, reading the options straight from pasted order text; and compares a cash offer for the minerals with what they are worth to the owner (and, optionally, what a buyer can justify), with a year-by-year chart of holding against selling and investing the cash, before or after income taxes (capital gains on the sale, ordinary income less 15% depletion on royalties, basis, Oklahoma's capital gain deduction). |
| **Exchange (concept)** | A demo of trading mineral interests like stocks: pooled royalty units, single tracts at a wider spread, a sell-in offer and a paper portfolio. It runs entirely on invented sample data, built by `tools/build_exchange_demo.py`, so nothing on it describes real minerals. |
| **Check verifier** | Works back from a royalty check to the decimal it implies and compares it with the lease terms. |
| **Reports** | Shareable links, browser-saved scenarios, and one- or two-page PDF reports. |

| Township map | Lease Analyzer | Phone |
|---|---|---|
| ![36-section township map shaded by completions](docs/township-map.png) | ![Lease Analyzer results](docs/lease-analyzer.png) | ![Phone view](docs/phone.png) |

## How it's built

A static site with no build step, served by GitHub Pages. The full write-up is on the site at [mineralcalc.com/#how](https://mineralcalc.com/#how).

```
index.html            markup
css/mineralcalc.css   styles
js/calc.js            calculation engine (pure functions, unit-tested)
js/lease.js           Lease Analyzer rules and rider builder (pure functions, unit-tested)
js/wells.js           section-township-range parsing, township layout, permit grouping
js/pooling.js         reads election options and well cost from pooling-order text (unit-tested)
js/title.js           chain-of-title math in exact fractions (unit-tested)
js/ui.js              page logic
data/ok/              Oklahoma well data, one file per county + index.json
data/prices.json      30-day WTI and Henry Hub averages
vendor/               pdf.js and tesseract.js, so documents never leave the device
tools/                data jobs (Python)
tests/                unit tests, sample leases, browser smoke and layout tests
```

### The math

```
royalty decimal  = net mineral acres ÷ unit acres × lease royalty
monthly volume   = initial rate × wells × 365 × [Cum(t₂) − Cum(t₁)]
monthly royalty  = volume × price × decimal × (1 − taxes) × (1 − post-production %)
present value    = Σ monthly royalty ÷ (1 + r)^((month + ½) / 12)

Exponential   q(t)/qi = e^(−a·t)               Cum(t) = (1 − e^(−a·t)) / a,  a = −ln(1 − D)
Hyperbolic    q(t)/qi = (1 + b·Di·t)^(−1/b)    Cum(t) = (1 − (1 + b·Di·t)^(1 − 1/b)) / ((1 − b)·Di)
              switching to exponential at the terminal rate (reserve-report convention)
```

Volumes are the exact integral of the rate curve over each month. Holding a well's starting rate flat for a full year overstates first-year volume by about 15% at a 25% exponential decline and by about 90% at a 70% hyperbolic decline, so that shortcut isn't used. Oklahoma's 5% gross production tax steps to 7% at each well's 36th month. Every view on the site reads from the same monthly projection.

### Data

The Corporation Commission's files can't be queried from a web page, so the site ships a snapshot that GitHub Actions keep current:

| Job | Schedule | Writes |
|---|---|---|
| `tools/build_occ_data.py` | monthly | `data/ok/`: completions since 2010 with a test rate, and intents to drill, one file per county |
| `tools/update_prices.py` | weekly | `data/prices.json`: trailing 30-day WTI and Henry Hub averages from FRED |

Both can be run by hand (`python tools/build_occ_data.py`, `python tools/update_prices.py`).

### Tests

```bash
npm install          # Playwright, for the browser test
npm test             # unit tests: engine, lease rules, well helpers
npm run smoke        # loads the site at 1360, 768, 390 and 320 px and checks it end to end
npm run layout       # checks which sections each page shows, in order, and how tall each page is, at those four widths
```

The engine is tested against closed-form results and numerical integration of its own curves. The analyzer is tested against sample leases in `tests/fixtures/leases/`, each written to exercise one family of real-world wording; every miss found in review becomes a new sample. The layout check compares the visible headings on every page against `tests/layout/baseline.json`, so a page that shows another page's sections, or loses one of its own, fails the build. It also holds every page to a height budget in `tests/layout/heights.json`, so the pages can't quietly grow back into a long scroll. After a deliberate change, `npm run layout:update` records the new layout and budgets. CI runs all three on every push and saves a screenshot of every page.

## Limitations

These are estimates, not guarantees. Actual royalty depends on real decline behavior, prices, lease terms and title.

The Lease Analyzer matches common lease language with rules; it does not read a lease the way an attorney does and can miss non-standard drafting, handwritten riders and exhibits. Its grading is deliberately cautious: a provision only counts in the owner's favor on explicit language, and every finding quotes the text it matched. The rider it drafts is sample language for discussion with an attorney.

The well lookup reports operator-submitted initial test rates from OCC Form 1002A, a well's best day rather than its average, from a snapshot of OCC records.

**Not financial or legal advice.** Consult a licensed landman, petroleum engineer or oil and gas attorney before making lease or investment decisions.

## Built by

Alex Gerardi, Robert M. Zinke Energy Management, University of Oklahoma.
[Portfolio](https://aogerardi.github.io/) · [LinkedIn](https://www.linkedin.com/in/alex-gerardi/) · alexogerardi@gmail.com

Built with [Claude Code](https://claude.com/claude-code).
