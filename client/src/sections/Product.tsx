import { interpolateRgbBasis, max, hsl, scaleSequential } from 'd3';
import { useMemo, useState } from 'react';
import type { Filters, MetaResponse } from '@atlas/shared';
import { useSection } from '../lib/api';
import { actions, isOn, type Measure } from '../lib/store';
import { byMeasure, fmtInt, fmtPct, linreg, measureLabel, parseDate, sUSD, shortEdition, shortPlatform, usd2 } from '../lib/format';
import { cssVar, platformColor } from '../lib/colors';
import { HBar, Heatmap, Scatter, VBar } from '../charts/charts';
import { MultiLine } from '../charts/time';
import { Stacked100 } from '../charts/more';
import { ErrorNote, Panel, SectionHead, Seg, Sized, Skeleton, Swatch } from '../components/ui';
import { utcFormat } from 'd3';
import { countryTip } from './Markets';

const HINT = 'Click to cross-filter · ⌘/Ctrl-click to add';
const val = (m: Measure) => (r: { u: number; g: number }) => (m === 'g' ? r.g : r.u);

export function Platforms({ meta, filters, measure }: { meta: MetaResponse; filters: Filters; measure: Measure }) {
  const { data, error, isPlaceholderData: stale } = useSection('platforms', filters);
  if (error) return <ErrorNote error={error} />;
  const v = val(measure), fmt = byMeasure(measure);
  const tot = data?.totals.reduce((a, p) => a + v(p), 0) ?? 0;
  const legend = meta.platforms.map((p) => <span key={p}><Swatch color={platformColor(p)} />{p}</span>);
  const selPlat = (k: string, a: boolean) => actions.select('platform', k, a);

  const series = meta.platforms.map((p) => ({
    key: p, color: platformColor(p), active: isOn(filters, 'platform', p),
    values: (data?.monthly ?? []).filter((r) => r.platform === p).map((r) => ({ x: parseDate(r.month + '-01'), y: v(r) })),
  }));
  const countries = [...new Map((data?.mix ?? []).map((r) => [r.iso3, r.name])).entries()];
  const mixRows = countries.map(([iso3, name]) => ({
    key: iso3, label: name, active: isOn(filters, 'country', iso3),
    segments: meta.platforms.map((p) => ({ key: p, color: platformColor(p), active: isOn(filters, 'platform', p), value: v(data!.mix.find((r) => r.iso3 === iso3 && r.platform === p) ?? { u: 0, g: 0 }) })),
  }));
  const shares = mixRows.map((r) => ({ name: r.label, s: r.segments[0].value / (r.segments.reduce((a, s) => a + s.value, 0) || 1) }));
  const hi = shares.reduce((a, s) => (s.s > a.s ? s : a), shares[0] ?? { name: '', s: 0 });
  const lo = shares.reduce((a, s) => (s.s < a.s ? s : a), shares[0] ?? { name: '', s: 0 });

  return (
    <section id="platforms">
      <SectionHead num="03" title="Platforms">PlayStation 5, PC and Xbox Series X|S. Click a bar, a line or a segment to filter to a platform.</SectionHead>
      <div className="grid">
        <Panel span={5} title={`${measureLabel(measure)} by platform`} question="Which platform generates the most preorders and revenue?" loading={stale} hint={HINT}
          takeaway={data && data.totals.length > 0 && <><b>{data.totals[0].platform}</b> leads with {fmtPct(v(data.totals[0]) / tot)} of {measure === 'g' ? 'revenue' : 'units'}. Revenue per unit: {data.totals.map((p) => `${shortPlatform(p.platform)} ${usd2(p.g / p.u)}`).join(', ')}.</>}>
          {data ? <Sized>{(w) => (
            <VBar width={w} height={220} yFmt={fmt} fmt={fmt} onSelect={selPlat}
              data={data.totals.map((p) => ({ key: p.platform, label: shortPlatform(p.platform), value: v(p), color: platformColor(p.platform), active: isOn(filters, 'platform', p.platform), showLabel: true,
                tip: { title: p.platform, rows: [['Units', fmtInt(p.u)], ['Revenue', sUSD(p.g)], ['Share', fmtPct(v(p) / tot)], ['Revenue / unit', usd2(p.g / p.u)]], hint: HINT } }))} />
          )}</Sized> : <Skeleton />}
        </Panel>
        <Panel span={7} title={`Monthly ${measureLabel(measure).toLowerCase()} by platform`} question="Does any platform pull ahead as release approaches? August 2026 is a partial month (8 days)." loading={stale} legend={legend} hint="Click a line to filter to that platform">
          {data ? <Sized>{(w) => <MultiLine width={w} series={series} yFmt={fmt} xFmt={utcFormat("%b '%y")} onSelect={selPlat} />}</Sized> : <Skeleton h={250} />}
        </Panel>
        <Panel span={12} title="Platform mix in the 15 largest markets" question="How does platform preference vary by country? Share of each country's total." loading={stale} legend={legend}
          hint="Click a country name to filter to it, a segment to filter to that platform"
          takeaway={shares.length > 1 && <>PS5 share ranges only from {fmtPct(lo.s)} ({lo.name}) to <b>{fmtPct(hi.s)}</b> ({hi.name}). In this dataset the platform split is close to a global constant.</>}>
          {data ? <Sized>{(w) => <Stacked100 width={w} rows={mixRows} onSelectRow={(k, a) => actions.select('country', k, a)} onSelectSegment={selPlat} />}</Sized> : <Skeleton h={380} />}
        </Panel>
      </div>
    </section>
  );
}

export function Revenue({ meta, filters, measure, themeKey }: { meta: MetaResponse; filters: Filters; measure: Measure; themeKey: string }) {
  const ed = useSection('editions', filters);
  const mk = useSection('markets', filters);
  const ramp = useMemo(() => ['--q1', '--q3', '--q5'].map(cssVar), [themeKey]);
  if (ed.error || mk.error) return <ErrorNote error={ed.error ?? mk.error} />;
  const v = val(measure), fmt = byMeasure(measure);
  const cells = ed.data?.cells ?? [];
  const color = scaleSequential(interpolateRgbBasis(ramp)).domain([0, max(cells, v) || 1]);
  const total = cells.reduce((a, c) => a + c.g, 0), totalU = cells.reduce((a, c) => a + c.u, 0);
  const byEd = meta.editions.map((e) => ({ e, u: cells.filter((c) => c.edition === e).reduce((a, c) => a + c.u, 0), g: cells.filter((c) => c.edition === e).reduce((a, c) => a + c.g, 0) }));
  const top = [...(mk.data?.countries ?? [])].sort((a, b) => v(b) - v(a)).slice(0, 15);
  const big = (mk.data?.countries ?? []).filter((c) => c.u >= 1000);
  const avgP = (c: { u: number; g: number }) => c.g / c.u;
  const pv = big.length > 2 ? linreg(big.map((c) => [avgP(c), Math.log10(c.u)])) : null;
  const bigU = [...big].sort((a, b) => b.u - a.u)[3]?.u ?? Infinity;

  return (
    <section id="revenue">
      <SectionHead num="04" title="Editions &amp; revenue">Standard, Deluxe and Ultimate editions, and the countries that bring in the money. Click a heatmap cell to filter to that platform and edition.</SectionHead>
      <div className="grid">
        <Panel span={5} title={`${measureLabel(measure)} by platform and edition`} question="Which editions contribute the most?" loading={ed.isPlaceholderData} hint="Click a cell to filter to that platform and edition"
          takeaway={byEd[0] && total > 0 && <>Standard earns <b>{fmtPct(byEd[0].g / total)}</b> of revenue from {fmtPct(byEd[0].u / totalU)} of units. Ultimate is {fmtPct((byEd[2]?.u ?? 0) / totalU)} of units but {fmtPct((byEd[2]?.g ?? 0) / total)} of revenue.</>}>
          {ed.data ? <Sized>{(w) => (
            <Heatmap width={w} rows={meta.platforms} cols={meta.editions} rowLabel={shortPlatform} colLabel={shortEdition}
              onSelect={(p, e, add) => add ? (actions.select('platform', p, true), actions.select('edition', e, true)) : actions.setMany({ platform: [p], edition: [e] })}
              cells={cells.map((c) => { const col = color(v(c)); return {
                row: c.platform, col: c.edition, value: v(c), label: fmt(v(c)), color: col, textDark: hsl(col).l > 0.6,
                active: isOn(filters, 'platform', c.platform) && isOn(filters, 'edition', c.edition),
                tip: { title: `${c.platform} · ${c.edition}`, rows: [['Revenue', sUSD(c.g)], ['Units', fmtInt(c.u)], ['Revenue / unit', usd2(c.g / c.u)]] } }; })} />
          )}</Sized> : <Skeleton />}
        </Panel>
        <Panel span={7} title={`Top 15 countries by ${measureLabel(measure).toLowerCase()}`} question="Which countries generate the most?" loading={mk.isPlaceholderData} hint={HINT}>
          {mk.data ? <Sized>{(w) => (
            <HBar width={w} labelW={118} fmt={fmt} onSelect={(k, a) => actions.select('country', k, a)}
              data={top.map((c) => ({ key: c.iso3, label: c.name, value: v(c), active: isOn(filters, 'country', c.iso3), tip: { title: c.name, rows: countryTip(c), hint: HINT } }))} />
          )}</Sized> : <Skeleton h={380} />}
        </Panel>
        <Panel span={12} title="Price paid vs. preorder volume" question="How do pricing and volume interact? Average price paid per unit against units, log scale." loading={mk.isPlaceholderData} hint={HINT}
          takeaway={pv && <>Correlation between price and log volume: <b>r = {pv.r.toFixed(2)}</b>. Higher prices do not suppress volume; expensive markets (Western Europe, the US) are also large, wealthy ones.</>}>
          {mk.data ? <Sized>{(w) => (
            <Scatter width={w} height={320} yLog xLabel="Average price paid per unit, USD" yLabel="Units (log)" xFmt={(x) => '$' + x} yFmt={byMeasure('u')}
              onSelect={(k, a) => actions.select('country', k, a)}
              data={big.map((c) => ({ key: c.iso3, x: avgP(c), y: c.u, active: isOn(filters, 'country', c.iso3), label: c.u >= bigU || filters.country.includes(c.iso3) ? c.name : undefined,
                tip: { title: c.name, rows: [...countryTip(c), ['Avg price paid', usd2(avgP(c))]], hint: HINT } }))} />
          )}</Sized> : <Skeleton h={320} />}
        </Panel>
      </div>
    </section>
  );
}

export function Pricing({ filters }: { filters: Filters }) {
  const pr = useSection('pricing', filters);
  const mk = useSection('markets', filters);
  const [order, setOrder] = useState<'hi' | 'lo'>('hi');
  if (pr.error || mk.error) return <ErrorNote error={pr.error ?? mk.error} />;
  const rows = [...(pr.data?.rows ?? [])].sort((a, b) => (order === 'hi' ? b.finalPrice - a.finalPrice : a.finalPrice - b.finalPrice)).slice(0, 15);
  const big = (mk.data?.countries ?? []).filter((c) => c.u >= 1000);
  const pc = (c: { u: number; gamers: number }) => (c.u / c.gamers) * 1000;
  const vat = big.length > 2 ? linreg(big.map((c) => [c.vatPct, pc(c)])) : null;
  const priceMax = max(pr.data?.rows ?? [], (r) => r.finalPrice) ?? 100;
  return (
    <section id="pricing">
      <SectionHead num="05" title="Pricing intelligence">Standard Edition shelf price by country, how much of it is tax, and whether tax dampens demand.</SectionHead>
      <div className="grid">
        <Panel span={7} title="Standard Edition final price" question="Which countries have the highest effective prices? Bar = pre-tax price + VAT, USD." loading={pr.isPlaceholderData} hint={HINT}
          actions={<Seg label="Sort" value={order} onChange={setOrder} options={[['hi', 'Most expensive'], ['lo', 'Cheapest']]} />}
          legend={<><span><Swatch color="var(--s1)" />Pre-tax price</span><span><Swatch color="var(--q2)" />VAT</span></>}>
          {pr.data ? <Sized>{(w) => (
            <HBar width={w} labelW={118} valueW={64} domainMax={priceMax} fmt={usd2} bh={17} gap={7} onSelect={(k, a) => actions.select('country', k, a)}
              data={rows.map((r) => ({ key: r.iso3, label: r.name, value: r.finalPrice - r.vatAmount, track: r.finalPrice, text: usd2(r.finalPrice), active: isOn(filters, 'country', r.iso3),
                tip: { title: r.name, rows: [['Pre-tax', usd2(r.finalPrice - r.vatAmount)], ['VAT', usd2(r.vatAmount)], ['Final price', usd2(r.finalPrice)]], hint: HINT } }))} />
          )}</Sized> : <Skeleton h={380} />}
        </Panel>
        <Panel span={5} title="VAT rate vs. preorder intensity" question="Does VAT influence preorder performance? Units per 1,000 gamers." loading={mk.isPlaceholderData} hint={HINT}
          takeaway={vat && <>Correlation <b>r = {vat.r.toFixed(2)}</b>. {Math.abs(vat.r) < 0.2 ? 'VAT has almost no visible link to per-gamer demand here.' : vat.r < 0 ? 'Higher-VAT markets preorder somewhat less per gamer.' : 'Higher-VAT markets do not preorder less, likely because high-VAT Europe is also high-income.'}</>}>
          {mk.data ? <Sized>{(w) => (
            <Scatter width={w} trend xLabel="VAT rate, %" yLabel="Units per 1k gamers" xFmt={(x) => x + '%'} yFmt={(y) => String(y)} onSelect={(k, a) => actions.select('country', k, a)}
              data={big.map((c) => ({ key: c.iso3, x: c.vatPct, y: pc(c), active: isOn(filters, 'country', c.iso3), label: filters.country.includes(c.iso3) ? c.name : undefined,
                tip: { title: c.name, rows: [...countryTip(c), ['VAT', c.vatPct + '%']], hint: HINT } }))} />
          )}</Sized> : <Skeleton h={300} />}
        </Panel>
      </div>
    </section>
  );
}
