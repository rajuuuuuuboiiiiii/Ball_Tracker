// Moving-object detector + multi-target tracker.
// Works on downscaled RGBA frames:
//   1. camera shake / panning is measured and cancelled (global translation)
//   2. pixels that differ from both a running background model and the previous frame are "moving"
//   3. user ignore-zones and auto-detected overlays (watermarks, tickers, clocks, flags, crowds —
//      anything that keeps moving in the same screen spot) are masked out
//   4. moving pixels are grouped into blobs; blobs are linked frame-to-frame into tracks
// The caller picks the best finished track (see analysis.js scoreTrack).
import { polyfit } from './analysis.js';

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
    this.cam = { x: 0, y: 0 };
    this.applied = { x: 0, y: 0 };
    this.lastShake = -1e9;
    this.bgGray = new Float32Array(N);
    this.frames = 0;
    this.active = [];
    this.done = [];
    this.nextId = 1;
    this.onClose = null;
  }

  // Live use: detect, refresh the overlay map now and then, track.
  process(data, t) {
    const blobs = this.detect(data, t);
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
    if (this.opts.stabilize) {
      // Accumulate the (sub-pixel) camera motion; move the models by whole pixels so the
      // misalignment never exceeds half a pixel.
      const s = this.estimateShift();
      this.shift = s;
      this.cam.x += s.x; this.cam.y += s.y;
      const dx = Math.round(this.cam.x) - this.applied.x, dy = Math.round(this.cam.y) - this.applied.y;
      if (dx || dy) { this.applyShift(dx, dy, data); this.applied.x += dx; this.applied.y += dy; }
      if (Math.abs(s.x) > 0.2 || Math.abs(s.y) > 0.2) this.lastShake = this.frames;
    }
    this.prevGray.set(gray); this.prevSmall.set(this.small);
    const prev = this.prev, ign = this.opts.ignore, f = this.frames;
    // While the camera moves, leftover sub-pixel misalignment shows up on sharp background
    // edges; raise the threshold there (the sky or grass a ball crosses has no edges).
    const shaking = this.frames - this.lastShake < 15, bgG = this.bgGray, bw = this.w;
    if (shaking) for (let i = 0, k = 0; i < N; i++, k += 3) bgG[i] = (bg[k] + bg[k + 1] + bg[k + 2]) / 3;
    let moving = 0;
    for (let i = 0, j = 0, k = 0; i < N; i++, j += 4, k += 3) {
      const r = data[j], g = data[j + 1], b = data[j + 2];
      const db = Math.max(Math.abs(r - bg[k]), Math.abs(g - bg[k + 1]), Math.abs(b - bg[k + 2]));
      const dp = Math.max(Math.abs(r - prev[j]), Math.abs(g - prev[j + 1]), Math.abs(b - prev[j + 2]));
      let te = T, te2 = T2;
      if (shaking && i > bw && i < N - bw) {
        // The averaged background is blurrier than the frame, so use whichever edge is sharper.
        const grad = Math.max(
          Math.abs(bgG[i + 1] - bgG[i - 1]) + Math.abs(bgG[i + bw] - bgG[i - bw]),
          Math.abs(gray[i + 1] - gray[i - 1]) + Math.abs(gray[i + bw] - gray[i - bw]));
        te += 0.7 * grad; te2 += 0.7 * grad;
      }
      let m = db > te && dp > te2 ? 1 : 0;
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
    if (moving > N * 0.3) { this.resetBg(data); mask.fill(0); return []; }
    this.dilate();
    return this.label(data).map(b => ({ t, ...b }));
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
    return blobs.filter(b => !o[Math.round(b.y) * this.w + Math.round(b.x)]);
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
    const maxArea = this.opts.maxAreaFrac * N;
    labels.fill(0);
    const blobs = [];
    let nb = 0;
    for (let i = 0; i < N && blobs.length < 150; i++) {
      if (!mask[i] || labels[i]) continue;
      nb++;
      let sp = 0;
      stack[sp++] = i;
      labels[i] = nb;
      let area = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sr = 0, sg = 0, sb = 0;
      while (sp) {
        const p = stack[--sp];
        const x = p % w, y = (p / w) | 0;
        area++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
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
      if (area < this.opts.minArea || area > maxArea) continue;
      const mx = sx / area, my = sy / area;
      const cxx = sxx / area - mx * mx, cyy = syy / area - my * my, cxy = sxy / area - mx * my;
      const tr = (cxx + cyy) / 2, det = Math.sqrt(Math.max(0, ((cxx - cyy) / 2) ** 2 + cxy * cxy));
      // Ellipse axis length = 4*sqrt(eigenvalue); dilation added ~2px.
      const major = Math.max(1, 4 * Math.sqrt(Math.max(0, tr + det)) - 2);
      const minor = Math.max(1, 4 * Math.sqrt(Math.max(0, tr - det)) - 2);
      if (major / minor > this.opts.maxAspect) continue;
      blobs.push({ x: mx, y: my, area, major, minor, r: sr / area, g: sg / area, b: sb / area });
    }
    return blobs;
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
      tracks[ti].pts.push({ t, ...blobs[bi] });
      tracks[ti].misses = 0;
    }
    let still = [];
    for (let ti = 0; ti < tracks.length; ti++) {
      const tr = tracks[ti];
      if (!usedT[ti] && ++tr.misses > this.opts.maxMiss) { this.close(tr); continue; }
      still.push(tr);
    }
    for (let bi = 0; bi < blobs.length; bi++) {
      if (!usedB[bi]) still.push({ id: this.nextId++, pts: [{ t, ...blobs[bi] }], misses: 0 });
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

  finish() {
    this.active.forEach(tr => this.close(tr));
    this.active = [];
    const big = Math.max(this.w, this.h);
    const pieces = this.done.flatMap(tr => splitAtJumps(tr.pts, big).map(pts => ({ id: tr.id, pts })));
    return stitch(pieces, big).filter(tr => tr.pts.length >= this.opts.minPts);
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

// Join track pieces that were split by a missed detection or a mis-association:
// B continues A if it starts shortly after A ends, where A was heading, at a similar speed.
export function stitch(tracks, big) {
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
        if (gap <= 0 || gap > 0.3) continue;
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
