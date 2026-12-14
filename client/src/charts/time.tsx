import { area, bisector, curveStepAfter, line, max, min, scaleLinear, scaleLog, scaleUtc, utcDay, utcFormat, utcMonth } from 'd3';
import { useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { MetaResponse, OverviewResponse } from '@atlas/shared';
import { Empty, useTip, useTipHandlers, type TipContent } from '../components/ui';
import { fmtDate, fmtInt, isoDate, parseDate, sUSD, sUnits } from '../lib/format';
import type { Measure } from '../lib/store';
import { selectable, type SelectFn } from './charts';
import { additiveClick } from '../lib/store';

/**
 * Daily timeline that doubles as the date-range slicer: drag across it to filter every chart to
 * that period, click once to clear. Window bands and event pins come from /api/meta.
 */
export function Timeline({ data, meta, width, measure, scale, from, to, onRange }: {
  data: OverviewResponse['daily']; meta: MetaResponse; width: number; measure: Measure; scale: 'log' | 'lin';
  from?: string; to?: string; onRange: (from?: string, to?: string) => void;
}) {
  const tip = useTip();
  const tipH = useTipHandlers();
  const height = width < 600 ? 260 : 330;
  if (data.length === 0) return <Empty h={height} />;
  return <TimelineInner {...{ data, meta, width, measure, scale, from, to, onRange, tip, tipH, height }} />;
}

function TimelineInner({ data, meta, width, measure, scale, from, to, onRange, tip, tipH, height }: {
  data: OverviewResponse['daily']; meta: MetaResponse; width: number; measure: Measure; scale: 'log' | 'lin';
  from?: string; to?: string; onRange: (from?: string, to?: string) => void;
  tip: ReturnType<typeof useTip>; tipH: ReturnType<typeof useTipHandlers>; height: number;
}) {
  const m = { t: 30, r: 12, b: 28, l: 54 };
  const pts = useMemo(() => data.map((d) => ({ ...d, dt: parseDate(d.date), v: measure === 'g' ? d.g : d.u })), [data, measure]);
  const x = scaleUtc().domain([pts[0].dt, pts[pts.length - 1].dt]).range([m.l, width - m.r]);
  const vmax = max(pts, (d) => d.v) || 1;
  const y = scale === 'log'
    ? scaleLog().domain([Math.max(1, (min(pts, (d) => d.v) || 1) * 0.8), vmax * 1.2]).range([height - m.b, m.t]).clamp(true)
    : scaleLinear().domain([0, vmax * 1.05]).nice().range([height - m.b, m.t]);
  const yTicks = scale === 'log' ? y.ticks().filter((v) => /^[125]0*$/.test(String(v))) : y.ticks(5);
  const fmt = measure === 'g' ? sUSD : sUnits;
  const ma = pts.map((d, i) => { const s = pts.slice(Math.max(0, i - 6), i + 1); return { dt: d.dt, v: s.reduce((a, p) => a + p.v, 0) / s.length }; });
  const wins = meta.windows.map((w) => ({ ...w, s: parseDate(w.start), e: utcDay.offset(parseDate(w.end), 1) }));

  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null);
  const [hover, setHover] = useState<(typeof pts)[number] | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const localX = (e: RPointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    return Math.min(width - m.r, Math.max(m.l, ((e.clientX - r.left) / r.width) * width));
  };
  const bis = bisector((d: (typeof pts)[number]) => d.dt).center;
  const onMove = (e: RPointerEvent) => {
    const px = localX(e);
    if (drag) { setDrag({ ...drag, x1: px }); tip.hide(); return; }
    const d = pts[bis(pts, x.invert(px))];
    setHover(d);
    const w = wins.find((v) => d.dt >= v.s && d.dt < v.e);
    tip.show(e, { title: fmtDate(d.dt), rows: [['Units', fmtInt(d.u)], ['Revenue', sUSD(d.g)], ['Window', w?.name ?? '—']], hint: 'Drag to filter dates' });
  };
  const onUp = (e: RPointerEvent) => {
    if (!drag) return;
    const a = Math.min(drag.x0, drag.x1), b = Math.max(drag.x0, drag.x1);
    setDrag(null);
    (e.target as Element).releasePointerCapture?.(e.pointerId);
    if (b - a < 4) { if (from || to) onRange(undefined, undefined); return; }
    onRange(isoDate(utcDay.floor(x.invert(a))), isoDate(utcDay.floor(x.invert(b))));
  };

  const sel = drag
    ? [Math.min(drag.x0, drag.x1), Math.max(drag.x0, drag.x1)]
    : from || to
      ? [x(from ? parseDate(from) : pts[0].dt), x(utcDay.offset(to ? parseDate(to) : pts[pts.length - 1].dt, 1))]
      : null;

  return (
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="timeline">
      {wins.map((w, i) => <rect key={w.name} x={x(w.s)} width={Math.max(0, x(w.e) - x(w.s))} y={m.t} height={height - m.t - m.b} fill={i % 2 ? 'var(--grid)' : 'transparent'} />)}
      {yTicks.map((t) => (
        <g key={t} transform={`translate(0,${y(t)})`}>
          <line className="grid" x1={m.l} x2={width - m.r} />
          <text className="lbl" x={m.l - 6} dy=".32em" textAnchor="end">{fmt(t)}</text>
        </g>
      ))}
      {(width < 600 ? x.ticks(utcMonth.every(6)!) : x.ticks(9)).map((t) => (
        <text key={+t} className="lbl" x={x(t)} y={height - m.b + 16} textAnchor="middle">{width < 600 ? utcFormat('%b %y')(t) : x.tickFormat()(t)}</text>
      ))}
      <line className="axis" x1={m.l} x2={width - m.r} y1={height - m.b} y2={height - m.b} />
      <path d={area<(typeof pts)[number]>().x((d) => x(d.dt)).y0(height - m.b).y1((d) => y(d.v)).curve(curveStepAfter)(pts) ?? ''} fill="var(--s1)" fillOpacity={0.18} />
      <path d={line<(typeof pts)[number]>().x((d) => x(d.dt)).y((d) => y(d.v)).curve(curveStepAfter)(pts) ?? ''} fill="none" stroke="var(--s1)" strokeWidth={1.5} />
      <path d={line<{ dt: Date; v: number }>().x((d) => x(d.dt)).y((d) => y(d.v))(ma) ?? ''} fill="none" stroke="var(--fg2)" strokeWidth={2} />
      {sel && (
        <g pointerEvents="none">
          <rect x={m.l} width={Math.max(0, sel[0] - m.l)} y={m.t} height={height - m.t - m.b} fill="var(--bg)" opacity={0.55} />
          <rect x={sel[1]} width={Math.max(0, width - m.r - sel[1])} y={m.t} height={height - m.t - m.b} fill="var(--bg)" opacity={0.55} />
          <rect x={sel[0]} width={sel[1] - sel[0]} y={m.t} height={height - m.t - m.b} fill="none" stroke="var(--accent)" strokeWidth={1.5} rx={2} />
        </g>
      )}
      {hover && !drag && (
        <g pointerEvents="none" transform={`translate(${x(hover.dt)},0)`}>
          <line y1={m.t} y2={height - m.b} stroke="var(--fg)" strokeOpacity={0.45} />
          <circle cy={y(hover.v)} r={4.5} fill="var(--s1)" stroke="var(--panel)" strokeWidth={2} />
        </g>
      )}
      <rect x={m.l} y={m.t} width={width - m.l - m.r} height={height - m.t - m.b} fill="transparent" style={{ cursor: 'crosshair', touchAction: 'none' }}
        onPointerDown={(e) => { (e.target as Element).setPointerCapture(e.pointerId); const px = localX(e); setDrag({ x0: px, x1: px }); }}
        onPointerMove={onMove} onPointerUp={onUp}
        onPointerLeave={() => { setHover(null); if (!drag) tip.hide(); }} />
      {meta.events.map((ev) => {
        const ex = x(parseDate(ev.date));
        const c: TipContent = { title: ev.name, rows: [['Date', fmtDate(parseDate(ev.date))], ['Attention index', String(ev.attention)], ['Impact', '×' + ev.impact]], hint: 'Click to zoom to the event week' };
        const d = parseDate(ev.date);
        return (
          <g key={ev.name} transform={`translate(${ex},0)`} {...tipH(c)}
            {...selectable(ev.name, () => onRange(isoDate(utcDay.offset(d, -7)), isoDate(utcDay.offset(d, 7))))}>
            <line y1={m.t - 12} y2={height - m.b} stroke="var(--accent)" strokeOpacity={0.35} strokeDasharray="2 3" pointerEvents="none" />
            <circle cy={m.t - 12} r={9} fill="transparent" />
            <circle cy={m.t - 12} r={4.5} fill="var(--accent)" stroke="var(--panel)" strokeWidth={2} />
          </g>
        );
      })}
    </svg>
  );
}

/* ---------- Multi-series line (one series per key) ---------- */

export interface Series { key: string; color: string; active?: boolean; values: { x: Date; y: number }[] }
export function MultiLine({ series, width, height = 250, yFmt, xFmt, onSelect }: {
  series: Series[]; width: number; height?: number; yFmt: (v: number) => string; xFmt: (d: Date) => string; onSelect?: SelectFn;
}) {
  const tip = useTip();
  const m = { t: 12, r: 14, b: 26, l: 50 };
  const all = series.flatMap((s) => s.values);
  const [hx, setHx] = useState<Date | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  if (all.length === 0) return <Empty h={height} />;
  const xs = all.map((v) => v.x).sort((a, b) => +a - +b);
  const x = scaleUtc().domain([xs[0], xs[xs.length - 1]]).range([m.l, width - m.r]);
  const y = scaleLinear().domain([0, max(all, (v) => v.y) || 1]).nice().range([height - m.b, m.t]);
  const months = [...new Set(xs.map((d) => +d))].map((n) => new Date(n));
  const locate = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * width;
    const py = ((e.clientY - r.top) / r.height) * height;
    return { d: months[bisector((v: Date) => v).center(months, x.invert(px))], py };
  };
  return (
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      {y.ticks(5).map((t) => (
        <g key={t} transform={`translate(0,${y(t)})`}>
          <line className="grid" x1={m.l} x2={width - m.r} />
          <text className="lbl" x={m.l - 6} dy=".32em" textAnchor="end">{yFmt(t)}</text>
        </g>
      ))}
      {x.ticks(width < 500 ? 4 : 8).map((t) => <text key={+t} className="lbl" x={x(t)} y={height - m.b + 16} textAnchor="middle">{xFmt(t)}</text>)}
      <line className="axis" x1={m.l} x2={width - m.r} y1={height - m.b} y2={height - m.b} />
      {series.map((s) => (
        <path key={s.key} opacity={s.active === false ? 0.25 : 1} d={line<{ x: Date; y: number }>().x((d) => x(d.x)).y((d) => y(d.y))(s.values) ?? ''} fill="none" stroke={s.color} strokeWidth={s.active === false ? 1.5 : 2.25} pointerEvents="none" />
      ))}
      {hx && (
        <g pointerEvents="none" transform={`translate(${x(hx)},0)`}>
          <line y1={m.t} y2={height - m.b} stroke="var(--fg)" strokeOpacity={0.4} />
          {series.map((s) => { const v = s.values.find((p) => +p.x === +hx); return v ? <circle key={s.key} cy={y(v.y)} r={4} fill={s.color} stroke="var(--panel)" strokeWidth={2} /> : null; })}
        </g>
      )}
      <rect x={m.l} y={m.t} width={width - m.l - m.r} height={height - m.t - m.b} fill="transparent" style={{ cursor: onSelect ? 'pointer' : undefined }}
        onPointerMove={(e) => {
          const { d } = locate(e);
          setHx(d);
          tip.show(e, { title: utcFormat('%B %Y')(d), rows: series.map((s) => [s.key, yFmt(s.values.find((p) => +p.x === +d)?.y ?? 0)]), hint: onSelect ? 'Click a line to filter to it' : undefined });
        }}
        onClick={(e) => {
          if (!onSelect) return;
          // Pick the series whose value at this month is closest to the pointer.
          const { d, py } = locate(e);
          let best: Series | null = null, dist = Infinity;
          for (const s of series) { const v = s.values.find((p) => +p.x === +d); if (v && Math.abs(y(v.y) - py) < dist) { dist = Math.abs(y(v.y) - py); best = s; } }
          if (best) onSelect(best.key, additiveClick(e));
        }}
        onPointerLeave={() => { setHx(null); tip.hide(); }} />
    </svg>
  );
}
