// Canvas drawings can't use CSS variables directly, so read them here. Follows light/dark changes.
const NAMES = ['page', 'wash', 'line', 'ink', 'muted', 'ball', 'go', 'stop', 'info', 'spin', 'turf'];
let cache = null;

export function pal() {
  if (!cache) {
    const cs = getComputedStyle(document.documentElement);
    cache = Object.fromEntries(NAMES.map(n => [n, cs.getPropertyValue('--' + n).trim()]));
  }
  return cache;
}
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
export const isDark = () => darkQuery.matches;
export const font = (px, weight = 450) => `${weight} ${px}px "Libre Franklin", system-ui, sans-serif`;
export const slab = (px, weight = 600) => `${weight} ${px}px Besley, Rockwell, Georgia, serif`;

// Redraw when the theme changes and once the web fonts have arrived.
export function onThemeChange(fn) {
  darkQuery.addEventListener('change', () => { cache = null; fn(); });
  if (document.fonts) Promise.all([document.fonts.load('600 16px Besley'), document.fonts.load('450 16px "Libre Franklin"')]).then(fn, () => {});
}
