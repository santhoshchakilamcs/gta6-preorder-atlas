import { useEffect, useMemo, useRef, useState } from 'react';
import { bisector, interpolateRgb, line, max, min, scaleLinear, scaleLog, scaleUtc, utcDay, utcFormat } from 'd3';
import type { Filters, FoldMetrics, ForecastModel, ForecastSeries, ForecastSummary, MetricKey, ModelFamily } from '@atlas/shared';
import { useForecastSeries, useForecastSummary } from '../lib/api';
import { fmtDate, fmtInt, parseDate, sUnits } from '../lib/format';
import { cssVar } from '../lib/colors';
import { additiveClick } from '../lib/store';
import { Heatmap, HBar, selectable } from '../charts/charts';
import { Panel, SectionHead, Seg, Sized, Skeleton, Swatch, useTip, useTipHandlers } from '../components/ui';

type Window = 'all' | 'steady' | 'runup';
type SortKey = 'rank' | 'name' | 'family' | MetricKey | 'fit';

const FAMILY_COLOR: Record<ModelFamily, string> = {
  Baseline: 'var(--muted)', Statistical: 'var(--s1)', 'Machine learning': 'var(--s3)', Ensemble: 'var(--accent)', Benchmark: 'var(--s2)',
};
const PICK_COLORS = ['var(--accent)', 'var(--s1)', 'var(--s3)', 'var(--s2)', 'var(--sun2)', 'var(--q2)'];
const SHORT: Record<string, string> = {
  naive: 'Naive', snaive: 'sNaive', ma7: 'MA7', drift: 'Drift', ses: 'SES', holt: 'Holt', hw: 'H-W', theta: 'Theta', sarima: 'SARIMA',
  sarimax: 'SARIMAX', prophet: 'Prophet', ridge: 'Ridge', rf: 'RF', xgb: 'XGB', lgbm: 'LGBM', mlp: 'MLP', ensemble: 'Ens.', target: 'Plan',
};
const METRICS: { key: MetricKey; label: string; tip: string }[] = [
  { key: 'skill', label: 'Skill', tip: 'Error reduction vs. the seasonal-naive baseline: 1 − MAE ÷ baseline MAE, pooled over the folds. Higher is better.' },
  { key: 'mae', label: 'MAE', tip: 'Mean absolute error, units per day.' },
  { key: 'rmse', label: 'RMSE', tip: 'Root mean squared error. Punishes big misses, such as the release spike.' },
  { key: 'smape', label: 'sMAPE', tip: 'Symmetric mean absolute percentage error.' },
  { key: 'mase', label: 'MASE', tip: 'MAE scaled by the in-sample weekly-naive error.' },
  { key: 'bias', label: 'Bias', tip: 'Total forecast minus total actual, as a share of actual. Negative means under-forecast.' },
  { key: 'coverage', label: '80% PI', tip: 'Share of actual days inside the 80% prediction interval. Ideal is 80%.' },
];
const LOWER_BETTER: Record<MetricKey, boolean> = { skill: false, mae: true, rmse: true, mape: true, smape: true, mase: true, bias: true, coverage: false };

const pct = (v: number | null, d = 1) => (v == null ? '—' : `${v.toFixed(d)}%`);
const signed = (v: number | null) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
const fmtMetric = (k: MetricKey, v: number | null) =>
  v == null ? '—' : k === 'mae' || k === 'rmse' ? sUnits(v) : k === 'mase' ? v.toFixed(2) : k === 'skill' || k === 'bias' ? signed(v) : pct(v);

export interface ModelScore extends ForecastModel { m: Record<MetricKey, number | null>; fit: number }

/** Average each metric over the chosen folds; skill is pooled (1 − mean MAE ÷ mean baseline MAE) so no single fold dominates. */
function aggregate(s: ForecastSummary, segment: string, foldIds: string[]): ModelScore[] {
  const seg = s.scores[segment];
  if (!seg) return [];
  const mean = (fs: FoldMetrics[], k: MetricKey) => (fs.every((f) => f[k] != null) ? fs.reduce((a, f) => a + (f[k] as number), 0) / fs.length : null);
  const baseMae = mean(foldIds.map((f) => seg.snaive.folds[f]), 'mae') ?? 1;
  return s.models.filter((m) => seg[m.id]).map((model) => {
    const fs = foldIds.map((f) => seg[model.id].folds[f]).filter(Boolean);
    const m = Object.fromEntries((['mae', 'rmse', 'mape', 'smape', 'mase', 'bias', 'coverage'] as MetricKey[]).map((k) => [k, mean(fs, k)])) as Record<MetricKey, number | null>;
    m.skill = m.mae == null ? null : (1 - m.mae / baseMae) * 100;
    return { ...model, m, fit: seg[model.id].fitSeconds };
  });
}

/** When the dashboard is filtered to exactly one platform, region or edition, follow it. */
function segmentFromFilters(f: Filters): string | null {
  const dims = (['platform', 'region', 'edition'] as const).filter((d) => f[d].length > 0);
  const others = f.country.length + f.retailer.length + f.channel.length;
  if (dims.length === 0 && others === 0) return 'all';
  if (dims.length === 1 && others === 0 && f[dims[0]].length === 1) return `${dims[0]}:${f[dims[0]][0]}`;
  return null;
}

export function Forecast({ filters, themeKey }: { filters: Filters; themeKey: string }) {
  const summary = useForecastSummary();
  const [segment, setSegment] = useState('all');
  const [win, setWin] = useState<Window>('all');
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: 'rank', dir: 1 });
  const [picked, setPicked] = useState<string[] | null>(null);
  const [yScale, setYScale] = useState<'log' | 'lin'>('log');
  const [errView, setErrView] = useState<'date' | 'horizon'>('date');
  const followed = segmentFromFilters(filters);
  useEffect(() => { if (followed) setSegment(followed); }, [followed]);
  const series = useForecastSeries(summary.data && summary.data.scores[segment] ? segment : null);

  const s = summary.data;
  const foldIds = useMemo(() => {
    if (!s) return [];
    const ids = s.folds.map((f) => f.id);
    return win === 'steady' ? ids.slice(0, -1) : win === 'runup' ? ids.slice(-1) : ids;
  }, [s, win]);
  const scores = useMemo(() => (s ? aggregate(s, segment, foldIds) : []), [s, segment, foldIds]);
  const ranked = useMemo(() => [...scores].sort((a, b) => (b.m.skill ?? -1e9) - (a.m.skill ?? -1e9)), [scores]);
  const rank = new Map(ranked.map((r, i) => [r.id, i + 1]));
  const chosen = picked ?? [...ranked.filter((r) => r.family !== 'Baseline').slice(0, 3).map((r) => r.id), 'snaive'];
  const colorOf = (id: string) => PICK_COLORS[chosen.indexOf(id) % PICK_COLORS.length];
  const toggle = (id: string, additive: boolean) => {
    const cur = chosen;
    if (!additive) return setPicked(cur.length === 1 && cur[0] === id ? null : [id]);
    setPicked(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id].slice(-PICK_COLORS.length));
  };

  if (summary.error) {
    return (
      <section id="forecast">
        <SectionHead num="10" title="Forecasting">Backtested demand forecasts from 18 models.</SectionHead>
        <div className="panel w12"><p className="q">{(summary.error as Error).message}. Run <code>npm run forecast:setup</code> once, then <code>npm run forecast</code>, and reload.</p></div>
      </section>
    );
  }

  const best = ranked[0];
  const bestBase = ranked.find((r) => r.family === 'Baseline');
  const plan = scores.find((r) => r.id === 'target');
  const segLabel = s?.segments.find((x) => x.id === segment)?.label ?? segment;
  const runupFold = s?.folds[s.folds.length - 1];

  const sorted = [...scores].sort((a, b) => {
    const k = sort.k;
    const A = k === 'rank' ? rank.get(a.id)! : k === 'name' ? a.name : k === 'family' ? a.family : k === 'fit' ? a.fit : a.m[k] ?? (sort.dir > 0 ? Infinity : -Infinity);
    const B = k === 'rank' ? rank.get(b.id)! : k === 'name' ? b.name : k === 'family' ? b.family : k === 'fit' ? b.fit : b.m[k] ?? (sort.dir > 0 ? Infinity : -Infinity);
    const c = typeof A === 'string' ? A.localeCompare(String(B)) : k === 'bias' ? Math.abs(A as number) - Math.abs(B as number) : (A as number) - (B as number);
    return c * sort.dir;
  });

  return (
    <section id="forecast">
      <SectionHead num="10" title="Forecasting">
        Eighteen models forecast daily preorders 28 days ahead. Each is backtested on four rolling folds, the last of them the run-up to release, and scored only on days it never saw.
        Pick models in the leaderboard or the skill chart to compare them.
      </SectionHead>

      <div className="fc-controls">
        <label className="fc-select">
          <span>Segment</span>
          <select value={segment} onChange={(e) => { setSegment(e.target.value); }}>
            {(['all', 'platform', 'region', 'edition'] as const).map((kind) => {
              const opts = s?.segments.filter((x) => x.kind === kind) ?? [];
              return opts.length ? <optgroup key={kind} label={kind === 'all' ? 'Total' : kind[0].toUpperCase() + kind.slice(1)}>{opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</optgroup> : null;
            })}
          </select>
        </label>
        <Seg label="Evaluation window" value={win} onChange={setWin} options={[['all', 'All 4 folds'], ['steady', 'Steady state (1–3)'], ['runup', 'Release run-up']]} />
        {picked && <button type="button" className="btn" onClick={() => setPicked(null)}>Reset model picks</button>}
        {followed && followed !== 'all' && <span className="fc-note">Following the dashboard filter</span>}
      </div>

      <div className="grid">
        <Panel span={12} title={`Leaderboard · ${segLabel}`} question="Ranked by skill against the seasonal-naive baseline. Click a header to sort, a row to chart that model, ⌘/Ctrl-click to add it."
          legend={(Object.keys(FAMILY_COLOR) as ModelFamily[]).map((f) => <span key={f}><Swatch color={FAMILY_COLOR[f]} />{f}</span>)}
          takeaway={best && bestBase && <>
            <b>{best.name}</b> is the most accurate model for {segLabel.toLowerCase()} in this window, cutting error by <b>{signed(best.m.skill)}</b> against seasonal naive
            {best.m.bias != null && <> with a bias of {signed(best.m.bias)}</>}.
            {plan && plan.m.skill != null && <> The rescaled official plan scores {signed(plan.m.skill)}.</>}
            {win !== 'steady' && <> Every model under-forecasts the release spike; switch to <i>Steady state</i> to compare them on ordinary weeks.</>}
          </>}>
          {s ? (
            <div className="tbl-wrap fc-table">
              <table>
                <thead><tr>
                  {([['rank', '#', true], ['name', 'Model', false], ['family', 'Family', false]] as [SortKey, string, boolean][]).map(([k, l, num]) => (
                    <th key={k} scope="col" className={num ? 'num' : undefined} aria-sort={sort.k === k ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
                      <button type="button" onClick={() => setSort({ k, dir: sort.k === k ? (-sort.dir as 1 | -1) : 1 })}>{l}</button>
                    </th>
                  ))}
                  {METRICS.map((c) => (
                    <th key={c.key} scope="col" className="num" title={c.tip} aria-sort={sort.k === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
                      <button type="button" onClick={() => setSort({ k: c.key, dir: sort.k === c.key ? (-sort.dir as 1 | -1) : LOWER_BETTER[c.key] ? 1 : -1 })}>{c.label}</button>
                    </th>
                  ))}
                  <th scope="col" className="num"><button type="button" onClick={() => setSort({ k: 'fit', dir: sort.k === 'fit' ? (-sort.dir as 1 | -1) : 1 })}>Fit time</button></th>
                </tr></thead>
                <tbody>
                  {sorted.map((r) => (
                    <tr key={r.id} className={chosen.includes(r.id) ? 'sel' : undefined} onClick={(e) => toggle(r.id, additiveClick(e))} title={r.description}>
                      <td className="num">{rank.get(r.id)}</td>
                      <td>{chosen.includes(r.id) && <i className="fc-dot" style={{ background: colorOf(r.id) }} />}{r.name}</td>
                      <td><span className="fc-fam"><Swatch color={FAMILY_COLOR[r.family]} />{r.family}</span></td>
                      {METRICS.map((c) => (
                        <td key={c.key} className={`num${c.key === 'skill' ? (r.m.skill! >= 0 ? ' pos' : ' neg') : ''}`}>{fmtMetric(c.key, r.m[c.key])}</td>
                      ))}
                      <td className="num">{r.family === 'Ensemble' || r.family === 'Benchmark' ? '—' : `${r.fit.toFixed(2)}s`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Skeleton h={420} />}
        </Panel>

        <Panel id="fc-chart" span={12} title="Forecast vs. actual, out of sample" question="Each shaded window is one fold. The models were trained only on data to the left of it. The band is the 80% interval of the first picked model."
          loading={series.isPlaceholderData}
          actions={<Seg label="Scale" value={yScale} onChange={setYScale} options={[['log', 'Log'], ['lin', 'Linear']]} />}
          legend={<>
            <span><Swatch color="var(--fg)" line />Actual</span>
            {chosen.map((id) => <span key={id}><Swatch color={colorOf(id)} line />{s?.models.find((m) => m.id === id)?.name ?? id}</span>)}
          </>}
          takeaway={runupFold && series.data && <RunupNote series={series.data} fold={runupFold} chosen={chosen} models={s!.models} />}>
          {s && series.data ? <Sized>{(w) => <ForecastChart width={w} summary={s} series={series.data} chosen={chosen} colorOf={colorOf} log={yScale === 'log'} />}</Sized> : <Skeleton h={340} />}
        </Panel>

        <Panel span={12} title="Every model on the timeline" question="One chart per model, ranked by skill, all on the same dates and scale. The neutral line is actual daily preorders; the colored line is the model's out-of-sample forecast for each fold, with its 80% band where the model produces one."
          loading={series.isPlaceholderData} hint="Click a chart to add that model to the comparison above"
          legend={(Object.keys(FAMILY_COLOR) as ModelFamily[]).map((f) => <span key={f}><Swatch color={FAMILY_COLOR[f]} line />{f}</span>)}>
          {s && series.data ? (() => {
            const sd = series.data;
            const shared = Math.max(...sd.actual.map((d) => d.u), ...Object.values(sd.forecasts).flatMap((fs) => Object.values(fs).flatMap((p) => p.mean)));
            return (
              <div className="fc-multiples">
                {ranked.filter((r) => sd.forecasts[r.id]).map((r) => (
                  <div key={r.id} className={`fc-mult${chosen.includes(r.id) ? ' on' : ''}`} {...selectable(r.id, toggle)} aria-label={`${r.name}: skill ${signed(r.m.skill)}`}>
                    <div className="fc-mult-h">
                      <span><b>{rank.get(r.id)}.</b> {r.name}</span>
                      <span className={r.m.skill != null && r.m.skill >= 0 ? 'pos' : 'neg'}>{signed(r.m.skill)}</span>
                    </div>
                    <div className="fc-mult-s">{r.family} · MAE {fmtMetric('mae', r.m.mae)} · bias {signed(r.m.bias)}</div>
                    <Sized>{(w) => <ForecastChart compact width={w} summary={s} series={sd} chosen={[r.id]} colorOf={() => FAMILY_COLOR[r.family]} log={yScale === 'log'} yMax={shared} />}</Sized>
                  </div>
                ))}
              </div>
            );
          })() : <Skeleton h={600} />}
        </Panel>

        <Panel span={6} title="Skill by model" question="Error reduction vs. seasonal naive in the chosen window. Bars left of zero are worse than the baseline." hint="Click to chart a model · ⌘/Ctrl-click to add">
          {s ? <Sized>{(w) => <SkillBars width={w} rows={ranked} chosen={chosen} onSelect={toggle} />}</Sized> : <Skeleton h={420} />}
        </Panel>

        <Panel span={6} title={errView === 'date' ? 'Forecast error over time' : 'Error by days ahead'}
          question={errView === 'date' ? 'Absolute error of each picked model on each day of the four test folds. Errors balloon in the release run-up.' : 'Mean absolute error at each step of the 28-day horizon, averaged over all four folds. Recursive models compound their own mistakes.'}
          loading={series.isPlaceholderData}
          actions={<Seg label="Error axis" value={errView} onChange={setErrView} options={[['date', 'By date'], ['horizon', 'By days ahead']]} />}>
          {series.data && s ? <Sized>{(w) => errView === 'date'
            ? <ErrorTimeline width={w} summary={s} series={series.data} chosen={chosen} colorOf={colorOf} />
            : <HorizonChart width={w} series={series.data} chosen={chosen} colorOf={colorOf} models={s.models} />}</Sized> : <Skeleton h={300} />}
          {series.data?.importance && segment === 'all' && <>
            <h3 className="sub">What LightGBM relies on</h3>
            <div className="q" style={{ marginBottom: 8 }}>Share of split gain, last fold. Lags and rolling means are on the log scale.</div>
            <Sized>{(w) => {
              const imp = series.data!.importance!;
              const tot = imp.reduce((a, r) => a + r.gain, 0) || 1;
              return <HBar width={w} labelW={150} valueW={48} bh={13} gap={5} fmt={(v) => `${(v * 100).toFixed(0)}%`}
                data={imp.slice(0, 8).map((r) => ({ key: r.feature, label: r.feature.replace(/_/g, ' '), value: r.gain / tot, color: 'var(--s3)', tip: { title: r.feature, rows: [['Gain share', `${((r.gain / tot) * 100).toFixed(1)}%`]] } }))} />;
            }}</Sized>
          </>}
        </Panel>

        <Panel span={12} title="Which model wins where" question="Skill of every model on every segment in the chosen window. Blue beats seasonal naive, orange loses to it. ★ marks each segment's winner. The highlighted row is the segment shown above, and the outlined cell is the model being charted."
          hint="Click a cell to switch the leaderboard and charts above to that segment and model">
          {s ? <Sized>{(w) => <SegmentMatrix width={w} summary={s} foldIds={foldIds} segment={segment} model={chosen[0]} themeKey={themeKey}
            onSelect={(seg, model) => {
              setSegment(seg);
              setPicked(model === 'snaive' ? ['snaive'] : [model, 'snaive']);
              // The click changes panels above this one, so bring the forecast chart into view.
              requestAnimationFrame(() => document.getElementById('fc-chart')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }));
            }} />}</Sized> : <Skeleton h={480} />}
        </Panel>
      </div>
    </section>
  );
}

function RunupNote({ series, fold, chosen, models }: { series: ForecastSeries; fold: { id: string; start: string; end: string }; chosen: string[]; models: ForecastModel[] }) {
  const actual = series.actual.filter((d) => d.date >= fold.start && d.date <= fold.end).reduce((a, d) => a + d.u, 0);
  const id = chosen.find((c) => series.forecasts[c]?.[fold.id]);
  if (!id || !actual) return null;
  const fc = series.forecasts[id][fold.id].mean.reduce((a, v) => a + v, 0);
  return <>In the final 28 days before release, {fmtInt(Math.round(actual))} units were preordered. <b>{models.find((m) => m.id === id)?.name}</b> forecast {fmtInt(Math.round(fc))} ({signed((fc / actual - 1) * 100)}). Nothing in the history before the run-up shows a surge that steep.</>;
}

const fmtDay = utcFormat('%b %-d');

function ForecastChart({ width, summary, series, chosen, colorOf, log, compact = false, yMax }: {
  width: number; summary: ForecastSummary; series: ForecastSeries; chosen: string[]; colorOf: (id: string) => string; log: boolean;
  compact?: boolean; yMax?: number;
}) {
  const tip = useTip();
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<Date | null>(null);
  const height = compact ? 170 : width < 600 ? 280 : 360;
  const m = compact ? { t: 8, r: 8, b: 22, l: 40 } : { t: 22, r: 14, b: 26, l: 52 };
  const first = parseDate(summary.folds[0].start);
  const start = utcDay.offset(first, -56);
  const actual = series.actual.map((d) => ({ x: parseDate(d.date), y: d.u })).filter((d) => d.x >= start);
  const paths = chosen.flatMap((id) => summary.folds.map((f) => {
    const p = series.forecasts[id]?.[f.id];
    if (!p) return null;
    const s0 = parseDate(f.start);
    return { id, fold: f.id, pts: p.mean.map((v, i) => ({ x: utcDay.offset(s0, i), y: v, lo: p.lo?.[i], hi: p.hi?.[i] })) };
  })).filter((p): p is NonNullable<typeof p> => p !== null);
  const bandId = chosen.find((id) => summary.folds.some((f) => series.forecasts[id]?.[f.id]?.lo));
  const x = scaleUtc().domain([start, actual[actual.length - 1].x]).range([m.l, width - m.r]);
  const ymax = yMax ?? Math.max(max(actual, (d) => d.y) ?? 1, max(paths.flatMap((p) => p.pts), (d) => d.y) ?? 1);
  const ymin = Math.max(1, (min(actual, (d) => d.y) ?? 1) * 0.6);
  const y = log
    ? scaleLog().domain([ymin, ymax * 1.15]).range([height - m.b, m.t]).clamp(true)
    : scaleLinear().domain([0, ymax * 1.05]).nice().range([height - m.b, m.t]);
  const ln = line<{ x: Date; y: number }>().x((d) => x(d.x)).y((d) => y(Math.max(d.y, log ? ymin : 0)));
  const yTicks = log ? (y as ReturnType<typeof scaleLog>).ticks(4).filter((t) => [1, 2, 5].includes(+String(t)[0])) : y.ticks(5);
  const days = actual.map((d) => d.x);
  const at = (id: string, d: Date) => paths.find((p) => p.id === id && p.pts[0].x <= d && d <= p.pts[p.pts.length - 1].x)?.pts.find((q) => +q.x === +d);

  const onMove = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    const d = days[bisector((v: Date) => v).center(days, x.invert(((e.clientX - r.left) / r.width) * width))];
    setHover(d);
    const a = actual.find((p) => +p.x === +d);
    const rows: [string, string][] = [['Actual', a ? fmtInt(Math.round(a.y)) : '—']];
    for (const id of chosen) { const p = at(id, d); if (p) rows.push([summary.models.find((mm) => mm.id === id)?.name ?? id, `${fmtInt(Math.round(p.y))}${a ? `  (${signed((p.y / Math.max(1, a.y) - 1) * 100)})` : ''}`]); }
    tip.show(e, { title: fmtDate(d), rows });
  };

  return (
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label="Forecasts against actual daily preorders for each backtest fold">
      {summary.folds.map((f, i) => {
        const x0 = x(parseDate(f.start)), x1 = x(utcDay.offset(parseDate(f.end), 1));
        return (
          <g key={f.id}>
            <rect x={x0} y={m.t} width={x1 - x0} height={height - m.t - m.b} fill={i === summary.folds.length - 1 ? 'var(--accent)' : 'var(--fg)'} opacity={i === summary.folds.length - 1 ? 0.07 : i % 2 ? 0.03 : 0.055} />
            {!compact && <text className="lbl" x={x0 + 6} y={m.t - 8}>{width < 600 ? `F${i + 1}` : f.label.split(' · ')[0]}</text>}
          </g>
        );
      })}
      {yTicks.map((t) => (
        <g key={t} transform={`translate(0,${y(t)})`}>
          <line className="grid" x1={m.l} x2={width - m.r} />
          <text className="lbl" x={m.l - 6} dy=".32em" textAnchor="end">{sUnits(t)}</text>
        </g>
      ))}
      {x.ticks(compact ? 3 : width < 600 ? 4 : 8).map((t) => <text key={+t} className="lbl" x={x(t)} y={height - m.b + 16} textAnchor="middle">{fmtDay(t)}</text>)}
      <line className="axis" x1={m.l} x2={width - m.r} y1={height - m.b} y2={height - m.b} />
      {bandId && paths.filter((p) => p.id === bandId && p.pts[0].lo != null).map((p) => (
        <path key={`band-${p.fold}`} fill={colorOf(bandId)} opacity={0.14} pointerEvents="none"
          d={`M${p.pts.map((q) => `${x(q.x)},${y(Math.min(q.hi!, ymax * 1.05))}`).join('L')}L${[...p.pts].reverse().map((q) => `${x(q.x)},${y(Math.max(q.lo!, log ? ymin : 0))}`).join('L')}Z`} />
      ))}
      <path d={ln(actual) ?? ''} fill="none" stroke="var(--fg)" strokeOpacity={0.85} strokeWidth={1.4} pointerEvents="none" />
      {paths.map((p) => <path key={`${p.id}-${p.fold}`} d={ln(p.pts) ?? ''} fill="none" stroke={colorOf(p.id)} strokeWidth={compact ? 1.8 : 2.2} strokeDasharray={p.id === 'snaive' ? '4 3' : undefined} pointerEvents="none" />)}
      {hover && (
        <g pointerEvents="none" transform={`translate(${x(hover)},0)`}>
          <line y1={m.t} y2={height - m.b} stroke="var(--fg)" strokeOpacity={0.35} />
          {chosen.map((id) => { const p = at(id, hover); return p ? <circle key={id} cy={y(p.y)} r={3.5} fill={colorOf(id)} stroke="var(--panel)" strokeWidth={1.5} /> : null; })}
        </g>
      )}
      <rect x={m.l} y={m.t} width={width - m.l - m.r} height={height - m.t - m.b} fill="transparent" onPointerMove={onMove} onPointerLeave={() => { setHover(null); tip.hide(); }} />
    </svg>
  );
}

function SkillBars({ width, rows, chosen, onSelect }: { width: number; rows: ModelScore[]; chosen: string[]; onSelect: (id: string, additive: boolean) => void }) {
  const tip = useTipHandlers();
  const lw = width < 500 ? 112 : 150, vw = 52, bh = 16, gap = 6;
  const vals = rows.map((r) => r.m.skill ?? 0);
  const lo = Math.min(0, min(vals) ?? 0), hi = Math.max(0, max(vals) ?? 0);
  // Very poor models can be hundreds of percent worse; clip the axis so the useful range stays readable.
  const x = scaleLinear().domain([Math.max(lo, -60), Math.max(hi, 10)]).nice().range([lw, width - vw]);
  const h = rows.length * (bh + gap) + 22;
  return (
    <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h}>
      {x.ticks(5).map((t) => (
        <g key={t}>
          <line className="grid" x1={x(t)} x2={x(t)} y1={0} y2={h - 20} />
          <text className="lbl" x={x(t)} y={h - 6} textAnchor="middle">{t > 0 ? '+' : ''}{t}%</text>
        </g>
      ))}
      <line x1={x(0)} x2={x(0)} y1={0} y2={h - 20} stroke="var(--fg2)" />
      {rows.map((r, i) => {
        const v = r.m.skill ?? 0, cv = Math.max(v, x.domain()[0]);
        const on = chosen.includes(r.id);
        return (
          <g key={r.id} transform={`translate(0,${i * (bh + gap)})`} opacity={on ? 1 : 0.55} {...selectable(r.id, onSelect)}
            {...tip({ title: r.name, rows: [['Family', r.family], ['Skill', signed(r.m.skill)], ['MAE', fmtMetric('mae', r.m.mae)], ['Bias', signed(r.m.bias)]], hint: r.description })}>
            <rect x={0} y={-2} width={width} height={bh + 4} fill="transparent" />
            <text className="nlbl" x={lw - 8} y={bh / 2} dy=".35em" textAnchor="end" fontWeight={on ? 600 : 400}>{r.name}</text>
            <rect x={Math.min(x(0), x(cv))} y={0} width={Math.max(1, Math.abs(x(cv) - x(0)))} height={bh} rx={3} fill={FAMILY_COLOR[r.family]} />
            {v < x.domain()[0] && <text className="lbl" x={x(cv) + 4} y={bh / 2} dy=".35em">◂</text>}
            <text className="val" x={width - vw + 6} y={bh / 2} dy=".35em" fill="var(--fg2)">{signed(r.m.skill)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function HorizonChart({ width, series, chosen, colorOf, models }: { width: number; series: ForecastSeries; chosen: string[]; colorOf: (id: string) => string; models: ForecastModel[] }) {
  const tip = useTip();
  const [hx, setHx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const height = 250, m = { t: 10, r: 12, b: 30, l: 52 };
  const lines = chosen.map((id) => ({ id, v: series.horizonMae[id] ?? [] })).filter((l) => l.v.length);
  const n = max(lines, (l) => l.v.length) ?? 28;
  const x = scaleLinear().domain([1, n]).range([m.l, width - m.r]);
  const y = scaleLinear().domain([0, (max(lines.flatMap((l) => l.v)) ?? 1) * 1.05]).nice().range([height - m.b, m.t]);
  const ln = line<number>().x((_, i) => x(i + 1)).y((v) => y(v));
  return (
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      {y.ticks(5).map((t) => (
        <g key={t} transform={`translate(0,${y(t)})`}>
          <line className="grid" x1={m.l} x2={width - m.r} />
          <text className="lbl" x={m.l - 6} dy=".32em" textAnchor="end">{sUnits(t)}</text>
        </g>
      ))}
      {[1, 7, 14, 21, 28].filter((d) => d <= n).map((d) => <text key={d} className="lbl" x={x(d)} y={height - m.b + 15} textAnchor="middle">{d}</text>)}
      <text className="lbl" x={(m.l + width - m.r) / 2} y={height - 2} textAnchor="middle">Days ahead</text>
      <line className="axis" x1={m.l} x2={width - m.r} y1={height - m.b} y2={height - m.b} />
      {lines.map((l) => <path key={l.id} d={ln(l.v) ?? ''} fill="none" stroke={colorOf(l.id)} strokeWidth={2} strokeDasharray={l.id === 'snaive' ? '4 3' : undefined} />)}
      {hx != null && <line x1={x(hx)} x2={x(hx)} y1={m.t} y2={height - m.b} stroke="var(--fg)" strokeOpacity={0.35} pointerEvents="none" />}
      <rect x={m.l} y={m.t} width={width - m.l - m.r} height={height - m.t - m.b} fill="transparent"
        onPointerMove={(e) => {
          const r = svgRef.current!.getBoundingClientRect();
          const d = Math.min(n, Math.max(1, Math.round(x.invert(((e.clientX - r.left) / r.width) * width))));
          setHx(d);
          tip.show(e, { title: `${d} day${d > 1 ? 's' : ''} ahead`, rows: lines.map((l) => [models.find((mm) => mm.id === l.id)?.name ?? l.id, `MAE ${fmtInt(Math.round(l.v[d - 1]))}`]) });
        }}
        onPointerLeave={() => { setHx(null); tip.hide(); }} />
    </svg>
  );
}

function ErrorTimeline({ width, summary, series, chosen, colorOf }: {
  width: number; summary: ForecastSummary; series: ForecastSeries; chosen: string[]; colorOf: (id: string) => string;
}) {
  const tip = useTip();
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<Date | null>(null);
  const height = 250, m = { t: 10, r: 12, b: 26, l: 52 };
  const lines = chosen.map((id) => ({
    id,
    segs: summary.folds.map((f) => {
      const p = series.forecasts[id]?.[f.id];
      const s0 = parseDate(f.start);
      return p ? p.absErr.map((v, i) => ({ x: utcDay.offset(s0, i), y: v })) : [];
    }).filter((sg) => sg.length),
  })).filter((l) => l.segs.length);
  const all = lines.flatMap((l) => l.segs.flat());
  if (!all.length) return <Skeleton h={height} />;
  const x = scaleUtc().domain([parseDate(summary.folds[0].start), parseDate(summary.folds[summary.folds.length - 1].end)]).range([m.l, width - m.r]);
  const y = scaleLinear().domain([0, (max(all, (d) => d.y) ?? 1) * 1.05]).nice().range([height - m.b, m.t]);
  const ln = line<{ x: Date; y: number }>().x((d) => x(d.x)).y((d) => y(d.y));
  const days = [...new Set(all.map((d) => +d.x))].sort((a, b) => a - b).map((n) => new Date(n));
  const name = (id: string) => summary.models.find((mm) => mm.id === id)?.name ?? id;
  const at = (id: string, d: Date) => lines.find((l) => l.id === id)?.segs.flat().find((q) => +q.x === +d);
  return (
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      {summary.folds.map((f, i) => {
        const x0 = x(parseDate(f.start)), x1 = x(utcDay.offset(parseDate(f.end), 1));
        return <rect key={f.id} x={x0} y={m.t} width={Math.min(x1, width - m.r) - x0} height={height - m.t - m.b} fill={i === summary.folds.length - 1 ? 'var(--accent)' : 'var(--fg)'} opacity={i === summary.folds.length - 1 ? 0.07 : i % 2 ? 0.03 : 0.055} />;
      })}
      {y.ticks(5).map((t) => (
        <g key={t} transform={`translate(0,${y(t)})`}>
          <line className="grid" x1={m.l} x2={width - m.r} />
          <text className="lbl" x={m.l - 6} dy=".32em" textAnchor="end">{sUnits(t)}</text>
        </g>
      ))}
      {x.ticks(width < 500 ? 3 : 5).map((t) => <text key={+t} className="lbl" x={x(t)} y={height - m.b + 16} textAnchor="middle">{fmtDay(t)}</text>)}
      <line className="axis" x1={m.l} x2={width - m.r} y1={height - m.b} y2={height - m.b} />
      {lines.flatMap((l) => l.segs.map((sg, i) => <path key={`${l.id}-${i}`} d={ln(sg) ?? ''} fill="none" stroke={colorOf(l.id)} strokeWidth={1.8} strokeDasharray={l.id === 'snaive' ? '4 3' : undefined} pointerEvents="none" />))}
      {hover && <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={height - m.b} stroke="var(--fg)" strokeOpacity={0.35} pointerEvents="none" />}
      <rect x={m.l} y={m.t} width={width - m.l - m.r} height={height - m.t - m.b} fill="transparent"
        onPointerMove={(e) => {
          const r = svgRef.current!.getBoundingClientRect();
          const d = days[bisector((v: Date) => v).center(days, x.invert(((e.clientX - r.left) / r.width) * width))];
          setHover(d);
          tip.show(e, { title: fmtDate(d), rows: lines.map((l) => [name(l.id), `|error| ${fmtInt(Math.round(at(l.id, d)?.y ?? 0))}`]) });
        }}
        onPointerLeave={() => { setHover(null); tip.hide(); }} />
    </svg>
  );
}

function SegmentMatrix({ width, summary, foldIds, segment, model, themeKey, onSelect }: {
  width: number; summary: ForecastSummary; foldIds: string[]; segment: string; model: string; themeKey: string; onSelect: (segment: string, model: string) => void;
}) {
  const cells = useMemo(() => {
    const pos = interpolateRgb(cssVar('--q1') || '#cde2fb', cssVar('--q4') || '#1c5cab');
    const neg = interpolateRgb(cssVar('--panel') || '#fff', cssVar('--s2') || '#d95926');
    return summary.segments.flatMap((sg) => {
      const sc = aggregate(summary, sg.id, foldIds);
      const winner = [...sc].sort((a, b) => (b.m.skill ?? -1e9) - (a.m.skill ?? -1e9))[0]?.id;
      return sc.map((r) => {
        const v = r.m.skill ?? 0;
        const t = v >= 0 ? Math.min(1, v / 30) : Math.min(1, -v / 40);
        return {
          row: sg.id, col: r.id, value: v, label: width < 900 ? '' : `${v >= 0 ? '+' : ''}${v.toFixed(0)}`,
          color: v >= 0 ? pos(0.08 + 0.92 * t) : neg(0.25 + 0.75 * t), textDark: v >= 0 ? t < 0.55 : t < 0.7,
          active: sg.id === segment || undefined, winner: r.id === winner,
          tip: { title: `${r.name} · ${sg.label}`, rows: [['Skill', signed(r.m.skill)], ['MAE', fmtMetric('mae', r.m.mae)], ['Bias', signed(r.m.bias)]] as [string, string][], hint: `${r.id === winner ? '★ Best model for this segment. ' : ''}Click to chart ${r.name} on ${sg.label} in the panels above` },
        };
      });
    });
    // themeKey re-reads the CSS colors when the theme flips.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary, foldIds, themeKey, width]);
  const rows = summary.segments.map((s) => s.id);
  const cols = summary.models.map((m) => m.id);
  const label = new Map(summary.segments.map((s) => [s.id, s.label]));
  return (
    <div className="fc-matrix">
      <Heatmap rows={rows} cols={cols} width={width} cellH={28} labelW={width < 600 ? 92 : 128}
        rowLabel={(r) => label.get(r) ?? r} colLabel={(c) => SHORT[c] ?? c}
        cells={cells.map((c) => ({ ...c, label: c.winner && c.label ? `★${c.label}` : c.label, active: undefined, selected: c.row === segment && c.col === model }))}
        highlightRow={segment}
        onSelect={(r, c) => onSelect(r, c)} />
    </div>
  );
}
