"""The model zoo. Every model takes the training history plus the full calendar-feature frame and
returns an h-step forecast for the days after the training cut-off.

Most models work on log1p(units): preorder demand is multiplicative (spikes, ramps), and the log
keeps forecasts positive after the inverse transform.
"""
from __future__ import annotations

import logging
import warnings
from dataclasses import dataclass
from typing import Callable

import numpy as np
import pandas as pd

from data import EXOG_STAT

warnings.filterwarnings("ignore")
for name in ("cmdstanpy", "prophet"):
    logging.getLogger(name).setLevel(logging.ERROR)

ALPHA = 0.2  # 80% prediction intervals


@dataclass
class Forecast:
    mean: np.ndarray
    lo: np.ndarray | None = None
    hi: np.ndarray | None = None


@dataclass(frozen=True)
class ModelSpec:
    id: str
    name: str
    family: str  # Baseline | Statistical | Machine learning | Ensemble | Benchmark
    description: str
    fn: Callable[[pd.Series, pd.DataFrame, int], Forecast] | None


def _log(y: pd.Series) -> pd.Series:
    z = np.log1p(y.clip(lower=0))
    z.index = pd.DatetimeIndex(z.index, freq="D")
    return z


def _exp(a) -> np.ndarray:
    return np.clip(np.expm1(np.asarray(a, dtype=float)), 0, None)


# ---------------- Baselines (raw scale) ----------------

def naive(y, _X, h):
    return Forecast(np.repeat(y.iloc[-1], h))


def seasonal_naive(y, _X, h):
    return Forecast(np.resize(y.iloc[-7:].to_numpy(), h))


def moving_average(y, _X, h):
    return Forecast(np.repeat(y.iloc[-7:].mean(), h))


def drift(y, _X, h):
    slope = (y.iloc[-1] - y.iloc[0]) / max(1, len(y) - 1)
    return Forecast(np.clip(y.iloc[-1] + slope * np.arange(1, h + 1), 0, None))


# ---------------- Statistical (log scale) ----------------

def _ets(trend, damped, seasonal):
    def run(y, _X, h):
        from statsmodels.tsa.exponential_smoothing.ets import ETSModel
        z = _log(y)
        res = ETSModel(z, error="add", trend=trend, damped_trend=damped, seasonal=seasonal,
                       seasonal_periods=7 if seasonal else None).fit(disp=False, maxiter=200)
        fr = res.get_prediction(start=len(z), end=len(z) + h - 1).summary_frame(alpha=ALPHA)
        return Forecast(_exp(fr["mean"]), _exp(fr["pi_lower"]), _exp(fr["pi_upper"]))
    return run


def theta(y, _X, h):
    from statsmodels.tsa.forecasting.theta import ThetaModel
    z = _log(y)
    res = ThetaModel(z, period=7).fit()
    pi = res.prediction_intervals(h, alpha=ALPHA)
    return Forecast(_exp(res.forecast(h)), _exp(pi["lower"]), _exp(pi["upper"]))


def _sarimax(with_exog: bool):
    def run(y, X, h):
        from statsmodels.tsa.statespace.sarimax import SARIMAX
        z = _log(y)
        ex_tr = X.loc[z.index, EXOG_STAT] if with_exog else None
        ex_te = X.iloc[len(z): len(z) + h][EXOG_STAT] if with_exog else None
        res = SARIMAX(z, exog=ex_tr, order=(1, 1, 1), seasonal_order=(1, 0, 1, 7),
                      enforce_stationarity=False, enforce_invertibility=False).fit(disp=False, maxiter=80)
        fr = res.get_forecast(h, exog=ex_te).summary_frame(alpha=ALPHA)
        return Forecast(_exp(fr["mean"]), _exp(fr["mean_ci_lower"]), _exp(fr["mean_ci_upper"]))
    return run


def prophet(y, X, h):
    from prophet import Prophet
    z = _log(y)
    regs = ["campaigns_live", "campaign_intensity", "log_days_to_release", "preorders_open", "final_30_days"]
    ev = X.index[X["event_day_impact"] > 0]
    holidays = pd.DataFrame({"holiday": "release_event", "ds": ev, "lower_window": 0, "upper_window": 3})
    m = Prophet(weekly_seasonality=True, yearly_seasonality=False, daily_seasonality=False, holidays=holidays,
                changepoint_prior_scale=0.05, interval_width=1 - ALPHA, uncertainty_samples=300)
    for r in regs:
        m.add_regressor(r)
    df = pd.DataFrame({"ds": z.index, "y": z.values}).join(X.loc[z.index, regs].reset_index(drop=True))
    m.fit(df)
    fut = pd.DataFrame({"ds": X.index[len(z): len(z) + h]})
    fut = fut.join(X.iloc[len(z): len(z) + h][regs].reset_index(drop=True))
    fc = m.predict(fut)
    return Forecast(_exp(fc["yhat"]), _exp(fc["yhat_lower"]), _exp(fc["yhat_upper"]))


# ---------------- Machine learning (log scale, recursive multi-step) ----------------

LAGS = (1, 2, 7, 14)


def _design(z: np.ndarray, X: pd.DataFrame, t: int, one_hot_dow: bool) -> np.ndarray:
    row = X.iloc[t].to_numpy(dtype=float)
    lags = [z[t - l] for l in LAGS]
    roll7 = z[t - 7:t].mean()
    roll28 = z[t - 28:t].mean()
    extra = np.eye(7)[int(X.iloc[t]["dow"])] if one_hot_dow else np.empty(0)
    return np.concatenate([row, lags, [roll7, roll28], extra])


def feature_names(X: pd.DataFrame, one_hot_dow=False) -> list[str]:
    return list(X.columns) + [f"lag_{l}" for l in LAGS] + ["rolling_mean_7", "rolling_mean_28"] + ([f"dow_{i}" for i in range(7)] if one_hot_dow else [])


def _recursive(make_model, one_hot_dow=False, scale=False, keep=None):
    def run(y, X, h):
        z = list(np.log1p(y.clip(lower=0)).to_numpy())
        start = 28
        za = np.array(z)
        A = np.array([_design(za, X, t, one_hot_dow) for t in range(start, len(z))])
        # Learn the deviation from the trailing 7-day mean rather than the level, so trees can follow a
        # rising series past the highest level they saw in training.
        base = np.array([za[t - 7:t].mean() for t in range(start, len(z))])
        b = za[start:] - base
        model = make_model()
        if scale:
            from sklearn.pipeline import make_pipeline
            from sklearn.preprocessing import StandardScaler
            model = make_pipeline(StandardScaler(), model)
        model.fit(A, b)
        if keep is not None:
            keep["model"] = model
        # Keep recursive predictions inside a sane band so one bad step cannot compound into overflow.
        lo_b, hi_b = 0.0, float(np.max(za)) + 1.0
        out = []
        for step in range(h):
            t = len(z)
            zz = np.array(z)
            pred = float(np.clip(zz[t - 7:t].mean() + model.predict(_design(zz, X, t, one_hot_dow)[None, :])[0], lo_b, hi_b))
            z.append(pred)
            out.append(pred)
        return Forecast(_exp(out))
    return run


def ridge():
    from sklearn.linear_model import Ridge
    return Ridge(alpha=1.0)


def random_forest():
    from sklearn.ensemble import RandomForestRegressor
    return RandomForestRegressor(n_estimators=300, min_samples_leaf=2, random_state=0, n_jobs=1)


def xgboost():
    from xgboost import XGBRegressor
    return XGBRegressor(n_estimators=600, learning_rate=0.03, max_depth=4, subsample=0.8, colsample_bytree=0.8, random_state=0, n_jobs=1)


def lightgbm():
    from lightgbm import LGBMRegressor
    return LGBMRegressor(n_estimators=600, learning_rate=0.03, num_leaves=15, min_child_samples=10, subsample=0.8, subsample_freq=1,
                         colsample_bytree=0.8, random_state=0, n_jobs=1, verbose=-1)


def mlp():
    from sklearn.neural_network import MLPRegressor
    return MLPRegressor(hidden_layer_sizes=(64, 32), alpha=1e-3, max_iter=3000, early_stopping=True, random_state=0)


MODELS: list[ModelSpec] = [
    ModelSpec("naive", "Naive", "Baseline", "Tomorrow equals today.", naive),
    ModelSpec("snaive", "Seasonal naive (7d)", "Baseline", "Repeats the last week. Used as the MASE scale.", seasonal_naive),
    ModelSpec("ma7", "Moving average (7d)", "Baseline", "Flat line at the last 7-day mean.", moving_average),
    ModelSpec("drift", "Drift", "Baseline", "Extends the straight line from first to last observation.", drift),
    ModelSpec("ses", "Simple exp. smoothing", "Statistical", "ETS(A,N,N) on log units.", _ets(None, False, None)),
    ModelSpec("holt", "Holt damped trend", "Statistical", "ETS(A,Ad,N) on log units.", _ets("add", True, None)),
    ModelSpec("hw", "Holt-Winters", "Statistical", "ETS(A,Ad,A) with weekly seasonality on log units.", _ets("add", True, "add")),
    ModelSpec("theta", "Theta", "Statistical", "Theta method with weekly deseasonalisation.", theta),
    ModelSpec("sarima", "SARIMA", "Statistical", "SARIMA(1,1,1)(1,0,1)7 on log units.", _sarimax(False)),
    ModelSpec("sarimax", "SARIMAX + calendar", "Statistical", "SARIMA plus release countdown, events and campaign intensity as regressors.", _sarimax(True)),
    ModelSpec("prophet", "Prophet", "Statistical", "Prophet with release events as holidays and the campaign plan and countdown as regressors.", prophet),
    ModelSpec("ridge", "Ridge regression", "Machine learning", "Linear model on lags, rolling means and calendar features. Predicts the deviation from the 7-day mean, recursively.", _recursive(ridge, one_hot_dow=True, scale=True)),
    ModelSpec("rf", "Random forest", "Machine learning", "300 trees on lags, rolling means and calendar features, recursive.", _recursive(random_forest)),
    ModelSpec("xgb", "XGBoost", "Machine learning", "Gradient-boosted trees, recursive.", _recursive(xgboost)),
    ModelSpec("lgbm", "LightGBM", "Machine learning", "Gradient-boosted trees, recursive.", _recursive(lightgbm)),
    ModelSpec("mlp", "Neural net (MLP)", "Machine learning", "Two-layer perceptron (64, 32) on scaled features, recursive.", _recursive(mlp, one_hot_dow=True, scale=True)),
    ModelSpec("ensemble", "Ensemble (median)", "Ensemble", "Median of every statistical and machine-learning forecast.", None),
    ModelSpec("target", "Plan curve (scaled targets)", "Benchmark", "The dataset's official daily targets, rescaled by the actual-to-target ratio of the 28 days before the cut-off. Raw targets run about 3.4× above preorder units.", None),
]
