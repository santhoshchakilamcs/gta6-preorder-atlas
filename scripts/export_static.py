"""Pack the DuckDB database into a compact file the browser can query without a server.

The daily table (2.5M rows) is stored column by column as little-endian typed arrays:
  day u16 · country u8 · platform×edition u8 · retailer×channel u16 · units u16 · txns u8 · cancel-rate code u16
Revenue and VAT are units × a per (country, platform, edition) price, so they are rebuilt in the browser.
Small tables, dictionaries and an hour-of-day cube go into meta.json.

    ml/.venv/bin/python scripts/export_static.py   → client/static-data/{rows.json, meta.json}

rows.json is a JSON array of base64 strings, one per line: the gzipped column blob in 1 MB pieces.
It is text rather than a .gz file so a static host can review and serve it like any other data file.
"""
import base64, gzip, json, sys
from pathlib import Path
import duckdb, numpy as np

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "client" / "static-data"
OUT.mkdir(exist_ok=True)
con = duckdb.connect(str(ROOT / "server/data/atlas.duckdb"), read_only=True)
q = lambda s: con.execute(s).fetchall()

dates = [str(r[0]) for r in q("SELECT DISTINCT date FROM daily ORDER BY 1")]
countries = q("SELECT iso3, name, region, gamers, console_pct, vat_pct, potential, potential_cat FROM countries ORDER BY iso3")
iso = [c[0] for c in countries]
platforms = [r[0] for r in q("SELECT platform FROM daily GROUP BY 1 ORDER BY sum(units) DESC")]
editions = [r[0] for r in q("SELECT edition FROM daily GROUP BY 1 ORDER BY CASE WHEN edition LIKE 'Standard%' THEN 1 WHEN edition LIKE 'Deluxe%' THEN 2 ELSE 3 END")]
retailers = q("SELECT name, type, sales_channel FROM retailers ORDER BY name")
channels = q("SELECT name, type FROM channels ORDER BY name")
rc = q("SELECT retailer, channel FROM daily GROUP BY 1, 2 ORDER BY 1, 2")
rates = [r[0] for r in q("SELECT DISTINCT round(cancelled / units, 6) FROM daily ORDER BY 1")]

def idx_sql(col, values):
    return "CASE " + " ".join(f"WHEN {col} = '{v.replace(chr(39), chr(39)*2)}' THEN {i}" for i, v in enumerate(values)) + " END"

rn = [r[0] for r in retailers]; cn = [c[0] for c in channels]
rc_case = "CASE " + " ".join(f"WHEN retailer = '{r.replace(chr(39), chr(39)*2)}' AND channel = '{c}' THEN {i}" for i, (r, c) in enumerate(rc)) + " END"
rate_case = f"list_position({rates}::DOUBLE[], round(cancelled / units, 6)) - 1"

df = con.execute(f"""
  SELECT datediff('day', DATE '{dates[0]}', date) AS d, {idx_sql('iso3', iso)} AS c,
         {idx_sql('platform', platforms)} * {len(editions)} + {idx_sql('edition', editions)} AS pe,
         {rc_case} AS rc, units AS u, txns AS t, {rate_case} AS x
  FROM daily ORDER BY d, c, pe, rc""").fetchnumpy()
for k in df:
    assert not np.isnan(df[k].astype(float)).any(), k
cols = [("d", np.uint16), ("c", np.uint8), ("pe", np.uint8), ("rc", np.uint16), ("u", np.uint16), ("t", np.uint8), ("x", np.uint16)]
n = len(df["d"])
blob = b"".join(df[k].astype(t).tobytes() for k, t in cols)

# Per (country, platform×edition) unit price and VAT, from revenue ÷ units.
pr = q(f"SELECT {idx_sql('iso3', iso)}, {idx_sql('platform', platforms)} * {len(editions)} + {idx_sql('edition', editions)}, "
       "any_value(revenue / units), any_value(vat / units) FROM daily GROUP BY 1, 2")
price = [0.0] * (len(iso) * len(platforms) * len(editions)); vatu = list(price)
for c, pe, p, v in pr:
    price[c * len(platforms) * len(editions) + pe] = round(p, 6); vatu[c * len(platforms) * len(editions) + pe] = round(v, 6)

# Hour-of-day cube from the transaction file. It has no date or retailer axis, so in the browser the
# hourly chart follows the country, platform, edition and channel filters only.
hours = q(f"SELECT hour, {idx_sql('iso3', iso)}, {idx_sql('platform', platforms)} * {len(editions)} + {idx_sql('edition', editions)}, "
          f"{idx_sql('channel', cn)}, count(*), sum(units) FROM txns GROUP BY ALL")
cday = q(f"SELECT datediff('day', DATE '{dates[0]}', date), {idx_sql('iso3', iso)}, target, generated FROM country_day ORDER BY 1, 2")

meta = {
  "n": n, "cols": [[k, np.dtype(t).name] for k, t in cols], "date0": dates[0], "ndays": len(dates),
  "countries": [{"iso3": c[0], "name": c[1], "region": c[2], "gamers": c[3], "consolePct": c[4], "vatPct": c[5], "potential": c[6], "potentialCat": c[7]} for c in countries],
  "platforms": platforms, "editions": editions,
  "retailers": [{"name": r[0], "type": r[1], "salesChannel": r[2]} for r in retailers],
  "channels": [{"name": c[0], "type": c[1]} for c in channels],
  "rc": [[rn.index(r), cn.index(c)] for r, c in rc],
  "rates": rates, "price": price, "vat": vatu,
  "pricing": [{"iso3": r[0], "name": r[1], "region": r[2], "edition": r[3], "finalPrice": r[4], "vatAmount": r[5]} for r in q("SELECT iso3, name, region, edition, final_price, vat_amount FROM pricing")],
  "campaigns": [{"name": r[0], "type": r[1], "start": str(r[2]), "end": str(r[3]), "intensity": r[4], "reach": r[5], "engagementPct": r[6]} for r in q("SELECT name, type, start_date, end_date, intensity, reach, engagement_pct FROM campaigns ORDER BY start_date")],
  "events": [{"name": r[0], "type": r[1], "date": str(r[2]), "attention": r[3], "impact": r[4]} for r in q("SELECT name, type, date, attention, impact FROM events ORDER BY date")],
  "windows": [{"name": r[0], "start": str(r[1]), "end": str(r[2]), "phase": r[3]} for r in q("SELECT name, start_date, end_date, phase FROM windows ORDER BY start_date")],
  "hours": [list(r) for r in hours],
  "countryDay": [[r[0], r[1], round(r[2], 3), round(r[3], 3)] for r in cday],
}
gz = gzip.compress(blob, 9)
chunks = [base64.b64encode(gz[i:i + 1_000_000]).decode() for i in range(0, len(gz), 1_000_000)]
(OUT / "rows.json").write_text("[\n" + ",\n".join(json.dumps(c) for c in chunks) + "\n]\n")
(OUT / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))
for old in ("atlas.bin.gz", "meta.json.gz"):
    (OUT / old).unlink(missing_ok=True)
print(f"{n:,} rows · {len(blob)/1e6:.1f} MB raw → {len(gz)/1e6:.1f} MB gzip → rows.json {(OUT/'rows.json').stat().st_size/1e6:.1f} MB · meta.json {(OUT/'meta.json').stat().st_size/1e6:.1f} MB")
