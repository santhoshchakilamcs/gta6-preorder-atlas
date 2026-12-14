import { useIsFetching } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PREORDER_OPEN, type Dimension, type Filters, type MetaResponse } from '@atlas/shared';
import { actions, activeCount, type Measure } from '../lib/store';
import { fmtDate, parseDate, shortPlatform } from '../lib/format';
import { Seg } from './ui';

const LABEL: Record<Dimension, string> = {
  platform: 'Platform', edition: 'Edition', region: 'Region', country: 'Country', retailer: 'Retailer', channel: 'Channel',
};

function options(meta: MetaResponse, dim: Dimension): { value: string; label: string; group?: string }[] {
  switch (dim) {
    case 'platform': return meta.platforms.map((v) => ({ value: v, label: v }));
    case 'edition': return meta.editions.map((v) => ({ value: v, label: v }));
    case 'region': return meta.regions.map((v) => ({ value: v, label: v }));
    case 'country': return meta.countries.map((c) => ({ value: c.iso3, label: c.name, group: c.region }));
    case 'retailer': return meta.retailers.map((r) => ({ value: r.name, label: r.name, group: r.salesChannel }));
    case 'channel': return meta.channels.map((c) => ({ value: c.name, label: c.name, group: c.type }));
  }
}

/** A Power BI-style slicer: a dropdown of checkboxes with search for long lists. */
function Slicer({ dim, meta, selected }: { dim: Dimension; meta: MetaResponse; selected: string[] }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const opts = useMemo(() => options(meta, dim), [meta, dim]);
  const shown = q ? opts.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())) : opts;
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('pointerdown', close);
    addEventListener('keydown', esc);
    return () => { removeEventListener('pointerdown', close); removeEventListener('keydown', esc); };
  }, [open]);
  const summary = selected.length === 0 ? 'All' : selected.length === 1 ? opts.find((o) => o.value === selected[0])?.label ?? selected[0] : `${selected.length} selected`;
  const toggle = (v: string) => actions.set(dim, selected.includes(v) ? selected.filter((s) => s !== v) : [...selected, v]);
  return (
    <div className="slicer" ref={ref}>
      <button type="button" className={`slicer-btn${selected.length ? ' on' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="slicer-k">{LABEL[dim]}</span>
        <span className="slicer-v">{dim === 'platform' && selected.length === 1 ? shortPlatform(summary) : summary}</span>
        <span aria-hidden>▾</span>
      </button>
      {open && (
        <div className="pop" role="dialog" aria-label={`${LABEL[dim]} filter`}>
          {opts.length > 10 && <input className="pop-search" id={`search-${dim}`} placeholder={`Search ${LABEL[dim].toLowerCase()}…`} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />}
          <div className="pop-actions">
            <button type="button" onClick={() => actions.set(dim, shown.map((o) => o.value))}>Select {q ? 'matches' : 'all'}</button>
            <button type="button" onClick={() => actions.set(dim, [])} disabled={!selected.length}>Clear</button>
          </div>
          <div className="pop-list">
            {shown.map((o) => (
              <label key={o.value} className="pop-item">
                <input type="checkbox" checked={selected.includes(o.value)} onChange={() => toggle(o.value)} />
                <span>{o.label}</span>
                {o.group && <span className="pop-g">{o.group}</span>}
              </label>
            ))}
            {!shown.length && <div className="pop-empty">No matches</div>}
          </div>
        </div>
      )}
    </div>
  );
}

const PRESETS: [string, string | undefined, string | undefined][] = [
  ['All dates', undefined, undefined],
  ['2025 (pre-orders closed)', '2025-01-01', '2025-12-31'],
  ['Since preorders opened', PREORDER_OPEN, undefined],
  ['Final 30 days', '2026-07-10', '2026-08-08'],
  ['Release week', '2026-08-02', '2026-08-08'],
];

function DateSlicer({ meta, f }: { meta: MetaResponse; f: Filters }) {
  const preset = PRESETS.findIndex(([, a, b]) => (a ?? '') === (f.from ?? '') && (b ?? '') === (f.to ?? ''));
  return (
    <div className="date-slicer">
      <select id="date-preset" aria-label="Date range preset" value={preset >= 0 ? preset : 'custom'}
        onChange={(e) => { const p = PRESETS[Number(e.target.value)]; if (p) actions.setRange(p[1], p[2]); }}>
        {PRESETS.map(([l], i) => <option key={l} value={i}>{l}</option>)}
        {preset < 0 && <option value="custom">Custom range</option>}
      </select>
      <input id="date-from" type="date" aria-label="From" min={meta.dateMin} max={meta.dateMax} value={f.from ?? ''} onChange={(e) => actions.setRange(e.target.value || undefined, f.to)} />
      <span className="muted">→</span>
      <input id="date-to" type="date" aria-label="To" min={meta.dateMin} max={meta.dateMax} value={f.to ?? ''} onChange={(e) => actions.setRange(f.from, e.target.value || undefined)} />
    </div>
  );
}

export function FilterBar({ meta, filters, measure }: { meta: MetaResponse; filters: Filters; measure: Measure }) {
  const fetching = useIsFetching() > 0;
  const n = activeCount(filters);
  const names = useMemo(() => new Map(meta.countries.map((c) => [c.iso3, c.name])), [meta]);
  const chips: { dim: Dimension | 'date'; value: string; label: string }[] = [];
  if (filters.from || filters.to) {
    chips.push({ dim: 'date', value: '', label: `${filters.from ? fmtDate(parseDate(filters.from)) : 'Start'} – ${filters.to ? fmtDate(parseDate(filters.to)) : 'Release'}` });
  }
  (Object.keys(LABEL) as Dimension[]).forEach((d) => filters[d].forEach((v) => chips.push({ dim: d, value: v, label: d === 'country' ? names.get(v) ?? v : v })));
  const [open, setOpen] = useState(false);
  return (
    <div className={`filterbar${open ? ' open' : ''}`}>
      <button type="button" className="fb-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        Filters{n > 0 ? ` (${n})` : ''} <span aria-hidden>{open ? '▴' : '▾'}</span>
        <span className={`status${fetching ? ' busy' : ''}`}>{fetching ? 'Querying…' : 'Live'}</span>
      </button>
      <div className="fb-row fb-body">
        <Seg label="Measure" value={measure} onChange={actions.setMeasure} options={[['u', 'Units'], ['g', 'Revenue']]} />
        {(Object.keys(LABEL) as Dimension[]).map((d) => <Slicer key={d} dim={d} meta={meta} selected={filters[d]} />)}
        <DateSlicer meta={meta} f={filters} />
        <span className={`status${fetching ? ' busy' : ''}`} aria-live="polite">{fetching ? 'Querying 2.5M rows…' : 'Live'}</span>
      </div>
      {n > 0 && (
        <div className="fb-row chips">
          <span className="muted">Filtered by</span>
          {chips.map((c) => (
            <button key={c.dim + c.value} type="button" className="chip"
              onClick={() => (c.dim === 'date' ? actions.setRange() : actions.set(c.dim, filters[c.dim].filter((v) => v !== c.value)))}
              aria-label={`Remove filter ${c.label}`}>
              <span className="chip-k">{c.dim === 'date' ? 'Dates' : LABEL[c.dim]}</span>{c.label}<span aria-hidden>×</span>
            </button>
          ))}
          <button type="button" className="chip reset" onClick={actions.clearAll}>Reset all</button>
        </div>
      )}
    </div>
  );
}
