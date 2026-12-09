#!/usr/bin/env python3
"""Build the sample data behind the MineralCalc Exchange demo (exchange/index.html).

Everything this script writes is invented: tract IDs, wells, operators, test rates,
permits and title status. Nothing comes from OCC filings or any data service. The
only real things are county names and formation names, used so the demo reads like
Oklahoma.

The numbers are then priced with the same model the page describes under
"How prices are set": a hyperbolic decline from each well's test rate, illustrative
oil and gas prices, Oklahoma severance, a 12% discount rate and a value per NMA for
undrilled permits.

Run:  python3 tools/build_exchange_demo.py   (rewrites the POOLS and M lines in place)
"""
import json
import random
import re
from pathlib import Path

PAGE = Path(__file__).resolve().parent.parent / "exchange" / "index.html"

# ---------- model (mirrors the methodology table on the page) ----------
DI = 0.10                              # initial monthly decline, b = 1
TERM = 1 - 0.92 ** (1 / 12)            # 8% a year once the decline flattens
T_SW = (1 / TERM - 1) / DI             # month where the hyperbolic decline reaches the terminal rate
DISC = 0.12                            # annual discount rate
OIL_PRICE, GAS_PRICE = 70.00, 3.00     # illustrative, $/bbl and $/mcf
OIL_R, GAS_R = 0.95, 0.85              # realized share of the posted price
FIRST_MONTH = 0.60                     # first month's average rate as a share of the test rate
END = (2026, 9)                        # last production month in the sample
SEED = 20261209


def mi(y, m):
    return y * 12 + m - 1


def ym(i):
    return f"{i // 12}-{i % 12 + 1:02d}"


END_I = mi(*END)
DM = (1 + DISC) ** (1 / 12)


def qf(t):
    if t < 0:
        return 0.0
    if t <= T_SW:
        return 1 / (1 + DI * t)
    return (1 / (1 + DI * T_SW)) * (1 - TERM) ** (t - T_SW)


def well_month(w, m):
    """Gross value of one well's production in absolute month m, after severance and excise taxes (before royalty share)."""
    t = m - w["t0"]
    if t < 0 or not w["active"]:
        return 0.0
    f = qf(t)
    tax = 0.05 if t < 36 else 0.07
    gross = (30.4 * FIRST_MONTH * w["oil"] * f * OIL_PRICE * OIL_R +
             30.4 * FIRST_MONTH * w["gas"] * f * GAS_PRICE * GAS_R)
    return gross * (1 - tax - 0.00095)


def undev(n):
    return 250 if n == 0 else 750 if n < 5 else 1500 if n < 15 else 2000


ROY = {"1/8": 0.125, "3/16": 0.1875, "1/5": 0.2, "1/4": 0.25}
ABBR = {"Grady": "GRD", "McClain": "MCL", "Garvin": "GAR", "Kingfisher": "KFR", "Canadian": "CAN",
        "Blaine": "BLA", "Hughes": "HUG", "Pittsburg": "PIT", "Dewey": "DEW", "Custer": "CUS", "Ellis": "ELL"}

# ---------- invented pools ----------
POOLS = [
    dict(tk="SCPX", name="SCOOP Core Royalty Pool", basin="SCOOP", stage="Producing", target=12,
         desc="Producing royalty interests under horizontal Woodford, Sycamore and Springer wells in the SCOOP.",
         fms=["Woodford", "Sycamore", "Springer"], ops=["Operator A", "Operator B", "Operator C"],
         oil=(250, 650), gas=(1500, 4500), wells=(2, 5), age=(8, 54), permits=(0, 8),
         tracts=[("Grady", 72.5, "1/4", "Verified"), ("McClain", 48.2, "3/16", "Verified"), ("Garvin", 63.5, "1/5", "Verified"),
                 ("Grady", 59.1, "1/8", "Verified"), ("McClain", 170.2, "1/5", "Curative pending")]),
    dict(tk="STKX", name="STACK Meramec Royalty Pool", basin="STACK", stage="Producing", target=15,
         desc="Producing royalty interests in the Meramec and Woodford across the STACK, weighted to multi-well units.",
         fms=["Meramec", "Woodford", "Osage"], ops=["Operator D", "Operator E", "Operator F"],
         oil=(250, 600), gas=(900, 2800), wells=(3, 6), age=(10, 60), permits=(0, 6),
         tracts=[("Kingfisher", 98.3, "1/4", "Verified"), ("Kingfisher", 130.4, "3/16", "Verified"), ("Canadian", 333.1, "3/16", "Verified"),
                 ("Canadian", 52.7, "1/8", "Verified"), ("Blaine", 41.3, "1/5", "Curative pending")]),
    dict(tk="ARKX", name="Arkoma Gas Royalty Pool", basin="Arkoma", stage="Producing", target=6,
         desc="Gas-weighted royalty interests in the Arkoma Woodford. Higher current yield, more exposed to gas prices.",
         fms=["Woodford", "Mayes"], ops=["Operator G", "Operator H"],
         oil=(0, 8), gas=(3500, 8500), wells=(2, 4), age=(12, 72), permits=(0, 0),
         tracts=[("Hughes", 77.0, "3/16", "Verified"), ("Hughes", 79.5, "1/5", "Verified"), ("Pittsburg", 70.6, "1/4", "Verified"),
                 ("Pittsburg", 119.7, "1/5", "Verified")]),
    dict(tk="ANDX", name="Western Anadarko Royalty Pool", basin="Anadarko", stage="Producing", target=14,
         desc="Mixed oil and gas royalty interests across the western Anadarko shelf: Cleveland, Tonkawa and Cherokee targets.",
         fms=["Cleveland", "Tonkawa", "Cherokee", "Marmaton"], ops=["Operator J", "Operator K", "Operator L"],
         oil=(60, 260), gas=(900, 3200), wells=(2, 5), age=(6, 60), permits=(0, 2),
         tracts=[("Dewey", 166.4, "3/16", "Verified"), ("Custer", 172.1, "1/5", "Verified"), ("Dewey", 71.5, "1/8", "Verified"),
                 ("Ellis", 333.5, "1/8", "Verified"), ("Ellis", 180.8, "1/8", "Curative pending")]),
    dict(tk="PRMX", name="Permit-Stage Acreage Pool", basin="Statewide", stage="Pre-production", target=8,
         desc="Mineral acres in sections with permits filed but no completions yet. Little income today; value depends on wells actually being drilled.",
         fms=["Woodford", "Sycamore", "Hunton", "Meramec"], ops=["Operator A", "Operator E", "Operator M"],
         oil=(0, 0), gas=(0, 0), wells=(0, 0), age=(0, 0), permits=(10, 20),
         tracts=[("Canadian", 60.2, "1/8", "Verified"), ("Garvin", 171.4, "1/5", "Verified"), ("Grady", 38.1, "1/8", "Verified"),
                 ("Canadian", 80.9, "1/8", "Verified"), ("Garvin", 55.0, "1/5", "Curative pending")]),
]


def county_xy(map_counties, name):
    for c in map_counties:
        if c["n"] == name:
            return c["x"], c["y"]
    raise KeyError(name)


def build(map_counties):
    rnd = random.Random(SEED)
    used_ids = set()
    win = list(range(END_I - 11, END_I + 1))
    out = []
    for spec in POOLS:
        tracts = []
        for county, nma, roy, title in spec["tracts"]:
            while True:
                tid = f"{ABBR[county]}-{rnd.randint(10, 99)}"
                if tid not in used_ids:
                    used_ids.add(tid)
                    break
            nwells = rnd.randint(*spec["wells"])
            wells = []
            for k in range(nwells):
                age = rnd.randint(*spec["age"])
                t0 = END_I - age
                w = dict(n=f"{tid.replace('-', ' ')}-{k + 1}H", op=rnd.choice(spec["ops"]), fm=rnd.choice(spec["fms"]),
                         d=f"{ym(t0 - 1)}-{rnd.randint(1, 28):02d}",
                         oil=round(rnd.uniform(*spec["oil"])), gas=round(rnd.uniform(*spec["gas"])),
                         x=rnd.choice([1, 1, 0.5]), active=True, t0=t0)
                wells.append(w)
            wells.sort(key=lambda w: w["d"], reverse=True)
            if nwells >= 4 and rnd.random() < 0.35:      # the oldest well has stopped producing
                wells[-1]["active"] = False
            np_ = rnd.randint(*spec["permits"])
            permits = [dict(n=f"{tid.replace('-', ' ')}-{nwells + j + 1}H", op=rnd.choice(spec["ops"]), fm=rnd.choice(spec["fms"]),
                            d=f"2026-{rnd.randint(1, 11):02d}-{rnd.randint(1, 28):02d}") for j in range(min(np_, 3))]

            per = ROY[roy] / 640
            month = lambda m: sum(well_month(w, m) * w["x"] for w in wells) * per * nma
            inc12 = sum(month(m) for m in win)
            next12 = sum(month(END_I + k) for k in range(1, 13))
            pdp = sum(month(END_I + k) / DM ** k for k in range(1, 241))
            und = undev(np_) * nma
            cx, cy = county_xy(map_counties, county)
            tracts.append(dict(
                str=tid, county=county, nma=nma, roy=roy, title=title, nw=len(wells), np=np_,
                wells=[{k: v for k, v in w.items() if k != "t0"} for w in wells], permits=permits,
                x=round(cx + rnd.uniform(-7, 7), 1), y=round(cy + rnd.uniform(-6, 6), 1),
                inc12=round(inc12, 2), modeled12=0, next12=round(next12, 2),
                pdp=round(pdp), und=round(und), val=round(pdp + und),
                perNma=round((pdp + und) / nma, 2), incNma=round(next12 / nma, 2),
                _month=[month(m) for m in win]))
        val = sum(t["val"] for t in tracts)
        units = max(1000, round(val / spec["target"] / 1000) * 1000)
        pay = [round(sum(t["_month"][i] for t in tracts) / units, 5) for i in range(12)]
        for t in tracts:
            del t["_month"]
        out.append(dict(tk=spec["tk"], name=spec["name"], basin=spec["basin"], stage=spec["stage"], desc=spec["desc"],
                        units=units, price=round(val / units, 2), dist=round(sum(t["next12"] for t in tracts) / 12 / units, 5),
                        tracts=tracts, val=val, pdp=sum(t["pdp"] for t in tracts), und=sum(t["und"] for t in tracts),
                        inc12=round(sum(t["inc12"] for t in tracts), 2), next12=round(sum(t["next12"] for t in tracts), 2), pay=pay))
    model = dict(DI=DI, TERM=TERM, T_SW=T_SW, disc=DISC, oil=OIL_PRICE, gas=GAS_PRICE, OIL_R=OIL_R, GAS_R=GAS_R,
                 first=FIRST_MONTH, end=ym(END_I), win=[ym(m) for m in win], payWin=[ym(m + 2) for m in win])
    return out, model


def main():
    html = PAGE.read_text()
    m = re.search(r"^const MAP = (.*);$", html, re.M)
    pools, model = build(json.loads(m.group(1))["c"])
    html, n1 = re.subn(r"^const POOLS = .*;$", lambda _: "const POOLS = " + json.dumps(pools, separators=(",", ":")) + ";", html, flags=re.M)
    html, n2 = re.subn(r"^const M = .*;$", lambda _: "const M = " + json.dumps(model, separators=(",", ":")) + ";", html, flags=re.M)
    assert n1 == 1 and n2 == 1, (n1, n2)
    PAGE.write_text(html)
    for p in pools:
        nma = sum(t["nma"] for t in p["tracts"])
        print(f"{p['tk']}: {len(p['tracts'])} tracts, {nma:.1f} NMA, value ${p['val']:,} (${p['val'] / nma:,.0f}/NMA), "
              f"{p['units']:,} units at ${p['price']:.2f}, next 12 mo ${p['next12']:,.0f} ({p['next12'] / p['val']:.1%} yield)")
        for t in p["tracts"]:
            print(f"   {t['str']:7} {t['county']:10} {t['nma']:6.1f} NMA {t['roy']:>4}  wells {t['nw']} permits {t['np']:2}  ${t['perNma']:>8,.0f}/NMA  yield {t['next12'] / t['val'] if t['val'] else 0:.1%}")


if __name__ == "__main__":
    main()
