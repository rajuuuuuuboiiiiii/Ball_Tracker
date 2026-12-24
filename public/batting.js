// Finds a ball being hit off the bat: which track is the delivery, which is the hit, and where
// and when the two meet. Points are {mt, x, y, size}: clip time in seconds, video pixels.
import { polyfit, scoreTrack, flightLike } from './analysis.js';

const MAX_GAP = 0.35; // real seconds the ball may be hidden behind the bat and batter
const len = v => Math.hypot(v.x, v.y);
const span = pts => Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y);
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

function straightness(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return L > 0 ? span(pts) / L : 0;
}

// Does it set off in a straight line? Judged over its first few points, or further for a slow ball,
// skipping points so that frame-to-frame jitter doesn't count.
function leavesStraight(pts, big) {
  let n = pts.findIndex(p => Math.hypot(p.x - pts[0].x, p.y - pts[0].y) > 0.05 * big) + 1;
  n = Math.max(8, n || pts.length);
  const head = pts.slice(0, n), step = Math.max(1, Math.floor(head.length / 5));
  return straightness(head) >= 0.8 || straightness(head.filter((_, i) => i % step === 0)) >= 0.85;
}

function line(w) {
  const ts = w.map(p => p.mt), fx = polyfit(ts, w.map(p => p.x), 1), fy = polyfit(ts, w.map(p => p.y), 1);
  return { v: { x: fx.d(0), y: fy.d(0) }, at: t => ({ x: fx.at(t), y: fy.at(t) }) };
}

// Straight-line motion at one end of a track. The points nearest the bat can be the ball and bat
// seen as one blob, so stragglers are dropped from the fit and from the track.
function endLine(pts, tail, big) {
  let L;
  const off = p => { const q = L.at(p.mt); return Math.hypot(q.x - p.x, q.y - p.y); };
  // Is the very last point where the ones before it were heading?
  for (let k = 0; k < 2 && pts.length > 5; k++) {
    const rest = tail ? pts.slice(-6, -1) : pts.slice(1, 6);
    L = line(rest);
    if (off(tail ? pts[pts.length - 1] : pts[0]) < Math.max(0.008 * big, 4 * median(rest.map(off)))) break;
    pts = tail ? pts.slice(0, -1) : pts.slice(1);
  }
  let w = tail ? pts.slice(-6) : pts.slice(0, 6);
  L = line(w);
  for (let k = 0; k < 2 && w.length > 3; k++) {
    const dev = w.map(off), worst = dev.indexOf(Math.max(...dev));
    if (dev[worst] < Math.max(0.004 * big, 3 * median(dev))) break;
    w = w.filter((_, i) => i !== worst);
    L = line(w);
  }
  const edge = tail ? w[w.length - 1] : w[0];
  return { ...L, pts: pts.filter(p => (tail ? p.mt <= edge.mt : p.mt >= edge.mt)) };
}

// Did something strike the ball between velocities a and b (y grows downwards)? Above the ground
// nothing but the bat can turn a ball sharply. At ground level it may be bouncing or
// running along, and neither of those sends it back the way it came or speeds it up.
export function isStruck(a, b, grounded, bounces = 0) {
  const s = len(a), big = Math.max(s, len(b)), dv = Math.hypot(b.x - a.x, b.y - a.y);
  if (bounces > (grounded ? 0 : 1) && a.x * b.x + a.y * b.y > 0) return false; // a delivery bounces once at most, a pitch usually not at all
  if (!grounded) return dv > 0.25 * big;
  if (!bounces && dv > 0.45 * big && -b.y > Math.max(0.3 * s, 1.5 * a.y)) return true; // no bounce throws a ball up faster than it fell
  return dv > 0.4 * big && ((a.x * b.x < 0 && a.x * b.x + a.y * b.y < 0) || len(b) > 1.3 * s);
}
const lowest = pts => Math.max(...pts.map(p => p.y));
// How many times the ball has come down and gone back up.
function countBounces(pts, big) {
  const rise = Math.max(3, 0.004 * big);
  let n = 0, down = pts[0].y, top = pts[0].y, falling = false;
  for (const p of pts) {
    if (falling) {
      down = Math.max(down, p.y);
      if (p.y < down - rise) { n++; falling = false; top = p.y; }
    } else {
      top = Math.min(top, p.y);
      if (p.y > top + rise) { falling = true; down = p.y; }
    }
  }
  return n;
}
// Could this be a bounce? The ball must be coming down, and be near the lowest point it reaches,
// allowing for how far it falls between frames.
const atGround = (prev, last, y, low, size, fall, big) => last.y > prev.y - 0.003 * big && y > low - Math.max(0.6 * size, 0.005 * big, fall);

// Cut a track wherever the ball was struck.
export function splitAtBat(pts, big) {
  const n = pts.length;
  if (n < 6) return [pts];
  const turn = new Array(n).fill(0), v = [], low = lowest(pts), size = median(pts.map(p => p.size || 0));
  for (let i = 2; i < n - 3; i++) {
    const before = pts.slice(Math.max(0, i - 4), i + 1), after = pts.slice(i + 1, i + 6);
    v[i] = { a: line(before).v, b: line(after).v, dt: (after[after.length - 1].mt - before[0].mt) / 2 };
  }
  // Gravity turns the ball a little all the time; only what's left over counts.
  const gx = median(v.filter(Boolean).map(k => k.b.x - k.a.x)), gy = median(v.filter(Boolean).map(k => k.b.y - k.a.y));
  v.forEach((k, i) => {
    k.b = { x: k.b.x - gx, y: k.b.y - gy };
    const dv = Math.hypot(k.b.x - k.a.x, k.b.y - k.a.y);
    if (dv * k.dt > 0.005 * big) turn[i] = dv;
  });
  const out = [];
  let from = 0;
  for (let i = 2; i < n - 3; i++) {
    if (!turn[i] || turn[i] < Math.max(...turn.slice(Math.max(0, i - 4), i + 5))) continue;
    const { a, b } = v[i], fall = Math.abs(a.y) * (pts[i + 1].mt - pts[i].mt);
    if (!isStruck(a, b, atGround(pts[i - 2], pts[i], Math.max(pts[i].y, pts[i + 1].y), low, size, fall, big), countBounces(pts.slice(0, i + 1), big))) continue;
    if (i + 1 - from >= 3) { out.push(pts.slice(from, i + 1)); from = i + 1; }
  }
  out.push(pts.slice(from));
  return out.filter(p => p.length >= 3);
}

// Where two straight paths come closest to being the same ball, between the last sight of one
// and the first sight of the other.
function meet(A, B, ta, tb) {
  const p = A.at(ta), q = B.at(ta), c = { x: p.x - q.x, y: p.y - q.y }, w = { x: A.v.x - B.v.x, y: A.v.y - B.v.y };
  const t = ta + Math.max(0, Math.min(tb - ta, -(c.x * w.x + c.y * w.y) / (w.x * w.x + w.y * w.y || 1)));
  const a = A.at(t), b = B.at(t);
  return { mt: t, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, miss: Math.hypot(a.x - b.x, a.y - b.y) };
}

// pieces: arrays of points, already cut with splitAtBat. big: longer side of the frame in px.
// slow: slow-motion factor. mark: clip time of the hit if the user pointed it out.
// Returns [{ball, hit, contact, score}], best first; ball is null if only the hit was seen.
export function findPlays(pieces, { big, slow = 1, mark = null, minPts = 4 }) {
  if (mark != null) pieces = pieces.flatMap(p => [p.filter(q => q.mt <= mark), p.filter(q => q.mt > mark)]);
  pieces = pieces.filter(p => p.length >= minPts);
  const pairs = [];
  for (const D of pieces) {
    // Around contact the tracks can overlap: the delivery's clings to the bat after the ball has
    // gone, or the bat's own track picks the ball up. Try trimming each to fit the other.
    const pairings = pieces.filter(H => H !== D).flatMap(H => {
      const end = D[D.length - 1].mt, start = H[0].mt;
      if (end < start) return [[D, H, H]];
      return start > D[0].mt && H[H.length - 1].mt > end ? [[D.filter(p => p.mt < start), H, H], [D, H.filter(p => p.mt > end), H]] : [];
    });
    for (const [P, Q, H] of pairings) {
      // It has to look like a ball in flight, not an arm coming over.
      if (P.length < minPts || Q.length < minPts || span(P) < 0.1 * big || straightness(P) < 0.85) continue;
      const gap = Q[0].mt - P[P.length - 1].mt;
      if (gap <= 0 || gap / slow > MAX_GAP) continue;
      if (mark != null && (P[P.length - 1].mt > mark || Q[0].mt < mark)) continue;
      if (span(Q) < 0.06 * big || !leavesStraight(Q, big)) continue;
      // Specks joined up by chance make zigzags; a ball doesn't.
      if (Math.min(flightLike(P), flightLike(Q)) < 0.5) continue;
      const sP = median(P.map(p => p.size || 0)), sQ = median(Q.map(p => p.size || 0));
      if (sP && sQ && Math.max(sP, sQ) / Math.min(sP, sQ) > 3) continue;
      const A = endLine(P, true, big), B = endLine(Q, false, big);
      const ta = A.pts[A.pts.length - 1].mt, tb = B.pts[0].mt;
      const c = meet(A, B, ta, tb), n = A.pts.length;
      const fall = Math.abs(A.v.y) * (n > 1 ? A.pts[n - 1].mt - A.pts[n - 2].mt : 0);
      const grounded = gap / slow > 0.2 || atGround(A.pts[Math.max(0, n - 3)], A.pts[n - 1], c.y, Math.max(lowest(P), lowest(Q)), sP, fall, big);
      if (mark == null && (!isStruck(A.v, B.v, grounded, countBounces(P, big)) || len(B.v) < 0.12 * len(A.v))) continue;
      const tol = (mark == null ? 0.05 : 0.1) * big;
      if (c.miss > tol) continue;
      pairs.push({ ball: A.pts, hit: B.pts, contact: { mt: c.mt, x: c.x, y: c.y }, from: [D, H],
        score: Math.sqrt(scoreTrack(P) * scoreTrack(Q)) * (1 - 0.5 * c.miss / tol) });
    }
  }
  if (!pairs.length && mark != null) {
    // The delivery wasn't seen, so follow the hit back to the moment that was marked.
    const Q = pieces.filter(p => p[0].mt >= mark && (p[0].mt - mark) / slow <= MAX_GAP).sort((a, b) => scoreTrack(b) - scoreTrack(a))[0];
    if (Q) {
      const B = endLine(Q, false, big);
      pairs.push({ ball: null, hit: B.pts, contact: { mt: mark, ...B.at(mark) }, from: [Q], score: scoreTrack(Q) });
    }
  }
  const used = new Set();
  return pairs.sort((a, b) => b.score - a.score).filter(p => {
    if (p.score <= 0 || p.from.some(q => used.has(q))) return false;
    p.from.forEach(q => used.add(q));
    return true;
  });
}

// How many points come before the ball first skids or bounces: gravity only ever pulls the path
// down, so a sudden turn upwards is the ground.
function beforeSkid(pts, ts) {
  const n = pts.length, dt = (ts[n - 1] - ts[0]) / (n - 1) || 1, size = median(pts.map(p => p.size || 0));
  // Compare stretches long enough that jitter doesn't matter: 0.07 s, or two ball widths if it's slow.
  const far = pts.findIndex(p => Math.hypot(p.x - pts[0].x, p.y - pts[0].y) > 2 * size);
  const w = Math.max(4, Math.round(0.07 / dt), far < 0 ? n : far);
  const slope = (a, b, k) => polyfit(ts.slice(a, b), pts.slice(a, b).map(p => p[k]), 1).d(0);
  let at = n, most = 0;
  for (let i = w; i + w <= n && i < at + w; i++) {
    const vx = slope(i - w, i, 'x'), vy = slope(i - w, i, 'y'), turn = vy - slope(i, i + w, 'y');
    if (vy > 0 && turn > 0.08 * Math.hypot(vx, vy) && turn > most) { most = turn; at = i; }
  }
  return at;
}

// Speed and direction straight off the bat (px per real second), from the path before it first
// touches the ground. The first few positions can be smeared by the bat and batter, so they may be
// skipped if the rest fits one smooth curve better.
export function offTheBat(pts, contact, slow, ballistic) {
  const all = pts.map(p => (p.mt - contact.mt) / slow), N = Math.max(Math.min(5, pts.length), beforeSkid(pts, all)), ts = all.slice(0, N);
  const ok = Math.max(0.7, 0.05 * median(pts.map(p => p.size || 0)));
  let best = null;
  for (let n = ballistic ? N : Math.min(N, 12); ; n = Math.max(6, Math.floor(n * 0.85))) {
    for (let k = 0; k <= 5 && (k === 0 || n - k >= 6); k++) {
      const w = pts.slice(k, Math.min(n, N)), t = ts.slice(k, Math.min(n, N)), deg = w.length >= 5 ? 2 : 1;
      const fx = polyfit(t, w.map(p => p.x), deg), fy = polyfit(t, w.map(p => p.y), deg);
      const rms = Math.sqrt(w.reduce((s, p, i) => s + (fx.at(t[i]) - p.x) ** 2 + (fy.at(t[i]) - p.y) ** 2, 0) / w.length);
      // A short stretch can look smooth by luck. Failing a long smooth one, settle for the stretch that pins
      // the speed down best: a small error over a long time.
      const good = rms <= ok && (n >= 12 || n >= N);
      const doubt = rms / ((t[t.length - 1] - t[0]) * Math.sqrt(Math.max(1, w.length - 3)));
      if (!best || doubt < best.doubt || good) best = { doubt, x: fx.d(t[0]), y: fy.d(t[0]) };
      if (good) return best;
    }
    if (n <= 6 || N <= 6) return best;
  }
}
