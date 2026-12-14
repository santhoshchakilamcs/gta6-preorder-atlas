import { extent, max, scaleBand, scaleLinear, scaleLog } from 'd3';
import type { KeyboardEvent, MouseEvent } from 'react';
import { additiveClick } from '../lib/store';
import { linreg } from '../lib/format';
import { Empty, useTipHandlers, type TipContent } from '../components/ui';

/** Rounded only at the data end (right side for horizontal bars, top for vertical). */
export const rrH = (x: number, y: number, w: number, h: number, r = 4) => {
  r = Math.min(r, w, h / 2);
  return w <= 0 || h <= 0 ? '' : `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
};
export const rrV = (x: number, y: number, w: number, h: number, r = 4) => {
  r = Math.min(r, w / 2, h);
  return w <= 0 || h <= 0 ? '' : `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};
const clip = (s: string, px: number) => {
  const n = Math.max(4, Math.floor(px / 6.6));
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

export type SelectFn = (key: string, additive: boolean) => void;
/** Click + keyboard handlers that make an SVG mark behave like a selectable BI visual. */
export function selectable(key: string, onSelect?: SelectFn) {
  if (!onSelect) return {};
  return {
    role: 'button',
    tabIndex: 0,
    style: { cursor: 'pointer' },
    onClick: (e: MouseEvent) => onSelect(key, additiveClick(e)),
    onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(key, additiveClick(e)); } },
  };
}
const DIM = 0.28;

/* ---------- Horizontal bars ---------- */

/** `track` draws a lighter bar behind the value (a target, a total); `text` overrides the value label. */
export interface HBarDatum { key: string; label: string; value: number; track?: number; text?: string; color?: string; active?: boolean; tip: TipContent }
export function HBar({ data, width, fmt, labelW = 130, valueW = 58, bh = 18, gap = 7, domainMax, onSelect }: {
  data: HBarDatum[]; width: number; fmt: (v: number) => string; labelW?: number; valueW?: number; bh?: number; gap?: number; domainMax?: number; onSelect?: SelectFn;
}) {
  const tip = useTipHandlers();
  if (data.length === 0) return <Empty />;
  const h = data.length * (bh + gap) + 2;
  const x = scaleLinear().domain([0, domainMax ?? (max(data, (d) => Math.max(d.value, d.track ?? 0)) || 1)]).range([labelW, width - valueW]);
  return (
    <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h}>
      {data.map((d, i) => (
        <g key={d.key} transform={`translate(0,${i * (bh + gap)})`} opacity={d.active === false ? DIM : 1} {...selectable(d.key, onSelect)} {...tip(d.tip)} aria-label={`${d.label}: ${fmt(d.value)}`}>
          <rect x={0} y={-gap / 2} width={width} height={bh + gap} fill="transparent" />
          <text className="nlbl" x={labelW - 8} y={bh / 2} dy=".35em" textAnchor="end">{clip(d.label, labelW - 12)}</text>
          {d.track !== undefined && <path d={rrH(labelW, 0, x(d.track) - labelW, bh)} fill="var(--q2)" opacity={0.5} />}
          <path d={rrH(labelW, 0, Math.max(0, x(d.value) - labelW), bh)} fill={d.color ?? 'var(--s1)'} />
          <text className="vlbl" x={x(Math.max(d.value, d.track ?? 0)) + 6} y={bh / 2} dy=".35em">{d.text ?? fmt(d.value)}</text>
        </g>
      ))}
    </svg>
  );
}

/* ---------- Vertical bars ---------- */

export interface VBarDatum { key: string; label: string; value: number; color?: string; active?: boolean; showLabel?: boolean; tip: TipContent }
export function VBar({ data, width, height = 200, yFmt, fmt, onSelect, pad = 0.25 }: {
  data: VBarDatum[]; width: number; height?: number; yFmt: (v: number) => string; fmt?: (v: number) => string; onSelect?: SelectFn; pad?: number;
}) {
  const tip = useTipHandlers();
  if (data.length === 0) return <Empty h={height} />;
  const m = { t: 18, r: 6, b: 24, l: 46 };
  const x = scaleBand().domain(data.map((d) => d.key)).range([m.l, width - m.r]).padding(pad);
  const y = scaleLinear().domain([0, (max(data, (d) => d.value) || 1) * 1.08]).nice().range([height - m.b, m.t]);
  const ticks = y.ticks(4);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      {ticks.map((t) => (
        <g key={t} transform={`translate(0,${y(t)})`}>
          <line className="grid" x1={m.l} x2={width - m.r} />
          <text className="lbl" x={m.l - 6} dy=".32em" textAnchor="end">{yFmt(t)}</text>
        </g>
      ))}
      <line className="axis" x1={m.l} x2={width - m.r} y1={height - m.b} y2={height - m.b} />
      {data.map((d) => (
        <g key={d.key} opacity={d.active === false ? DIM : 1} {...selectable(d.key, onSelect)} {...tip(d.tip)}>
          <rect x={(x(d.key) ?? 0) - (x.step() * x.paddingInner()) / 2} y={m.t} width={x.step()} height={height - m.t - m.b} fill="transparent" />
          <path d={rrV(x(d.key) ?? 0, y(d.value), x.bandwidth(), y(0) - y(d.value))} fill={d.color ?? 'var(--s1)'} />
          {d.showLabel && fmt && <text className="vlbl" x={(x(d.key) ?? 0) + x.bandwidth() / 2} y={y(d.value) - 5} textAnchor="middle">{fmt(d.value)}</text>}
          {d.label && <text className="lbl" x={(x(d.key) ?? 0) + x.bandwidth() / 2} y={height - m.b + 15} textAnchor="middle">{d.label}</text>}
        </g>
      ))}
    </svg>
  );
}

/* ---------- Scatter ---------- */

export interface ScatterDatum { key: string; x: number; y: number; label?: string; active?: boolean; tip: TipContent }
export function Scatter({ data, width, height = 300, xFmt, yFmt, xLabel, yLabel, yLog, trend, onSelect }: {
  data: ScatterDatum[]; width: number; height?: number; xFmt: (v: number) => string; yFmt: (v: number) => string;
  xLabel: string; yLabel: string; yLog?: boolean; trend?: boolean; onSelect?: SelectFn;
}) {
  const tip = useTipHandlers();
  if (data.length === 0) return <Empty h={height} />;
  const m = { t: 16, r: 18, b: 40, l: 52 };
  const xs = scaleLinear().domain(extent(data, (d) => d.x) as [number, number]).nice().range([m.l, width - m.r]);
  const yDom = extent(data, (d) => d.y) as [number, number];
  const ys = (yLog ? scaleLog().domain([Math.max(1, yDom[0]), yDom[1]]) : scaleLinear().domain(yDom)).nice().range([height - m.b, m.t]);
  const yTicks = yLog ? ys.ticks().filter((v) => /^10*$/.test(String(v))) : ys.ticks(5);
  const lr = trend && data.length > 2 ? linreg(data.map((d) => [d.x, d.y])) : null;
  const [x0, x1] = xs.domain();
  const anyInactive = data.some((d) => d.active === false);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      {yTicks.map((t) => (
        <g key={t} transform={`translate(0,${ys(t)})`}>
          <line className="grid" x1={m.l} x2={width - m.r} />
          <text className="lbl" x={m.l - 6} dy=".32em" textAnchor="end">{yFmt(t)}</text>
        </g>
      ))}
      {xs.ticks(6).map((t) => <text key={t} className="lbl" x={xs(t)} y={height - m.b + 16} textAnchor="middle">{xFmt(t)}</text>)}
      <line className="axis" x1={m.l} x2={width - m.r} y1={height - m.b} y2={height - m.b} />
      <text className="lbl" x={width - m.r} y={height - 6} textAnchor="end">{xLabel}</text>
      <text className="lbl" x={m.l + 4} y={m.t} dy=".3em">{yLabel}</text>
      {lr && <line x1={xs(x0)} x2={xs(x1)} y1={ys(lr.m * x0 + lr.b)} y2={ys(lr.m * x1 + lr.b)} stroke="var(--fg2)" strokeDasharray="4 4" strokeWidth={1.5} />}
      {[...data].sort((a, b) => Number(a.active !== false) - Number(b.active !== false)).map((d) => (
        <g key={d.key} {...selectable(d.key, onSelect)} {...tip(d.tip)} className="dot" opacity={d.active === false ? DIM : 1}>
          <circle cx={xs(d.x)} cy={ys(d.y)} r={10} fill="transparent" />
          <circle cx={xs(d.x)} cy={ys(d.y)} r={anyInactive && d.active ? 7 : 5} fill={anyInactive && d.active ? 'var(--accent)' : 'var(--s1)'} fillOpacity={0.85} stroke="var(--panel)" strokeWidth={2} />
          {d.label && <text className="vlbl" x={xs(d.x) + 9} y={ys(d.y)} dy=".35em">{d.label}</text>}
        </g>
      ))}
    </svg>
  );
}

/* ---------- Heatmap (rows × cols) ---------- */

export interface HeatCell { row: string; col: string; value: number; label: string; color: string; textDark: boolean; active?: boolean; selected?: boolean; tip: TipContent }
export function Heatmap({ rows, cols, cells, width, rowLabel, colLabel, cellH = 46, labelW = 70, highlightRow, onSelect }: {
  rows: string[]; cols: string[]; cells: HeatCell[]; width: number; rowLabel: (r: string) => string; colLabel: (c: string) => string;
  cellH?: number; labelW?: number; highlightRow?: string; onSelect?: (row: string, col: string, additive: boolean) => void;
}) {
  const tip = useTipHandlers();
  if (cells.length === 0) return <Empty />;
  const lw = labelW, top = 24;
  const cw = (width - lw) / cols.length;
  const h = top + rows.length * cellH + 2;
  return (
    <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h}>
      {cols.map((c, j) => <text key={c} className="lbl" x={lw + j * cw + cw / 2} y={14} textAnchor="middle">{colLabel(c)}</text>)}
      {highlightRow && rows.includes(highlightRow) && (
        <rect x={1} y={top + rows.indexOf(highlightRow) * cellH - 1} width={width - 2} height={cellH + 2} rx={5} fill="var(--accent)" opacity={0.16} pointerEvents="none" />
      )}
      {rows.map((r, i) => <text key={r} className="nlbl" x={lw - 8} y={top + i * cellH + cellH / 2} dy=".35em" textAnchor="end" fontWeight={r === highlightRow ? 700 : undefined}>{rowLabel(r)}</text>)}
      {cells.map((c) => {
        const i = rows.indexOf(c.row), j = cols.indexOf(c.col);
        return (
          <g key={c.row + c.col} opacity={c.active === false ? DIM : 1} {...tip(c.tip)}
            {...(onSelect ? selectable(`${c.row}\u0000${c.col}`, (k, add) => { const [r, col] = k.split('\u0000'); onSelect(r, col, add); }) : {})}>
            <rect x={lw + j * cw + 1} y={top + i * cellH + 1} width={cw - 2} height={cellH - 2} rx={4} fill={c.color} />
            <text x={lw + j * cw + cw / 2} y={top + i * cellH + cellH / 2} dy=".35em" textAnchor="middle" className="cell-lbl" fill={c.textDark ? '#111' : '#fff'}>{c.label}</text>
          </g>
        );
      })}
      {cells.filter((c) => c.selected).map((c) => {
        const i = rows.indexOf(c.row), j = cols.indexOf(c.col);
        return <rect key={`sel-${c.row}-${c.col}`} x={lw + j * cw} y={top + i * cellH} width={cw} height={cellH} rx={5} fill="none" stroke="var(--fg)" strokeWidth={2.5} pointerEvents="none" />;
      })}
    </svg>
  );
}
