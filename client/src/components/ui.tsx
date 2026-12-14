import { Component, createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ErrorInfo, type ReactNode, type PointerEvent as RPointerEvent } from 'react';

/* ---------- Tooltip ---------- */

export type TipRows = [string, string][];
export interface TipContent { title: string; rows?: TipRows; hint?: string }
interface TipApi { show: (e: { clientX: number; clientY: number }, c: TipContent) => void; hide: () => void }
const TipCtx = createContext<TipApi>({ show: () => {}, hide: () => {} });
export const useTip = () => useContext(TipCtx);

export function TooltipProvider({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [content, setContent] = useState<TipContent | null>(null);
  const pos = useRef({ x: 0, y: 0 });
  const place = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const pad = 14, w = el.offsetWidth, h = el.offsetHeight;
    let x = pos.current.x + pad, y = pos.current.y + pad;
    if (x + w > innerWidth - 8) x = pos.current.x - w - pad;
    if (y + h > innerHeight - 8) y = pos.current.y - h - pad;
    el.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  }, []);
  const api = useRef<TipApi>({
    show: (e, c) => { pos.current = { x: e.clientX, y: e.clientY }; setContent(c); requestAnimationFrame(place); },
    hide: () => setContent(null),
  }).current;
  useLayoutEffect(place, [content, place]);
  useEffect(() => {
    const h = () => setContent(null);
    addEventListener('scroll', h, { passive: true });
    return () => removeEventListener('scroll', h);
  }, []);
  return (
    <TipCtx.Provider value={api}>
      {children}
      <div ref={ref} className="tip" role="tooltip" style={{ opacity: content ? 1 : 0 }}>
        {content && (
          <>
            <b>{content.title}</b>
            {content.rows?.map(([k, v]) => <div className="r" key={k}><span>{k}</span><span>{v}</span></div>)}
            {content.hint && <div className="hint">{content.hint}</div>}
          </>
        )}
      </div>
    </TipCtx.Provider>
  );
}

/** Props to spread on an SVG element for hover tooltips. */
export function useTipHandlers() {
  const tip = useTip();
  return (c: TipContent) => ({
    onPointerEnter: (e: RPointerEvent) => tip.show(e, c),
    onPointerMove: (e: RPointerEvent) => tip.show(e, c),
    onPointerLeave: () => tip.hide(),
  });
}

/* ---------- Layout helpers ---------- */

export function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Gives a chart its container width; renders nothing until measured to avoid a layout jump. */
export function Sized({ children, minH }: { children: (w: number) => ReactNode; minH?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  return <div ref={ref} className="chart" style={{ minHeight: minH }}>{w > 0 && children(Math.max(260, w))}</div>;
}

interface PanelProps {
  title: string;
  question?: string;
  id?: string;
  span?: 4 | 5 | 6 | 7 | 8 | 12;
  actions?: ReactNode;
  legend?: ReactNode;
  takeaway?: ReactNode;
  loading?: boolean;
  hint?: string;
  children: ReactNode;
}
export function Panel({ id, title, question, span = 6, actions, legend, takeaway, loading, hint, children }: PanelProps) {
  return (
    <div id={id} className={`panel w${span}`} aria-busy={loading || undefined}>
      <div className="phead">
        <div>
          <h3>{title}</h3>
          {question && <div className="q">{question}</div>}
        </div>
        {actions}
      </div>
      {legend && <div className="legend">{legend}</div>}
      <div className={loading ? 'fading' : undefined}>{children}</div>
      {takeaway && <p className="take">{takeaway}</p>}
      {hint && <div className="interact-hint">{hint}</div>}
    </div>
  );
}

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

export const Swatch = ({ color, line }: { color: string; line?: boolean }) => <i className={line ? 'ln' : undefined} style={{ background: color }} />;

export function SectionHead({ num, title, children }: { num: string; title: string; children: ReactNode }) {
  return (
    <div className="sec-head"><div className="sec-num">{num}</div><h2>{title}</h2><p>{children}</p></div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  return <div className="error-note">Could not load this section: {error instanceof Error ? error.message : String(error)}</div>;
}

export function Empty({ h = 120 }: { h?: number }) {
  return <div className="empty" style={{ minHeight: h }}>No preorders match the current filters.</div>;
}

/** Keeps one failing section from blanking the whole dashboard. */
export class SectionBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error(`Section ${this.props.name} failed`, error, info.componentStack); }
  componentDidUpdate(prev: { children: ReactNode }) { if (prev.children !== this.props.children && this.state.error) this.setState({ error: null }); }
  render() { return this.state.error ? <ErrorNote error={this.state.error} /> : this.props.children; }
}

export function Skeleton({ h = 220 }: { h?: number }) {
  return <div className="skeleton" style={{ height: h }} />;
}
