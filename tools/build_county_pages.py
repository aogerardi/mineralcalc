#!/usr/bin/env python3
"""Build a static page for every Oklahoma county in data/ok/, plus a county index
and the sitemap.

Each page summarizes the county's oil and gas activity from the Oklahoma
Corporation Commission records the well lookup already uses: completions by
year, the most active operators and formations, pending permits, and the
sections with the most recent activity, each linked into the calculator.
Runs after tools/build_occ_data.py in the monthly data workflow, so the pages
stay as current as the data. Standard library only.

Run:  python3 tools/build_county_pages.py
"""
import html
import json
import re
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "ok"
OUT = ROOT / "county"
SITE = "https://mineralcalc.com"
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
SMALL = {"LLC", "LP", "INC", "II", "III", "IV", "USA", "OK", "OKC", "CO", "L.L.C.", "L.P."}


def esc(s):
    return html.escape(str(s), quote=True)


def nice(s):
    """'CONTINENTAL RESOURCES INC' -> 'Continental Resources Inc'; keeps LLC, LP and roman numerals upper case."""
    words = []
    for w in str(s or "").split():
        bare = w.strip(",.").upper()
        words.append(w.upper() if bare in SMALL and bare not in {"INC", "CO", "OK"} else "-".join(x.capitalize() for x in w.split("-")))
    return " ".join(words)


def county_name(raw):
    """'MCCLAIN' -> 'McClain', 'ROGER MILLS' -> 'Roger Mills', 'LE FLORE' -> 'Le Flore'."""
    words = []
    for w in raw.split():
        w = w.capitalize()
        if w.startswith("Mc") and len(w) > 2:
            w = "Mc" + w[2:].capitalize()
        words.append(w)
    return " ".join(words)


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def long_date(iso):
    y, m, d = (int(x) for x in iso.split("-"))
    return f"{MONTHS[m - 1]} {d}, {y}"


def str_label(key):
    """'31-08N-08W' -> '31-8N-8W' (the form the calculator's lookup accepts)."""
    m = re.match(r"^(\d{1,2})-(\d{1,2})([NS])-(\d{1,2})([EW])$", key)
    return f"{int(m[1])}-{int(m[2])}{m[3]}-{int(m[4])}{m[5]}" if m else key


def twp_label(key):
    m = re.match(r"^\d{1,2}-(\d{1,2})([NS])-(\d{1,2})([EW])$", key)
    return f"T{int(m[1])}{m[2]} R{int(m[3])}{m[4]}" if m else key


def load():
    index = json.loads((DATA / "index.json").read_text())
    counties = []
    for c in index["counties"]:
        d = json.loads((DATA / c["file"]).read_text())
        counties.append({"name": c["name"], "file": c["file"], "sections": d["sections"]})
    return index, counties


def summarize(c, recent_from, updated="9999"):
    wells, permits = [], {}
    by_year = Counter()
    sec_recent, sec_permits = Counter(), Counter()
    op_recent, op_permits, fm_recent = Counter(), Counter(), Counter()
    twp_recent = Counter()
    horiz = 0
    for key, s in c["sections"].items():
        for w in s.get("w", []):
            if not w.get("date") or w["date"] > updated:
                continue
            wells.append(w)
            y = int(w["date"][:4])
            by_year[y] += 1
            if w.get("type") == "H":
                horiz += 1
            if y >= recent_from:
                sec_recent[key] += 1
                op_recent[nice(w.get("op"))] += 1
                if w.get("fm"):
                    fm_recent[nice(w["fm"])] += 1
                twp_recent[twp_label(key)] += 1
        seen = set()
        for p in s.get("p", []):
            api = str(p.get("api", ""))[:10]
            if not api or api in seen:
                continue
            seen.add(api)
            if api not in permits:
                permits[api] = p
                op_permits[nice(p.get("op"))] += 1
            sec_permits[key] += 1
    return {
        "wells": len(wells), "horizontal": horiz, "permits": len(permits), "by_year": by_year,
        "recent": sum(v for y, v in by_year.items() if y >= recent_from),
        "op_recent": op_recent, "op_permits": op_permits, "fm_recent": fm_recent,
        "sec_recent": sec_recent, "sec_permits": sec_permits, "twp_recent": twp_recent,
    }


HEAD = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<meta name="description" content="{desc}">
<link rel="canonical" href="{canonical}">
<link rel="icon" href="{up}favicon.ico">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet">
<link rel="stylesheet" href="{css}">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <a class="brand" href="{up}"><img src="{up}mineralcalc_favicon.png" alt="" width="26" height="26">Mineral<span>Calc</span></a>
  <nav aria-label="Site"><a href="{up}#calculator">Calculator</a><a href="{up}#analyzer">Lease Analyzer</a><a href="{counties}">Counties</a></nav>
</header>
<main id="main" class="wrap">
"""

FOOT = """</main>
<footer class="foot">
  <p>Data: Oklahoma Corporation Commission well completion and permit records, rebuilt monthly. Every number on this page is public record.</p>
  <p>Built by Alex Gerardi, Energy Management at the University of Oklahoma. <a href="{up}legal.html">Privacy &amp; Terms</a></p>
</footer>
</body>
</html>
"""


def bar_chart(by_year, first, last, through):
    years = list(range(first, last + 1))
    vals = [by_year.get(y, 0) for y in years]
    top = max(vals + [1])
    w, h, pad_l, pad_b, pad_t = 720, 210, 34, 26, 16
    bw = (w - pad_l) / len(years)
    bars, labels = [], []
    for i, (y, v) in enumerate(zip(years, vals)):
        bh = (h - pad_b - pad_t) * v / top
        x = pad_l + i * bw
        partial = y == last
        bars.append(f'<rect x="{x + bw * 0.15:.1f}" y="{h - pad_b - bh:.1f}" width="{bw * 0.7:.1f}" height="{max(bh, 0.5):.1f}" class="{"bar part" if partial else "bar"}"><title>{y}: {v} completions{" (through " + through + ")" if partial else ""}</title></rect>')
        if v:
            labels.append(f'<text x="{x + bw / 2:.1f}" y="{h - pad_b - bh - 4:.1f}" class="val">{v}</text>')
        if len(years) <= 12 or i % 2 == 0 or partial:
            labels.append(f'<text x="{x + bw / 2:.1f}" y="{h - 8}" class="yr">{str(y)[2:] if len(years) > 12 else y}</text>')
    peak = years[vals.index(top)]
    aria = f"Completions per year from {first} to {last}: highest in {peak} with {top}; {vals[-2] if len(vals) > 1 else 0} in {last - 1}; {vals[-1]} in {last} through {through}."
    return f'<svg class="chart" viewBox="0 0 {w} {h}" role="img" aria-label="{esc(aria)}">{"".join(bars)}{"".join(labels)}</svg>'


def county_page(c, s, ctx):
    name = county_name(c["name"])
    file = c["file"]
    recent_from, last_year, through = ctx["recent_from"], ctx["last_year"], ctx["through"]
    span = f"{recent_from}–{last_year}"
    title = f"{name} County, Oklahoma oil and gas wells and permits | MineralCalc"
    desc = (f"Oil and gas activity in {name} County, Oklahoma: {s['wells']:,} wells completed since {ctx['min_year']}, "
            f"{s['recent']:,} in {span}, and {s['permits']:,} drilling permits not yet completed. Operators, formations and the busiest sections, "
            f"from Oklahoma Corporation Commission records.")
    up = "../../"
    out = [HEAD.format(title=esc(title), desc=esc(desc), canonical=f"{SITE}/county/{slug(name)}/", up=up, css="../county.css", counties="../")]
    out.append(f'<p class="crumbs"><a href="../">Oklahoma counties</a> <span aria-hidden="true">/</span> {esc(name)}</p>')
    out.append(f"<h1>{esc(name)} County oil and gas activity</h1>")
    out.append(f'<p class="lede">Wells completed and drilling permits filed in {esc(name)} County, from the Oklahoma Corporation Commission\'s records. '
               f"Data as of {ctx['updated']}; completions are reported through {through}.</p>")
    hz = f"{round(100 * s['horizontal'] / s['wells'])}%" if s["wells"] else "—"
    out.append('<div class="stats">'
               f'<div><span class="n">{s["wells"]:,}</span><span class="l">wells completed since {ctx["min_year"]}</span></div>'
               f'<div><span class="n">{s["recent"]:,}</span><span class="l">completed {span}</span></div>'
               f'<div><span class="n">{hz}</span><span class="l">horizontal</span></div>'
               f'<div><span class="n">{s["permits"]:,}</span><span class="l">permits not yet completed</span></div></div>')
    if s["wells"]:
        out.append(f'<section><h2>Completions by year</h2>{bar_chart(s["by_year"], ctx["min_year"], last_year, through)}'
                   f'<p class="note">{last_year} counts completions reported through {through}.</p></section>')

    ops = sorted(set(s["op_recent"]) | set(s["op_permits"]), key=lambda o: (-(s["op_recent"][o] + s["op_permits"][o]), o))[:10]
    if ops:
        rows = "".join(f'<tr><th scope="row">{esc(o or "Unknown")}</th><td>{s["op_recent"][o]:,}</td><td>{s["op_permits"][o]:,}</td></tr>' for o in ops)
        out.append(f'<section><h2>Most active operators</h2><div class="tbl" tabindex="0" role="region" aria-label="Most active operators"><table><thead><tr><th scope="col">Operator</th>'
                   f'<th scope="col">Completions {span}</th><th scope="col">Permits not yet completed</th></tr></thead><tbody>{rows}</tbody></table></div></section>')
    fms = s["fm_recent"].most_common(8)
    if fms:
        rows = "".join(f'<tr><th scope="row">{esc(f)}</th><td>{n:,}</td></tr>' for f, n in fms)
        out.append(f'<section><h2>Formations in recent completions</h2><p class="note">Target formations of the wells completed {span}.</p><div class="tbl" tabindex="0" role="region" aria-label="Formations completed"><table><thead><tr><th scope="col">Formation</th>'
                   f'<th scope="col">Completions</th></tr></thead><tbody>{rows}</tbody></table></div></section>')
    secs = sorted(set(s["sec_recent"]) | set(s["sec_permits"]), key=lambda k: (-(s["sec_recent"][k] + s["sec_permits"][k]), k))[:12]
    if secs:
        rows = "".join(
            f'<tr><th scope="row">{esc(str_label(k))}</th><td>{s["sec_recent"][k]:,}</td><td>{s["sec_permits"][k]:,}</td>'
            f'<td><a href="{up}?lookup={esc(str_label(k))}&amp;county={esc(file)}#calculator">Estimate royalties<span class="sr"> for {esc(str_label(k))}</span></a></td></tr>'
            for k in secs)
        out.append(f'<section><h2>Sections with the most activity</h2><p class="note">Completions {span} and permits not yet completed, by section-township-range. '
                   f'Each link opens the calculator with that section\'s wells.</p><div class="tbl" tabindex="0" role="region" aria-label="Sections with the most activity"><table><thead><tr><th scope="col">Section</th>'
                   f'<th scope="col">Completions</th><th scope="col">Permits</th><th scope="col"><span class="sr">Calculator</span></th></tr></thead><tbody>{rows}</tbody></table></div></section>')
    out.append(f'<section class="cta"><h2>Own minerals in {esc(name)} County?</h2><p>Look up the wells in your section, then estimate your royalty income, '
               f'compare a lease bonus or a cash offer, and check your check stubs. Free, and your numbers stay in your browser.</p>'
               f'<a class="btn" href="{up}#calculator">Open the calculator</a></section>')
    out.append(FOOT.format(up=up))
    return "".join(out)


def index_page(rows, ctx):
    up = "../"
    span = f"{ctx['recent_from']}–{ctx['last_year']}"
    title = "Oklahoma oil and gas activity by county | MineralCalc"
    desc = f"Wells completed and drilling permits filed in {len(rows)} Oklahoma counties, from Oklahoma Corporation Commission records, updated monthly."
    out = [HEAD.format(title=esc(title), desc=esc(desc), canonical=f"{SITE}/county/", up=up, css="county.css", counties="./")]
    out.append("<h1>Oklahoma oil and gas activity by county</h1>")
    out.append(f'<p class="lede">Completions and drilling permits in {len(rows)} counties, from the Oklahoma Corporation Commission\'s records. '
               f"Data as of {ctx['updated']}; completions are reported through {ctx['through']}. Sorted by recent activity.</p>")
    body = "".join(
        f'<tr><th scope="row"><a href="{slug(n)}/">{esc(n)}</a></th><td>{s["recent"]:,}</td><td>{s["permits"]:,}</td><td>{s["wells"]:,}</td></tr>'
        for n, s in rows)
    out.append(f'<div class="tbl" tabindex="0" role="region" aria-label="Counties by recent activity"><table class="wide"><thead><tr><th scope="col">County</th><th scope="col">Completions {span}</th>'
               f'<th scope="col">Permits not yet completed</th><th scope="col">Completions since {ctx["min_year"]}</th></tr></thead><tbody>{body}</tbody></table></div>')
    out.append(FOOT.format(up=up))
    return "".join(out)


def sitemap(names, updated):
    urls = [(f"{SITE}/", "weekly", "1.0"), (f"{SITE}/exchange/", "monthly", "0.6"), (f"{SITE}/county/", "monthly", "0.7")]
    urls += [(f"{SITE}/county/{slug(n)}/", "monthly", "0.5") for n in names]
    urls.append((f"{SITE}/legal.html", "yearly", "0.2"))
    body = "".join(f"  <url>\n    <loc>{u}</loc>\n    <lastmod>{updated}</lastmod>\n    <changefreq>{f}</changefreq>\n    <priority>{p}</priority>\n  </url>\n" for u, f, p in urls)
    return f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n{body}</urlset>\n'


def main():
    index, counties = load()
    # Completion dates after the data date are typos in the source; ignore them.
    latest = max(w["date"] for c in counties for s in c["sections"].values() for w in s.get("w", [])
                 if w.get("date") and w["date"] <= index["updated"])
    last_year = int(latest[:4])
    ctx = {"updated": long_date(index["updated"]), "min_year": index.get("minYear", 2010), "last_year": last_year,
           "recent_from": last_year - 2, "through": f"{MONTHS[int(latest[5:7]) - 1]} {latest[:4]}"}
    OUT.mkdir(exist_ok=True)
    rows = []
    for c in counties:
        name = county_name(c["name"])
        s = summarize(c, ctx["recent_from"], index["updated"])
        d = OUT / slug(name)
        d.mkdir(exist_ok=True)
        (d / "index.html").write_text(county_page(c, s, ctx))
        rows.append((name, s))
    rows.sort(key=lambda r: (-(r[1]["recent"] + r[1]["permits"]), r[0]))
    (OUT / "index.html").write_text(index_page(rows, ctx))
    (ROOT / "sitemap.xml").write_text(sitemap([n for n, _ in sorted(rows)], index["updated"]))
    print(f"Built {len(rows)} county pages (data {index['updated']}, completions through {ctx['through']}).")


if __name__ == "__main__":
    main()
