// Hand every frame of a clip to `use`, in order and exactly once.
// Playing the clip is the quick way to read it, but browsers drop frames whenever the page is busy. So this
// copies a few frames while playing, pauses to work on them, and fetches any that were still missed by seeking.

const EPS = 1e-4, SLOWEST = 0.0625, BATCH = 12;
const wait = ms => new Promise(r => setTimeout(r, ms));
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

// grab() copies the picture now showing, use(time, picture) works on it, stopped() says whether to give up.
export async function readFrames(video, { from, to, fps = 30, seekTo, stopped, grab, use }) {
  let last = -Infinity;
  let period = 0;                        // time between frames
  const dts = [];                        // times between frames known to be neighbours
  let blind = false;                     // the browser gives frame times while playing, but not after a seek
  const next = (mt, pic) => { if (isFinite(last)) dts.push(mt - last); last = mt; use(mt, pic); };

  async function byStep() {
    for (let t = Math.max(from, last + 1 / fps); t <= to && !stopped(); t += 1 / fps) { await seekTo(t); last = t; use(t, grab()); }
  }

  // Show the frame at time t and return its own timestamp, or null if the browser didn't say.
  function frameAt(t) {
    if (Math.abs(video.currentTime - t) < EPS) t += 2 * EPS;
    return new Promise(resolve => {
      let done = false;
      const finish = mt => { if (!done) { done = true; resolve(mt); } };
      // A frame from after t is left over from playing, so wait for the next one.
      const cb = (_, md) => { if (done) return; if (md.mediaTime > t + 1e-3) video.requestVideoFrameCallback(cb); else finish(md.mediaTime); };
      video.requestVideoFrameCallback(cb);
      seekTo(t).then(() => setTimeout(finish, 300, null));
    });
  }

  // Seek through the frames after the last one, up to the one at `until`. Returns how many there were.
  async function fill(until) {
    if (blind) return 0;
    let got = 0, t = last + 1.5 * period;
    while (!stopped() && last < until - EPS) {
      const final = t >= until, at = final ? until + 2 * EPS : t;
      const mt = (await frameAt(at)) ?? (await frameAt(at + 2 * EPS));   // now and then a seek gives no answer, so ask twice
      if (mt == null || mt <= last + EPS) { if (final) break; t += period; continue; }
      next(mt, grab()); got++;
      t = last + 1.5 * period;
    }
    return got;
  }

  // Play on and copy the next few frames.
  function play(rate) {
    return new Promise(resolve => {
      const got = [];
      let done = false, open = true, end = false;
      const finish = async () => {
        if (done) return;
        done = true;
        video.pause();
        clearInterval(timer);
        video.removeEventListener('ended', ended);
        document.removeEventListener('visibilitychange', back);
        await wait(80);                  // one more frame can still arrive after pausing
        open = false;
        resolve({ got, end });
      };
      const ended = () => { end = true; finish(); };
      // Phones pause the video when you switch apps. Carry on when you're back.
      const back = () => { if (!document.hidden && !done && video.paused) video.play().catch(ended); };
      document.addEventListener('visibilitychange', back);
      const timer = setInterval(() => { if (stopped()) finish(); }, 200);
      const cb = (_, md) => {
        if (!open) return;
        const mt = md.mediaTime;
        if (mt > to + EPS) { end = true; finish(); return; }
        if (mt > (got.length ? got[got.length - 1].mt : last) + EPS) got.push({ mt, pic: grab() });
        if (mt >= to - EPS) end = true;
        if (end || got.length >= BATCH) finish();
        video.requestVideoFrameCallback(cb);
      };
      video.requestVideoFrameCallback(cb);
      video.addEventListener('ended', ended);
      video.playbackRate = rate;
      video.play().catch(() => { if (!document.hidden) ended(); });
    });
  }

  video.pause();
  if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) return byStep();
  const first = (await frameAt(from)) ?? (await frameAt(from));
  if (first == null) blind = true;
  else next(first, grab());

  let rate = 0.25, tol = 1.6, clean = 0, stuck = 0;
  while (!stopped() && last < to - EPS) {
    const { got, end } = await play(rate);
    if (stopped()) return;
    if (blind && !got.length) return byStep();
    if (!period) {
      if (got.length < 2) { period = 1 / fps; await fill(to); return; }
      period = median(got.slice(1).map((f, i) => f.mt - got[i].mt));
      // Make sure there isn't a frame in between that playing always misses.
      const a = got[0].mt;
      for (let i = 0; i < 3 && !blind; i++) {
        const mt = await frameAt(a + 0.6 * period);
        if (!(mt > a + EPS && mt < a + 0.9 * period)) break;
        period = mt - a;
      }
    }
    const before = last;
    let missed = 0, redo = false;
    for (const f of got) {
      const dt = f.mt - last;
      if (dt <= EPS) continue;
      if (dt > tol * period && !blind) {
        // Fetch a few missing frames one at a time. For more, go back and play that part again, slower.
        if (dt > 4.5 * period && rate > SLOWEST && stuck < 2) { redo = true; break; }
        if (await fill(f.mt) > 1) missed++;
        else tol = Math.min(3, Math.max(tol, dt / period + 0.05));   // nothing was missing, the clip is just uneven
        if (last < f.mt - EPS) next(f.mt, f.pic);
      } else next(f.mt, f.pic);
      if (stopped()) return;
      await wait(0);
    }
    if (dts.length > 8) period = median(dts.slice(-61));
    stuck = last > before + EPS ? 0 : stuck + 1;
    if (end && !redo) { if (last + period <= to) await fill(to); return; }
    const top = Math.max(SLOWEST, Math.min(blind ? 0.25 : 0.5, 20 * period));
    clean = missed || redo ? 0 : clean + 1;
    if (redo || missed > 1) rate = Math.max(SLOWEST, Math.min(rate, top) / 2);
    else if (clean) rate = Math.min(top, rate * 2);
    if (stuck > 5) return;
    if (stuck > 2) await fill(Math.min(to, last + BATCH * period));
    if (!blind && Math.abs(video.currentTime - last) > 1.5 * period) await frameAt(last);
  }
}
