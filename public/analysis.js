// Geometry + flight metrics. All positions are video pixels, all times real seconds.

// Gaussian elimination with partial pivoting on an n x (n+1) augmented matrix.
function solve(M, n) {
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// Least-squares polynomial v(t) of degree <= 3, time-centred for stability.
export function polyfit(ts, vs, deg) {
  const n = ts.length;
  deg = Math.max(0, Math.min(deg, n - 1));
  const t0 = ts.reduce((a, b) => a + b, 0) / n;
  const m = deg + 1;
  const M = Array.from({ length: m }, () => new Array(m + 1).fill(0));
  for (let i = 0; i < n; i++) {
    const dt = ts[i] - t0;
    const pw = [1];
    for (let k = 1; k < 2 * m; k++) pw[k] = pw[k - 1] * dt;
    for (let r = 0; r < m; r++) {
      for (let c = 0; c < m; c++) M[r][c] += pw[r + c];
      M[r][m] += pw[r] * vs[i];
    }
  }
  const coef = solve(M, m) || [vs.reduce((a, b) => a + b, 0) / n];
  return {
    at(t) { const dt = t - t0; let s = 0, p = 1; for (const c of coef) { s += c * p; p *= dt; } return s; },
    d(t) { const dt = t - t0; let s = 0, p = 1; for (let k = 1; k < coef.length; k++) { s += k * coef[k] * p; p *= dt; } return s; },
  };
}

export function homography(src, dst) {
  const M = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    M.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    M.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  const h = solve(M, 8);
  return h ? [...h, 1] : null;
}

export function applyH(H, p) {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / w, y: (H[3] * p.x + H[4] * p.y + H[5]) / w };
}

const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const quantile = (a, q) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

// Velocity at each point from a local fit over +-h neighbours (px/s).
export function localVelocities(pts, h = 3) {
  return pts.map((_, i) => {
    const a = Math.max(0, i - h), b = Math.min(pts.length, i + h + 1);
    const w = pts.slice(a, b);
    if (w.length < 2) return { x: 0, y: 0 };
    const ts = w.map(p => p.t), deg = w.length >= 5 ? 2 : 1;
    return { x: polyfit(ts, w.map(p => p.x), deg).d(pts[i].t), y: polyfit(ts, w.map(p => p.y), deg).d(pts[i].t) };
  });
}

// Drop points that jump away from what their neighbours predict (mis-detections).
function rejectOutliers(pts) {
  if (pts.length < 7) return pts;
  const dev = pts.map((p, i) => {
    const nb = pts.slice(Math.max(0, i - 3), i).concat(pts.slice(i + 1, i + 4));
    const ts = nb.map(q => q.t), deg = nb.length >= 5 ? 2 : 1;
    return Math.hypot(polyfit(ts, nb.map(q => q.x), deg).at(p.t) - p.x, polyfit(ts, nb.map(q => q.y), deg).at(p.t) - p.y);
  });
  const thr = Math.max(4, 4 * median(dev));
  return pts.filter((_, i) => dev[i] <= thr);
}

// First ground contact: after the highest point the object stops descending and goes back up
// (bounce), or suddenly loses most of its speed (caught / thudded). Otherwise the last point.
function findLanding(pts, vel) {
  const n = pts.length;
  let apex = 0;
  for (let i = 1; i < n; i++) if (pts[i].y < pts[apex].y) apex = i;
  const tol = Math.max(3, 0.5 * median(pts.map(p => p.size || 0)));
  const sp = vel.map(v => Math.hypot(v.x, v.y));
  for (let i = Math.max(apex, 1); i < n - 1; i++) {
    // Bounce: lowest point within +-60 ms, and the object rises clearly above it within 0.4 s.
    let localMax = true, rises = false;
    for (let j = 0; j < n && localMax; j++) {
      const dt = pts[j].t - pts[i].t;
      if (j !== i && Math.abs(dt) <= 0.06 && pts[j].y > pts[i].y) localMax = false;
      if (dt > 0 && dt <= 0.4 && pts[j].y < pts[i].y - tol) rises = true;
    }
    if (localMax && rises) return { index: i, kind: 'bounce' };
    if (i > 2 && sp[i + 1] < 0.35 * sp[i - 1] && sp[Math.min(i + 2, n - 1)] < 0.35 * sp[i - 1]) return { index: i, kind: 'stop' };
  }
  return { index: n - 1, kind: 'end' };
}

// A track can pick up the ball after following something slow (a swaying arm, the thrower).
// Drop leading points until the object is moving at a speed typical of the rest of the track.
export function trimLeadIn(pts) {
  if (pts.length < 8) return pts;
  const step = i => ({ x: pts[i].x - pts[i - 1].x, y: pts[i].y - pts[i - 1].y, dt: pts[i].t - pts[i - 1].t || 1e-6 });
  const sp = pts.map((p, i) => { if (!i) return 0; const s = step(i); return Math.hypot(s.x, s.y) / s.dt; });
  const fast = quantile(sp.slice(1), 0.75);
  const cos = i => { const a = step(i), b = step(i + 1); return (a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y) || 1); };
  // First run of three quick, same-direction steps; start at the end of its first step.
  for (let i = 1; i < pts.length - 2; i++) {
    if (sp[i] >= 0.5 * fast && sp[i + 1] >= 0.5 * fast && sp[i + 2] >= 0.5 * fast && cos(i) > 0.7 && cos(i + 1) > 0.7) {
      return i === 1 ? pts : pts.slice(i);
    }
  }
  return pts;
}

// How likely a track is the thrown object: long, fast, smooth paths win.
export function scoreTrack(pts) {
  if (pts.length < 5) return 0;
  const a = pts[0], b = pts[pts.length - 1];
  const D = Math.hypot(b.x - a.x, b.y - a.y);
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  if (L <= 0) return 0;
  return D * Math.sqrt(pts.length) * (0.3 + D / L) * flightLike(pts) ** 2 * (pts[0].steady ?? 1);
}

// 0 to 1: does it move the way one object in flight does? Specks that were joined up by chance jump
// about around any smooth curve, and go missing for much of the time.
export function flightLike(pts) {
  const n = pts.length, T = pts.map(p => p.t ?? p.mt), step = [], dt = [];
  for (let i = 1; i < n; i++) { step.push(Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)); dt.push(T[i] - T[i - 1]); }
  const w = Math.min(7, n), off = [];
  for (let i = 0; i + w <= n; i += 2) {
    const q = pts.slice(i, i + w), ts = T.slice(i, i + w), fx = polyfit(ts, q.map(p => p.x), 2), fy = polyfit(ts, q.map(p => p.y), 2);
    off.push(Math.sqrt(q.reduce((s, p, j) => s + (fx.at(ts[j]) - p.x) ** 2 + (fy.at(ts[j]) - p.y) ** 2, 0) / (w - 3)));
  }
  const allow = 0.1 * median(step) + 0.25 * median(pts.map(p => p.size ?? p.minor ?? 0)) + 1;
  const seen = Math.min(1, (n - 1) * quantile(dt, 0.2) / (T[n - 1] - T[0] || 1));
  return seen / (1 + (median(off) / allow) ** 2);
}


// pts: [{t, x, y, size}]; cfg: {ppm, ballistic}
export function analyzeTrack(rawPts, cfg) {
  if (rawPts.length < 3) return null;
  const all = rejectOutliers([...rawPts].sort((a, b) => a.t - b.t));
  const velAll = localVelocities(all);
  const landing = findLanding(all, velAll);
  let flight = all.slice(0, landing.index + 1);
  if (flight.length < 3) flight = all;

  const ts = flight.map(p => p.t);
  const deg = cfg.ballistic ? 2 : 3;
  const fx = polyfit(ts, flight.map(p => p.x), deg);
  const fy = polyfit(ts, flight.map(p => p.y), deg);
  const rms = Math.sqrt(flight.reduce((s, p) => s + (fx.at(p.t) - p.x) ** 2 + (fy.at(p.t) - p.y) ** 2, 0) / flight.length);

  const k = cfg.ppm ? 1 / cfg.ppm : 1; // metres per px (or 1 => px units)
  const tA = ts[0], tB = ts[ts.length - 1];
  let v0;
  if (cfg.ballistic && flight.length >= 5) v0 = { x: fx.d(tA), y: fy.d(tA) };
  else {
    const head = flight.slice(0, Math.min(6, flight.length));
    const ht = head.map(p => p.t), hd = head.length >= 5 ? 2 : 1;
    v0 = { x: polyfit(ht, head.map(p => p.x), hd).d(tA), y: polyfit(ht, head.map(p => p.y), hd).d(tA) };
  }

  const series = all.map((p, i) => ({ t: p.t, v: Math.hypot(velAll[i].x, velAll[i].y) * k, inFlight: i <= landing.index }));
  const flightSpeeds = series.filter(s => s.inFlight).map(s => s.v);

  // Path length along the fitted curve (smooths detection jitter).
  let L = 0, px = fx.at(tA), py = fy.at(tA);
  for (let i = 1; i <= 60; i++) {
    const t = tA + (tB - tA) * i / 60, x = fx.at(t), y = fy.at(t);
    L += Math.hypot(x - px, y - py); px = x; py = y;
  }

  const start = flight[0], land = flight[flight.length - 1], end = all[all.length - 1];
  let apexI = 0;
  flight.forEach((p, i) => { if (p.y < flight[apexI].y) apexI = i; });
  const release = Math.hypot(v0.x, v0.y) * k;
  const sizes = flight.map(p => p.size || 0);
  // Gravity-arc objects: the fitted curve is far less noisy than per-point speeds.
  const useFit = cfg.ballistic && flight.length >= 5;
  const fitSpeed = t => Math.hypot(fx.d(t), fy.d(t)) * k;
  let peak = Math.max(release, quantile(flightSpeeds, 0.9));
  if (useFit) { peak = release; for (let i = 0; i <= 40; i++) peak = Math.max(peak, fitSpeed(tA + (tB - tA) * i / 40)); }

  return {
    points: all,
    flight,
    fit: { fx, fy, tA, tB },
    landingKind: landing.kind,
    start, land, end,
    apex: flight[apexI],
    releaseSpeed: release,
    peakSpeed: peak,
    avgSpeed: tB > tA ? L * k / (tB - tA) : 0,
    landSpeed: useFit ? fitSpeed(tB) : flightSpeeds[flightSpeeds.length - 1] || 0,
    flightTime: tB - tA,
    launchAngle: Math.atan2(-v0.y, Math.abs(v0.x)) * 180 / Math.PI,
    apexHeight: Math.max(0, (start.y - flight[apexI].y) * k),
    horizDist: Math.abs(land.x - start.x) * k,
    straightDist: Math.hypot(land.x - start.x, land.y - start.y) * k,
    landRadiusPx: Math.max(3, 2 * rms, median(sizes) / 2),
    rms,
    series,
    medianSize: median(sizes),
    units: cfg.ppm ? 'm' : 'px',
  };
}
