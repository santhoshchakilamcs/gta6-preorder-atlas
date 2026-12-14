import { useState } from 'react';
import type { Filters, MetaResponse } from '@atlas/shared';
import { useSection } from '../lib/api';
import { actions, type Measure } from '../lib/store';
import { fmtDate, fmtInt, fmtPct, parseDate, sUSD, sUnits } from '../lib/format';
import { Timeline } from '../charts/time';
import { ErrorNote, Panel, SectionHead, Seg, Sized, Skeleton, Swatch } from '../components/ui';

export function Overview({ meta, filters, measure }: { meta: MetaResponse; filters: Filters; measure: Measure }) {
  const { data, error, isPlaceholderData } = useSection('overview', filters);
  const [scale, setScale] = useState<'log' | 'lin'>('log');
  if (error) return <ErrorNote error={error} />;
  const t = data?.totals;
  const kpis: [string, string, string][] = t
    ? [
        ['Preorder units', sUnits(t.u), fmtInt(t.u)],
        ['Gross revenue', sUSD(t.g), 'VAT inclusive, USD'],
        ['Transactions', sUnits(t.t), fmtInt(t.t)],
        ['Units per order', t.t ? (t.u / t.t).toFixed(2) : '—', 'average basket'],
        ['Target achieved', data.achievement == null ? '—' : fmtPct(data.achievement), data.achievement == null ? 'n/a with product or seller filters' : 'since preorders opened'],
        ['Cancelled', t.u ? fmtPct(t.x / t.u) : '—', sUnits(t.x) + ' units'],
      ]
    : [];

  let take = null;
  if (data && t && t.u > 0) {
    const inR = data.daily.filter((d) => d.inRange);
    const peak = inR.reduce((a, d) => (d.u > a.u ? d : a), inR[0]);
    const pre = inR.filter((d) => d.date < '2026-01-01').reduce((a, d) => a + d.u, 0);
    take = peak && (
      <><b>{fmtPct(pre / t.u)}</b> of units in this view arrived before preorders formally opened on Jan 1, 2026. The biggest day was <b>{fmtDate(parseDate(peak.date))}</b> with {fmtInt(peak.u)} units.</>
    );
  }

  return (
    <section id="overview">
      <SectionHead num="01" title="Executive overview">Totals for the current filters, then the shape of demand day by day.</SectionHead>
      <div className={`kpis${isPlaceholderData ? ' fading' : ''}`}>
        {t ? kpis.map(([l, v, s]) => <div className="kpi" key={l}><div className="l">{l}</div><div className="v">{v}</div><div className="s">{s}</div></div>)
          : Array.from({ length: 6 }, (_, i) => <div className="kpi" key={i}><Skeleton h={58} /></div>)}
      </div>
      <div className="grid">
        <Panel span={12} title="Daily preorders, announcement to release" loading={isPlaceholderData}
          question="Drag across the chart to filter every view to that period. Click a pin to zoom to that event's week. Click empty space to clear."
          actions={<div className="row-gap"><Seg label="Timeline scale" value={scale} onChange={setScale} options={[['log', 'Log'], ['lin', 'Linear']]} /></div>}
          legend={<><span><Swatch line color="var(--s1)" />Daily {measure === 'g' ? 'revenue' : 'units'}</span><span><Swatch line color="var(--fg2)" />7-day average</span><span><Swatch color="var(--accent)" />Release event</span></>}
          takeaway={take}>
          {data ? <Sized minH={260}>{(w) => <Timeline data={data.daily} meta={meta} width={w} measure={measure} scale={scale} from={filters.from} to={filters.to} onRange={actions.setRange} />}</Sized> : <Skeleton h={330} />}
        </Panel>
      </div>
    </section>
  );
}
