import { utcDay } from 'd3';
import type { Filters, MetaResponse } from '@atlas/shared';
import { useSection } from '../lib/api';
import { actions, isOn, type Measure } from '../lib/store';
import { byMeasure, fmtDate, fmtInt, fmtPct, isoDate, measureLabel, parseDate, sUSD, sUnits, shortEdition, shortPlatform } from '../lib/format';
import { INTENSITY_COLOR, SALES_CHANNEL_COLOR } from '../lib/colors';
import { HBar, Heatmap, VBar } from '../charts/charts';
import { Gantt } from '../charts/more';
import { ErrorNote, Panel, SectionHead, Sized, Skeleton, Swatch } from '../components/ui';

const HINT = 'Click to cross-filter · ⌘/Ctrl-click to add';
const val = (m: Measure) => (r: { u: number; g: number }) => (m === 'g' ? r.g : r.u);
const DOW = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const zoomTo = (start: string, end: string) => actions.setRange(start, end);

export function Retail({ filters, measure }: { filters: Filters; measure: Measure }) {
  const { data, error, isPlaceholderData: stale } = useSection('retail', filters);
  if (error) return <ErrorNote error={error} />;
  const v = val(measure), fmt = byMeasure(measure);
  const top = [...(data?.retailers ?? [])].sort((a, b) => v(b) - v(a)).slice(0, 15);
  const ch = [...(data?.channels ?? [])].filter((c) => c.orders > 0).map((c) => ({ ...c, aos: c.units / c.orders })).sort((a, b) => b.aos - a.aos);
  const types = new Map<string, { u: number; g: number }>();
  for (const c of data?.channels ?? []) { const t = types.get(c.type) ?? { u: 0, g: 0 }; t.u += c.units; t.g += c.g; types.set(c.type, t); }
  const typeRows = [...types.entries()].map(([k, t]) => ({ k, ...t })).sort((a, b) => v(b) - v(a));
  const typeTot = typeRows.reduce((a, t) => a + v(t), 0);
  const dig = typeRows.filter((t) => t.k === 'Digital' || t.k === 'Online').reduce((a, t) => a + v(t), 0);
  const phy = typeRows.filter((t) => t.k === 'Physical').reduce((a, t) => a + v(t), 0);
  return (
    <section id="retail">
      <SectionHead num="06" title="Retail &amp; channels">Which storefronts took the orders, and how basket size differs by channel. Click a retailer or channel to filter.</SectionHead>
      <div className="grid">
        <Panel span={7} title={`Top 15 retailers by ${measureLabel(measure).toLowerCase()}`} question="Which retailers generate the most volume? Colored by sales channel." loading={stale} hint={HINT}
          legend={Object.entries(SALES_CHANNEL_COLOR).map(([k, c]) => <span key={k}><Swatch color={c} />{k}</span>)}>
          {data ? <Sized>{(w) => (
            <HBar width={w} labelW={136} fmt={fmt} onSelect={(k, a) => actions.select('retailer', k, a)}
              data={top.map((r) => ({ key: r.name, label: r.name, value: v(r), color: SALES_CHANNEL_COLOR[r.salesChannel], active: isOn(filters, 'retailer', r.name),
                tip: { title: r.name, rows: [['Type', r.type], ['Channel', r.salesChannel], ['Units', fmtInt(r.u)], ['Revenue', sUSD(r.g)]], hint: HINT } }))} />
          )}</Sized> : <Skeleton h={380} />}
        </Panel>
        <Panel span={5} title="Average units per order by channel" question="Which channels have the largest baskets? From 2.6M transactions." loading={stale} hint={HINT}
          takeaway={ch.length > 1 && <>Basket size barely moves: <b>{ch[0].name}</b> leads at {ch[0].aos.toFixed(2)} units per order vs. {ch[ch.length - 1].aos.toFixed(2)} for {ch[ch.length - 1].name}.</>}>
          {data ? <Sized>{(w) => (
            <HBar width={w} labelW={150} valueW={44} bh={15} gap={6} fmt={(x) => x.toFixed(3)} onSelect={(k, a) => actions.select('channel', k, a)}
              data={ch.map((c) => ({ key: c.name, label: c.name, value: c.aos, active: isOn(filters, 'channel', c.name),
                tip: { title: c.name, rows: [['Type', c.type], ['Units / order', c.aos.toFixed(3)], ['Orders', fmtInt(c.orders)], ['Units', fmtInt(c.units)]], hint: HINT } }))} />
          )}</Sized> : <Skeleton />}
        </Panel>
        <Panel span={12} title={`${measureLabel(measure)} by channel type`} question="How does digital vs. physical distribution affect demand? Click a type to filter to all its channels." loading={stale}
          takeaway={typeTot > 0 && <>Pure digital and online channels take <b>{fmtPct(dig / typeTot)}</b>; pure physical channels take <b>{fmtPct(phy / typeTot)}</b>.</>}>
          {data ? <Sized>{(w) => (
            <HBar width={w} labelW={130} valueW={110} bh={20} fmt={fmt}
              onSelect={(k) => actions.set('channel', (data.channels ?? []).filter((c) => c.type === k).map((c) => c.name))}
              data={typeRows.map((t) => ({ key: t.k, label: t.k, value: v(t), text: `${fmt(v(t))} · ${fmtPct(v(t) / typeTot)}`,
                tip: { title: t.k, rows: [['Units', fmtInt(t.u)], ['Revenue', sUSD(t.g)], ['Share', fmtPct(v(t) / typeTot)]], hint: 'Click to filter to these channels' } }))} />
          )}</Sized> : <Skeleton h={160} />}
        </Panel>
      </div>
    </section>
  );
}

export function Marketing({ meta, filters }: { meta: MetaResponse; filters: Filters }) {
  const { data, error, isPlaceholderData: stale } = useSection('marketing', filters);
  if (error) return <ErrorNote error={error} />;
  const inRange = (s: string, e: string) => (!filters.from || e >= filters.from) && (!filters.to || s <= filters.to);
  const ev = [...(data?.events ?? [])].filter((e) => e.lift != null).sort((a, b) => (b.lift ?? 0) - (a.lift ?? 0));
  const camps = [...(data?.campaigns ?? [])];
  const withAch = camps.filter((c) => c.achievement != null).sort((a, b) => (b.achievement ?? 0) - (a.achievement ?? 0));
  const avgBy = (k: string) => { const r = withAch.filter((c) => c.intensity === k); return r.reduce((a, c) => a + (c.achievement ?? 0), 0) / (r.length || 1); };
  return (
    <section id="marketing">
      <SectionHead num="07" title="Marketing &amp; events">Twelve campaigns and fourteen release events. Click a campaign or event to zoom every chart to its dates.</SectionHead>
      <div className="grid">
        <Panel span={12} title="Campaign calendar and demand during each run" question="Which campaigns generate the strongest demand? Figure = average daily units while it ran." loading={stale}
          hint="Click a campaign to filter all charts to its run"
          legend={Object.entries(INTENSITY_COLOR).map(([k, c]) => <span key={k}><Swatch color={c} />{k} intensity</span>)}>
          {data ? <Sized>{(w) => (
            <Gantt width={w} domain={[meta.dateMin, meta.dateMax]} onSelect={(k) => { const c = camps.find((x) => x.name === k)!; zoomTo(c.start, c.end); }}
              rows={camps.map((c) => ({ key: c.name, label: c.name, start: c.start, end: c.end, color: INTENSITY_COLOR[c.intensity] ?? 'var(--q3)', valueLabel: sUnits(c.avgDaily) + '/day',
                active: inRange(c.start, c.end),
                tip: { title: c.name, rows: [['Run', `${fmtDate(parseDate(c.start))} – ${fmtDate(parseDate(c.end))}`], ['Intensity', c.intensity], ['Reach', sUnits(c.reach)], ['Engagement', c.engagementPct + '%'], ['Avg daily units', fmtInt(Math.round(c.avgDaily))]], hint: 'Click to zoom to this run' } }))} />
          )}</Sized> : <Skeleton h={340} />}
        </Panel>
        <Panel span={7} title="Event-day lift" question="Do major events create spikes? Units over the event day and next two days vs. the 7 days before." loading={stale} hint="Click an event to zoom to its week"
          takeaway={ev.length > 0 && <><b>{ev[0].name}</b> produced the sharpest spike (×{ev[0].lift!.toFixed(1)}). {ev.filter((e) => (e.lift ?? 0) >= 1.5).length} of {ev.length} events lifted demand by 50% or more.</>}>
          {data ? <Sized>{(w) => (
            <HBar width={w} labelW={Math.min(220, w * 0.42)} valueW={48} bh={15} gap={6} fmt={(x) => '×' + x.toFixed(2)}
              onSelect={(k) => { const d = parseDate(ev.find((e) => e.name === k)!.date); zoomTo(isoDate(utcDay.offset(d, -7)), isoDate(utcDay.offset(d, 7))); }}
              data={ev.map((e) => ({ key: e.name, label: e.name, value: e.lift ?? 0, color: (e.lift ?? 0) >= 1.5 ? 'var(--s1)' : 'var(--q2)', active: inRange(e.date, e.date),
                tip: { title: e.name, rows: [['Date', fmtDate(parseDate(e.date))], ['7 days before', fmtInt(Math.round(e.pre)) + '/day'], ['Event + 2 days', fmtInt(Math.round(e.post)) + '/day'], ['Lift', '×' + (e.lift ?? 0).toFixed(2)]] } }))} />
          )}</Sized> : <Skeleton />}
        </Panel>
        <Panel span={5} title="Target achievement by campaign" question="How does marketing intensity affect target achievement? Generated units ÷ daily target during each run." loading={stale}
          takeaway={withAch.length > 0
            ? <>Average achievement: <b>{fmtPct(avgBy('Very High'))}</b> for very-high-intensity campaigns, {fmtPct(avgBy('High'))} for high, {fmtPct(avgBy('Medium'))} for medium. Targets are set higher for big campaigns, so achievement does not climb with intensity.</>
            : <>Targets exist per country and day only, so achievement is hidden while a platform, edition, retailer or channel filter is on.</>}>
          {data && withAch.length > 0 ? <Sized>{(w) => (
            <HBar width={w} labelW={Math.min(180, w * 0.44)} valueW={48} bh={15} gap={6} fmt={fmtPct} domainMax={1}
              data={withAch.map((c) => ({ key: c.name, label: c.name, value: c.achievement ?? 0, color: INTENSITY_COLOR[c.intensity],
                tip: { title: c.name, rows: [['Intensity', c.intensity], ['Target achieved', fmtPct(c.achievement ?? 0)]] } }))} />
          )}</Sized> : data ? null : <Skeleton />}
        </Panel>
      </div>
    </section>
  );
}

export function Timing({ filters, measure }: { filters: Filters; measure: Measure }) {
  const { data, error, isPlaceholderData: stale } = useSection('timing', filters);
  if (error) return <ErrorNote error={error} />;
  const v = val(measure), fmt = byMeasure(measure);
  const weeks = data?.weeks ?? [];
  const tot = weeks.reduce((a, w) => a + v(w), 0);
  const last5 = weeks.filter((w) => w.weeksOut <= 4).reduce((a, w) => a + v(w), 0);
  const dow = DOW.map((d) => data?.dow.find((r) => r.dow === d)).filter((r): r is NonNullable<typeof r> => !!r);
  const sat = dow.find((d) => d.dow === 'Saturday'), mon = dow.find((d) => d.dow === 'Monday');
  return (
    <section id="time">
      <SectionHead num="08" title="Timing">Demand phases, the countdown, and when in the week and day people order. Click a demand window to zoom to it.</SectionHead>
      <div className="grid">
        <Panel span={12} title={`Weekly ${measureLabel(measure).toLowerCase()} by weeks to release`} question="How does the release countdown affect purchasing behavior?" loading={stale}
          takeaway={tot > 0 && <>The last five weeks (highlighted) carry <b>{fmtPct(last5 / tot)}</b> of this view.</>}>
          {data ? <Sized>{(w) => (
            <VBar width={w} height={230} pad={0.15} yFmt={fmt}
              data={weeks.map((wk) => ({ key: String(wk.weeksOut), label: wk.weeksOut % 5 === 0 ? String(wk.weeksOut) : '', value: v(wk), color: wk.weeksOut <= 4 ? 'var(--accent)' : 'var(--s1)',
                tip: { title: wk.weeksOut === 0 ? 'Release week' : `${wk.weeksOut} weeks to release`, rows: [['Units', fmtInt(wk.u)], ['Revenue', sUSD(wk.g)]] } }))} />
          )}</Sized> : <Skeleton h={230} />}
        </Panel>
        <Panel span={6} title={`Average daily ${measureLabel(measure).toLowerCase()} by demand window`} question="Which periods see the highest demand? Chronological." loading={stale} hint="Click a window to zoom to its dates">
          {data ? <Sized>{(w) => (
            <HBar width={w} labelW={158} valueW={46} bh={15} gap={6} fmt={fmt} onSelect={(k) => { const x = data.windows.find((r) => r.name === k)!; zoomTo(x.start, x.end); }}
              data={data.windows.map((x) => ({ key: x.name, label: x.name, value: measure === 'g' ? x.avgG : x.avgU,
                active: (!filters.from || x.end >= filters.from) && (!filters.to || x.start <= filters.to),
                tip: { title: x.name, rows: [['Dates', `${fmtDate(parseDate(x.start))} – ${fmtDate(parseDate(x.end))}`], ['Days', String(x.days)], ['Phase', x.phase], ['Avg daily units', fmtInt(Math.round(x.avgU))]] } }))} />
          )}</Sized> : <Skeleton />}
        </Panel>
        <Panel span={6} title={`${measureLabel(measure)} by day of week`} question="Do weekends sell more?" loading={stale}
          takeaway={sat && mon && <><b>Saturday</b> is {fmtPct(v(sat) / v(mon) - 1)} above Monday.</>}>
          {data ? <Sized>{(w) => (
            <VBar width={w} height={180} yFmt={fmt} fmt={fmt}
              data={dow.map((d) => ({ key: d.dow, label: d.dow.slice(0, 3), value: v(d), showLabel: true, color: d.dow.startsWith('S') ? 'var(--s1)' : 'var(--q2)',
                tip: { title: d.dow, rows: [['Units', fmtInt(d.u)], ['Revenue', sUSD(d.g)]] } }))} />
          )}</Sized> : <Skeleton h={180} />}
          <h3 className="sub">Transactions by hour of day</h3>
          {data ? <Sized>{(w) => (
            <VBar width={w} height={160} pad={0.15} yFmt={sUnits}
              data={data.hours.map((h) => ({ key: String(h.hour), label: h.hour % 3 === 0 ? String(h.hour).padStart(2, '0') : '', value: h.orders,
                tip: { title: `${String(h.hour).padStart(2, '0')}:00–${String(h.hour).padStart(2, '0')}:59`, rows: [['Orders', fmtInt(h.orders)], ['Units', fmtInt(h.units)]] } }))} />
          )}</Sized> : <Skeleton h={160} />}
        </Panel>
      </div>
    </section>
  );
}

export function Cancellations({ meta, filters }: { meta: MetaResponse; filters: Filters }) {
  const mk = useSection('markets', filters);
  const ed = useSection('editions', filters);
  if (mk.error || ed.error) return <ErrorNote error={mk.error ?? ed.error} />;
  const cs = (mk.data?.countries ?? []).filter((c) => c.u >= 10000).map((c) => ({ ...c, cr: c.x / c.u })).sort((a, b) => b.cr - a.cr);
  const sel = cs.length > 16 ? [...cs.slice(0, 8).map((c) => ({ ...c, hi: true })), ...cs.slice(-8).map((c) => ({ ...c, hi: false }))] : cs.map((c, i) => ({ ...c, hi: i < cs.length / 2 }));
  const lost = [...(mk.data?.countries ?? [])].map((c) => ({ ...c, lost: (c.x * c.g) / (c.u || 1) })).sort((a, b) => b.lost - a.lost);
  const lostTotal = lost.reduce((a, c) => a + c.lost, 0);
  const cancelled = (mk.data?.countries ?? []).reduce((a, c) => a + c.x, 0);
  return (
    <section id="cancel">
      <SectionHead num="09" title="Cancellations">How many preorders were cancelled, where, and what it cost.</SectionHead>
      <div className="grid">
        <Panel span={7} title="Highest and lowest cancellation rates" question="Which markets cancel most? Markets with 10,000+ units in this view." loading={mk.isPlaceholderData} hint={HINT}
          takeaway={cs.length > 1 && <>Rates sit in a narrow {(cs[cs.length - 1].cr * 100).toFixed(2)}–{(cs[0].cr * 100).toFixed(2)}% band. About <b>{sUnits(cancelled)}</b> units and <b>{sUSD(lostTotal)}</b> of revenue were cancelled in this view.</>}>
          {mk.data ? (sel.length ? <Sized>{(w) => (
            <HBar width={w} labelW={118} valueW={54} bh={15} gap={6} fmt={(x) => (x * 100).toFixed(2) + '%'} onSelect={(k, a) => actions.select('country', k, a)}
              data={sel.map((c) => ({ key: c.iso3, label: c.name, value: c.cr, color: c.hi ? 'var(--s2)' : 'var(--q2)', active: isOn(filters, 'country', c.iso3),
                tip: { title: c.name, rows: [['Cancel rate', (c.cr * 100).toFixed(2) + '%'], ['Cancelled units', fmtInt(Math.round(c.x))], ['Units', fmtInt(c.u)]], hint: HINT } }))} />
          )}</Sized> : <p className="muted">No market has 10,000+ units under the current filters.</p>) : <Skeleton h={380} />}
        </Panel>
        <Panel span={5} title="Cancellation rate by platform and edition" question="What factors are associated with cancellations?" loading={ed.isPlaceholderData} hint="Click a cell to filter">
          {ed.data ? <Sized>{(w) => (
            <Heatmap width={w} cellH={34} rows={meta.platforms} cols={meta.editions} rowLabel={shortPlatform} colLabel={shortEdition}
              onSelect={(p, e) => actions.setMany({ platform: [p], edition: [e] })}
              cells={ed.data.cells.map((c) => ({ row: c.platform, col: c.edition, value: c.x / c.u, label: ((c.x / c.u) * 100).toFixed(2) + '%', color: 'var(--grid)', textDark: false,
                active: isOn(filters, 'platform', c.platform) && isOn(filters, 'edition', c.edition),
                tip: { title: `${c.platform} · ${c.edition}`, rows: [['Cancel rate', ((c.x / c.u) * 100).toFixed(2) + '%'], ['Cancelled units', fmtInt(Math.round(c.x))]] } }))} />
          )}</Sized> : <Skeleton h={130} />}
          <h3 className="sub">Revenue lost to cancellations</h3>
          {mk.data ? <Sized>{(w) => (
            <HBar width={w} labelW={110} valueW={52} bh={15} gap={6} fmt={sUSD} onSelect={(k, a) => actions.select('country', k, a)}
              data={lost.slice(0, 6).map((c) => ({ key: c.iso3, label: c.name, value: c.lost, color: 'var(--s2)', active: isOn(filters, 'country', c.iso3),
                tip: { title: c.name, rows: [['Revenue lost', sUSD(c.lost)], ['Cancelled units', fmtInt(Math.round(c.x))]], hint: HINT } }))} />
          )}</Sized> : <Skeleton h={130} />}
        </Panel>
      </div>
    </section>
  );
}
