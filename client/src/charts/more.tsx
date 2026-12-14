import { geoEqualEarth, geoPath, interpolateRgbBasis, scaleLinear, scaleSequentialLog, scaleUtc, utcDay, utcFormat, utcYear } from 'd3';
import { useEffect, useMemo, useState } from 'react';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { Empty, useTipHandlers, type TipContent } from '../components/ui';
import { cssVar } from '../lib/colors';
import { parseDate } from '../lib/format';
import { selectable, type SelectFn } from './charts';

/* ---------- Choropleth ---------- */

type CountryFeature = Feature<Geometry, { name: string }> & { id: string };
let worldPromise: Promise<FeatureCollection<Geometry, { name: string }>> | null = null;
function loadWorld() {
  worldPromise ??= fetch(`${import.meta.env.BASE_URL}world.json`)
    .then((r) => r.json() as Promise<Topology<{ countries: GeometryCollection<{ name: string }> }>>)
    .then((t) => feature(t, t.objects.countries) as FeatureCollection<Geometry, { name: string }>);
  return worldPromise;
}

export interface MapDatum { iso3: string; value: number; active: boolean; tip: TipContent }
export function WorldMap({ data, width, onSelect, fmt, themeKey }: {
  data: MapDatum[]; width: number; onSelect: SelectFn; fmt: (v: number) => string; themeKey: string;
}) {
  const tip = useTipHandlers();
  const [world, setWorld] = useState<FeatureCollection<Geometry, { name: string }> | null>(null);
  useEffect(() => { loadWorld().then(setWorld).catch(() => setWorld(null)); }, []);
  const height = Math.round(width * 0.5);
  const byIso = useMemo(() => new Map(data.map((d) => [d.iso3, d])), [data]);
  // themeKey changes when light/dark flips, so the resolved ramp colors are re-read.
  const ramp = useMemo(() => ['--q1', '--q2', '--q3', '--q4', '--q5'].map(cssVar), [themeKey]);
  if (!world) return <div style={{ height }} className="skeleton" />;
  const vals = data.filter((d) => d.value > 0).map((d) => d.value);
  const lo = vals.length ? Math.min(...vals) : 1, hi = vals.length ? Math.max(...vals, lo * 1.01) : 2;
  const color = scaleSequentialLog(interpolateRgbBasis(ramp)).domain([lo || 1, hi || 2]);
  const proj = geoEqualEarth().fitSize([width, height], world);
  const path = geoPath(proj);
  return (
    <>
      <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
        {(world.features as CountryFeature[]).map((f, i) => {
          const d = byIso.get(f.id);
          const has = d && d.value > 0;
          return (
            <path key={`${f.id}-${i}`} d={path(f) ?? ''} className={has ? 'country' : undefined}
              fill={has ? color(d.value) : 'var(--empty)'} opacity={d && !d.active ? 0.3 : 1} stroke="var(--panel)" strokeWidth={0.6}
              {...(d ? tip(d.tip) : tip({ title: f.properties.name, rows: [['Status', 'Not in dataset']] }))}
              {...(has ? selectable(f.id, onSelect) : {})} />
          );
        })}
      </svg>
      <div className="legend map-legend">
        <span className="ramp-wrap">{fmt(lo)}<span className="ramp" />{fmt(hi)}</span>
        <span><i style={{ background: 'var(--empty)' }} />Not in dataset</span>
      </div>
    </>
  );
}

/* ---------- 100% stacked bars (rows × segments) ---------- */

export interface StackRow { key: string; label: string; active: boolean; segments: { key: string; value: number; color: string; active: boolean }[] }
export function Stacked100({ rows, width, onSelectRow, onSelectSegment }: {
  rows: StackRow[]; width: number; onSelectRow: SelectFn; onSelectSegment: SelectFn;
}) {
  const tip = useTipHandlers();
  if (rows.length === 0) return <Empty />;
  const lw = 112, bh = 18, gap = 6, h = rows.length * (bh + gap) + 22;
  const x = scaleLinear().domain([0, 1]).range([lw, width - 8]);
  return (
    <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h}>
      {rows.map((r, i) => {
        const tot = r.segments.reduce((a, s) => a + s.value, 0) || 1;
        let acc = 0;
        return (
          <g key={r.key} transform={`translate(0,${i * (bh + gap)})`} opacity={r.active ? 1 : 0.3}>
            <text className="nlbl link" x={lw - 8} y={bh / 2} dy=".35em" textAnchor="end" {...selectable(r.key, onSelectRow)}>{r.label}</text>
            {r.segments.map((s, j) => {
              const v = s.value / tot, x0 = x(acc), x1 = x(acc + v);
              acc += v;
              return (
                <g key={s.key} opacity={s.active ? 1 : 0.35} {...selectable(s.key, onSelectSegment)}
                  {...tip({ title: `${r.label} · ${s.key}`, rows: [['Share', (v * 100).toFixed(1) + '%']], hint: 'Click to filter to this platform' })}>
                  <rect x={x0 + (j ? 1 : 0)} width={Math.max(0, x1 - x0 - (j ? 1 : 0) - (j < r.segments.length - 1 ? 1 : 0))} height={bh} fill={s.color} />
                  {x1 - x0 > 36 && <text className="seg-lbl" x={(x0 + x1) / 2} y={bh / 2} dy=".35em" textAnchor="middle">{Math.round(v * 100)}%</text>}
                </g>
              );
            })}
          </g>
        );
      })}
      {[0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => <text key={t} className="lbl" x={x(t)} y={h - 6} textAnchor="middle">{t * 100}%</text>)}
    </svg>
  );
}

/* ---------- Gantt (campaign calendar) ---------- */

export interface GanttRow { key: string; label: string; start: string; end: string; color: string; valueLabel: string; active: boolean; tip: TipContent }
export function Gantt({ rows, width, domain, onSelect }: { rows: GanttRow[]; width: number; domain: [string, string]; onSelect: SelectFn }) {
  const tip = useTipHandlers();
  const lw = Math.min(200, width * 0.36), bh = 18, gap = 8, h = rows.length * (bh + gap) + 24;
  const x = scaleUtc().domain([parseDate(domain[0]), parseDate(domain[1])]).range([lw, width - 72]);
  const ticks = width < 600 ? x.ticks(utcYear.every(1)!) : x.ticks(9);
  return (
    <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h}>
      {ticks.map((t) => (
        <g key={+t}>
          <line className="grid" x1={x(t)} x2={x(t)} y1={0} y2={h - 20} />
          <text className="lbl" x={x(t)} y={h - 6} textAnchor="middle">{width < 600 ? utcFormat('%Y')(t) : x.tickFormat()(t)}</text>
        </g>
      ))}
      {rows.map((r, i) => {
        const x0 = x(parseDate(r.start)), x1 = Math.max(x0 + 4, x(utcDay.offset(parseDate(r.end), 1)));
        return (
          <g key={r.key} transform={`translate(0,${i * (bh + gap)})`} opacity={r.active ? 1 : 0.35} {...selectable(r.key, onSelect)} {...tip(r.tip)}>
            <rect y={-gap / 2} width={width} height={bh + gap} fill="transparent" />
            <text className="nlbl" x={lw - 8} y={bh / 2} dy=".35em" textAnchor="end">{r.label.length > lw / 6.6 ? r.label.slice(0, Math.floor(lw / 6.6) - 1) + '…' : r.label}</text>
            <rect x={x0} width={x1 - x0} height={bh} rx={4} fill={r.color} />
            <text className="vlbl" x={x1 + 6} y={bh / 2} dy=".35em">{r.valueLabel}</text>
          </g>
        );
      })}
    </svg>
  );
}
