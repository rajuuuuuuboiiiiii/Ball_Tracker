// The ground: a side-on picture of the throw, drawn to scale. Height and distance use the same
// number of pixels per metre, so the angle you see is the real one. The sky follows the time of
// day and the weather, and the windsock follows the wind.
import { font, slab } from './theme.js';
import { BALLS, ballSprite } from './balls.js';

const NAVY = '#14213d', WHITE = '#ffffff';
const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
const mix = (a, b, t) => { const A = rgb(a), B = rgb(b); return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, '0')).join(''); };
const lum = c => { const [r, g, b] = rgb(c); return (0.3 * r + 0.59 * g + 0.11 * b) / 255; };
const rnd = i => { const v = Math.sin(i * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); }; // same picture every redraw

export function niceStep(span, n) {
  const raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}

// ---------- sky ----------
const NIGHT = ['#101c3b', '#16264a', '#1e325c', '#2a426e'], DAY = ['#5aa6de', '#7cbce8', '#a0d0f0', '#c8e5f7'];
const DAWN = ['#5b7fb8', '#a58db4', '#eda38c', '#fbd08c'], DUSK = ['#3f5a97', '#8d6c9e', '#e58a70', '#f8bb6c'];
const KEYS = [[0, NIGHT], [5, NIGHT], [6.5, DAWN], [8.5, DAY], [17, DAY], [19, DUSK], [20.5, NIGHT], [24, NIGHT]];

export function skyAt(hour, wet, alt) {
  const i = Math.max(1, KEYS.findIndex(k => k[0] >= hour)), [h0, a] = KEYS[i - 1], [h1, b] = KEYS[i];
  const t = (hour - h0) / (h1 - h0);
  const night = hour < 6 || hour > 19.7;
  return {
    night,
    bands: a.map((c, k) => {
      let v = mix(c, b[k], t);
      if (wet) v = mix(v, night ? '#2b3448' : '#a9b4bf', 0.65);
      return mix(v, '#12295c', Math.max(0, Math.min(0.55, alt / 9000 * 0.6)) * (1 - k / 4)); // thinner air, deeper sky
    }),
  };
}

function plate(g, text, x, y, align = 'center', size = 15) {
  g.font = slab(size, 600);
  const w = g.measureText(text).width + 14, h = size + 10;
  const px = align === 'left' ? x : align === 'right' ? x - w : x - w / 2;
  g.fillStyle = WHITE; g.fillRect(px, y - h / 2, w, h);
  g.fillStyle = NAVY; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(text, px + 7, y + 1);
  return [px, y - h / 2, w, h];
}

function cloud(g, x, y, s) {
  g.beginPath();
  g.arc(x, y, 14 * s, Math.PI, 0); g.arc(x + 22 * s, y, 20 * s, Math.PI, 0); g.arc(x + 48 * s, y, 13 * s, Math.PI, 0);
  g.closePath(); g.fill();
}

function windsock(g, x, y, along, wind, ink, L) {
  g.strokeStyle = ink; g.lineWidth = 2.5; g.lineCap = 'butt';
  g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - 62); g.stroke();
  // Hangs in still air, straight out from about 8 m/s. Points where the wind is going.
  const fill = Math.min(1, wind / 8), dir = along >= 0 ? 1 : -1;
  const reach = 0.35 + 0.65 * Math.min(1, Math.abs(along) / Math.max(0.1, wind)); // a crosswind points it at you
  const drop = (1 - fill) * Math.PI / 2 * 0.94;
  g.save(); g.translate(x, y - 60);
  for (let i = 0; i < 5; i++) {
    const a0 = i / 5, a1 = (i + 1) / 5, r0 = 6.5 - a0 * 3.5, r1 = 6.5 - a1 * 3.5;
    const at = a => [dir * reach * Math.cos(drop) * a * L + (1 - fill) * dir * 3, Math.sin(drop) * a * L];
    const [ax, ay] = at(a0), [bx, by] = at(a1), nx = Math.sin(drop) * dir, ny = Math.cos(drop);
    g.fillStyle = i % 2 ? WHITE : '#f26b21';
    g.beginPath(); g.moveTo(ax - nx * r0, ay - ny * r0); g.lineTo(bx - nx * r1, by - ny * r1); g.lineTo(bx + nx * r1, by + ny * r1); g.lineTo(ax + nx * r0, ay + ny * r0); g.fill();
  }
  g.restore();
}

// A 1.75 m person. Stands on a platform when the release is higher than they could reach.
function thrower(g, hx, hy, base, s, h0) {
  const stand = Math.max(0, h0 - 2.2), feet = base - stand * s, H = 1.75 * s, x = hx - 0.42 * s;
  if (stand > 0) { g.fillStyle = '#5b6680'; g.fillRect(x - Math.max(6, 0.7 * s), feet, Math.max(12, 1.5 * s), base - feet); }
  const lw = Math.max(1.6, 0.13 * s);
  g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = lw; g.strokeStyle = NAVY;
  const hip = [x, feet - H * 0.5], neck = [x + H * 0.03, feet - H * 0.83];
  g.beginPath(); g.moveTo(x - H * 0.17, feet - lw / 2); g.lineTo(...hip); g.lineTo(x + H * 0.13, feet - H * 0.25); g.lineTo(x + H * 0.17, feet - lw / 2); g.stroke();
  g.strokeStyle = '#ffd23f'; g.lineWidth = lw * 1.7; g.beginPath(); g.moveTo(...hip); g.lineTo(...neck); g.stroke();
  g.strokeStyle = NAVY; g.lineWidth = lw * 0.9; g.beginPath();
  g.moveTo(...neck); g.lineTo(x + H * 0.2, feet - H * 0.62);
  if (h0 > 0.7) { g.moveTo(...neck); g.lineTo(hx, hy); }
  g.stroke();
  g.fillStyle = NAVY; g.beginPath(); g.arc(x + H * 0.05, feet - H * 0.93, H * 0.075, 0, 7); g.fill();
}

// Speed ↔ length of the aiming arrow. Squeezed so a golf drive still fits on screen.
const armLen = (v, cap) => 26 + cap * v / (v + 40);
export const armSpeed = (len, cap) => { const r = Math.max(0, Math.min(0.74, (len - 26) / cap)); return 40 * r / (1 - r); };

export function drawScene(g, w, h, o) {
  const small = w < 640, { env, main } = o;
  const strip = small ? 64 : 92, horizon = h - strip, base = horizon + (small ? 14 : 22);
  const gutter = Math.max(0, (w - 1240) / 2);
  const left = (small ? 48 : 104) + gutter, right = (small ? 40 : 70) + gutter * 0.6, top = small ? 34 : 44;
  const wet = env.rain > 0 || env.snow > 0, sky = skyAt(o.hour, wet, o.alt);

  // Fit this throw and anything it is compared with. The no-air line may run off the edge.
  const fit = [main, ...o.lines.filter(l => !l.loose).map(l => l.pts)].flat();
  let x1 = Math.max(1, ...fit.map(p => p.x)), y1 = Math.max(1, ...fit.map(p => p.y));
  const x0 = Math.min(0, ...fit.map(p => p.x)), z1 = Math.max(0.01, ...fit.map(p => Math.abs(p.z)));
  for (const l of o.lines) if (l.loose) { x1 = Math.max(x1, Math.min(x1 * 1.35, ...[Math.max(...l.pts.map(p => p.x))])); y1 = Math.max(y1, Math.min(y1 * 1.25, Math.max(...l.pts.map(p => p.y)))); }
  const s = Math.min((w - left - right) / (x1 - x0), (base - top) / y1);
  const ox = left - x0 * s, zs = Math.min(s * 0.35, (base - horizon - 3) / z1);
  const X = x => ox + x * s, P = p => [X(p.x), base + p.z * zs - p.y * s];

  // Sky in flat bands, like a printed poster.
  const bh = horizon / 4;
  sky.bands.forEach((c, i) => { g.fillStyle = c; g.fillRect(0, Math.floor(i * bh), w, Math.ceil(bh) + 1); });
  const dayPart = (o.hour - 6) / 13;
  if (sky.night) {
    g.fillStyle = '#ffffffb0';
    if (!wet) for (let i = 0; i < 46; i++) g.fillRect(rnd(i) * w, rnd(i + 90) * horizon * 0.72, 1.6, 1.6);
    if (!wet) { g.fillStyle = '#f3f0e2'; g.beginPath(); g.arc(w * 0.86, horizon * 0.2, small ? 11 : 17, 0, 7); g.fill(); }
  } else if (!wet) {
    g.fillStyle = dayPart < 0.12 || dayPart > 0.82 ? '#ffe2a0' : '#fff3b8';
    g.beginPath(); g.arc(w * (0.1 + 0.8 * dayPart), horizon * (0.98 - 0.8 * Math.sin(Math.PI * Math.max(0, Math.min(1, dayPart)))), small ? 13 : 21, 0, 7); g.fill();
  }
  const clouds = wet ? 7 : env.rh > 80 ? 4 : env.rh > 35 ? 2 : 0;
  g.fillStyle = sky.night ? mix(sky.bands[2], WHITE, 0.12) : wet ? '#8d99a6' : '#ffffff';
  for (let i = 0; i < clouds; i++) cloud(g, (rnd(i + 5) * 0.9 + 0.03) * w, horizon * (0.16 + rnd(i + 31) * 0.3), (small ? 0.75 : 1.2) * (0.7 + rnd(i + 60) * 0.7));

  // Skyline: hills that grow with altitude, trees, floodlights.
  const far = sky.bands[3];
  if (o.alt > 600) {
    const H = Math.min(1, o.alt / 5000) * horizon * 0.42 + 10, peaks = [[-0.05, 0.3], [0.1, 0.8], [0.24, 0.45], [0.4, 1], [0.55, 0.5], [0.7, 0.86], [0.86, 0.4], [1.05, 0.75]];
    g.fillStyle = mix(far, '#3d5378', 0.45); g.beginPath(); g.moveTo(0, horizon);
    peaks.forEach(([px, py], i) => { if (i) g.lineTo(w * (px + peaks[i - 1][0]) / 2, horizon - H * Math.min(py, peaks[i - 1][1]) * 0.55); g.lineTo(px * w, horizon - H * py); });
    g.lineTo(w, horizon); g.fill();
  }
  if (!small || w > 480) for (const fx of [0.33, 0.8]) {
    const px = w * fx, ph = 96;
    g.fillStyle = mix(far, NAVY, sky.night ? 0.65 : 0.4); g.fillRect(px - 1.5, horizon - ph, 3, ph); g.fillRect(px - 15, horizon - ph - 12, 30, 15);
    g.fillStyle = sky.night ? '#fff3b8' : mix(far, WHITE, 0.6);
    for (let i = 0; i < 8; i++) g.fillRect(px - 12.500 + (i % 4) * 6.5, horizon - ph - 9.5 + (i >> 2) * 5.5, 4.5, 4);
  }
  if (o.alt < 4500) {
    g.fillStyle = mix(sky.night ? '#13263a' : '#3f7a45', far, sky.night ? 0.15 : 0.18);
    const tr = small ? 7 : 11;
    for (let x = -10, i = 0; x < w + 20; i++) { const r = tr * (0.6 + rnd(i) * 0.9); g.beginPath(); g.ellipse(x, horizon, r * 1.35, r * (1.1 + rnd(i + 7) * 0.6), 0, Math.PI, 0); g.fill(); x += r * 1.7; }
  }

  // Turf, mown in stripes one painted mark wide, seen from slightly above.
  const cx = w / 2, pb = (base - horizon) / strip;
  const persp = (sx, y) => cx + (sx - cx) * (1 + 0.12 * (y - horizon) / strip) / (1 + 0.12 * pb);
  const [f, u] = o.unit;
  const step = niceStep((w / s) * f, w / (small ? 74 : 118)) / f;
  let A = '#5b9e41', B = '#4f9038';
  if (sky.night) { A = mix(A, '#0d1b36', 0.42); B = mix(B, '#0d1b36', 0.42); }
  if (env.snow > 0) { const t = Math.min(0.88, 0.45 + env.snow * 0.2); A = mix(A, '#eef3f8', t); B = mix(B, '#e1e9f1', t); }
  else if (env.rain > 0) { A = mix(A, NAVY, 0.14); B = mix(B, NAVY, 0.14); }
  g.fillStyle = A; g.fillRect(0, horizon, w, strip);
  const i0 = Math.floor((-w * 0.4 - ox) / s / step), i1 = Math.ceil((w * 1.4 - ox) / s / step);
  g.fillStyle = B;
  for (let i = i0; i <= i1; i++) if (((i % 2) + 2) % 2) {
    const a = X(i * step), b = X((i + 1) * step);
    g.beginPath(); g.moveTo(persp(a, horizon), horizon); g.lineTo(persp(b, horizon), horizon); g.lineTo(persp(b, h), h); g.lineTo(persp(a, h), h); g.fill();
  }
  // Painted distances.
  const paint = env.snow > 0 ? '#1d5fae' : WHITE, ny = h - (small ? 15 : 21);
  g.strokeStyle = paint; g.lineWidth = small ? 1.5 : 2.5; g.lineCap = 'butt'; g.fillStyle = paint;
  g.font = slab(small ? 14 : 21, 700); g.textAlign = 'center'; g.textBaseline = 'middle';
  g.beginPath(); g.moveTo(X(0) - 8, base); g.lineTo(w, base); g.globalAlpha = 0.55; g.stroke(); g.globalAlpha = 1;
  for (let i = Math.max(0, i0); i <= i1; i++) {
    const sx = X(i * step), y2 = ny - (small ? 11 : 16), tx = persp(sx, ny);
    if (tx > w - 14) break;
    g.beginPath(); g.moveTo(persp(sx, base - 5), base - 5); g.lineTo(persp(sx, y2), y2); g.stroke();
    const v = +(i * step * f).toFixed(6);
    g.fillText(i === 1 || (i && !small) ? `${v} ${u}` : v, tx, ny);
  }

  // Rain and snow, slanted by the wind along the throw.
  if (env.rain > 0) {
    g.strokeStyle = sky.night ? '#b9c8de88' : '#4d6180'; g.lineWidth = 1.2; g.beginPath();
    const n = Math.min(260, 50 + env.rain * 9) * w / 1280, sl = Math.max(-1.2, Math.min(1.2, env.wx / 8));
    for (let i = 0; i < n; i++) { const x = rnd(i) * w * 1.2 - w * 0.1, y = rnd(i + 400) * base; g.moveTo(x, y); g.lineTo(x + sl * 13, y + 13); }
    g.stroke();
  }
  if (env.snow > 0) { g.fillStyle = WHITE; for (let i = 0; i < Math.min(320, 80 + env.snow * 60) * w / 1280; i++) { g.beginPath(); g.arc(rnd(i) * w, rnd(i + 200) * base, 1.2 + rnd(i + 9) * 1.8, 0, 7); g.fill(); } }

  const dark = lum(sky.bands[1]) < 0.45, ink = dark ? WHITE : NAVY;
  windsock(g, small ? 21 : 56 + gutter, base - 4, env.wx, env.wind, ink, small ? 21 : 40);

  // Shadow on the grass shows any sideways curve.
  const trace = pts => { g.beginPath(); pts.forEach((p, i) => { const q = P(p); i ? g.lineTo(...q) : g.moveTo(...q); }); g.stroke(); };
  g.lineJoin = 'round'; g.lineCap = 'butt';
  g.strokeStyle = '#0d1b3666'; g.lineWidth = small ? 2 : 3; trace(main.map(p => ({ x: p.x, y: 0, z: p.z })));

  g.lineCap = 'round';
  for (const l of o.lines) {
    g.setLineDash(l.dash || []); g.lineWidth = l.width || 2;
    g.strokeStyle = l.color === 'ink' ? ink : dark ? l.night : l.color; trace(l.pts);
  }
  g.setLineDash([]);
  const col = BALLS[o.obj].line, pale = lum(col) > 0.62;
  g.strokeStyle = pale ? NAVY : WHITE; g.lineWidth = small ? 6 : 8; trace(main);
  g.strokeStyle = col; g.lineWidth = small ? 3 : 4; trace(main);

  const hand = P(main[0]), land = P(main[main.length - 1]), ap = P(o.apex);
  thrower(g, hand[0], hand[1], base, s, o.h0);

  // Judge's pin where it lands.
  g.strokeStyle = WHITE; g.lineWidth = 2.5; g.beginPath(); g.moveTo(land[0], land[1]); g.lineTo(land[0], land[1] - (small ? 26 : 34)); g.stroke();
  plate(g, o.landText, Math.min(land[0] - 1, w - 8 - (small ? 60 : 74)), land[1] - (small ? 34 : 44), 'left', small ? 14 : 17);
  if (o.apex.t > 0.02 && ap[0] - hand[0] > 24) {
    g.strokeStyle = ink; g.lineWidth = 1.5; g.setLineDash([2, 5]); g.beginPath(); g.moveTo(ap[0], ap[1] + 8); g.lineTo(ap[0], base); g.stroke(); g.setLineDash([]);
    if (base - ap[1] > 70) plate(g, o.apexText, ap[0], ap[1] + (small ? 20 : 26), 'center', small ? 13 : 15);
  }
  if (o.mark) { const q = P(o.mark); g.fillStyle = '#ffd23f'; g.strokeStyle = NAVY; g.lineWidth = 2; g.beginPath(); g.arc(...q, 7, 0, 7); g.fill(); g.stroke(); }

  // The ball: in flight during a replay, otherwise resting where it landed.
  const b = BALLS[o.obj], im = ballSprite(o.obj, o.redraw), size = (small ? 12 : 15) + b.w * (small ? 0.35 : 0.55);
  const [bx, by] = o.ball ? P(o.ball) : land, bw = size, bhh = size * b.h / b.w;
  g.save(); g.translate(bx, o.ball && o.ball.y > 0.02 ? by : by - bhh / 2);
  if (o.ball) g.rotate(b.along ? o.ball.dir : o.ball.turn);
  if (im) g.drawImage(im, -bw / 2, -bhh / 2, bw, bhh); else { g.fillStyle = col; g.beginPath(); g.arc(0, 0, bw / 2, 0, 7); g.fill(); }
  g.restore();

  // Aiming arrow. Hidden during a replay so it doesn't cover the ball.
  const cap = small ? 130 : 290, len = armLen(o.v0, cap), th = o.angle * Math.PI / 180;
  const tip = [hand[0] + Math.cos(th) * len, hand[1] - Math.sin(th) * len];
  if (!o.playing) {
    g.strokeStyle = ink; g.lineWidth = 2; g.beginPath(); g.moveTo(...hand); g.lineTo(...tip); g.stroke();
    g.fillStyle = '#ffd23f'; g.strokeStyle = NAVY; g.lineWidth = 2.5; g.beginPath(); g.arc(...tip, small ? 9 : 10, 0, 7); g.fill(); g.stroke();
    if (o.aiming || !small) plate(g, o.aimText, tip[0] - 16, tip[1] - 6, tip[0] > 170 ? 'right' : 'left', small ? 13 : 14);
  }
  if (o.cursor) { const q = P(o.cursor); g.strokeStyle = ink; g.lineWidth = 1.5; g.beginPath(); g.moveTo(q[0], top - 14); g.lineTo(q[0], base); g.stroke(); g.fillStyle = WHITE; g.strokeStyle = NAVY; g.lineWidth = 2; g.beginPath(); g.arc(...q, 6, 0, 7); g.fill(); g.stroke(); }
  return { hand, tip, cap, fromX: px => (px - ox) / s };
}

// ---------- altitude ----------
// A slice through real places, from the Dead Sea to Everest. [across 0–1, metres]
const LAND = [[0, 250], [0.045, -430], [0.13, -430], [0.17, 260], [0.225, 0], [0.31, 0], [0.37, 1609], [0.45, 1609], [0.51, 2240], [0.575, 2240], [0.645, 3640], [0.7, 3640], [0.78, 5364], [0.82, 5364], [0.91, 8849], [1, 6700]];
const NAMES = [[0.088, -430, 'Dead Sea'], [0.27, 0, 'Sea level'], [0.41, 1609, 'Denver'], [0.54, 2240, 'Mexico City'], [0.67, 3640, 'La Paz'], [0.795, 5364, 'Everest base'], [0.905, 8849, 'Everest']];
export const ALT_MIN = -1000, ALT_MAX = 10400;

export function drawAltitude(g, w, h, o) {
  const small = w < 440, Y = a => h - (a - ALT_MIN) / (ALT_MAX - ALT_MIN) * h, X = x => x * w;
  const sky = ['#3f7fc0', '#5f9ed5', '#86bbe5', '#b4d8f2'];
  sky.forEach((c, i) => { g.fillStyle = o.dark ? mix(c, '#101c3b', 0.62) : c; g.fillRect(0, i * h / 4, w, h / 4 + 1); });
  g.save(); g.beginPath(); g.moveTo(0, h); LAND.forEach(([x, a]) => g.lineTo(X(x), Y(a))); g.lineTo(w, h); g.clip();
  for (const [a, b, c] of [[-1100, 0, '#b98f56'], [0, 2700, '#5b9e41'], [2700, 5600, '#7d879b'], [5600, 10500, '#f4f7fb']]) { g.fillStyle = o.dark ? mix(c, '#101c3b', 0.35) : c; g.fillRect(0, Y(b), w, Y(a) - Y(b) + 1); }
  g.restore();
  g.fillStyle = '#1d5fae'; g.fillRect(X(0.03), Y(-430) - 4, X(0.115), 6); g.fillRect(X(0.215), Y(0) - 2, X(0.1), 6);
  g.font = font(small ? 12 : 13, 600); g.textBaseline = 'alphabetic';
  const cur = Y(Math.max(ALT_MIN, Math.min(ALT_MAX, o.alt)));
  for (const [x, a, n] of NAMES) {
    g.textAlign = x > 0.78 ? 'right' : 'center';
    g.fillStyle = o.dark || a > 5000 ? WHITE : NAVY;
    const ty = Y(Math.max(a, a < 0 ? 250 : a)) - 8;
    if (small && n === 'Everest base') continue;
    g.fillText(n, Math.max(g.textAlign === 'center' ? g.measureText(n).width / 2 + 3 : 0, X(x) - (x > 0.78 ? 8 : 0)), ty);
  }
  g.fillStyle = '#ffd23f'; g.fillRect(0, cur - 1.5, w, 3);
  g.font = slab(15, 700); const t = `${Math.round(o.alt)} m`, tw = g.measureText(t).width + 14;
  const py = Math.max(13, Math.min(h - 13, cur)), left = o.alt > 1200;
  g.fillRect(left ? 0 : w - tw, py - 13, tw, 26); g.fillStyle = NAVY; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(t, (left ? 0 : w - tw) + 7, py + 1);
  return py2 => ALT_MIN + (h - py2) / h * (ALT_MAX - ALT_MIN);
}
