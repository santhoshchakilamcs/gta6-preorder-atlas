/** Series colors are CSS custom properties so they follow light/dark theme automatically. */
export const PLATFORM_COLOR: Record<string, string> = {
  'PlayStation 5': 'var(--s1)',
  PC: 'var(--s2)',
  'Xbox Series X|S': 'var(--s3)',
};
export const platformColor = (p: string) => PLATFORM_COLOR[p] ?? 'var(--muted)';

export const SALES_CHANNEL_COLOR: Record<string, string> = {
  Digital: 'var(--s1)',
  Physical: 'var(--s2)',
  'Physical + Digital': 'var(--s3)',
};

export const INTENSITY_COLOR: Record<string, string> = {
  Medium: 'var(--q2)',
  High: 'var(--q3)',
  'Very High': 'var(--q5)',
};

/** Read a CSS variable's resolved value (needed where d3 interpolates between colors). */
export const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
