# GTA VI Preorder Atlas

**[Live demo](https://claude.ai/artifact/3xBLpUiyBef4rtz4vbw37Z)** · An interactive, BI-style dashboard over the Kaggle *Ultimate Global GTA 6 Preorder Analytics* dataset (synthetic data). Every chart cross-filters every other chart, and each filter change runs live DuckDB queries over the full 2.5M-row daily file and 2.6M transactions.

![Executive overview: KPIs and the daily preorder timeline](docs/screenshots/01-overview.jpg)

## Screenshots

### Cross-filtering
Filtered to PlayStation 5 in Europe, January to April 2026. The filter chips, the brushed date range on the timeline and the recomputed KPIs all come from one URL: `?platform=PlayStation+5&region=Europe&from=2026-01-01&to=2026-04-30`.

![Cross-filtered view](docs/screenshots/02-cross-filter.jpg)

### Markets
A choropleth map, regional totals, a console-penetration scatter and modeled potential vs. actual preorders.

![Global markets](docs/screenshots/03-markets.jpg)

<details>
<summary><b>Platforms, editions, marketing and timing</b></summary>

![Platforms](docs/screenshots/04-platforms.jpg)
![Editions and revenue](docs/screenshots/05-revenue.jpg)
![Marketing and events](docs/screenshots/06-marketing.jpg)
![Timing](docs/screenshots/07-timing.jpg)

</details>

### Forecasting: 18 models compared
A leaderboard ranked by skill against seasonal naive, plus out-of-sample forecasts against actuals for each backtest fold.

![Forecast leaderboard and forecast vs. actual](docs/screenshots/08-forecast-leaderboard.jpg)

Every model on its own timeline, sharing the same dates and scale, ranked by skill:

![Every model on the timeline](docs/screenshots/09-forecast-models.jpg)

Skill by model, forecast error over time, and the features LightGBM relies on:

![Skill and error](docs/screenshots/10-forecast-skill-error.jpg)

Which model wins on which segment (★ marks each segment's winner):

![Segment × model skill matrix](docs/screenshots/11-forecast-matrix.jpg)

## Stack

| Layer | Tech |
|---|---|
| Client | React 18, TypeScript, Vite, TanStack Query, d3 (scales/geo only; SVG rendered in JSX) |
| API | Node, TypeScript, Fastify, Zod validation, in-memory LRU cache |
| Data | DuckDB file built from the raw CSVs |
| Shared | `@atlas/shared`: filter model, URL encoding, and response types used by both sides |
| Forecasting | Python: statsmodels, Prophet, scikit-learn, XGBoost, LightGBM; rolling-origin backtests written to JSON and served by the API |
| Tests | Vitest: SQL builder units plus API integration tests against the real database and the backtest output |

```
shared/   filter model + API response types
server/   ingest.ts (CSV → DuckDB), filters.ts (Zod + parameterised WHERE), queries.ts, app.ts (routes, cache)
client/   lib/ (URL-synced store, API hooks), charts/ (SVG chart components), sections/ (dashboard pages)
ml/       data.py (series + leak-free calendar features), models.py (18 models), run.py (backtest → server/data/forecasts.json)
```

## Run it

You need Node 20+ and the dataset downloaded via `kagglehub` (default location `~/.cache/kagglehub/...`; override with `DATASET_DIR`).

```bash
npm install
npm run ingest      # ~25 s: builds server/data/atlas.duckdb (also runs automatically on first start)
npm run dev         # API on :8787, web on http://localhost:5173
```

Production (one process serves both the API and the built client):

```bash
npm run build
npm start           # http://localhost:8787
```

Checks: `npm test`, `npm run typecheck`.

Forecasting (Python 3.10+; about 40 s for every segment):

```bash
npm run forecast:setup   # once: creates ml/.venv and installs the libraries
npm run forecast         # writes server/data/forecasts.json and ml/results/leaderboard.csv
```

The API reloads `forecasts.json` when it changes, so a re-run shows up without restarting the server.

### Serverless build

A copy that runs with no server. It is what the [live demo](https://claude.ai/artifact/3xBLpUiyBef4rtz4vbw37Z) uses.

```bash
npm run build:static     # exports the data, then builds client/dist-static/
```

- `scripts/export_static.py` packs the 2.5M daily rows into column arrays: day, country, platform×edition, retailer×channel, units, transactions and a cancellation-rate code. The file is about 7.9 MB gzipped and ships as base64 JSON. Revenue and VAT are rebuilt in the browser from a per-market price table.
- `client/src/lib/local.ts` answers every `/api/*` route in the browser with the same response shapes, so the UI is unchanged. Each filter set's matching rows are cached, and one typed-array group-by loop feeds every chart. Its output matches the DuckDB API exactly on every number compared.
- The one difference: the hour-of-day chart follows country, platform, edition and channel filters, but not date or retailer filters.
- Serve `client/dist-static/` from any static host.

## Interaction model

- **Cross-filter:** click any bar, map country, scatter dot, heatmap cell, line, table row or stacked segment. Cmd/Ctrl/Shift-click adds to the selection. Clicking the only selected item clears it.
- **Cross-highlight:** a chart broken down by a dimension ignores its own filter, so it keeps showing all members and dims the unselected ones (the API's `omit` option).
- **Date brush:** drag across the timeline. Clicking an event pin, campaign or demand window zooms to its dates.
- **Slicers:** dropdowns with search for platform, edition, region, country, retailer and channel, plus date presets and custom dates. Active filters show as removable chips.
- **Measure switch:** flips every chart between units and revenue.
- **Shareable state:** the whole view lives in the URL query string, so links reopen the same view and the back button undoes the last click.
- **Export:** CSV of the country table for the current filters.

## Forecasting

Each model forecasts daily preorder units 28 days ahead from four rolling origins. The last fold is the 28 days before release, and every fold is scored only on days the model never saw. This runs for all markets plus every platform, region and edition (14 segments).

| Family | Models |
|---|---|
| Baseline | Naive, seasonal naive (7d), 7-day moving average, drift |
| Statistical | Simple exponential smoothing, Holt damped trend, Holt-Winters, Theta, SARIMA, SARIMAX with calendar regressors, Prophet with events as holidays |
| Machine learning | Ridge, random forest, XGBoost, LightGBM, MLP neural net. All are recursive multi-step on lags, rolling means and calendar features, and predict the deviation from the trailing 7-day mean |
| Ensemble | Median of every statistical and ML forecast |
| Benchmark | The dataset's official daily targets, rescaled by the actual-to-target ratio of the previous 28 days |

- **Metrics:** MAE, RMSE, sMAPE, MASE, bias, 80% interval coverage, and skill. Skill is the pooled error reduction against seasonal naive.
- **Features:** only things known in advance are used: the calendar, the release countdown, scheduled events, the campaign plan and the demand windows. Columns derived from realised demand, such as the daily market factor or generated units, would leak the answer, so they are excluded.
- **Headline results:**
  - The MLP has the best pooled skill in 11 of 14 segments.
  - In steady weeks the rescaled plan curve is the strongest single forecast.
  - Every model under-forecasts the release run-up, where demand roughly triples in four weeks.

## API

`GET /api/{overview|markets|platforms|editions|retail|marketing|timing|pricing}` with optional `from`, `to` (yyyy-mm-dd) and repeated `platform`, `edition`, `region`, `country` (ISO3), `retailer`, `channel`. `GET /api/meta` lists valid members. `GET /api/forecast/summary` returns every model's per-fold scores on every segment; `GET /api/forecast/series?segment=all` returns the actuals plus each model's out-of-sample paths, error by horizon and LightGBM feature importance. Unknown members or bad dates return 400. Responses carry `x-cache` and `server-timing` headers.

## Data notes

- Units are `Preorder_Units`, reconciling with the transaction file at 6,993,209.
- Revenue is units × VAT-inclusive final price.
- `Generated_Transaction_Units` and `Gross_Revenue_USD` repeat a country-day total on every row, so they are de-duplicated into `country_day` rather than summed.
- Daily targets exist per country-day only, so target achievement is hidden while a platform, edition, retailer or channel filter is active.
