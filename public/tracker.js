// Moving-object detector + multi-target tracker.
// Works on downscaled RGBA frames:
//   1. camera shake, panning and zooming are measured and cancelled; a cut to another shot starts afresh
//   2. pixels that differ from both a running background model and the previous frame are "moving"
//   3. user ignore-zones and auto-detected overlays (watermarks, tickers, clocks, flags, crowds —
//      anything that keeps moving in the same screen spot) are masked out
//   4. moving pixels are grouped into blobs; blobs are linked frame-to-frame into tracks
// The caller picks the best finished track (see analysis.js scoreTrack).
import { polyfit, flightLike } from './analysis.js';

export class Tracker {
  constructor(w, h, opts = {}) {
    this.w = w;
    this.h = h;
    this.N = w * h;
    this.opts = Object.assign({
      threshold: 28,      // colour difference (0-255) that counts as motion
      minArea: 2,         // px, at processing resolution
      maxAreaFrac: 0.02,  // blobs bigger than this share of the frame are people/cars/shake
      maxAspect: 8,       // motion blur stretches a ball; beyond this it's probably a limb or edge
      maxMiss: 4,         // frames a track may go unseen (occlusion, hand) before it closes
      minPts: 5,
      stabilize: true,    // cancel handheld shake / panning
      ignore: null,       // Uint8Array(w*h), 1 = never track here
      protect: null,      // {x, y, r}: never auto-mask around the tapped ball
    }, opts);
    const N = this.N;
    this.bg = new Float32Array(N * 3);
    this.bgTmp = new Float32Array(N * 3);
    this.prev = new Uint8ClampedArray(N * 4);
    this.prevTmp = new Uint8ClampedArray(N * 4);
    this.gray = new Uint8Array(N);
    this.prevGray = new Uint8Array(N);
    this.wasGray = new Uint8Array(N);
    this.sw = w >> 2; this.sh = h >> 2;
    this.small = new Uint8Array(this.sw * this.sh);
    this.prevSmall = new Uint8Array(this.sw * this.sh);
    this.mask = new Uint8Array(N);
    this.tmp = new Uint8Array(N);
    this.labels = new Int32Array(N);
    this.stack = new Int32Array(N);
    // Per-pixel motion history, in screen coordinates, for overlay detection.
    this.act = new Uint16Array(N);
    this.episodes = new Uint16Array(N);
    this.lastOn = new Int32Array(N).fill(-1e9);
    this.lastEp = new Float32Array(N).fill(-1e9);
    this.overlay = null;
    this.t0 = null; this.tLast = 0;
    this.shift = { x: 0, y: 0 };
    this.cam = { s: 1, x: 0, y: 0 };  // where a screen position is in the scene: s*p + (x, y)
    this.bgCam = { s: 1, x: 0, y: 0 }; // the same for the background model
    this.key = null;                  // reference frame the camera is measured against: {gray, cam, m, age}
    this.cut = false;
    this.cuts = [];                   // times of cuts to another shot
    this.lastShake = -1e9;
    this.frames = 0;
    this.active = [];
    this.done = [];
    this.nextId = 1;
    this.onClose = null;
  }

  // Live use: detect, refresh the overlay map now and then, track.
  process(data, t) {
    const blobs = this.detect(data, t);
    if (this.cut) this.endScene();
    if (this.frames % 30 === 0) {
      this.buildOverlay();
      // Let old history fade so the map follows the scene.
      if (this.frames % 600 === 0) for (let i = 0; i < this.N; i++) { this.act[i] >>= 1; this.episodes[i] >>= 1; }
    }
    this.associate(this.filterBlobs(blobs), t);
    return blobs;
  }

  detect(data, t) {
    const { N, bg, mask, gray } = this;
    const T = this.opts.threshold, T2 = T * 0.6;
    for (let i = 0, j = 0; i < N; i++, j += 4) gray[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
    this.downsample();
    if (this.frames++ === 0) {
      this.t0 = t;
      this.resetBg(data);
      this.prevGray.set(gray); this.prevSmall.set(this.small);
      return [];
    }
    this.tLast = t;
    this.cut = this.isCut();
    if (this.cut) {
      this.cuts.push(t);
      this.resetBg(data); mask.fill(0);
      this.prevGray.set(gray); this.prevSmall.set(this.small);
      this.cam = { s: 1, x: 0, y: 0 }; this.bgCam = { s: 1, x: 0, y: 0 }; this.key = null;
      return [];
    }
    if (this.opts.stabilize) {
      const was = this.cam;
      this.cam = this.trackCamera();
      const C = this.cam, cx = this.w / 2, cy = this.h / 2, dx = (C.s - was.s) * cx + C.x - was.x, dy = (C.s - was.s) * cy + C.y - was.y;
      this.shift = { x: -dx / was.s, y: -dy / was.s };
      this.zooming = Math.abs(C.s / was.s - 1) * cx > 1;
      if (Math.abs(this.shift.x) > 0.2 || Math.abs(this.shift.y) > 0.2 || Math.abs(C.s / was.s - 1) * cx > 0.1) this.lastShake = this.frames;
      this.realign(data);
    }
    [this.wasGray, this.prevGray] = [this.prevGray, this.wasGray];
    this.prevGray.set(gray); this.prevSmall.set(this.small);
    const prev = this.prev, ign = this.opts.ignore, f = this.frames;
    // While the camera moves, leftover misalignment shows up on sharp background edges, so there a pixel
    // must also differ from everything right around its spot (the sky or grass a ball crosses has no edges).
    const shaking = this.frames - this.lastShake < 15, bw = this.w;
    // Grain: how much an ordinary pixel changes between frames once lined up. Grainy footage has to clear more.
    let grain = 0;
    if (shaking) {
      const hist = new Uint16Array(256), step = Math.max(1, Math.floor(N / 3000));
      let n = 0;
      for (let i = 0; i < N; i += step, n++) hist[Math.abs(data[i * 4 + 1] - prev[i * 4 + 1])]++;
      for (let c = 0; grain < 255 && (c += hist[grain]) < n / 2;) grain++;
      grain = Math.min(12, Math.max(0, grain - 1) * 2);
    }
    let moving = 0;
    for (let i = 0, j = 0, k = 0; i < N; i++, j += 4, k += 3) {
      const r = data[j], g = data[j + 1], b = data[j + 2];
      const db = Math.max(Math.abs(r - bg[k]), Math.abs(g - bg[k + 1]), Math.abs(b - bg[k + 2]));
      const dp = Math.max(Math.abs(r - prev[j]), Math.abs(g - prev[j + 1]), Math.abs(b - prev[j + 2]));
      let m = db > T && dp > T2 ? 1 : 0;
      if (m && shaking && i > bw && i < N - bw - 1) {
        let outB = 0, outP = 0;
        for (let c = 0; c < 3; c++) {
          let lb = 255, hb = 0, lp = 255, hp = 0;
          for (let v = -bw; v <= bw; v += bw) for (let u = -1; u <= 1; u++) {
            const q = bg[(i + v + u) * 3 + c], p = prev[(i + v + u) * 4 + c];
            if (q < lb) lb = q; if (q > hb) hb = q;
            if (p < lp) lp = p; if (p > hp) hp = p;
          }
          const d = data[j + c];
          outB = Math.max(outB, lb - d, d - hb); outP = Math.max(outP, lp - d, d - hp);
        }
        if (outB < T * 0.6 + grain || outP < T2 * 0.5 + grain) m = 0;
      }
      if (m) {
        this.act[i]++;
        if (f - this.lastOn[i] > 2 && t - this.lastEp[i] >= 0.4) { this.episodes[i]++; this.lastEp[i] = t; }
        this.lastOn[i] = f;
        if (ign && ign[i]) m = 0;
      }
      mask[i] = m;
      moving += m;
      const a = m ? 0.01 : 0.08;
      bg[k] += (r - bg[k]) * a; bg[k + 1] += (g - bg[k + 1]) * a; bg[k + 2] += (b - bg[k + 2]) * a;
    }
    prev.set(data);
    // Whole frame changed (camera bumped hard, exposure jump): re-learn background, skip frame.
    if (moving > N * 0.3) { this.resetBg(data); mask.fill(0); this.bgCam = { ...this.cam }; return []; }
    this.dilate();
    // x, y: position in the scene, with the camera's own movement taken out. sx, sy: on screen.
    const C = this.cam;
    return this.label(data).map(b => ({ t, ...b, sx: b.x, sy: b.y, cs: C.s, x: C.s * b.x + C.x, y: C.s * b.y + C.y }));
  }

  resetBg(data) {
    const { N, bg } = this;
    for (let i = 0, j = 0, k = 0; i < N; i++, j += 4, k += 3) { bg[k] = data[j]; bg[k + 1] = data[j + 1]; bg[k + 2] = data[j + 2]; }
    this.prev.set(data);
  }

  downsample() {
    const { w, sw, sh, gray, small } = this;
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      let s = 0;
      for (let dy = 0; dy < 4; dy++) { const o = (y * 4 + dy) * w + x * 4; s += gray[o] + gray[o + 1] + gray[o + 2] + gray[o + 3]; }
      small[y * sw + x] = s >> 4;
    }
  }

  // Global translation between the previous and current frame: coarse search on a 1/4-size
  // image, then refined at full processing resolution. Only accepted if it clearly fits better.
  estimateShift() {
    const sad = (cur, prev, w, h, dx, dy, m, step) => {
      let s = 0, n = 0;
      for (let y = m; y < h - m; y += step) {
        const o = y * w, po = (y - dy) * w - dx;
        for (let x = m; x < w - m; x += step) { s += Math.abs(cur[o + x] - prev[po + x]); n++; }
      }
      return s / n;
    };
    const R = 6, { sw, sh } = this;
    if (sw < 4 * R || sh < 4 * R) return { x: 0, y: 0 };
    const zero = sad(this.small, this.prevSmall, sw, sh, 0, 0, R, 1);
    let best = zero, bx = 0, by = 0;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      if (!dx && !dy) continue;
      const s = sad(this.small, this.prevSmall, sw, sh, dx, dy, R, 1);
      if (s < best) { best = s; bx = dx; by = dy; }
    }
    if (best > zero * 0.85 || zero < 1) {
      // Maybe a sub-4px shake: check small shifts at full resolution.
      bx = by = 0;
    }
    const { w, h } = this, m = 4 * R + 4;
    const zf = sad(this.gray, this.prevGray, w, h, 0, 0, m, 2);
    let bf = zf, fx = bx * 4, fy = by * 4;
    const cx = fx, cy = fy;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const s = sad(this.gray, this.prevGray, w, h, cx + dx, cy + dy, m, 2);
      if (s < bf) { bf = s; fx = cx + dx; fy = cy + dy; }
    }
    if (!(bf < zf * 0.95 && zf > 0.5)) return { x: 0, y: 0 };
    // Sub-pixel: fit a parabola through the SAD around the best whole-pixel shift.
    const sub = (a, b0, c) => { const d = a - 2 * b0 + c; return d > 1e-9 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * d))) : 0; };
    const sxm = sad(this.gray, this.prevGray, w, h, fx - 1, fy, m, 2), sxp = sad(this.gray, this.prevGray, w, h, fx + 1, fy, m, 2);
    const sym = sad(this.gray, this.prevGray, w, h, fx, fy - 1, m, 2), syp = sad(this.gray, this.prevGray, w, h, fx, fy + 1, m, 2);
    return { x: fx + sub(sxm, bf, sxp), y: fy + sub(sym, bf, syp) };
  }

  // Has the picture cut to a different shot? Most of it changes at once, even after allowing for a pan.
  isCut() {
    const { sw, sh, small, prevSmall } = this, R = 6;
    if (sw < 4 * R || sh < 4 * R) return false;
    const changed = (dx, dy) => {
      let n = 0, c = 0;
      for (let y = R; y < sh - R; y++) for (let x = R; x < sw - R; x++) { n++; if (Math.abs(small[y * sw + x] - prevSmall[(y - dy) * sw + x - dx]) > 16) c++; }
      return c / n;
    };
    if (changed(0, 0) < 0.4) return false;
    const s = this.estimateShift();
    return changed(Math.round(s.x / 4), Math.round(s.y / 4)) > 0.45;
  }

  // Follow the camera by comparing each frame with a reference frame a little earlier, which shows up
  // slow zooms and pans that are too small to see from one frame to the next.
  trackCamera() {
    const { w, h } = this, fresh = m => ({ gray: this.gray.slice(), cam: this.cam, m, age: 0 });
    if (!this.key) { this.key = { ...fresh({ x: 0, y: 0, a: 0 }), gray: this.prevGray.slice() }; }
    const K = this.key, g = this.estimateShift(), guess = { a: K.m.a, x: K.m.x + g.x, y: K.m.y + g.y };
    let m = this.matchCamera(K.gray, guess);
    if (!m) {
      // Lost it. Start again from the frame before, looking further afield in case of a sudden zoom.
      if (K.age > 0) Object.assign(K, { gray: this.prevGray.slice(), cam: this.cam, age: 0 });
      m = this.matchCamera(K.gray, this.coarseZoom(g)) || this.matchWhole(K.gray, { ...g, a: 0 });
    }
    K.m = m;
    // m says how far content has moved since the reference frame; follow it back into the scene.
    const cam = { s: K.cam.s * (1 - m.a), x: K.cam.x + K.cam.s * (m.a * w / 2 - m.x), y: K.cam.y + K.cam.s * (m.a * h / 2 - m.y) };
    if (++K.age >= 30 || Math.hypot(m.x, m.y) + Math.abs(m.a) * w / 2 > 14) { this.cam = cam; this.key = fresh({ x: 0, y: 0, a: 0 }); }
    return cam;
  }

  // Rough zoom and shift since the last frame, from the quarter-size pictures.
  coarseZoom(g) {
    const { sw, sh, small, prevSmall } = this, cx = sw / 2, cy = sh / 2;
    let best = Infinity, out = { ...g, a: 0 };
    for (let k = -10; k <= 10; k++) {
      const a = k * 0.01;
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        let s = 0, n = 0;
        for (let y = 3; y < sh - 3; y += 4) for (let x = 3; x < sw - 3; x += 4) {
          const px = Math.round(x - dx - a * (x - cx)), py = Math.round(y - dy - a * (y - cy));
          if (px < 0 || py < 0 || px >= sw || py >= sh) continue;
          s += Math.abs(small[y * sw + x] - prevSmall[py * sw + px]); n++;
        }
        s /= n || 1;
        if (n > 100 && s < best) { best = s; out = { a, x: dx * 4, y: dy * 4 }; }
      }
    }
    return out;
  }

  // For a scene too plain to match in blocks: slide the whole picture around the guess.
  matchWhole(ref, guess) {
    if (guess.a) return guess;
    const { w, h, gray } = this, m = 28, gx = Math.round(guess.x), gy = Math.round(guess.y);
    if (Math.abs(gx) > m - 4 || Math.abs(gy) > m - 4) return guess;
    const sad = (dx, dy) => {
      let s = 0;
      for (let y = m; y < h - m; y += 2) { const o = y * w, p = (y - dy) * w - dx; for (let x = m; x < w - m; x += 2) s += Math.abs(gray[o + x] - ref[p + x]); }
      return s;
    };
    let best = Infinity, bx = gx, by = gy;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const s = sad(gx + dx, gy + dy); if (s < best) { best = s; bx = gx + dx; by = gy + dy; } }
    if (best > 0.95 * sad(0, 0)) return { x: 0, y: 0, a: 0 };
    const sub = (a, c) => { const d = a - 2 * best + c; return d > 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * d))) : 0; };
    return { a: 0, x: bx + sub(sad(bx - 1, by), sad(bx + 1, by)), y: by + sub(sad(bx, by - 1), sad(bx, by + 1)) };
  }

  // Content has moved by (x, y) at the centre of the picture since the reference frame, and spread
  // outwards by a (0.01 = 1% closer). Small blocks are matched between the two and the motion most of
  // them agree on wins, so players, the ball and on-screen graphics don't count. Null if it can't tell.
  matchCamera(ref, guess) {
    const { w, h, gray } = this, B = 8, R = 4, cx = w / 2, cy = h / 2, pad = B + R + 2;
    const blocks = [], nx = 20, ny = 12;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = Math.round(pad + (w - 2 * pad) * i / (nx - 1)), y = Math.round(pad + (h - 2 * pad) * j / (ny - 1));
      const gx = Math.round(guess.x + guess.a * (x - cx)), gy = Math.round(guess.y + guess.a * (y - cy));
      if (x - gx < pad || x - gx >= w - pad || y - gy < pad || y - gy >= h - pad) continue;
      let ex = 0, ey = 0;
      for (let v = -B; v < B; v += 2) for (let u = -B; u < B; u += 2) {
        const k = (y + v) * w + x + u;
        ex += Math.abs(gray[k + 1] - gray[k - 1]); ey += Math.abs(gray[k + w] - gray[k - w]);
      }
      if (Math.min(ex, ey) < 64 * 1.2) continue; // nothing to hold on to: sky, or an edge in one direction only
      const sad = (dx, dy) => {
        let s = 0;
        for (let v = -B; v < B; v += 2) { const o = (y + v) * w + x, p = (y + v - dy) * w + x - dx; for (let u = -B; u < B; u += 2) s += Math.abs(gray[o + u] - ref[p + u]); }
        return s;
      };
      let best = Infinity, bx = 0, by = 0, sum = 0;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const s = sad(gx + dx, gy + dy);
        sum += s;
        if (s < best) { best = s; bx = gx + dx; by = gy + dy; }
      }
      if (best > 0.7 * sum / (2 * R + 1) ** 2 || Math.abs(bx - gx) === R || Math.abs(by - gy) === R) continue; // no clear match
      // Between whole pixels, the match error falls off in a V shape.
      const sub = (a, c) => { const d = Math.max(a, c) - best; return d > 0 ? (a - c) / (2 * d) : 0; };
      blocks.push({ x: x - cx, y: y - cy, u: bx + sub(sad(bx - 1, by), sad(bx + 1, by)), v: by + sub(sad(bx, by - 1), sad(bx, by + 1)) });
    }
    if (blocks.length < 8) return null;
    const agree = (m, tol) => blocks.filter(b => Math.abs(m.x + m.a * b.x - b.u) < tol && Math.abs(m.y + m.a * b.y - b.v) < tol);
    const still = agree({ x: 0, y: 0, a: 0 }, 0.25).length;
    let win = [];
    for (let k = 0; k < 90; k++) {
      const p = blocks[(k * 7919) % blocks.length], q = blocks[(k * 104729 + 13 + (k >> 3)) % blocks.length];
      const dx = q.x - p.x, dy = q.y - p.y, d2 = dx * dx + dy * dy;
      if (d2 < (w / 5) ** 2) continue;
      const a = ((q.u - p.u) * dx + (q.v - p.v) * dy) / d2;
      if (Math.abs(a) > 0.15) continue;
      const got = agree({ a, x: p.u - a * p.x, y: p.v - a * p.y }, 0.4);
      if (got.length > win.length) win = got;
    }
    if (still >= 0.8 * win.length) return { x: 0, y: 0, a: 0 };
    if (win.length < 0.35 * blocks.length || win.length < 10) return null;
    // Least squares over the blocks that agree.
    const n = win.length, avg = f => win.reduce((s, b) => s + f(b), 0) / n;
    const mx = avg(b => b.x), my = avg(b => b.y), mu = avg(b => b.u), mv = avg(b => b.v);
    let num = 0, den = 0;
    for (const b of win) { num += (b.x - mx) * (b.u - mu) + (b.y - my) * (b.v - mv); den += (b.x - mx) ** 2 + (b.y - my) ** 2; }
    let a = den > 0 ? num / den : 0;
    if (Math.abs(a) * cx < 0.15) a = 0;
    return { a, x: mu - a * mx, y: mv - a * my };
  }

  // Line the background model and the previous frame up with the current one. A plain shift moves them by
  // whole pixels, which keeps them sharp; a zoom has to be resampled.
  realign(data) {
    const { w, h, cam: C, bgCam: P } = this, L = { s: C.s / P.s, x: (C.x - P.x) / P.s, y: (C.y - P.y) / P.s };
    if (Math.abs(L.s - 1) * w / 2 < 0.35) {
      const dx = Math.round(-(L.x + (L.s - 1) * w / 2)), dy = Math.round(-(L.y + (L.s - 1) * h / 2));
      if (dx || dy) { this.applyShift(dx, dy, data); P.x -= dx * P.s; P.y -= dy * P.s; }
      return;
    }
    const { bg, bgTmp, prev, prevTmp } = this;
    for (let y = 0, i = 0; y < h; y++) {
      const py = L.s * y + L.y, y0 = Math.floor(py), fy = py - y0;
      for (let x = 0; x < w; x++, i++) {
        const px = L.s * x + L.x, x0 = Math.floor(px), fx = px - x0, k = i * 3, j = i * 4;
        if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) {
          for (let c = 0; c < 3; c++) { bgTmp[k + c] = data[j + c]; prevTmp[j + c] = data[j + c]; }
          continue;
        }
        const s = y0 * w + x0, a = (1 - fx) * (1 - fy), b = fx * (1 - fy), d = (1 - fx) * fy, e = fx * fy, sk = s * 3, sj = s * 4, wk = w * 3, wj = w * 4;
        for (let c = 0; c < 3; c++) {
          bgTmp[k + c] = a * bg[sk + c] + b * bg[sk + 3 + c] + d * bg[sk + wk + c] + e * bg[sk + wk + 3 + c];
          prevTmp[j + c] = a * prev[sj + c] + b * prev[sj + 4 + c] + d * prev[sj + wj + c] + e * prev[sj + wj + 4 + c];
        }
      }
    }
    [this.bg, this.bgTmp] = [bgTmp, bg];
    [this.prev, this.prevTmp] = [prevTmp, prev];
    this.bgCam = { ...C };
  }

  // Content moved by (dx, dy): move the background model and previous frame with it.
  applyShift(dx, dy, data) {
    const { w, h, bg, bgTmp, prev, prevTmp } = this;
    for (let y = 0; y < h; y++) {
      const sy = y - dy;
      for (let x = 0; x < w; x++) {
        const sx = x - dx, i = y * w + x, k = i * 3, j = i * 4;
        if (sx >= 0 && sx < w && sy >= 0 && sy < h) {
          const si = sy * w + sx, sk = si * 3, sj = si * 4;
          bgTmp[k] = bg[sk]; bgTmp[k + 1] = bg[sk + 1]; bgTmp[k + 2] = bg[sk + 2];
          prevTmp[j] = prev[sj]; prevTmp[j + 1] = prev[sj + 1]; prevTmp[j + 2] = prev[sj + 2];
        } else {
          bgTmp[k] = data[j]; bgTmp[k + 1] = data[j + 1]; bgTmp[k + 2] = data[j + 2];
          prevTmp[j] = data[j]; prevTmp[j + 1] = data[j + 1]; prevTmp[j + 2] = data[j + 2];
        }
      }
    }
    [this.bg, this.bgTmp] = [bgTmp, bg];
    [this.prev, this.prevTmp] = [prevTmp, prev];
  }

  // Screen spots that keep moving (a large share of frames, or again and again over time)
  // can't be a thrown ball, which passes any spot only briefly.
  buildOverlay() {
    const { N, w, h } = this, frames = Math.max(1, this.frames - 1);
    const dur = Math.max(0.01, this.tLast - this.t0);
    const epMin = Math.max(4, Math.ceil(dur / 2));
    const o = new Uint8Array(N);
    let count = 0;
    for (let i = 0; i < N; i++) {
      if ((frames >= 20 && this.act[i] / frames >= 0.35) || this.episodes[i] >= epMin) { o[i] = 1; count++; }
    }
    const p = this.opts.protect;
    if (p) for (let y = Math.max(0, p.y - p.r | 0); y < Math.min(h, p.y + p.r); y++) for (let x = Math.max(0, p.x - p.r | 0); x < Math.min(w, p.x + p.r); x++) o[y * w + x] = 0;
    // grow by 2 px so blob edges inside the region are caught too
    for (let pass = 0; pass < 2; pass++) {
      const c = o.slice();
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!c[i] && (c[i - 1] || c[i + 1] || c[i - w] || c[i + w])) o[i] = 1;
      }
    }
    this.overlay = count ? o : null;
    this.overlayFrac = count / N;
    return this.overlay;
  }

  filterBlobs(blobs) {
    const o = this.overlay;
    if (!o) return blobs;
    return blobs.filter(b => !o[Math.round(b.sy) * this.w + Math.round(b.sx)]);
  }

  dilate() {
    const { w, h, mask, tmp } = this;
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        const i = o + x;
        tmp[i] = mask[i] | (x > 0 ? mask[i - 1] : 0) | (x < w - 1 ? mask[i + 1] : 0);
      }
    }
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        const i = o + x;
        mask[i] = tmp[i] | (y > 0 ? tmp[i - w] : 0) | (y < h - 1 ? tmp[i + w] : 0);
      }
    }
  }

  label(data) {
    const { w, h, N, mask, labels, stack } = this;
    const maxArea = this.opts.maxAreaFrac * N, { gray, wasGray, shift } = this;
    // While the camera moves, anything that hasn't changed on screen is a graphic laid over the picture.
    const panning = Math.hypot(shift.x, shift.y) > 1 || this.zooming;
    labels.fill(0);
    const blobs = [];
    let nb = 0;
    for (let i = 0; i < N && blobs.length < 600; i++) {
      if (!mask[i] || labels[i]) continue;
      nb++;
      let sp = 0;
      stack[sp++] = i;
      labels[i] = nb;
      let area = 0, change = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sr = 0, sg = 0, sb = 0;
      while (sp) {
        const p = stack[--sp];
        const x = p % w, y = (p / w) | 0;
        area++; change += Math.abs(gray[p] - wasGray[p]); sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
        const j = p * 4;
        sr += data[j]; sg += data[j + 1]; sb += data[j + 2];
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const q = yy * w + xx;
            if (mask[q] && !labels[q]) { labels[q] = nb; stack[sp++] = q; }
          }
        }
      }
      if (area < this.opts.minArea || area > maxArea || (panning && change < 5 * area)) continue;
      const mx = sx / area, my = sy / area;
      const cxx = sxx / area - mx * mx, cyy = syy / area - my * my, cxy = sxy / area - mx * my;
      const tr = (cxx + cyy) / 2, det = Math.sqrt(Math.max(0, ((cxx - cyy) / 2) ** 2 + cxy * cxy));
      // Ellipse axis length = 4*sqrt(eigenvalue); dilation added ~2px.
      const major = Math.max(1, 4 * Math.sqrt(Math.max(0, tr + det)) - 2);
      const minor = Math.max(1, 4 * Math.sqrt(Math.max(0, tr - det)) - 2);
      if (major / minor > this.opts.maxAspect) continue;
      const k = (Math.round(my) * w + Math.round(mx)) * 3, bg = this.bg, r = sr / area, g = sg / area, b = sb / area;
      blobs.push({ x: mx, y: my, area, major, minor, r, g, b, stand: Math.max(Math.abs(r - bg[k]), Math.abs(g - bg[k + 1]), Math.abs(b - bg[k + 2])) });
    }
    // Too many to follow: keep the ones that stand out most.
    return blobs.length > 150 ? blobs.sort((a, b) => b.stand - a.stand).slice(0, 150) : blobs;

  }

  // Least-squares fit over the last few points: tolerant of jittery detections and frame timing.
  predict(tr, t) {
    const p = tr.pts, n = p.length;
    if (n === 1) return p[0];
    const w = p.slice(-6), ts = w.map(q => q.t), deg = w.length >= 5 ? 2 : 1;
    return { x: polyfit(ts, w.map(q => q.x), deg).at(t), y: polyfit(ts, w.map(q => q.y), deg).at(t) };
  }

  gate(tr, t) {
    const p = tr.pts, n = p.length, big = Math.max(this.w, this.h);
    if (n === 1) return 0.15 * big;
    const w = p.slice(-5), a = w[w.length - 1], b = w[0];
    const step = Math.hypot(a.x - b.x, a.y - b.y) / (a.t - b.t || 1e-6) * (t - a.t);
    return 8 + (n === 2 ? 0.7 : 0.5) * step + 0.03 * big * tr.misses;
  }

  associate(blobs, t) {
    const tracks = this.active;
    const pairs = [];
    for (let ti = 0; ti < tracks.length; ti++) {
      const tr = tracks[ti];
      const pr = this.predict(tr, t);
      const gate = this.gate(tr, t);
      const last = tr.pts[tr.pts.length - 1];
      for (let bi = 0; bi < blobs.length; bi++) {
        const b = blobs[bi];
        const d = Math.hypot(b.x - pr.x, b.y - pr.y);
        if (d > gate) continue;
        const ar = Math.abs(Math.log(b.area / last.area));
        const cd = (Math.abs(b.r - last.r) + Math.abs(b.g - last.g) + Math.abs(b.b - last.b)) / 765;
        // Prefer longer tracks so a real ball isn't stolen by a fresh one-point track.
        pairs.push([d / gate + 0.25 * ar + 0.8 * cd - Math.min(0.3, tr.pts.length * 0.03), ti, bi]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const usedT = new Uint8Array(tracks.length), usedB = new Uint8Array(blobs.length);
    for (const [, ti, bi] of pairs) {
      if (usedT[ti] || usedB[bi]) continue;
      usedT[ti] = usedB[bi] = 1;
      tracks[ti].pts.push(blobs[bi]);
      tracks[ti].misses = 0;
    }
    let still = [];
    for (let ti = 0; ti < tracks.length; ti++) {
      const tr = tracks[ti];
      if (!usedT[ti] && ++tr.misses > this.opts.maxMiss) { this.close(tr); continue; }
      still.push(tr);
    }
    for (let bi = 0; bi < blobs.length; bi++) {
      if (!usedB[bi]) still.push({ id: this.nextId++, pts: [blobs[bi]], misses: 0 });
    }
    if (still.length > 80) {
      still.sort((a, b) => b.pts.length - a.pts.length);
      still.slice(80).forEach(tr => this.close(tr));
      still = still.slice(0, 80);
    }
    this.active = still;
  }

  close(tr) {
    if (tr.pts.length >= this.opts.minPts) {
      this.done.push(tr);
      if (this.onClose) this.onClose(tr);
    }
  }

  // The picture cut to another shot, so nothing carries on.
  endScene() {
    this.active.forEach(tr => this.close(tr));
    this.active = [];
  }

  finish() {
    this.endScene();
    const big = Math.max(this.w, this.h);
    const pieces = this.done.flatMap(tr => splitAtJumps(tr.pts, big).map(pts => ({ id: tr.id, pts })));
    return stitch(pieces, big, this.cuts).filter(tr => tr.pts.length >= this.opts.minPts);
  }
}

// A track that wandered with something slow (the thrower) can grab the ball as it leaves the hand.
// Cut wherever the motion suddenly changes speed or direction; stitch() re-joins genuine pieces.
export function splitAtJumps(pts, big) {
  const out = [];
  let cur = [pts[0]];
  const noise = 0.01 * big;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i], a = cur[cur.length - 1];
    if (cur.length >= 2) {
      const b = cur[Math.max(0, cur.length - 4)];
      const dtPrev = a.t - b.t || 1e-6, dtCur = p.t - a.t || 1e-6;
      const vp = { x: (a.x - b.x) / dtPrev, y: (a.y - b.y) / dtPrev }, vc = { x: (p.x - a.x) / dtCur, y: (p.y - a.y) / dtCur };
      const sp = Math.hypot(vp.x, vp.y), sc = Math.hypot(vc.x, vc.y);
      const moved = Math.hypot(p.x - a.x, p.y - a.y) > noise;
      const ratio = Math.max(sp, sc) / Math.max(1e-6, Math.min(sp, sc));
      const cos = (vp.x * vc.x + vp.y * vc.y) / (sp * sc || 1);
      if (moved && (ratio > 4 || (cos < 0.3 && Math.min(sp, sc) * dtCur > noise))) { out.push(cur); cur = []; }
    }
    cur.push(p);
  }
  out.push(cur);
  return out.filter(c => c.length >= 3);
}

// How steady a track's size and colour are, 0 to 1. A ball looks much the same from one frame to the
// next; unrelated specks don't, and single noisy pixels (9 once grown) are poor evidence of anything.
export function steadiness(pts) {
  const mid = a => a.sort((x, y) => x - y)[a.length >> 1];
  const size = [], tint = [];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i], q = pts[i - 1];
    size.push(Math.abs(Math.log(p.area / q.area)));
    tint.push((Math.abs(p.r - q.r) + Math.abs(p.g - q.g) + Math.abs(p.b - q.b)) / 765);
  }
  const speck = mid(pts.map(p => p.area)) <= 12 ? 0.4 : 1;
  return speck / (1 + (mid(size) / 0.5) ** 2 + (mid(tint) / 0.08) ** 2);
}

const alike = (a, b) => Math.abs(Math.log(a.area / b.area)) < 0.8 && Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 130;

// 0 to 1: how sure can we be that these points are one object, and not specks that happened to line up?
// Each point is compared with where the ones before it were heading. Landing close to that is telling
// where little else moves, and means nothing in front of a crowd full of similar specks.
export function certainty(pts, blobsAt, big) {
  const n = pts.length, R = 0.07 * big;
  if (n < 5) return 0;
  let sum = 0;
  for (let i = 3; i < n; i++) {
    const w = pts.slice(Math.max(0, i - 6), i), ts = w.map(p => p.t), deg = w.length >= 5 ? 2 : 1, p = pts[i];
    const dx = p.x - polyfit(ts, w.map(q => q.x), deg).at(p.t), dy = p.y - polyfit(ts, w.map(q => q.y), deg).at(p.t);
    let like = 1;
    for (const q of blobsAt(p.t)) if (q !== p && Math.abs(q.x - p.x) < R && Math.abs(q.y - p.y) < R && alike(q, p)) like++;
    const expect = like / (4 * R * R) * Math.PI * (dx * dx + dy * dy + 1); // how many would land this close by luck
    sum += Math.min(8, -Math.log(1 - Math.exp(-expect)));
  }
  return Math.max(0.02, Math.min(1, (sum / (n - 3) - 2.5) / 3));
}

// Look directly for things in flight: runs of similar-looking blobs along one smooth curve. In a busy
// picture the frame-by-frame tracker can lose a ball to an arm or the crowd next to it; this can't.
// frames: [{t, blobs, cut}]. Returns tracks {pts}, longest first, that don't share blobs.
export function findFlights(frames, big, blobsAt, minPts = 6) {
  // With very many things moving, look at the ones that stand out.
  frames = frames.map(f => (f.blobs.length > 80 ? { ...f, blobs: [...f.blobs].sort((a, b) => b.stand - a.stand).slice(0, 80) } : f));
  const taken = new Set(), found = [];
  const cutAt = i => frames[i] && frames[i].cut;
  // Carry a run on, one frame at a time, in either direction.
  const grow = (run, i, dir) => {
    for (let missed = 0; missed < 3;) {
      if (dir > 0 ? cutAt(i + 1) : cutAt(i)) break;
      i += dir;
      const f = frames[i];
      if (!f) break;
      const w = dir > 0 ? run.slice(-6) : run.slice(0, 6), ts = w.map(p => p.t), deg = w.length >= 5 ? 2 : 1;
      const x = polyfit(ts, w.map(p => p.x), deg).at(f.t), y = polyfit(ts, w.map(p => p.y), deg).at(f.t);
      const a = w[0], b = w[w.length - 1], step = Math.hypot(b.x - a.x, b.y - a.y) / (w.length - 1), end = dir > 0 ? b : a;
      const reach = (0.004 * big + 0.08 * step) * (1 + 0.5 * missed);
      let best = null, bd = reach;
      for (const q of f.blobs) {
        const d = Math.hypot(q.x - x, q.y - y);
        if (d < bd && alike(q, end)) { bd = d; best = q; }
      }
      if (best) { dir > 0 ? run.push(best) : run.unshift(best); missed = 0; } else missed++;
    }
    return run;
  };
  for (let i = 0; i + 2 < frames.length; i++) {
    if (cutAt(i + 1) || cutAt(i + 2)) continue;
    const [A, B, C] = [frames[i], frames[i + 1], frames[i + 2]], k = (C.t - B.t) / (B.t - A.t || 1);
    for (const a of A.blobs) {
      if (taken.has(a)) continue;
      for (const b of B.blobs) {
        const dx = b.x - a.x, dy = b.y - a.y, step = Math.hypot(dx, dy);
        if (step < Math.max(2.5, 0.35 * a.minor) || step > 0.08 * big || taken.has(b) || !alike(a, b)) continue;
        for (const c of C.blobs) {
          if (Math.hypot(b.x + dx * k - c.x, b.y + dy * k - c.y) > 0.003 * big + 0.06 * step || taken.has(c) || !alike(b, c)) continue;
          const run = grow(grow([a, b, c], i + 2, 1), i, -1);
          if (run.length < minPts || flightLike(run) < 0.6 || steadiness(run) < 0.3 || certainty(run, blobsAt, big) < 0.3) continue;
          run.forEach(p => taken.add(p));
          found.push({ pts: run });
          break;
        }
        if (taken.has(a)) break;
      }
    }
  }
  return found.sort((a, b) => b.pts.length - a.pts.length);
}

// The tracker's tracks plus any flights it missed or got muddled. Each point is marked with how sure
// we are of its track (sure) and how much that and its looks should count when ranking (steady).
export function addFlights(tracks, frames, big) {
  const at = new Map(frames.map(f => [f.t, f.blobs])), blobsAt = t => at.get(t) || [];
  // How many things of about this size or bigger are moving, in a typical frame of the track. More than a
  // few dozen means the whole picture is moving in a way the camera tracking couldn't take out.
  const calm = pts => {
    const area = pts.map(p => p.area).sort((a, b) => a - b)[pts.length >> 1];
    const n = pts.map(p => blobsAt(p.t).filter(b => b.area > area / 3).length).sort((a, b) => a - b)[pts.length >> 1];
    return 1 / (1 + (n / 45) ** 3);
  };
  const rate = pts => {
    const sure = certainty(pts, blobsAt, big) * calm(pts), size = pts.map(p => p.minor).sort((a, b) => a - b)[pts.length >> 1];
    return { sure, steady: sure * steadiness(pts) / (1 + (size / (0.04 * big)) ** 4) }; // very big things are people
  };
  const mark = tr => { const m = rate(tr.pts); return { ...tr, pts: tr.pts.map(p => ({ ...p, ...m })) }; };
  const own = tracks.map(tr => ({ ...mark(tr), on: new Set(tr.pts), like: flightLike(tr.pts) }));
  const extra = findFlights(frames, big, blobsAt).filter(f => {
    const like = flightLike(f.pts) * rate(f.pts).steady;
    return !own.some(g => f.pts.filter(p => g.on.has(p)).length > 0.7 * f.pts.length && g.like * g.pts[0].steady > 0.8 * like);
  });
  return doubtCrowds(own.concat(extra.map((f, i) => mark({ id: -1 - i, pts: f.pts }))), big);
}

// One ball flies at a time. If several things seem to be in flight together, they are the ground and the
// crowd sliding by because the camera couldn't be followed.
function doubtCrowds(tracks, big) {
  const info = tracks.map(tr => {
    const p = tr.pts, a = p[0], b = p[p.length - 1];
    return {
      has: new Set(p.map(q => q.t + ',' + q.x)), from: a.t, to: b.t, far: Math.hypot(b.x - a.x, b.y - a.y) > 0.06 * big && flightLike(p) * a.sure > 0.35,
      panned: Math.hypot(b.sx - a.sx - (b.x - a.x), b.sy - a.sy - (b.y - a.y)) > 0.02 * big || Math.abs(b.cs / a.cs - 1) > 0.02,
    };
  });
  tracks.forEach((tr, i) => {
    const A = info[i];
    if (!A.far) return;
    const others = info.filter((B, j) => j !== i && B.far && !tracks[j].pts.some(p => A.has.has(p.t + ',' + p.x)) && Math.min(A.to, B.to) - Math.max(A.from, B.from) > 0.5 * Math.min(A.to - A.from, B.to - B.from)).length;
    if (others > (A.panned ? 1 : 2)) for (const p of tr.pts) { p.sure /= others; p.steady /= others; }
  });
  return tracks;
}

// Join track pieces that were split by a missed detection or a mis-association:
// B continues A if it starts shortly after A ends, where A was heading, at a similar speed.
export function stitch(tracks, big, cuts = []) {
  const vel = (pts, tail) => {
    const w = tail ? pts.slice(-5) : pts.slice(0, 5), a = w[0], b = w[w.length - 1], dt = b.t - a.t || 1e-6;
    return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt };
  };
  let list = tracks.map(tr => ({ ...tr, pts: [...tr.pts] }));
  let merged = true;
  while (merged) {
    merged = false;
    list.sort((a, b) => a.pts[0].t - b.pts[0].t);
    outer:
    for (const A of list) {
      const end = A.pts[A.pts.length - 1], vA = vel(A.pts, true), sA = Math.hypot(vA.x, vA.y);
      if (sA < 1e-3) continue;
      for (const B of list) {
        if (B === A) continue;
        const start = B.pts[0], gap = start.t - end.t;
        if (gap <= 0 || gap > 0.3 || cuts.some(c => c > end.t && c <= start.t)) continue;
        const vB = vel(B.pts, false), sB = Math.hypot(vB.x, vB.y);
        if (sB < 0.4 * sA || sB > 2.5 * sA || (vA.x * vB.x + vA.y * vB.y) / (sA * sB) < 0.5) continue;
        const px = end.x + vA.x * gap, py = end.y + vA.y * gap;
        if (Math.hypot(start.x - px, start.y - py) > 10 + 0.5 * sA * gap + 0.02 * big) continue;
        A.pts.push(...B.pts);
        list = list.filter(t => t !== B);
        merged = true;
        break outer;
      }
    }
  }
  return list;
}
