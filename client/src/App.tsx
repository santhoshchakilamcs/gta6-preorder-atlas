import { useEffect, useState } from 'react';
import { STATIC, useMeta } from './lib/api';
import { progress } from './lib/local';
import { useView } from './lib/store';
import { FilterBar } from './components/FilterBar';
import { ErrorNote, SectionBoundary, Seg, TooltipProvider } from './components/ui';
import { useSection } from './lib/api';
import { actions, activeCount } from './lib/store';
import type { Filters } from '@atlas/shared';
import { Overview } from './sections/Overview';
import { Markets } from './sections/Markets';
import { Platforms, Pricing, Revenue } from './sections/Product';
import { Cancellations, Marketing, Retail, Timing } from './sections/Ops';
import { Forecast } from './sections/Forecast';

const NAV: [string, string][] = [
  ['overview', 'Overview'], ['markets', 'Markets'], ['platforms', 'Platforms'], ['revenue', 'Editions & revenue'], ['pricing', 'Pricing'],
  ['retail', 'Retail & channels'], ['marketing', 'Marketing'], ['time', 'Timing'], ['cancel', 'Cancellations'], ['forecast', 'Forecasting'],
];

type Theme = 'system' | 'light' | 'dark';
/** Theme toggle. Returns a key that changes whenever the effective theme changes, so charts re-read CSS colors. */
function useTheme(): [Theme, (t: Theme) => void, string] {
  const [theme, setTheme] = useState<Theme>(() => {
    try { return (localStorage.getItem('atlas-theme') as Theme) || 'system'; } catch { return 'system'; }
  });
  const [osDark, setOsDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const h = () => setOsDark(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  useEffect(() => {
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('atlas-theme', theme); } catch { /* storage unavailable */ }
  }, [theme]);
  return [theme, setTheme, theme === 'system' ? (osDark ? 'dark' : 'light') : theme];
}

function useActiveSection() {
  const [active, setActive] = useState('overview');
  useEffect(() => {
    const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && setActive(e.target.id)), { rootMargin: '-40% 0px -55% 0px' });
    const t = setInterval(() => {
      const secs = document.querySelectorAll('main section[id]');
      if (secs.length) { secs.forEach((s) => io.observe(s)); clearInterval(t); }
    }, 200);
    return () => { clearInterval(t); io.disconnect(); };
  }, []);
  return active;
}

/** First load. The static build downloads the packed 2.5M-row table, so it shows real progress. */
function Loading() {
  const [mb, setMb] = useState(0);
  useEffect(() => {
    const l = () => setMb(progress.bytes / 1e6);
    progress.listeners.add(l);
    return () => { progress.listeners.delete(l); };
  }, []);
  return <div className="loading" role="status">{STATIC ? `Loading 2.5M preorder rows into your browser… ${mb.toFixed(1)} MB` : 'Connecting to the analytics API…'}</div>;
}

/** Shown when the filters contradict each other (for example Region = Europe and Country = Japan). */
function NoMatch({ filters }: { filters: Filters }) {
  const { data } = useSection('overview', filters);
  if (!data || data.totals.u > 0 || activeCount(filters) === 0) return null;
  return (
    <div className="nomatch" role="status">
      <b>No preorders match these filters.</b> Some selections exclude each other, such as a region and a country outside it.
      <button type="button" className="btn" onClick={actions.clearAll}>Reset all filters</button>
    </div>
  );
}

export function App() {
  const meta = useMeta();
  const { filters, measure } = useView();
  const [theme, setTheme, themeKey] = useTheme();
  const active = useActiveSection();

  return (
    <TooltipProvider>
      <header className="hero">
        <div className="wrap">
          <div className="hero-top">
            <div className="eyebrow">Interactive preorder analytics · 84 markets · 3 platforms · 3 editions</div>
            <Seg label="Theme" value={theme} onChange={setTheme} options={[['system', 'Auto'], ['light', 'Light'], ['dark', 'Dark']]} />
          </div>
          <h1>GTA VI<br /><span>Preorder Atlas</span></h1>
          <p>Every chart is live. Click a country, platform, retailer or heatmap cell to cross-filter the whole dashboard. Drag across the timeline to pick dates. Each view is saved in the URL, so you can share it or go back with the browser's back button.</p>
        </div>
      </header>

      <div className="sticky">
        <nav aria-label="Sections"><div className="wrap navlinks">
          {NAV.map(([id, label]) => <a key={id} href={`#${id}`} className={active === id ? 'on' : undefined}>{label}</a>)}
        </div></nav>
        {meta.data && <div className="wrap"><FilterBar meta={meta.data} filters={filters} measure={measure} /></div>}
      </div>

      <main className="wrap">
        {meta.error && <ErrorNote error={meta.error} />}
        {meta.isPending && <Loading />}
        {meta.data && (
          <>
            <NoMatch filters={filters} />
            <SectionBoundary name="overview"><Overview meta={meta.data} filters={filters} measure={measure} /></SectionBoundary>
            <SectionBoundary name="markets"><Markets filters={filters} measure={measure} themeKey={themeKey} /></SectionBoundary>
            <SectionBoundary name="platforms"><Platforms meta={meta.data} filters={filters} measure={measure} /></SectionBoundary>
            <SectionBoundary name="revenue"><Revenue meta={meta.data} filters={filters} measure={measure} themeKey={themeKey} /></SectionBoundary>
            <SectionBoundary name="pricing"><Pricing filters={filters} /></SectionBoundary>
            <SectionBoundary name="retail"><Retail filters={filters} measure={measure} /></SectionBoundary>
            <SectionBoundary name="marketing"><Marketing meta={meta.data} filters={filters} /></SectionBoundary>
            <SectionBoundary name="timing"><Timing filters={filters} measure={measure} /></SectionBoundary>
            <SectionBoundary name="cancellations"><Cancellations meta={meta.data} filters={filters} /></SectionBoundary>
            <SectionBoundary name="forecast"><Forecast filters={filters} themeKey={themeKey} /></SectionBoundary>
          </>
        )}
      </main>

      <footer><div className="wrap">
        <p><b>About the data.</b> A synthetic, modeled dataset from Kaggle (kuldeepjangra / ultimate-global-gta-6-preorder-analytics-dataset). It is not Rockstar Games or retailer data, and the figures are not real sales.</p>
        <p><b>How it works.</b> {STATIC ? 'This build loads the full 2.5M-row daily table into your browser as packed typed arrays and recomputes every chart from it on each filter change; the hour-of-day chart ignores date and retailer filters.' : 'A Fastify API runs DuckDB queries over the full 2.5M-row daily file and 2.6M transactions for every filter change.'} Units are <code>Preorder_Units</code> (reconciling to 6,993,209); revenue is units × VAT-inclusive final price. Source columns that repeat a country-day total on each row are de-duplicated rather than summed.</p>
      </div></footer>
    </TooltipProvider>
  );
}
