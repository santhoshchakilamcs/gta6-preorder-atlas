"""Rolling-origin backtest of every model on every segment.

For each segment and fold the model sees only data before the fold's start, forecasts the next
HORIZON days, and is scored against what actually happened. Results go to
server/data/forecasts.json (served by the API) and ml/results/leaderboard.csv.

    python ml/run.py                # all segments
    python ml/run.py --quick        # all-markets segment only, for a fast check
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import duckdb
import numpy as np
import pandas as pd
from joblib import Parallel, delayed

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from data import Segment, calendar_features, load_official_target, load_series, segments  # noqa: E402
from models import MODELS, Forecast, feature_names  # noqa: E402

DB = Path(os.environ.get("ATLAS_DB", HERE.parent / "server" / "data" / "atlas.duckdb"))
OUT = HERE.parent / "server" / "data" / "forecasts.json"
HORIZON = 28
N_FOLDS = 4
MIN_UNITS = 10_000  # skip segments too sparse to forecast meaningfully
COMPONENT_FAMILIES = {"Statistical", "Machine learning"}


def clean(o):
    """JSON has no NaN or Infinity: turn non-finite numbers into null."""
    if isinstance(o, float):
        return o if np.isfinite(o) else None
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    return o


def folds(index: pd.DatetimeIndex) -> list[dict]:
    end = index.max()
    out = []
    for k in range(N_FOLDS, 0, -1):
        test_end = end - pd.Timedelta(days=HORIZON * (k - 1))
        test_start = test_end - pd.Timedelta(days=HORIZON - 1)
        out.append({"start": test_start, "end": test_end})
    for i, f in enumerate(out):
        rng = f"{f['start']:%b %-d} – {f['end']:%b %-d}"
        f["id"] = f"f{i + 1}"
        f["label"] = f"Release run-up · {rng}" if i == len(out) - 1 else f"Fold {i + 1} · {rng}"
    return out


def score(actual: np.ndarray, fc: Forecast, train: np.ndarray) -> dict:
    a, p = actual, fc.mean
    err = p - a
    scale = np.mean(np.abs(train[7:] - train[:-7])) or 1.0
    nz = a > 0
    m = {
        "mae": float(np.mean(np.abs(err))),
        "rmse": float(np.sqrt(np.mean(err ** 2))),
        "mape": float(np.mean(np.abs(err[nz]) / a[nz]) * 100) if nz.any() else None,
        "smape": float(np.mean(2 * np.abs(err) / (np.abs(a) + np.abs(p) + 1e-9)) * 100),
        "mase": float(np.mean(np.abs(err)) / scale),
        "bias": float(err.sum() / (a.sum() or 1) * 100),
        "coverage": float(np.mean((a >= fc.lo) & (a <= fc.hi)) * 100) if fc.lo is not None else None,
    }
    return m


def run_segment(seg: Segment) -> tuple[str, dict] | None:
    con = duckdb.connect(str(DB), read_only=True)
    y = load_series(con, seg)
    if y.sum() < MIN_UNITS:
        return None
    X = calendar_features(con, y.index)
    target = load_official_target(con, seg)
    con.close()

    fl = folds(y.index)
    forecasts: dict[str, dict] = {m.id: {} for m in MODELS}
    metrics: dict[str, dict] = {m.id: {"folds": {}, "fitSeconds": 0.0} for m in MODELS}
    importance = None

    for f in fl:
        train = y[y.index < f["start"]]
        test = y[(y.index >= f["start"]) & (y.index <= f["end"])]
        h = len(test)
        produced: dict[str, Forecast] = {}
        for spec in MODELS:
            if spec.fn is None:
                continue
            t0 = time.perf_counter()
            try:
                keep = {} if spec.id == "lgbm" and seg.kind == "all" else None
                if keep is not None:
                    from models import _recursive, lightgbm
                    fc = _recursive(lightgbm, keep=keep)(train, X, h)
                    model = keep["model"]
                    importance = sorted(
                        ({"feature": n, "gain": float(g)} for n, g in zip(feature_names(X), model.booster_.feature_importance("gain"))),
                        key=lambda r: -r["gain"])[:12]
                else:
                    fc = spec.fn(train, X, h)
            except Exception as e:  # a model failing on one fold should not sink the run
                print(f"  ! {seg.id} {spec.id} {f['id']}: {type(e).__name__}: {e}", file=sys.stderr)
                continue
            metrics[spec.id]["fitSeconds"] += time.perf_counter() - t0
            produced[spec.id] = fc

        comps = [fc.mean for sid, fc in produced.items() if next(m for m in MODELS if m.id == sid).family in COMPONENT_FAMILIES]
        if comps:
            produced["ensemble"] = Forecast(np.median(np.vstack(comps), axis=0))
        if target is not None:
            recent = train.index[-28:]
            ratio = train[recent].sum() / max(1.0, target.reindex(recent).fillna(0).sum())
            produced["target"] = Forecast(target.reindex(test.index).fillna(0).to_numpy() * ratio)

        base_mae = float(np.mean(np.abs(produced["snaive"].mean - test.to_numpy())))
        for mid, fc in produced.items():
            sc = score(test.to_numpy(), fc, train.to_numpy())
            sc["skill"] = (1 - sc["mae"] / base_mae) * 100 if base_mae else None
            metrics[mid]["folds"][f["id"]] = sc
            forecasts[mid][f["id"]] = {
                "mean": np.round(fc.mean, 1).tolist(),
                "lo": None if fc.lo is None else np.round(fc.lo, 1).tolist(),
                "hi": None if fc.hi is None else np.round(fc.hi, 1).tolist(),
                "absErr": np.round(np.abs(fc.mean - test.to_numpy()), 1).tolist(),
            }

    for mid, m in metrics.items():
        fs = list(m["folds"].values())
        if not fs:
            continue
        m["avg"] = {k: (float(np.mean([x[k] for x in fs])) if all(x[k] is not None for x in fs) else None) for k in fs[0]}
        m["fitSeconds"] = round(m["fitSeconds"], 3)
    # Pooled skill: 1 − (model MAE ÷ seasonal-naive MAE) over all folds, so no single easy fold dominates.
    base = metrics["snaive"].get("avg", {}).get("mae")
    for m in metrics.values():
        if "avg" in m and base:
            m["avg"]["skill"] = (1 - m["avg"]["mae"] / base) * 100
        errs = [forecasts[mid][fid]["absErr"] for fid in forecasts[mid]]
        m["horizonMae"] = np.round(np.mean(np.array(errs), axis=0), 1).tolist()

    result = {
        "actual": [{"date": f"{d:%Y-%m-%d}", "u": float(v)} for d, v in y.items()],
        "target": None if target is None else [{"date": f"{d:%Y-%m-%d}", "t": float(v)} for d, v in target.items()],
        "forecasts": {k: v for k, v in forecasts.items() if v},
        "metrics": {k: v for k, v in metrics.items() if v["folds"]},
        "importance": importance,
    }
    print(f"  ✓ {seg.label}", file=sys.stderr, flush=True)
    return seg.id, result


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--jobs", type=int, default=min(8, os.cpu_count() or 2))
    args = ap.parse_args()
    if not DB.exists():
        sys.exit(f"No database at {DB}. Run `npm run ingest` first.")

    con = duckdb.connect(str(DB), read_only=True)
    segs = segments(con)
    idx = load_series(con, segs[0]).index
    con.close()
    if args.quick:
        segs = segs[:1]
    fl = folds(idx)
    t0 = time.perf_counter()
    print(f"Backtesting {len(MODELS)} models × {len(segs)} segments × {N_FOLDS} folds of {HORIZON} days", file=sys.stderr)
    done = Parallel(n_jobs=args.jobs)(delayed(run_segment)(s) for s in segs)
    results = dict(r for r in done if r)

    out = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "horizon": HORIZON,
        "folds": [{"id": f["id"], "label": f["label"], "start": f"{f['start']:%Y-%m-%d}", "end": f"{f['end']:%Y-%m-%d}"} for f in fl],
        "models": [{"id": m.id, "name": m.name, "family": m.family, "description": m.description} for m in MODELS],
        "segments": [{"id": s.id, "label": s.label, "kind": s.kind} for s in segs if s.id in results],
        "results": results,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(clean(out), separators=(",", ":"), allow_nan=False))
    tmp.replace(OUT)

    rows = []
    for sid, r in results.items():
        for mid, m in r["metrics"].items():
            rows.append({"segment": sid, "model": mid, **{k: v for k, v in m["avg"].items()}, "fit_seconds": m["fitSeconds"]})
    lb = pd.DataFrame(rows)
    (HERE / "results").mkdir(exist_ok=True)
    lb.to_csv(HERE / "results" / "leaderboard.csv", index=False)
    print(f"Done in {time.perf_counter() - t0:.0f}s → {OUT.relative_to(HERE.parent)}", file=sys.stderr)
    print(lb[lb.segment == "all"].sort_values("mase")[["model", "mase", "skill", "mae", "smape", "bias", "coverage", "fit_seconds"]].round(2).to_string(index=False))


if __name__ == "__main__":
    main()
