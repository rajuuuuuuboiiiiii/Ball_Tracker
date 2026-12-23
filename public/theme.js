// Canvas drawings can't use CSS variables directly, so read them here. Follows light/dark changes.
const NAMES = ['ground', 'surface', 'sunk', 'line', 'ink', 'muted', 'ball', 'go', 'stop', 'info', 'spin', 'turf'];
let cache = null;

export function pal() {
  if (!cache) {
    const cs = getComputedStyle(document.documentElement);
    cache = Object.fromEntries(NAMES.map(n => [n, cs.getPropertyValue('--' + n).trim()]));
  }
  return cache;
}
export const font = (px, weight = 450) => `${weight} ${px}px "Instrument Sans", system-ui, sans-serif`;

// Redraw when the theme changes and once the web font has arrived.
export function onThemeChange(fn) {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { cache = null; fn(); });
  if (document.fonts) document.fonts.ready.then(fn);
}
