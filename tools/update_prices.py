#!/usr/bin/env python3
"""Refresh MineralCalc's default commodity prices from FRED.

Writes data/prices.json with the trailing 30-calendar-day average of the daily
WTI crude (DCOILWTICO) and Henry Hub natural gas (DHHNGSP) spot prices. The
calculator uses these as its starting price so the default never goes stale;
users still override it with the realized price on their own check stub.

FRED data is published by the Federal Reserve Bank of St. Louis from EIA source
series and is in the public domain.
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import json
import pathlib
import sys
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "prices.json"
SERIES = {
    "oil": ("DCOILWTICO", "WTI crude, Cushing OK", "$/bbl"),
    "gas": ("DHHNGSP", "Henry Hub natural gas", "$/MMBtu"),
}
WINDOW_DAYS = 30


def fetch(series_id: str, start: dt.date) -> list[tuple[dt.date, float]]:
    url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}&cosd={start.isoformat()}"
    req = urllib.request.Request(url, headers={"User-Agent": "mineralcalc-price-refresh"})
    with urllib.request.urlopen(req, timeout=60) as r:
        rows = list(csv.reader(io.StringIO(r.read().decode("utf-8"))))
    out = []
    for row in rows[1:]:
        if len(row) < 2 or row[1] in ("", "."):
            continue
        try:
            out.append((dt.date.fromisoformat(row[0]), float(row[1])))
        except ValueError:
            continue
    return out


def main() -> int:
    today = dt.date.today()
    result = {"updated": today.isoformat(), "windowDays": WINDOW_DAYS, "source": "FRED (EIA spot prices)"}
    for key, (sid, label, unit) in SERIES.items():
        obs = fetch(sid, today - dt.timedelta(days=90))
        if not obs:
            print(f"no data for {sid}", file=sys.stderr)
            return 1
        last = obs[-1][0]
        window = [v for d, v in obs if d > last - dt.timedelta(days=WINDOW_DAYS)]
        avg = sum(window) / len(window)
        result[key] = {
            "series": sid, "label": label, "unit": unit,
            "average": round(avg, 2), "latest": round(obs[-1][1], 2),
            "asOf": last.isoformat(), "observations": len(window),
        }
        print(f"{sid}: {len(window)} obs to {last}, avg {avg:.2f}, latest {obs[-1][1]:.2f}")
    OUT.write_text(json.dumps(result, indent=1) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
