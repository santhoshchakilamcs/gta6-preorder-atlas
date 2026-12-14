import { useSyncExternalStore } from 'react';
import { DIMENSIONS, filtersToParams, paramsToFilters, type Dimension, type Filters } from '@atlas/shared';

export type Measure = 'u' | 'g';
export interface ViewState { filters: Filters; measure: Measure }

/**
 * The whole view (filters + measure) lives in the page URL, so every view is a shareable,
 * bookmarkable link and the browser's back button undoes the last cross-filter click.
 */
function read(): ViewState {
  const p = new URLSearchParams(location.search);
  return { filters: paramsToFilters(p), measure: p.get('m') === 'g' ? 'g' : 'u' };
}

let state = read();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function commit(next: ViewState) {
  state = next;
  const p = filtersToParams(next.filters);
  if (next.measure === 'g') p.set('m', 'g');
  const qs = p.toString();
  // Sandboxed frames (such as a hosted artifact) may refuse history changes; the view still works in memory.
  try { history.pushState(null, '', qs ? `?${qs}` : location.pathname); } catch { /* keep in-memory state */ }
  emit();
}

addEventListener('popstate', () => { state = read(); emit(); });

export function useView(): ViewState {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);
}

export const actions = {
  /**
   * BI-style selection: a plain click selects only this member (or clears it if it was the only one);
   * Cmd/Ctrl/Shift-click adds or removes it from the selection.
   */
  select(dim: Dimension, value: string, additive = false) {
    const cur = state.filters[dim];
    let next: string[];
    if (additive) next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
    else next = cur.length === 1 && cur[0] === value ? [] : [value];
    commit({ ...state, filters: { ...state.filters, [dim]: next } });
  },
  /** Set several dimensions in one history step (for example a heatmap cell sets platform and edition). */
  setMany(patch: Partial<Record<Dimension, string[]>>) {
    commit({ ...state, filters: { ...state.filters, ...patch } });
  },
  set(dim: Dimension, values: string[]) {
    commit({ ...state, filters: { ...state.filters, [dim]: values } });
  },
  setRange(from?: string, to?: string) {
    const f = { ...state.filters };
    if (from) f.from = from; else delete f.from;
    if (to) f.to = to; else delete f.to;
    commit({ ...state, filters: f });
  },
  setMeasure(measure: Measure) {
    commit({ ...state, measure });
  },
  clearAll() {
    commit({ ...state, filters: { platform: [], edition: [], region: [], country: [], retailer: [], channel: [] } });
  },
};

export const activeCount = (f: Filters) =>
  DIMENSIONS.reduce((n, d) => n + f[d].length, 0) + (f.from || f.to ? 1 : 0);

/** True when the member is selected, or nothing in that dimension is selected. Used to dim unselected marks. */
export const isOn = (f: Filters, dim: Dimension, value: string) => f[dim].length === 0 || f[dim].includes(value);

export const additiveClick = (e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => e.metaKey || e.ctrlKey || e.shiftKey;
