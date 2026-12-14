import { useMemo, useState } from 'react';
import type { CountryRow, Filters } from '@atlas/shared';
import { useSection } from '../lib/api';
import { actions, isOn, type Measure } from '../lib/store';
import { byMeasure, fmtInt, fmtPct, linreg, measureLabel, sUSD, usd2 } from '../lib/format';
import { HBar, Scatter } from '../charts/charts';
import { WorldMap } from '../charts/more';
import { ErrorNote, Panel, SectionHead, Seg, Sized, Skeleton, Swatch, type TipRows } from '../components/ui';

const pc = (c: CountryRow) => (c.gamers ? (c.u / c.gamers) * 1000 : 0);
export const countryTip = (c: CountryRow): TipRows => [
  ['Region', c.region], ['Units', fmtInt(c.u)], ['Gross revenue', sUSD(c.g)], ['Per 1k gamers', pc(c).toFixed(2)],
];
const HINT = 'Click to cross-filter · ⌘/Ctrl-click to add';

export function Markets({ filters, measure, themeKey }: { filters: Filters; measure: Measure; themeKey: string }) {
  const { data, error, isPlaceholderData: stale } = useSection('markets', filters);
  const [mapM, setMapM] = useState<'m' | 'pc'>('m');
  const fmt = byMeasure(measure);
  const val = (c: { u: number; g: number }) => (measure === 'g' ? c.g : c.u);
  const big = useMemo(() => (data?.countries ?? []).filter((c) => c.u >= 1000), [data]);
  if (error) return <ErrorNote error={error} />;
  const total = data?.regions.reduce((a, r) => a + val(r), 0) ?? 0;
  const selCountry = (k: string, add: boolean) => actions.select('country', k, add);

  const pen = big.length > 2 ? linreg(big.map((c) => [c.consolePct, pc(c)])) : null;
  const potTop = [...(data?.countries ?? [])].sort((a, b) => b.potential - a.potential).slice(0, 12);
  const potLow = [...potTop].sort((a, b) => a.u / a.potential - b.u / b.potential);

  return (
    <section id="markets">
      <SectionHead num="02" title="Global markets">Which countries and regions drive demand, and where modeled potential is still unconverted. Click a country or region to filter the whole dashboard.</SectionHead>
      <div className="grid">
        <Panel span={8} title={`${measureLabel(measure)} by country`} question="Which countries generate the most demand? Log color scale." loading={stale} hint={HINT}
          actions={<Seg label="Map metric" value={mapM} onChange={setMapM} options={[['m', measureLabel(measure)], ['pc', 'Units per 1k gamers']]} />}>
          {data ? <Sized minH={200}>{(w) => (
            <WorldMap width={w} themeKey={themeKey} onSelect={selCountry} fmt={mapM === 'pc' ? (v) => v.toFixed(v < 1 ? 2 : 1) : fmt}
              data={data.countries.map((c) => ({ iso3: c.iso3, value: mapM === 'pc' ? pc(c) : val(c), active: isOn(filters, 'country', c.iso3), tip: { title: c.name, rows: countryTip(c), hint: HINT } }))} />
          )}</Sized> : <Skeleton h={360} />}
        </Panel>
        <Panel span={4} title={`${measureLabel(measure)} by region`} question="Which regions contribute the most?" loading={stale} hint={HINT}
          takeaway={data && data.regions.length > 1 && <><b>{data.regions[0].region}</b> brings in {fmtPct(val(data.regions[0]) / total)} of this view.</>}>
          {data ? <Sized>{(w) => (
            <HBar width={w} labelW={112} fmt={fmt} onSelect={(k, a) => actions.select('region', k, a)}
              data={[...data.regions].sort((a, b) => val(b) - val(a)).map((r) => ({ key: r.region, label: r.region, value: val(r), active: isOn(filters, 'region', r.region),
                tip: { title: r.region, rows: [['Units', fmtInt(r.u)], ['Revenue', sUSD(r.g)], ['Share', fmtPct(val(r) / total)], ['Countries', String(r.n)]], hint: HINT } }))} />
          )}</Sized> : <Skeleton />}
        </Panel>
        <Panel span={6} title="Console penetration vs. preorder intensity" question="How does gaming penetration influence demand? Markets with 1,000+ units." loading={stale} hint={HINT}
          takeaway={pen && <>Correlation <b>r = {pen.r.toFixed(2)}</b>: every 10 points of console penetration adds about {(pen.m * 10).toFixed(2)} units per 1k gamers.</>}>
          {data ? <Sized>{(w) => (
            <Scatter width={w} trend xLabel="Console penetration, %" yLabel="Units per 1k gamers" xFmt={(v) => v + '%'} yFmt={(v) => String(v)} onSelect={selCountry}
              data={big.map((c) => ({ key: c.iso3, x: c.consolePct, y: pc(c), active: isOn(filters, 'country', c.iso3),
                label: filters.country.includes(c.iso3) ? c.name : undefined, tip: { title: c.name, rows: [...countryTip(c), ['Console penetration', c.consolePct + '%']], hint: HINT } }))} />
          )}</Sized> : <Skeleton h={300} />}
        </Panel>
        <Panel span={6} title="Modeled potential vs. actual preorders" question="Which markets have the most growth headroom? Top 12 by modeled potential." loading={stale} hint={HINT}
          legend={<><span><Swatch color="var(--q2)" />Modeled potential</span><span><Swatch color="var(--s1)" />Actual units</span></>}
          takeaway={potLow.length > 1 && <>Lowest conversion: <b>{potLow[0].name}</b> ({fmtPct(potLow[0].u / potLow[0].potential)}) and <b>{potLow[1].name}</b> ({fmtPct(potLow[1].u / potLow[1].potential)}).</>}>
          {data ? <Sized>{(w) => (
            <HBar width={w} labelW={112} valueW={50} fmt={byMeasure('u')} onSelect={selCountry}
              data={potTop.map((c) => ({ key: c.iso3, label: c.name, value: c.u, track: c.potential, active: isOn(filters, 'country', c.iso3),
                tip: { title: c.name, rows: [['Potential', fmtInt(c.potential)], ['Actual', fmtInt(c.u)], ['Converted', fmtPct(c.u / c.potential)], ['Tier', c.potentialCat]], hint: HINT } }))} />
          )}</Sized> : <Skeleton />}
        </Panel>
        <CountryTable rows={data?.countries} filters={filters} />
      </div>
    </section>
  );
}

const COLS: { key: keyof CountryRow | 'pc' | 'cr'; label: string; fmt: (r: CountryRow) => string; num: boolean }[] = [
  { key: 'name', label: 'Country', fmt: (r) => r.name, num: false },
  { key: 'region', label: 'Region', fmt: (r) => r.region, num: false },
  { key: 'u', label: 'Units', fmt: (r) => fmtInt(r.u), num: true },
  { key: 'g', label: 'Gross revenue', fmt: (r) => sUSD(r.g), num: true },
  { key: 'pc', label: 'Units / 1k gamers', fmt: (r) => pc(r).toFixed(2), num: true },
  { key: 'stdPrice', label: 'Std. price', fmt: (r) => (r.stdPrice == null ? '—' : usd2(r.stdPrice)), num: true },
  { key: 'vatPct', label: 'VAT', fmt: (r) => r.vatPct + '%', num: true },
  { key: 'consolePct', label: 'Console pen.', fmt: (r) => r.consolePct + '%', num: true },
  { key: 'cr', label: 'Cancel rate', fmt: (r) => (r.u ? ((r.x / r.u) * 100).toFixed(2) + '%' : '—'), num: true },
];
const sortVal = (r: CountryRow, k: (typeof COLS)[number]['key']) => (k === 'pc' ? pc(r) : k === 'cr' ? (r.u ? r.x / r.u : 0) : r[k as keyof CountryRow] ?? 0);

function CountryTable({ rows, filters }: { rows?: CountryRow[]; filters: Filters }) {
  const [sort, setSort] = useState<{ k: (typeof COLS)[number]['key']; dir: 1 | -1 }>({ k: 'u', dir: -1 });
  const sorted = useMemo(() => [...(rows ?? [])].sort((a, b) => {
    const A = sortVal(a, sort.k), B = sortVal(b, sort.k);
    return (typeof A === 'string' ? A.localeCompare(String(B)) : (A as number) - (B as number)) * sort.dir;
  }), [rows, sort]);
  const exportCsv = () => {
    const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
    const csv = [COLS.map((c) => c.label).join(','), ...sorted.map((r) => COLS.map((c) => esc(String(sortVal(r, c.key)))).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'gta6-preorders-by-country.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <Panel span={12} title="Every market" question="Sortable table for the current filters. Click a header to sort, a row to filter to that country."
      actions={<button type="button" className="btn" onClick={exportCsv} disabled={!rows}>Export CSV</button>}>
      <div className="tbl-wrap">
        <table>
          <thead><tr>{COLS.map((c) => (
            <th key={c.key} scope="col" className={c.num ? 'num' : undefined} aria-sort={sort.k === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
              <button type="button" onClick={() => setSort({ k: c.key, dir: sort.k === c.key ? (-sort.dir as 1 | -1) : c.num ? -1 : 1 })}>{c.label}</button>
            </th>
          ))}</tr></thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.iso3} className={filters.country.includes(r.iso3) ? 'sel' : undefined} onClick={(e) => actions.select('country', r.iso3, e.metaKey || e.ctrlKey || e.shiftKey)}>
                {COLS.map((c) => <td key={c.key} className={c.num ? 'num' : undefined}>{c.fmt(r)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
