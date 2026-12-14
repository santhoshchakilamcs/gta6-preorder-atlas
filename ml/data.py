"""Series extraction and calendar features for the forecasting backtests.

Every feature here is something a planner would know in advance: the calendar, the release date,
scheduled release events, the marketing campaign plan and the demand-window plan. Columns that are
generated from realised demand (Daily_Market_Factor, Combined_Demand_Factor, Generated units) are
deliberately not used, because they would leak the answer into the forecast.
"""
from __future__ import annotations

from dataclasses import dataclass

import duckdb
import numpy as np
import pandas as pd

RELEASE = pd.Timestamp("2026-08-08")
PREORDER_OPEN = pd.Timestamp("2026-01-01")
INTENSITY = {"Medium": 1, "High": 2, "Very High": 3}


@dataclass(frozen=True)
class Segment:
    id: str
    label: str
    kind: str  # all | platform | region | edition
    value: str | None = None


def segments(con: duckdb.DuckDBPyConnection) -> list[Segment]:
    out = [Segment("all", "All markets", "all")]
    for kind, col, order in (("platform", "platform", "sum(units) DESC"), ("region", "region", "sum(units) DESC"), ("edition", "edition", "sum(units) DESC")):
        for (v,) in con.execute(f"SELECT {col} FROM daily GROUP BY 1 ORDER BY {order}").fetchall():
            out.append(Segment(f"{kind}:{v}", v, kind, v))
    return out


def load_series(con: duckdb.DuckDBPyConnection, seg: Segment) -> pd.Series:
    where, params = ("", [])
    if seg.kind != "all":
        where, params = (f"WHERE {seg.kind} = ?", [seg.value])
    df = con.execute(f"SELECT date, sum(units) AS u FROM daily {where} GROUP BY 1 ORDER BY 1", params).df()
    s = df.set_index(pd.to_datetime(df["date"]))["u"].astype(float)
    full = pd.date_range(s.index.min(), s.index.max(), freq="D")
    return s.reindex(full, fill_value=0.0).rename("y")


def load_official_target(con: duckdb.DuckDBPyConnection, seg: Segment) -> pd.Series | None:
    """The dataset's own daily preorder targets: a planning forecast to benchmark against.
    Targets exist per country-day, so they cover the all-markets and region segments only."""
    if seg.kind not in ("all", "region"):
        return None
    where, params = ("", [])
    if seg.kind == "region":
        where, params = ("WHERE region = ?", [seg.value])
    df = con.execute(f"SELECT date, sum(target) AS t FROM country_day {where} GROUP BY 1 ORDER BY 1", params).df()
    return df.set_index(pd.to_datetime(df["date"]))["t"].astype(float)


def calendar_features(con: duckdb.DuckDBPyConnection, index: pd.DatetimeIndex) -> pd.DataFrame:
    events = con.execute("SELECT date, impact FROM events").df()
    camps = con.execute("SELECT start_date, end_date, intensity, reach FROM campaigns").df()
    wins = con.execute("SELECT name, start_date, end_date FROM windows ORDER BY start_date").df()

    f = pd.DataFrame(index=index)
    f["dow"] = index.dayofweek
    f["is_weekend"] = (f["dow"] >= 5).astype(int)
    dtr = np.clip(np.asarray((RELEASE - index).days), 0, None)
    f["days_to_release"] = dtr
    f["log_days_to_release"] = np.log1p(dtr)
    f["final_30_days"] = (dtr <= 30).astype(int)
    f["preorders_open"] = (index >= PREORDER_OPEN).astype(int)

    # Release events: an impulse on the day plus an exponentially decaying after-effect.
    ev_day = pd.Series(0.0, index=index)
    decay = pd.Series(0.0, index=index)
    for d, impact in zip(pd.to_datetime(events["date"]), events["impact"]):
        if d in ev_day.index:
            ev_day[d] = max(ev_day[d], impact)
        lag = (index - d).days
        decay += np.where(lag >= 0, (impact - 1) * np.exp(-lag / 4.0), 0.0)
    f["event_day_impact"] = ev_day.values
    f["event_decay"] = decay.values

    # Marketing plan: how many campaigns are live, how intense, and their combined reach.
    cc = np.zeros(len(index)); ci = np.zeros(len(index)); reach = np.zeros(len(index))
    for s, e, inten, r in zip(pd.to_datetime(camps["start_date"]), pd.to_datetime(camps["end_date"]), camps["intensity"], camps["reach"]):
        on = (index >= s) & (index <= e)
        cc += on
        ci = np.maximum(ci, on * INTENSITY.get(inten, 0))
        reach += on * r
    f["campaigns_live"] = cc
    f["campaign_intensity"] = ci
    f["campaign_reach_m"] = reach / 1e6

    # Demand-window plan as an ordinal phase index.
    phase = np.zeros(len(index))
    for i, (s, e) in enumerate(zip(pd.to_datetime(wins["start_date"]), pd.to_datetime(wins["end_date"]))):
        phase[(index >= s) & (index <= e)] = i
    f["window_phase"] = phase
    return f


EXOG_STAT = ["log_days_to_release", "final_30_days", "preorders_open", "event_decay", "campaign_intensity"]
