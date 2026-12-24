import { Tracker, splitAtJumps, addFlights } from './tracker.js';
import { readFrames } from './frames.js';
import { analyzeTrack, scoreTrack, flightLike, trimLeadIn, homography, applyH, localVelocities, polyfit } from './analysis.js';
import { splitAtBat, findPlays, offTheBat } from './batting.js';
import { demo } from './demo.js';
import { initSim, refreshSim, simFromVideo, carryFrom } from './simui.js';
import { buildRack, syncRack } from './balls.js';
import { niceStep } from './scene.js';
import { pal, font, onThemeChange } from './theme.js';

const $ = id => document.getElementById(id);
const video = $('video'), overlay = $('overlay'), stage = $('stage');
const octx = overlay.getContext('2d');
const APPLE = /^Apple/.test(navigator.vendor);   // every browser on an iPhone is Safari underneath
const proc = $('proc'), pctx = proc.getContext('2d', { willReadFrequently: true });

// [id, name, size in cm (0 = unknown), flies in a gravity arc]
const PRESETS = [
  ['cricket', 'Cricket ball', 7.2, true], ['baseball', 'Baseball', 7.4, true], ['softball', 'Softball', 9.7, true],
  ['tennis', 'Tennis ball', 6.7, true], ['soccer', 'Soccer ball / football', 22, true],
  ['amfootball', 'American football', 17, true], ['rugby', 'Rugby ball', 19, true], ['basketball', 'Basketball', 24, true],
  ['volleyball', 'Volleyball', 21, true], ['golf', 'Golf ball', 4.3, true], ['vortex', 'Vortex / howler', 0, true],
  ['frisbee', 'Frisbee / disc', 0, false], ['other', 'Other object', 0, true],
];
// Games where the ball gets hit with a bat, and the words each one uses. len: pitch length in metres.
const BAT_GAMES = {
  cricket: { threw: 'Bowled', part: 'Delivery', noun: 'delivery', by: 'bowler', bounced: 'Pitched', len: 20.12 },
  baseball: { threw: 'Pitched', part: 'Pitch', noun: 'pitch', by: 'pitcher', bounced: 'Bounced', len: 18.44 },
  softball: { threw: 'Pitched', part: 'Pitch', noun: 'pitch', by: 'pitcher', bounced: 'Bounced', len: 13.11 },
};
const LEN_CHIPS = [['Cricket pitch', 20.12], ['Baseball mound to plate', 18.44], ['Softball circle to plate', 13.11], ['Base path', 27.43], ['Penalty spot', 11], ['10 yards', 9.144], ['Hoop height', 3.05], ['Baseline to net', 11.89]];
const LEN_TO_M = { m: 1, ft: 0.3048, yd: 0.9144 };
const UNIT = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
const CORNER_NAMES = ['far-left', 'far-right', 'near-right', 'near-left'];

// Saved settings. Geometry is stored normalised (0..1) so it survives resolution changes.
const S = {
  preset: 'cricket', diam: 7.2, ballistic: true, slow: 1, fps: 30, thresh: 28, maxSize: 2, res: 480, units: 'kmh',
  scaleLen: 20.12, lenUnit: 'm', fieldW: '', fieldL: '', cols: 3, rows: 3, scale: null, field: null,
  autoTrack: true, stabilize: true, isoView: false, ignore: [], rate: 1, batting: true,
};
// Session state.
const R = {
  vw: 0, vh: 0, source: null, stream: null, facing: 'environment', mode: 'none', pending: [], drag: null,
  seed: null, trimA: null, trimB: null, manual: [], tracks: [], trackIdx: 0, result: null, fh: null,
  analyzing: false, cancel: false, live: false, liveActive: [], recorder: null, history: [], dirty: true, tab: 'setup',
  hudHold: 0, lastTab: 'setup',
  raw: null, hitMark: null, part: 'hit', play: null, recent: [], // hits off the bat: see batting.js
};

try { Object.assign(S, JSON.parse(localStorage.getItem('throwTracker') || '{}')); } catch { }
const save = () => { try { localStorage.setItem('throwTracker', JSON.stringify(S)); } catch { } };

// ---------- helpers ----------
const toPx = n => ({ x: n.x * R.vw, y: n.y * R.vh });
const toNorm = p => ({ x: p.x / R.vw, y: p.y / R.vh });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const lenMeters = () => (+S.scaleLen || 0) * LEN_TO_M[S.lenUnit];
const setDirty = () => { R.dirty = true; };
const game = () => BAT_GAMES[S.preset] || BAT_GAMES.cricket;
const batting = () => S.preset in BAT_GAMES && S.batting;

function fmtSpeed(mps, res) {
  if (!res || res.units !== 'm') return `${Math.round(mps)} px/s`;
  if (S.units === 'mph') return `${(mps * 2.23694).toFixed(1)} mph`;
  if (S.units === 'ms') return `${mps.toFixed(1)} m/s`;
  return `${(mps * 3.6).toFixed(1)} km/h`;
}
function fmtDist(m, res) {
  if (!res || res.units !== 'm') return `${Math.round(m)} px`;
  return S.units === 'mph' ? `${(m * 3.28084).toFixed(1)} ft` : `${m.toFixed(2)} m`;
}
function banner(text) { const b = $('banner'); b.hidden = !text; b.textContent = text || ''; }
let bannerTimer = 0;
function flash(text, ms = 4000) { banner(text); clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { if (R.mode === 'none') banner(''); }, ms); }

function seekTo(t) {
  return new Promise(resolve => {
    t = Math.max(0, Math.min(t, (video.duration || t) - 1e-3));
    if (Math.abs(video.currentTime - t) < 1e-4) return resolve();
    const done = () => { video.removeEventListener('seeked', done); clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, 3000);
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}

// ---------- zones & calibration ----------
function updateFieldCache() {
  R.fh = null;
  if (S.field && R.vw) {
    const pts = S.field.map(toPx);
    const H = homography(pts, UNIT), Hi = homography(UNIT, pts);
    if (H && Hi) R.fh = { H, Hi };
  }
  updateCalibLabels();
}

function zoneName(c, r, cols, rows, onField) {
  const code = String.fromCharCode(65 + c) + (r + 1);
  if (cols !== 3 || rows !== 3) return code;
  const rowN = onField ? ['far', 'mid', 'near'] : ['top', 'middle', 'bottom'];
  return `${code} ${rowN[r]} ${['left', 'centre', 'right'][c]}`;
}

function zoneOf(p) {
  const cols = Math.max(1, +S.cols || 3), rows = Math.max(1, +S.rows || 3);
  if (R.fh) {
    const uv = applyH(R.fh.H, p);
    const m = (+S.fieldW && +S.fieldL) ? { x: uv.x * S.fieldW, y: uv.y * S.fieldL } : null;
    if (uv.x < 0 || uv.x > 1 || uv.y < 0 || uv.y > 1) return { label: 'Outside field', uv, m, c: -1, r: -1 };
    const c = Math.min(cols - 1, Math.floor(uv.x * cols)), r = Math.min(rows - 1, Math.floor(uv.y * rows));
    return { label: zoneName(c, r, cols, rows, true), uv, m, c, r };
  }
  const c = Math.max(0, Math.min(cols - 1, Math.floor(p.x / R.vw * cols)));
  const r = Math.max(0, Math.min(rows - 1, Math.floor(p.y / R.vh * rows)));
  return { label: zoneName(c, r, cols, rows, false), c, r };
}

function getPPM(pts) {
  if (S.scale && lenMeters() > 0) {
    const [a, b] = S.scale.map(toPx);
    return { ppm: dist(a, b) / lenMeters(), source: 'your scale line' };
  }
  const sizes = pts.map(p => p.size || 0).filter(s => s > 0);
  if (+S.diam > 0 && sizes.length >= 3 && median(sizes) > 2) return { ppm: median(sizes) / (S.diam / 100), source: 'the ball’s size (rough; draw a scale line for accuracy)' };
  return { ppm: null, source: 'none' };
}

function updateCalibLabels() {
  $('scaleState').textContent = S.scale ? `set (${Math.round(dist(...S.scale.map(toPx)))} px = ${S.scaleLen} ${S.lenUnit})` : 'not set';
  $('fieldState').textContent = S.field ? (R.fh ? 'set' : 'corners don’t form a rectangle, try again') : 'not set';
}

// ---------- loading sources ----------
function onVideoReady() {
  R.vw = video.videoWidth; R.vh = video.videoHeight;
  $('empty').hidden = true;
  layoutStage();
  updateFieldCache();
  setDirty();
}

// MediaRecorder WebM files report an infinite duration until you seek to the end once.
let durationFix = null;
function ensureDuration() {
  if (isFinite(video.duration) || R.source !== 'file') return Promise.resolve();
  if (!durationFix) {
    durationFix = new Promise(resolve => {
      const done = () => {
        if (!isFinite(video.duration) && !timedOut) return;
        video.removeEventListener('durationchange', done);
        clearTimeout(timer);
        durationFix = null;
        video.currentTime = 0;
        resolve();
      };
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; done(); }, 4000);
      video.addEventListener('durationchange', done);
      video.currentTime = 1e101;
    });
  }
  return durationFix;
}

video.addEventListener('loadedmetadata', async () => {
  onVideoReady();
  clearTimeout(R.slowLoad);
  // iPhones only fetch the first picture once the video has been played.
  if (R.source === 'file' && video.readyState < 2) await video.play().then(() => video.pause(), () => { });
  video.playbackRate = S.rate;
  await ensureDuration();
  // Auto-track every newly loaded clip (upload, link, recording, demo).
  if (R.source === 'file' && R.pendingAuto) {
    R.pendingAuto = false;
    if (!S.autoTrack) return;
    if (video.duration > 90) { flash('Long video: trim it to the throw (Track tab), then press Track the ball.', 8000); return; }
    setTimeout(() => { if (!R.analyzing && R.source === 'file') analyze(); }, 400);
  }
});
video.addEventListener('resize', onVideoReady);
video.addEventListener('error', () => {
  if (R.source !== 'file') return;
  const src = video.getAttribute('src') || '';
  if (src.startsWith('/api/video')) loadWhole(src);
  else flash('This video can’t be played in this browser (unsupported format or the link stopped working).', 8000);
});

function resetAnalysis() {
  R.seed = null; R.trimA = null; R.trimB = null; R.manual = []; R.tracks = []; R.result = null; R.liveActive = [];
  R.raw = null; R.cam = null; R.cuts = 0; R.hitMark = null; R.play = null; R.recent = [];
  R.autoMask = null; R.isoImage = null;
  updateTrackLabels(); renderResult();
}

function loadSrc(src, crossOrigin) {
  stopCamera();
  resetAnalysis();
  clearTimeout(R.slowLoad);
  R.fetching = null;
  if (video.src.startsWith('blob:')) URL.revokeObjectURL(video.src);   // phones are short of memory
  R.source = 'file';
  keepAwake();
  video.srcObject = null;
  if (crossOrigin) video.crossOrigin = 'anonymous'; else video.removeAttribute('crossorigin');
  video.muted = true;
  video.src = src;
  R.pendingAuto = true;
  video.load();
  // iPhones can refuse to stream from a computer with a home-made certificate, sometimes without saying so.
  if (src.startsWith('/api/video')) R.slowLoad = setTimeout(() => { if (!video.readyState) loadWhole(src); }, 15000);
  $('transport').hidden = false;
  $('rateBar').hidden = false;
  $('liveBar').hidden = true;
  document.body.classList.remove('live');
  $('hud').hidden = true;
  $('fileTrack').hidden = false;
  $('liveTrack').hidden = true;
}

// Copy a linked video onto the phone and play it from there. The page itself is allowed to fetch it even
// when the phone's video player isn't.
async function loadWhole(src) {
  clearTimeout(R.slowLoad);
  const me = R.fetching = {}, MB = 1 << 20, parts = [];
  const mine = () => R.fetching === me;
  try {
    let got = 0, size = Infinity, type = 'video/mp4';
    while (got < size) {
      banner(`Copying the video to this phone${isFinite(size) ? `, ${Math.round(100 * got / size)}% of ${Math.round(size / MB)} MB` : ''}`);
      const r = await fetch(src, { headers: { Range: `bytes=${got}-${got + 8 * MB - 1}` } });
      if (!r.ok) throw new Error(r.status);
      const part = await r.blob();
      if (!mine()) return;
      if (!part.size) break;
      type = r.headers.get('Content-Type') || type;
      size = r.status === 206 ? +(r.headers.get('Content-Range') || '').split('/')[1] || got + part.size : part.size;
      if (size > 600 * MB) { banner(''); flash('That video is too big to copy to this phone. Use a shorter one, or save it and press Open a video.', 9000); return; }
      parts.push(part);
      got += part.size;
    }
    banner('');
    loadSrc(URL.createObjectURL(new Blob(parts, { type })));
  } catch { if (mine()) flash('Couldn’t load that video. Check the computer is still running the app, then try the link again.', 8000); }
}

// Stop the screen from locking while the camera is on or a clip is being tracked: a locked phone stops the video.
let wakeLock = null;
async function keepAwake() {
  const want = R.analyzing || R.source === 'camera';
  if (want && !wakeLock && navigator.wakeLock && !document.hidden) {
    const mine = wakeLock = {};
    try {
      const l = await navigator.wakeLock.request('screen');
      if (wakeLock !== mine) { l.release(); return; }
      wakeLock = l;
      l.addEventListener('release', () => { if (wakeLock === l) wakeLock = null; });
    } catch { if (wakeLock === mine) wakeLock = null; }
  } else if (!want && wakeLock) { const l = wakeLock; wakeLock = null; if (l.release) l.release(); }
}
// Phones pause video and may take the camera away while you're in another app.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  keepAwake();
  if (R.source !== 'camera' || !R.stream) return;
  if (R.stream.getVideoTracks()[0].readyState === 'ended') startCamera(); else video.play().catch(() => { });
});

const cameraProblem = e => ({
  NotAllowedError: 'Camera access is off for this page. Allow it from the icon beside the address bar (on an iPhone, the page menu, then Website Settings), then try again.',
  NotFoundError: 'No camera was found.',
  NotReadableError: 'Another app is using the camera. Close it and try again.',
}[e.name] || 'Couldn’t open the camera: ' + e.message);

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    flash('Camera needs the secure https:// address of this app (see the link on the computer).', 8000);
    return;
  }
  stopCamera();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: R.facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
    });
  } catch (e) {
    flash(cameraProblem(e), 9000);
    return;
  }
  resetAnalysis();
  R.stream = stream;
  R.source = 'camera';
  keepAwake();
  video.removeAttribute('src');
  video.srcObject = stream;
  video.muted = true;
  await video.play().catch(() => { });
  const fr = stream.getVideoTracks()[0].getSettings().frameRate;
  $('transport').hidden = true;
  $('rateBar').hidden = true;
  $('liveBar').hidden = false;
  document.body.classList.add('live');
  $('fileTrack').hidden = true;
  $('liveTrack').hidden = false;
  $('hudSub').textContent = fr ? `camera ${Math.round(fr)} fps` : '';
}

function stopCamera() {
  stopLive();
  if (R.recorder) R.recorder.stop();
  if (R.stream) R.stream.getTracks().forEach(t => t.stop());
  R.stream = null;
}

// ---------- auto analysis of a clip ----------
function toVideoPts(tr, sc) {
  // x, y are places in the scene; sx, sy where that was on screen, and cs the camera's zoom at the time.
  return trimLeadIn(tr.pts).map(p => ({ steady: p.steady, sure: p.sure, mt: p.t, x: p.x / sc, y: p.y / sc, size: p.minor * p.cs / sc, sx: p.sx / sc, sy: p.sy / sc, cs: p.cs }));
}

// Put a track in the picture's own coordinates, as the camera stood when it began. If the camera then
// pans or zooms, the path stays true to the ground and speeds don't include the camera's movement.
function anchor(tr) {
  const q = tr.pts[0];
  if (q.cs == null) return tr;
  const at = p => ({ mt: p.mt, x: (p.x - q.x) / q.cs + q.sx, y: (p.y - q.y) / q.cs + q.sy, size: (p.size || 0) / q.cs });
  const list = pts => pts && pts.map(at);
  const sure = tr.manual || tr.pointed ? 1 : Math.min(...[tr.ball, tr.hit || tr.pts].filter(Boolean).map(l => (l[0].sure ?? 1) * flightLike(l)));
  return { ...tr, sure, pts: list(tr.pts), ball: list(tr.ball), hit: list(tr.hit), contact: tr.contact && at(tr.contact), from: { s: q.cs, x: q.x - q.sx * q.cs, y: q.y - q.sy * q.cs, mt: q.mt } };
}
// The camera's position at a moment in the clip.
function camAt(mt) {
  const C = R.cam;
  if (!C || !C.length) return null;
  let lo = 0, hi = C.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (C[m].mt <= mt + 0.002) lo = m; else hi = m - 1; }
  return C[lo];
}

async function analyze() {
  if (R.source !== 'file' && !R.analyzing) flash('Open a clip first.');
  if (R.source !== 'file' || R.analyzing || !R.vw) return;
  setManual(false);
  R.analyzing = true; R.cancel = false;
  keepAwake();
  await ensureDuration();
  if (!isFinite(video.duration)) {
    R.analyzing = false;
    keepAwake();
    flash('Couldn’t read this clip’s length. Try playing it through once, then press Track the ball again.', 8000);
    return;
  }
  const sc = Math.min(1, S.res / Math.max(R.vw, R.vh));
  const pw = Math.round(R.vw * sc), ph = Math.round(R.vh * sc);
  proc.width = pw; proc.height = ph;
  const protect = R.seed ? { x: R.seed.x * sc, y: R.seed.y * sc, r: 0.05 * Math.max(pw, ph) } : null;
  const tracker = new Tracker(pw, ph, { threshold: S.thresh, maxAreaFrac: S.maxSize / 100, ignore: ignoreMask(pw, ph), protect, stabilize: S.stabilize });
  const tA = R.trimA ?? 0, tB = R.trimB ?? video.duration;
  const frameTimes = [], frameBlobs = [], cam = [];
  R.autoMask = null;
  $('progress').hidden = false;
  $('btnAnalyze').disabled = true;
  banner('Tracking the ball. Keep this screen open.');

  // Pass 1: find moving things in every frame (tracking happens after overlays are known).
  const grab = () => { pctx.drawImage(video, 0, 0, pw, ph); return pctx.getImageData(0, 0, pw, ph).data; };
  const use = (mt, pic) => {
    const blobs = tracker.detect(pic, mt);
    frameTimes.push(mt);
    frameBlobs.push({ t: mt, blobs, cut: tracker.cut });
    cam.push({ mt, s: tracker.cam.s, x: tracker.cam.x / sc, y: tracker.cam.y / sc, shot: tracker.cuts.length });
    if (S.isoView) updateIsoImage(tracker, pw, ph);
    R.debugBlobs = blobs.map(b => ({ x: b.sx / sc, y: b.sy / sc, r: Math.max(2, b.major / sc / 2) }));
    const f = Math.max(0, Math.min(1, (mt - tA) / Math.max(1e-6, tB - tA)));
    $('progress').querySelector('i').style.width = (f * 100).toFixed(1) + '%';
    $('progressText').textContent = `${Math.round(f * 100)}%`;
    setDirty();
  };

  await readFrames(video, { from: tA, to: tB, fps: +S.fps || 30, seekTo, stopped: () => R.cancel, grab, use });
  video.playbackRate = S.rate;

  // Frame rate from the presented frames' timestamps.
  const dts = [];
  for (let i = 1; i < frameTimes.length; i++) if (frameTimes[i] > frameTimes[i - 1]) dts.push(frameTimes[i] - frameTimes[i - 1]);
  if (dts.length > 5) {
    const fps = 1 / median(dts);
    $('fpsHint').textContent = `Detected ≈ ${fps.toFixed(1)} fps from the clip.`;
    S.fps = Math.round(fps);
    $('fpsInput').value = S.fps;
    save();
  }

  // Pass 2: mask spots that kept moving all clip long (watermarks, tickers, crowds), then track.
  tracker.buildOverlay();
  R.autoMask = tracker.overlay ? { w: pw, h: ph, data: tracker.overlay, frac: tracker.overlayFrac } : null;
  R.isoImage = null;
  for (const f of frameBlobs) {
    if (f.cut) tracker.endScene();
    f.blobs = tracker.filterBlobs(f.blobs);
    tracker.associate(f.blobs, f.t);
  }
  R.cam = cam;
  R.cuts = tracker.cuts.length;

  R.raw = { tracks: addFlights(tracker.finish(), frameBlobs, Math.max(pw, ph)), sc, big: Math.max(pw, ph) };

  R.liveActive = []; R.debugBlobs = null;
  R.analyzing = false;
  keepAwake();
  $('progress').hidden = true;
  $('btnAnalyze').disabled = false;
  banner('');
  buildTracks();
  if (!R.tracks.length) {
    flash('No moving object found. Try: trim to the throw, lower Motion sensitivity, tap the ball first, or track it by hand.', 9000);
  } else switchTab('results');
}

// Turn what the tracker followed into a ranked list of objects. When a bat is involved, a delivery and the hit
// that came off it become one entry: {pts, ball, hit, contact}.
function buildTracks() {
  const raw = R.raw;
  R.tracks = []; R.trackIdx = 0;
  if (!raw) { computeResult(); return; }
  const diag = Math.hypot(R.vw, R.vh);
  let tracks, pieces = [];
  if (raw.manual) {
    // Taps are places on the screen; allow for the camera moving between them.
    const taps = raw.manual.map(p => { const C = camAt(p.mt); return C ? { ...p, x: C.s * p.x + C.x, y: C.s * p.y + C.y, sx: p.x, sy: p.y, cs: C.s } : p; });
    tracks = [{ pts: taps, slow: S.slow, manual: true, score: 1 }];
    if (batting()) pieces = splitAtBat(taps, Math.max(R.vw, R.vh));
  } else {
    tracks = raw.tracks
      .map(tr => ({ pts: toVideoPts(tr, raw.sc), slow: S.slow }))
      .map(tr => ({ ...tr, score: scoreTrack(tr.pts) }))
      .filter(tr => tr.score > 0 && dist(tr.pts[0], tr.pts[tr.pts.length - 1]) > 0.03 * diag);
    if (batting()) pieces = raw.tracks.flatMap(tr => splitAtBat(tr.pts.map(p => ({ ...p, mt: p.t })), raw.big)).map(pts => toVideoPts({ pts }, raw.sc));
  }
  const plays = findPlays(pieces, { big: Math.max(R.vw, R.vh), slow: S.slow, mark: R.hitMark, minPts: raw.manual ? 3 : 4 }).map(p => playTrack(p, S.slow, !!raw.manual));
  // Drop the tracks those were made from.
  const seen = new Set(plays.flatMap(p => p.pts.map(q => `${q.mt},${q.x}`)));
  tracks = plays.concat(tracks.filter(tr => tr.pts.filter(q => seen.has(`${q.mt},${q.x}`)).length < 0.3 * tr.pts.length));
  if (R.seed) {
    const seed = R.seed;
    for (const tr of tracks) {
      const near = tr.pts.filter(p => Math.abs(p.mt - seed.mt) < 0.25);
      tr.seedDist = near.length ? Math.min(...near.map(p => dist({ x: p.sx ?? p.x, y: p.sy ?? p.y }, seed))) : Infinity;
    }
    for (const tr of tracks) tr.pointed = tr.seedDist < 0.06 * diag;
    tracks.sort((a, b) => ((a.seedDist < 0.06 * diag ? 0 : 1) - (b.seedDist < 0.06 * diag ? 0 : 1)) || b.score - a.score);
  } else tracks.sort((a, b) => b.score - a.score);
  R.tracks = tracks.slice(0, 10).map(anchor);
  R.fresh = true;
  computeResult();
}
const playTrack = (p, slow, manual) => ({
  pts: [...(p.ball || []), ...p.hit], ball: p.ball, hit: p.hit, contact: p.contact, slow, manual,
  score: scoreTrack(p.hit) + (p.ball ? scoreTrack(p.ball) : 0),
});

// Where the ground is in the picture, in px down: where the ball bounced, or else a level scale
// line drawn below the bat. Null if neither tells us.
function groundY(ball, contact) {
  if (ball && ball.landingKind === 'bounce') return ball.land.y;
  if (!S.scale) return null;
  const [a, b] = S.scale.map(toPx);
  return Math.abs(b.y - a.y) < 0.18 * Math.abs(b.x - a.x) && Math.min(a.y, b.y) > contact.y ? (a.y + b.y) / 2 : null;
}

// Measure a hit from the moment of contact, not from where the ball was first seen again.
function finishHit(res, tr, ball) {
  const k = res.ppm ? 1 / res.ppm : 1, slow = tr.slow || 1, c = { ...tr.contact, t: tr.contact.mt / slow };
  const v = offTheBat(tr.hit, tr.contact, slow, S.ballistic), g = groundY(ball, c);
  res.part = 'hit';
  res.start = c;
  res.releaseSpeed = Math.hypot(v.x, v.y) * k;
  res.peakSpeed = Math.max(res.releaseSpeed, res.landSpeed);
  res.launchAngle = Math.atan2(-v.y, Math.abs(v.x)) * 180 / Math.PI;
  res.flightTime = res.land.t - c.t;
  res.horizDist = Math.abs(res.land.x - c.x) * k;
  res.apexHeight = Math.max(0, c.y - res.apex.y) * k;
  const h = g != null && res.units === 'm' ? (g - c.y) * k : null;
  res.contactHeight = h != null && h >= 0 && h < 3 ? h : null;
  res.back = ball ? Math.sign(v.x) !== Math.sign(ball.land.x - ball.start.x) : null;
  // The ball often leaves the picture first, so work out where it would have come down.
  res.carry = res.units === 'm' && res.landingKind === 'end' ? carryFrom(S.preset, res.releaseSpeed, res.launchAngle, res.contactHeight ?? 0.8) : null;
}
function finishBall(res, tr) {
  const k = res.ppm ? 1 / res.ppm : 1, slow = tr.slow || 1;
  // Speed at the bat: the last stretch after any bounce, long enough to even out jitter.
  const since = tr.ball.filter(p => res.landingKind !== 'bounce' || p.mt / slow >= res.land.t);
  const last = since.slice(-Math.max(5, Math.min(12, since.length >> 1))), ts = last.map(p => p.mt / slow);
  const v = { x: polyfit(ts, last.map(p => p.x), 1).d(0), y: polyfit(ts, last.map(p => p.y), 1).d(0) };
  res.part = 'ball';
  res.threw = game().threw;
  res.batSpeed = Math.hypot(v.x, v.y) * k;
  res.toBat = tr.contact.mt / slow - res.start.t;
  res.pitched = res.landingKind === 'bounce' ? Math.abs(res.land.x - tr.contact.x) * k : null;
}

function computeResult() {
  R.play = null;
  const tr = R.tracks[R.trackIdx];
  if (!tr) { R.result = null; renderResult(); setDirty(); return; }
  const pts = tr.pts.map(p => ({ ...p, t: p.mt / (tr.slow || 1) }));
  const ppm = getPPM(pts);
  const measure = (list, finish) => {
    const res = analyzeTrack(list, { ppm: ppm.ppm, ballistic: S.ballistic });
    if (!res) return null;
    res.ppmSource = ppm.source;
    res.ppm = ppm.ppm;
    res.slow = tr.slow || 1;
    res.manual = !!tr.manual;
    if (finish) finish(res);
    res.zStart = zoneOf(res.start);
    res.zLand = zoneOf(res.land);
    res.zEnd = zoneOf(res.end);
    return res;
  };
  if (tr.hit) {
    const time = list => list.map(p => ({ ...p, t: p.mt / (tr.slow || 1) }));
    const ball = tr.ball && measure(time(tr.ball), res => finishBall(res, tr));
    const hit = measure(time(tr.hit), res => finishHit(res, tr, ball));
    if (hit) R.play = { ball, hit, contact: tr.contact };
    R.result = R.part === 'ball' && ball ? ball : hit;
  } else R.result = measure(pts);
  renderResult();
  setDirty();
}

// ---------- manual tracking ----------
function setManual(on) {
  if (on && R.source !== 'file') return;
  R.mode = on ? 'manual' : (R.mode === 'manual' ? 'none' : R.mode);
  $('btnManual').textContent = on ? 'Stop tapping' : 'Start tapping';
  $('btnManual').classList.toggle('on', on);
  if (on) { video.pause(); banner('Tap the ball. Each tap jumps one frame ahead.'); } else if (R.mode === 'none') banner('');
  updateTrackLabels();
}

function stepFrame(dir) {
  video.pause();
  return seekTo(video.currentTime + dir / (+S.fps || 30));
}

// ---------- live radar ----------
// ---------- ball isolation ----------
// User ignore boxes (normalised rects) as a per-pixel mask at processing resolution.
function ignoreMask(pw, ph) {
  if (!S.ignore || !S.ignore.length) return null;
  const m = new Uint8Array(pw * ph);
  for (const r of S.ignore) {
    const x0 = Math.max(0, Math.floor(Math.min(r.x0, r.x1) * pw)), x1 = Math.min(pw, Math.ceil(Math.max(r.x0, r.x1) * pw));
    const y0 = Math.max(0, Math.floor(Math.min(r.y0, r.y1) * ph)), y1 = Math.min(ph, Math.ceil(Math.max(r.y0, r.y1) * ph));
    for (let y = y0; y < y1; y++) m.fill(1, y * pw + x0, y * pw + x1);
  }
  return m;
}

// What the tracker sees: moving pixels in yellow, masked-out areas in red, everything else hidden.
const isoCanvas = document.createElement('canvas');
function updateIsoImage(tracker, pw, ph) {
  if (isoCanvas.width !== pw || isoCanvas.height !== ph) { isoCanvas.width = pw; isoCanvas.height = ph; }
  const ctx = isoCanvas.getContext('2d');
  const img = ctx.createImageData(pw, ph), d = img.data;
  const ign = tracker.opts.ignore, ov = tracker.overlay, m = tracker.mask;
  for (let i = 0, j = 0; i < pw * ph; i++, j += 4) {
    if ((ign && ign[i]) || (ov && ov[i])) { d[j] = 255; d[j + 1] = 60; d[j + 2] = 60; d[j + 3] = 110; }
    else if (m[i]) { d[j] = 255; d[j + 1] = 210; d[j + 2] = 63; d[j + 3] = 255; }
  }
  ctx.putImageData(img, 0, 0);
  R.isoImage = isoCanvas;
}

function maskCanvas(mask) {
  const c = document.createElement('canvas');
  c.width = mask.w; c.height = mask.h;
  const ctx = c.getContext('2d'), img = ctx.createImageData(mask.w, mask.h);
  for (let i = 0; i < mask.data.length; i++) if (mask.data[i]) { img.data[i * 4] = 255; img.data[i * 4 + 1] = 60; img.data[i * 4 + 2] = 60; img.data[i * 4 + 3] = 110; }
  ctx.putImageData(img, 0, 0);
  return c;
}

function drawIsolation(u) {
  if (!S.isoView || !R.vw) return;
  const live = R.analyzing || R.live;
  if (live && R.isoImage) {
    octx.fillStyle = '#000000d9';
    octx.fillRect(0, 0, R.vw, R.vh);
    octx.imageSmoothingEnabled = false;
    octx.drawImage(R.isoImage, 0, 0, R.vw, R.vh);
    return;
  }
  // After analysis: spotlight on the ball, everything else dimmed; auto-masked areas tinted.
  const tr = R.tracks[R.trackIdx];
  const p = R.source === 'file' && tr ? trackPosAt(tr.pts, video.currentTime) : null;
  octx.save();
  octx.beginPath();
  octx.rect(0, 0, R.vw, R.vh);
  if (p) { const r = Math.max(30 * u, (R.result ? R.result.medianSize : 10) * 2.5); octx.moveTo(p.x + r, p.y); octx.arc(p.x, p.y, r, 0, Math.PI * 2, true); }
  octx.fillStyle = p ? '#000000c0' : '#00000080';
  octx.fill('evenodd');
  octx.restore();
  if (R.autoMask) {
    if (!R.autoMask.canvas) R.autoMask.canvas = maskCanvas(R.autoMask);
    octx.imageSmoothingEnabled = false;
    octx.drawImage(R.autoMask.canvas, 0, 0, R.vw, R.vh);
  }
}

function drawIgnoreZones(u) {
  const rects = (S.ignore || []).map(r => ({ x: Math.min(r.x0, r.x1) * R.vw, y: Math.min(r.y0, r.y1) * R.vh, w: Math.abs(r.x1 - r.x0) * R.vw, h: Math.abs(r.y1 - r.y0) * R.vh }));
  for (const r of rects) {
    octx.fillStyle = '#ff5a5f33'; octx.fillRect(r.x, r.y, r.w, r.h);
    octx.strokeStyle = '#ff5a5f'; octx.lineWidth = 1.5 * u; octx.setLineDash([5 * u, 4 * u]); octx.strokeRect(r.x, r.y, r.w, r.h); octx.setLineDash([]);
    label('ignored', r.x + 4 * u, r.y + 4 * u, u, '#ff5a5f');
  }
}

function stopLive() {
  R.live = false;
  R.liveActive = [];
  R.isoImage = null;
  $('btnLive').textContent = 'Start radar';
  $('btnLive').classList.add('primary');
}

// Live: the delivery and the hit arrive as separate tracks a moment apart. Pair them up, and
// replace the delivery's own line in the list. Returns true if this track completed a hit.
function liveHit(parts, sc, big) {
  const fresh = parts.flatMap(p => splitAtBat(p.map(q => ({ ...q, mt: q.t })), big)).map(p => toVideoPts({ pts: p }, sc));
  if (!fresh.length) return false;
  const now = Math.max(...fresh.map(p => p[p.length - 1].mt));
  R.recent = R.recent.filter(p => now - p[p.length - 1].mt < 4).concat(fresh);
  const play = findPlays(R.recent, { big: Math.max(R.vw, R.vh) }).find(p => fresh.includes(p.from[1]));
  if (!play) return false;
  R.recent = R.recent.filter(p => !play.from.includes(p));
  R.tracks = [anchor(playTrack(play, 1))];
  R.trackIdx = 0; R.part = 'hit';
  computeResult();
  if (!R.play || !R.play.ball) return false;
  const { ball, hit } = R.play, [a, b] = [play.ball[0].mt, play.ball[play.ball.length - 1].mt];
  R.history = R.history.filter(h => !(h.at >= a - 0.5 && h.at <= b));
  R.history.unshift({ when: new Date(), at: a, speed: fmtSpeed(hit.releaseSpeed, hit), zones: `hit, ${game().threw.toLowerCase()} ${fmtSpeed(ball.releaseSpeed, ball)}` });
  renderHistory();
  $('hudSpeed').textContent = fmtSpeed(hit.releaseSpeed, hit);
  $('hudSub').textContent = `off the bat, ${game().threw.toLowerCase()} ${fmtSpeed(ball.releaseSpeed, ball)}`;
  R.hudHold = performance.now() + 3000;
  return true;
}

function startLive() {
  R.recent = [];
  if (!R.stream || !R.vw) return;
  R.live = true;
  $('btnLive').textContent = 'Stop radar';
  $('btnLive').classList.remove('primary');
  $('hud').hidden = false;
  $('hudSpeed').textContent = '--';
  const sc = Math.min(1, 360 / Math.max(R.vw, R.vh));
  const pw = Math.round(R.vw * sc), ph = Math.round(R.vh * sc);
  proc.width = pw; proc.height = ph;
  const tracker = new Tracker(pw, ph, { threshold: S.thresh, maxAreaFrac: S.maxSize / 100, maxMiss: 3, ignore: ignoreMask(pw, ph), stabilize: S.stabilize });
  const diag = Math.hypot(R.vw, R.vh);
  tracker.onClose = tr => {
    const parts = splitAtJumps(tr.pts, Math.max(pw, ph));
    if (batting() && liveHit(parts, sc, Math.max(pw, ph))) return;
    const piece = parts.sort((a, b) => b.length - a.length)[0];
    if (!piece) return;
    const pts = toVideoPts({ pts: piece }, sc);
    if (pts.length < 6 || dist(pts[0], pts[pts.length - 1]) < 0.08 * diag || scoreTrack(pts) <= 0) return;
    R.tracks = [anchor({ pts, slow: 1, score: scoreTrack(pts) })];
    R.trackIdx = 0;
    computeResult();
    const res = R.result;
    if (!res) return;
    R.history.unshift({ when: new Date(), at: pts[0].mt, speed: fmtSpeed(res.releaseSpeed, res), zones: `${res.zStart.label.split(' ')[0]} to ${res.zLand.label.split(' ')[0]}` });
    renderHistory();
    $('hudSpeed').textContent = fmtSpeed(res.releaseSpeed, res);
    $('hudSub').textContent = 'last throw';
    R.hudHold = performance.now() + 3000;
  };
  let lastT = -1;
  const useVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  const tick = (now, md) => {
    if (!R.live) return;
    const t = md && md.mediaTime > 0 ? md.mediaTime : now / 1000;
    if (t > lastT) {
      lastT = t;
      pctx.drawImage(video, 0, 0, pw, ph);
      tracker.process(pctx.getImageData(0, 0, pw, ph).data, t);
      if (S.isoView) updateIsoImage(tracker, pw, ph); else R.isoImage = null;
      R.liveActive = tracker.active.filter(tr => tr.pts.length >= 3).map(tr => anchor({ pts: toVideoPts(tr, sc) }));
      if (performance.now() > R.hudHold) {
        const best = R.liveActive.sort((a, b) => b.pts.length - a.pts.length)[0];
        if (best && best.pts.length >= 4) {
          const pts = best.pts.slice(-5).map(p => ({ ...p, t: p.mt }));
          const v = localVelocities(pts, 2).pop();
          const ppm = getPPM(pts);
          const mps = Math.hypot(v.x, v.y) / (ppm.ppm || 1);
          $('hudSpeed').textContent = fmtSpeed(mps, { units: ppm.ppm ? 'm' : 'px' });
          $('hudSub').textContent = 'tracking…';
        }
      }
      setDirty();
    }
    useVFC ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(n => tick(n, null));
  };
  useVFC ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(n => tick(n, null));
}

function toggleRecord() {
  if (R.recorder) { R.recorder.stop(); return; }
  if (!R.stream || typeof MediaRecorder === 'undefined') { flash('Recording isn’t supported in this browser.'); return; }
  const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const type = types.find(t => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(R.stream, type ? { mimeType: type, videoBitsPerSecond: 8e6 } : undefined);
  const chunks = [];
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    R.recorder = null;
    $('btnRecord').textContent = 'Record clip';
    $('btnRecord').classList.remove('rec');
    const blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' });
    R.lastRecording = blob;
    loadSrc(URL.createObjectURL(blob));
    flash(S.autoTrack ? 'Clip recorded. Auto-tracking it now…' : 'Clip recorded. Press Track the ball on the Track tab.', 6000);
    switchTab('track');
  };
  rec.start(200);
  R.recorder = rec;
  $('btnRecord').textContent = 'Stop recording';
  $('btnRecord').classList.add('rec');
}

// ---------- demo clip (known speed) ----------
async function makeDemo(kind) {
  if (typeof MediaRecorder === 'undefined') { flash('This browser can’t generate the demo clip.'); return; }
  const d = demo(kind, S.preset);
  const c = document.createElement('canvas'); c.width = d.W; c.height = d.H;
  const x = c.getContext('2d'), scene = t => d.draw(x, t);
  scene(0);
  const stream = c.captureStream(0);
  const vtrack = stream.getVideoTracks()[0];
  const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  if (APPLE) types.reverse();   // iPhones play back their own MP4s best
  const type = types.find(t => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 10e6 } : undefined);
  const chunks = [];
  rec.ondataavailable = ev => { if (ev.data.size) chunks.push(ev.data); };
  banner('Generating demo clip…');
  const done = new Promise(r => { rec.onstop = r; });
  rec.start(100);
  const t0 = performance.now();
  await new Promise(resolve => {
    // Timer-driven with explicit frames so it also works when the page isn't being painted.
    const frame = () => {
      const t = (performance.now() - t0) / 1000;
      scene(t);
      if (vtrack.requestFrame) vtrack.requestFrame();
      if (t < d.total) setTimeout(frame, 1000 / 60); else resolve();
    };
    frame();
  });
  rec.stop();
  await done;
  stream.getTracks().forEach(tr => tr.stop());
  loadSrc(URL.createObjectURL(new Blob(chunks, { type: rec.mimeType || 'video/webm' })));
  S.scale = d.scale;
  S.scaleLen = d.len; S.lenUnit = 'm'; S.slow = 1; S.ballistic = true;
  if (kind === 'batting') S.batting = true;
  S.field = null;
  syncInputs(); save(); updateFieldCache();
  flash(d.message + (S.autoTrack ? ' Tracking it now…' : ' Press Track the ball.'), 9000);
  switchTab('track');
}

// ---------- drawing ----------
function layoutStage() {
  if ($('measure').hidden) return; // no size while the simulator is open
  const ratio = R.vw && R.vh ? R.vw / R.vh : 16 / 9;
  const maxW = stage.parentElement.clientWidth, maxH = window.innerHeight * (window.innerWidth <= 640 ? 0.4 : 0.62);
  const w = Math.min(maxW, maxH * ratio);
  stage.style.width = w + 'px';
  stage.style.height = w / ratio + 'px';
  stage.style.aspectRatio = 'auto';
  setDirty();
}

function draw() {
  const rect = stage.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const W = Math.round(rect.width * dpr), H = Math.round(rect.height * dpr);
  if (overlay.width !== W || overlay.height !== H) { overlay.width = W; overlay.height = H; }
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, W, H);
  if (!R.vw || !W) return;
  const s = W / R.vw, u = dpr / s; // u = one CSS pixel in video pixels
  octx.setTransform(s, 0, 0, s, 0, 0);
  octx.lineJoin = octx.lineCap = 'round';
  octx.font = `600 ${12 * u}px "Libre Franklin", system-ui, sans-serif`;
  drawIsolation(u);
  if (R.tab === 'track' || S.isoView || R.mode === 'ignore') drawIgnoreZones(u);
  drawZones(u);
  drawScale(u);
  drawResult(u);
  drawLive(u);
  drawTaps(u);
}

function label(text, x, y, u, color) {
  octx.font = `600 ${12 * u}px "Libre Franklin", system-ui, sans-serif`;
  const w = octx.measureText(text).width + 10 * u, h = 18 * u;
  x = Math.max(2 * u, Math.min(R.vw - w - 2 * u, x));
  y = Math.max(2 * u, Math.min(R.vh - h - 2 * u, y));
  octx.fillStyle = '#000000b3';
  octx.fillRect(x, y, w, h);
  octx.fillStyle = color;
  octx.fillText(text, x + 5 * u, y + 13 * u);
}

function dot(p, r, fill, stroke, u) {
  octx.beginPath(); octx.arc(p.x, p.y, r, 0, Math.PI * 2);
  if (fill) { octx.fillStyle = fill; octx.fill(); }
  if (stroke) { octx.strokeStyle = stroke; octx.lineWidth = 2 * u; octx.stroke(); }
}

function drawZones(u) {
  const cols = Math.max(1, +S.cols || 3), rows = Math.max(1, +S.rows || 3);
  const res = R.result;
  if (R.fh) {
    const Q = (a, b) => applyH(R.fh.Hi, { x: a, y: b });
    const cell = (c, r, color) => {
      octx.beginPath();
      const pts = [Q(c / cols, r / rows), Q((c + 1) / cols, r / rows), Q((c + 1) / cols, (r + 1) / rows), Q(c / cols, (r + 1) / rows)];
      pts.forEach((p, i) => i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y));
      octx.closePath(); octx.fillStyle = color; octx.fill();
    };
    if (res && res.zLand.c >= 0) cell(res.zLand.c, res.zLand.r, '#ff5a5f40');
    octx.strokeStyle = '#ffffffaa'; octx.lineWidth = 2 * u;
    octx.beginPath();
    S.field.map(toPx).forEach((p, i) => i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y));
    octx.closePath(); octx.stroke();
    octx.strokeStyle = '#ffffff55'; octx.lineWidth = 1 * u;
    octx.beginPath();
    for (let i = 1; i < cols; i++) { const a = Q(i / cols, 0), b = Q(i / cols, 1); octx.moveTo(a.x, a.y); octx.lineTo(b.x, b.y); }
    for (let j = 1; j < rows; j++) { const a = Q(0, j / rows), b = Q(1, j / rows); octx.moveTo(a.x, a.y); octx.lineTo(b.x, b.y); }
    octx.stroke();
    octx.fillStyle = '#ffffffcc';
    octx.font = `600 ${11 * u}px "Libre Franklin", system-ui, sans-serif`;
    for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
      const p = Q((c + 0.5) / cols, (r + 0.5) / rows);
      const t = String.fromCharCode(65 + c) + (r + 1);
      octx.fillText(t, p.x - octx.measureText(t).width / 2, p.y + 4 * u);
    }
    if (R.tab === 'calib') S.field.map(toPx).forEach((p, i) => { dot(p, 9 * u, '#ffd23f55', '#ffd23f', u); label(String(i + 1), p.x + 8 * u, p.y - 22 * u, u, '#ffd23f'); });
  } else if (R.tab === 'calib' || res) {
    if (res) {
      const z = res.zLand;
      octx.fillStyle = '#ff5a5f22';
      octx.fillRect(z.c * R.vw / cols, z.r * R.vh / rows, R.vw / cols, R.vh / rows);
    }
    octx.strokeStyle = '#ffffff30'; octx.lineWidth = 1 * u;
    octx.beginPath();
    for (let i = 1; i < cols; i++) { octx.moveTo(i * R.vw / cols, 0); octx.lineTo(i * R.vw / cols, R.vh); }
    for (let j = 1; j < rows; j++) { octx.moveTo(0, j * R.vh / rows); octx.lineTo(R.vw, j * R.vh / rows); }
    octx.stroke();
  }
}

function drawScale(u) {
  if (!S.scale) return;
  const [a, b] = S.scale.map(toPx);
  octx.strokeStyle = '#5ab0ff'; octx.lineWidth = 3 * u;
  octx.beginPath(); octx.moveTo(a.x, a.y); octx.lineTo(b.x, b.y); octx.stroke();
  const ang = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2, tk = 8 * u;
  octx.beginPath();
  for (const p of [a, b]) { octx.moveTo(p.x - Math.cos(ang) * tk, p.y - Math.sin(ang) * tk); octx.lineTo(p.x + Math.cos(ang) * tk, p.y + Math.sin(ang) * tk); }
  octx.stroke();
  if (R.tab === 'calib') { dot(a, 9 * u, '#5ab0ff44', '#5ab0ff', u); dot(b, 9 * u, '#5ab0ff44', '#5ab0ff', u); }
  if (R.tab === 'calib' || !R.play) label(`${S.scaleLen} ${S.lenUnit}`, (a.x + b.x) / 2 - 20 * u, (a.y + b.y) / 2 - 26 * u, u, '#5ab0ff');
}

function trackPosAt(pts, mt) {
  if (!pts.length || mt < pts[0].mt - 0.02 || mt > pts[pts.length - 1].mt + 0.02) return null;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].mt >= mt) {
      const a = pts[i - 1], b = pts[i], f = (mt - a.mt) / (b.mt - a.mt || 1);
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
  }
  return pts[pts.length - 1];
}

const short = z => z.label.split(' ')[0];
function drawPath(res, u, color) {
  const { fx, fy, tA, tB } = res.fit;
  // after-landing path
  const post = res.points.slice(res.flight.length - 1);
  if (post.length > 1) {
    octx.setLineDash([6 * u, 6 * u]); octx.strokeStyle = color + '99'; octx.lineWidth = 2 * u;
    octx.beginPath(); post.forEach((p, i) => i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y)); octx.stroke();
    octx.setLineDash([]);
  }
  // Fitted flight, or the points themselves when no single curve fits (a ball skidding along the ground).
  const line = res.rms > 0.5 * res.medianSize && res.part ? [...res.flight] : Array.from({ length: 81 }, (_, i) => { const t = tA + (tB - tA) * i / 80; return { x: fx.at(t), y: fy.at(t) }; });
  if (res.part === 'hit') line.unshift(res.start);
  const curve = () => { octx.beginPath(); line.forEach((p, i) => i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y)); octx.stroke(); };
  octx.strokeStyle = '#000000aa'; octx.lineWidth = 6 * u; curve();
  octx.strokeStyle = color; octx.lineWidth = 3 * u; curve();
  for (const p of res.points) dot(p, 2.5 * u, '#ffffffdd', null, u);
}

function drawLanding(res, u) {
  octx.beginPath();
  octx.ellipse(res.land.x, res.land.y, res.landRadiusPx * 1.6, res.landRadiusPx, 0, 0, Math.PI * 2);
  octx.fillStyle = '#ff5a5f55'; octx.fill(); octx.strokeStyle = '#ff5a5f'; octx.lineWidth = 2 * u; octx.stroke();
}

// A delivery (blue) and the hit that came off it (yellow), meeting at the bat.
function drawPlay(u) {
  const { ball, hit, contact } = R.play;
  if (ball) {
    drawPath(ball, u, '#5ab0ff');
    dot(ball.start, 6 * u, '#5ab0ff', '#000', u);
    label(`${game().threw} ${fmtSpeed(ball.releaseSpeed, ball)}`, ball.start.x - 60 * u, ball.start.y + 12 * u, u, '#5ab0ff');
    if (ball.landingKind === 'bounce') { drawLanding(ball, u); label(game().bounced, ball.land.x - 26 * u, ball.land.y + 10 * u, u, '#ff5a5f'); }
  }
  drawPath(hit, u, '#ffd23f');
  drawLanding(hit, u);
  label(`${hit.landingKind === 'end' ? 'Last seen' : 'Landed'} ${short(hit.zLand)}`, hit.land.x + 10 * u, hit.land.y + 10 * u, u, '#ff5a5f');
  dot(contact, 8 * u, '#ffd23f', '#14213d', u);
  const below = hit.fit.fy.at(hit.fit.tB) < contact.y - 30 * u; // keep clear of the ball's path and the pitch mark
  label(`Hit ${fmtSpeed(hit.releaseSpeed, hit)}`, contact.x + (ball && ball.start.x < contact.x ? 6 : -104) * u, contact.y + (below ? 16 : -34) * u, u, '#ffd23f');
}

function drawResult(u) {
  const res = R.result;
  if (!res) return;
  // Move the path with the scene as the camera pans or zooms, and hide it in other shots.
  const tr = R.tracks[R.trackIdx], from = R.source === 'file' && tr && tr.from, now = from && camAt(video.currentTime);
  if (now && camAt(from.mt).shot !== now.shot) return;
  octx.save();
  if (now) {
    const k = from.s / now.s;
    octx.transform(k, 0, 0, k, (from.x - now.x) / now.s, (from.y - now.y) / now.s);
    u /= k;
  }
  if (R.play) drawPlay(u);

  else {
    drawPath(res, u, '#ffd23f');
    drawLanding(res, u);
    dot(res.start, 7 * u, '#3ddc84', '#000', u);
    const rolled = dist(res.end, res.land) > 10 * u;
    if (rolled) { octx.fillStyle = '#5ab0ff'; octx.fillRect(res.end.x - 6 * u, res.end.y - 6 * u, 12 * u, 12 * u); }
    label(`Released ${fmtSpeed(res.releaseSpeed, res)}, ${short(res.zStart)}`, res.start.x + 10 * u, res.start.y - 28 * u, u, '#3ddc84');
    label(`${res.landingKind === 'end' ? 'Last seen in flight' : 'Landed'} ${short(res.zLand)}`, res.land.x + 10 * u, res.land.y + 10 * u, u, '#ff5a5f');
    if (rolled) label(`Stopped ${short(res.zEnd)}`, res.end.x - 50 * u, res.end.y + 10 * u, u, '#5ab0ff');
  }

  if (R.source === 'file') {
    const p = tr && trackPosAt(tr.pts, video.currentTime);
    if (p) { octx.beginPath(); octx.arc(p.x, p.y, 12 * u, 0, Math.PI * 2); octx.strokeStyle = '#ffd23f'; octx.lineWidth = 2.5 * u; octx.stroke(); }
  }
  octx.restore();
}

function drawLive(u) {
  if (R.debugBlobs) for (const b of R.debugBlobs) { octx.strokeStyle = '#ffffff55'; octx.lineWidth = 1 * u; octx.beginPath(); octx.arc(b.x, b.y, b.r + 3 * u, 0, Math.PI * 2); octx.stroke(); }
  for (const tr of R.liveActive) {
    octx.strokeStyle = '#ffd23f'; octx.lineWidth = 3 * u;
    octx.beginPath(); tr.pts.forEach((p, i) => i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y)); octx.stroke();
    dot(tr.pts[tr.pts.length - 1], 5 * u, '#ffd23f', null, u);
  }
}

function drawTaps(u) {
  if (R.seed) {
    const near = R.source === 'file' && Math.abs(video.currentTime - R.seed.mt) < 0.05;
    octx.strokeStyle = near ? '#3ddc84' : '#3ddc8466'; octx.lineWidth = 2 * u;
    octx.beginPath(); octx.arc(R.seed.x, R.seed.y, 14 * u, 0, Math.PI * 2); octx.stroke();
    octx.beginPath(); octx.moveTo(R.seed.x - 20 * u, R.seed.y); octx.lineTo(R.seed.x + 20 * u, R.seed.y); octx.moveTo(R.seed.x, R.seed.y - 20 * u); octx.lineTo(R.seed.x, R.seed.y + 20 * u); octx.stroke();
  }
  if (R.manual.length) {
    octx.strokeStyle = '#5ab0ff'; octx.lineWidth = 2 * u;
    octx.beginPath(); R.manual.forEach((p, i) => i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y)); octx.stroke();
    R.manual.forEach(p => dot(p, 4 * u, '#5ab0ff', '#000', u));
  }
  R.pending.forEach((p, i) => { dot(p, 8 * u, '#ffd23f88', '#ffd23f', u); label(String(i + 1), p.x + 8 * u, p.y - 22 * u, u, '#ffd23f'); });
}

function loop() {
  if (R.dirty || (R.source === 'file' && !video.paused)) { R.dirty = false; draw(); }
  requestAnimationFrame(loop);
}

// ---------- results UI ----------
// Readings for one half of a delivery and hit.
function playTiles(res, zoneText) {
  const tilt = a => `${Math.abs(a).toFixed(1)}° ${a >= 0 ? 'up' : 'down'}`, bounced = res.landingKind === 'bounce', { ball } = R.play, G = game();
  const points = ['Tracked points', `${res.points.length} (${res.manual ? 'manual' : 'auto'})`];
  if (res.part === 'ball') return [
    ['Release speed', fmtSpeed(res.releaseSpeed, res)],
    ['Speed reaching the bat', fmtSpeed(res.batSpeed, res)],
    ['Hand to bat', `${res.toBat.toFixed(2)} s`],
    ['Release angle', tilt(res.launchAngle)],
    ...(res.pitched != null || S.preset === 'cricket' ? [[G.bounced, res.pitched != null ? `${fmtDist(res.pitched, res)} in front of the bat` : 'didn’t bounce']] : []),
    ...(bounced ? [[`${G.bounced} in zone`, zoneText(res.zLand), 'stop']] : []),
    ['Released from zone', zoneText(res.zStart), 'go'],
    points,
  ];
  return [
    ['Speed off the bat', fmtSpeed(res.releaseSpeed, res)],
    ...(ball ? [['Compared with the ball coming in', `${(res.releaseSpeed / (ball.batSpeed || 1)).toFixed(2)}×`]] : []),
    ['Angle off the bat', tilt(res.launchAngle)],
    ...(res.back != null ? [['Direction', res.back ? `back towards the ${G.by}` : 'on behind the batter']] : []),
    ['Height where it was hit', res.contactHeight != null ? fmtDist(res.contactHeight, res) : 'not known'],
    ['Highest seen above the bat', fmtDist(res.apexHeight, res)],
    [bounced ? 'Distance to first bounce' : 'Distance when last seen', fmtDist(res.horizDist, res)],
    ...(res.carry != null ? [['Would carry about', fmtDist(res.carry, res), 'info']] : []),
    [bounced ? 'Time to first bounce' : 'Time in view', `${res.flightTime.toFixed(2)} s`],
    ['Hit from zone', zoneText(res.zStart), 'go'],
    [bounced ? 'First bounce in zone' : 'Last seen in zone', zoneText(res.zLand), 'stop'],
    points,
  ];
}

// The speeds themselves, as the largest thing on a phone. They count up once, when a clip has just been measured.
let counting = 0;
function showReading(parts, part) {
  const split = s => s.match(/^([\d.,]+)\s*(.*)$/) || [s, s, ''];
  const box = $('reading'), one = parts.length < 2;
  box.innerHTML = parts.map(([id, name, r]) => {
    const [, n, unit] = split(fmtSpeed(r.releaseSpeed, r)), on = id === part, tag = one ? 'div' : 'button';
    return `<${tag}${one ? '' : ` data-part="${id}" aria-pressed="${on}"`} class="${on && !one ? 'on' : ''}"><span>${name}</span><b>${n}</b><span>${unit}</span></${tag}>`;
  }).join('');
  const was = R.fresh;
  R.fresh = false;
  clearInterval(counting);
  if (!was || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const nums = [...box.querySelectorAll('b')].map(el => ({ el, text: el.textContent, to: parseFloat(el.textContent.replace(/,/g, '')), dp: (el.textContent.split('.')[1] || '').length }));
  const t0 = performance.now();
  counting = setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / 600), e = 1 - (1 - k) ** 3;
    for (const n of nums) n.el.textContent = k < 1 ? (n.to * e).toFixed(n.dp) : n.text;
    if (k === 1) clearInterval(counting);
  }, 16);
}

// Say so when the thing that was followed might not be the ball.
function showDoubt(res) {
  const tr = R.tracks[R.trackIdx], sure = tr && tr.sure != null ? tr.sure : 1, doubt = R.source === 'file' && !res.manual && sure < 0.7;
  $('unsure').hidden = !doubt;
  $('result').classList.toggle('doubtful', doubt && sure < 0.3);
  if (doubt) $('unsure').firstElementChild.textContent = sure < 0.3
    ? 'Couldn’t pick out the ball. This is the closest match, so don’t trust the speed. Pause where you can see the ball and tap it.'
    : 'This might not be the ball. Play the clip and check the line follows it. If it doesn’t, pause where you can see the ball and tap it.';
}

function renderResult() {
  const res = R.result;
  $('result').hidden = !res;
  $('noResult').hidden = !!res || R.history.length > 0;
  if (!res) return;
  const n = R.tracks.length;
  $('trackNav').hidden = n <= 1;
  $('trackLabel').textContent = `Object ${R.trackIdx + 1} of ${n}`;
  const play = R.play, b = play && play.ball, fast = r => `<span>${fmtSpeed(r.releaseSpeed, r)}</span>`;
  $('verdict').innerHTML = !play ? `Released at ${fast(res)}` : b ? `${game().threw} at ${fast(b)}, hit at ${fast(play.hit)}` : `Hit at ${fast(play.hit)}`;
  showReading(play ? (b ? [['ball', game().threw, b], ['hit', 'Off the bat', play.hit]] : [['hit', 'Off the bat', play.hit]]) : [['', 'Released at', res]], res.part);
  showDoubt(res);
  $('partSeg').hidden = !b;
  $('partSeg').firstElementChild.textContent = game().part;
  $('partSeg').querySelectorAll('button').forEach(x => { const on = x.dataset.part === res.part; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
  $('btnToSim').textContent = `Simulate this ${res.part === 'hit' ? 'hit' : res.part === 'ball' ? game().noun : 'throw'}`;
  $('rScaleNote').textContent = res.units === 'm' ? `Scale from ${res.ppmSource}.` : 'There’s no scale yet, so this is in pixels. Draw a line under Scale to get a real speed.';
  const zoneText = z => z.label + (z.m ? ` (${fmtDist(z.m.x, { units: 'm' })} across, ${fmtDist(z.m.y, { units: 'm' })} from far edge)` : '');
  const tiles = res.part ? playTiles(res, zoneText) : [
    ['Peak speed', fmtSpeed(res.peakSpeed, res)],
    ['Average speed', fmtSpeed(res.avgSpeed, res)],
    ['Speed at landing', fmtSpeed(res.landSpeed, res)],
    ['Flight time', `${res.flightTime.toFixed(2)} s`],
    ['Launch angle', `${res.launchAngle.toFixed(1)}°`],
    ['Peak height (above release)', fmtDist(res.apexHeight, res)],
    ['Horizontal distance', fmtDist(res.horizDist, res)],
    ['Start zone', zoneText(res.zStart), 'go'],
    [res.landingKind === 'bounce' ? 'Landing (bounce) zone' : res.landingKind === 'stop' ? 'Landing (stopped) zone' : 'Flight end zone', zoneText(res.zLand), 'stop'],
    ['End zone (last seen)', zoneText(res.zEnd), 'info'],
    ['Tracked points', `${res.points.length} (${res.manual ? 'manual' : 'auto'})`],
  ];
  $('stats').innerHTML = tiles.map(([k, v, c]) => `<div class="stat"><div class="k">${k}</div><div class="v ${c || ''}">${v}</div></div>`).join('');

  const w = [];
  if (res.units !== 'm') w.push('Speeds and distances are in pixels until you set a scale.');
  else if (res.ppmSource.startsWith('the ball')) w.push('Scale is estimated from the ball’s apparent size; motion blur makes this rough. Draw a scale line for accuracy.');
  if ((+S.fps || 30) < 50 && !res.manual) w.push(`Clip is ~${S.fps} fps. 60–240 fps (slow-mo) gives much better speeds for fast balls; set the slow-motion factor if needed.`);
  if (R.autoMask && R.autoMask.frac > 0.001 && !res.manual) w.push(`Ignored ${(R.autoMask.frac * 100).toFixed(1)}% of the frame that kept moving all clip long (watermarks, tickers, crowd, flags).${S.isoView ? ' It’s tinted red on the video.' : ' Turn on “Show what the tracker sees” to view it.'}`);
  if (res.points.length < 8) w.push('Only a few positions were tracked, so numbers may be off. Trim to the throw or track it by hand.');
  if (R.cuts && R.source === 'file') w.push(`This clip cuts between cameras (${R.cuts} cut${R.cuts > 1 ? 's' : ''}). Each shot is tracked by itself. TV shots are mostly from behind the ${S.preset in BAT_GAMES ? game().by : 'thrower'}, where the speed can’t be measured; use a side-on replay played at normal speed.`);
  const size = l => median(l.map(p => p.size).filter(Boolean)), q = Math.max(2, res.points.length >> 2), grow = size(res.points.slice(-q)) / size(res.points.slice(0, q));
  if (!res.manual && res.points.length >= 8 && (grow > 1.7 || grow < 0.59)) w.push(`The ball gets ${grow > 1 ? 'bigger' : 'smaller'} along its path, so it was moving ${grow > 1 ? 'towards' : 'away from'} the camera. Its real speed was higher than this.`);
  w.push('Speeds are measured across the camera’s view. Film side-on to the throw, with the scale line at the same distance as the ball’s path.');
  if (res.part === 'hit') w.push('A ball hit towards or away from the camera reads slower than it really was, because only movement across the picture can be seen.');
  if (res.carry != null) w.push('The carry is worked out from the speed and angle off the bat, using the air set in Simulate and no spin.' + (S.preset === 'cricket' ? '' : ' Backspin off the bat can carry a real hit further.') + (res.contactHeight == null ? ' It assumes the ball was hit 0.8 m off the ground.' : ''));
  if (R.fh) w.push('Zones use the field you marked. The start point is in the air, so its field position is projected and approximate.');
  $('warnings').innerHTML = w.map(t => `<li>${t}</li>`).join('');
  drawChart(res);
  drawMinimap(res);
}

function renderHistory() {
  $('historyBox').hidden = !R.history.length;
  $('history').innerHTML = R.history.slice(0, 30).map((h, i) =>
    `<li><span>${R.history.length - i}. ${h.when.toLocaleTimeString()}</span><span>${h.zones}</span><b>${h.speed}</b></li>`).join('');
  $('noResult').hidden = true;
}

function setupCanvas(cv) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || 300, h = +cv.getAttribute('height');
  cv.width = w * dpr; cv.height = h * dpr;
  cv.style.height = h + 'px';
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}

function drawChart(res) {
  const { g, w, h } = setupCanvas($('chart'));
  const play = R.play && R.play.ball ? R.play : null; // draw both halves on one time line
  const S2 = play ? [...play.ball.series, ...play.hit.series] : res.series;
  const first = play ? play.ball : res;
  if (S2.length < 2) return;
  const conv = res.units !== 'm' ? 1 : S.units === 'mph' ? 2.23694 : S.units === 'ms' ? 1 : 3.6;
  const unit = res.units !== 'm' ? 'px/s' : S.units === 'mph' ? 'mph' : S.units === 'ms' ? 'm/s' : 'km/h';
  const t0 = S2[0].t, t1 = S2[S2.length - 1].t;
  const vmax = Math.max(...S2.map(p => p.v * conv), first.releaseSpeed * conv) * 1.15 || 1;
  const L = 40, Rr = 10, T = 28, B = 24;
  const X = t => L + (t - t0) / (t1 - t0 || 1) * (w - L - Rr);
  const Y = v => h - B - v / vmax * (h - T - B);
  g.font = font(12);
  const P = pal();
  g.strokeStyle = P.wash; g.fillStyle = P.muted; g.lineWidth = 2;
  const step = niceStep(vmax, 4);
  for (let v = 0; v <= vmax; v += step) {
    const y = Y(v);
    g.beginPath(); g.moveTo(L, y); g.lineTo(w - Rr, y); g.stroke();
    g.fillText(+v.toFixed(2), 0, y + 4);
  }
  g.fillText(unit, 0, 12);
  g.fillText('0 s', L, h - 6);
  const end = `${(t1 - t0).toFixed(2)} s`;
  g.fillText(end, w - Rr - g.measureText(end).width, h - 6);
  const line = (pts, color, width) => {
    if (pts.length < 2) return;
    g.strokeStyle = color; g.lineWidth = width; g.beginPath();
    pts.forEach((p, i) => i ? g.lineTo(X(p.t), Y(p.v * conv)) : g.moveTo(X(p.t), Y(p.v * conv)));
    g.stroke();
  };
  const start = (t, v, color) => { g.fillStyle = color; g.beginPath(); g.arc(X(t), Y(v * conv), 4, 0, Math.PI * 2); g.fill(); };
  if (play) {
    const tc = play.hit.start.t;
    g.strokeStyle = P.ink; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(X(tc), T); g.lineTo(X(tc), h - B); g.stroke(); g.setLineDash([]);
    g.fillStyle = P.ink;
    const tw = g.measureText('hit').width;
    g.fillText('hit', Math.min(w - Rr - tw, X(tc) - tw / 2), T - 6);
    line(play.ball.series, P.info, 3);
    line(play.hit.series, P.ball, 3);
    start(t0, first.releaseSpeed, P.info);
    start(tc, play.hit.releaseSpeed, P.ball);
    return;
  }
  const flightN = S2.filter(p => p.inFlight).length;
  line(S2.slice(flightN - 1), P.muted, 2);
  line(S2.slice(0, flightN), P.ball, 3);
  start(t0, res.releaseSpeed, P.go);
  if (flightN < S2.length) {
    g.strokeStyle = P.stop; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(X(S2[flightN - 1].t), T); g.lineTo(X(S2[flightN - 1].t), h - B); g.stroke(); g.setLineDash([]);
  }
}

function drawMinimap(res) {
  $('mapBox').hidden = !R.fh;
  if (!R.fh) return;
  const { g, w, h } = setupCanvas($('minimap'));
  const fw = +S.fieldW || 1, fl = +S.fieldL || 1.6;
  const pad = 22, sc = Math.min((w - 2 * pad) / fw, (h - 2 * pad) / fl);
  const ox = (w - fw * sc) / 2, oy = (h - fl * sc) / 2;
  const P = uv => ({ x: ox + uv.x * fw * sc, y: oy + uv.y * fl * sc });
  const cols = +S.cols || 3, rows = +S.rows || 3;
  const C = pal();
  g.fillStyle = C.turf; g.fillRect(ox, oy, fw * sc, fl * sc);
  if (res.zLand.c >= 0) { g.fillStyle = C.stop + '40'; g.fillRect(ox + res.zLand.c * fw * sc / cols, oy + res.zLand.r * fl * sc / rows, fw * sc / cols, fl * sc / rows); }
  g.strokeStyle = C.ink + '40'; g.lineWidth = 1; g.beginPath();
  for (let i = 1; i < cols; i++) { g.moveTo(ox + i * fw * sc / cols, oy); g.lineTo(ox + i * fw * sc / cols, oy + fl * sc); }
  for (let j = 1; j < rows; j++) { g.moveTo(ox, oy + j * fl * sc / rows); g.lineTo(ox + fw * sc, oy + j * fl * sc / rows); }
  g.stroke();
  g.strokeStyle = C.ink + 'aa'; g.strokeRect(ox, oy, fw * sc, fl * sc);
  g.fillStyle = C.muted; g.font = font(12);
  g.fillText('far', ox, oy - 6); g.fillText('near', ox, oy + fl * sc + 14);
  if (+S.fieldW && +S.fieldL) { const t = `${S.fieldW} × ${S.fieldL} m`; g.fillText(t, ox + fw * sc - g.measureText(t).width, oy - 6); }
  const mark = (z, color, hollow) => {
    if (!z.uv) return;
    const p = P({ x: Math.max(-0.05, Math.min(1.05, z.uv.x)), y: Math.max(-0.05, Math.min(1.05, z.uv.y)) });
    g.beginPath(); g.arc(p.x, p.y, 6, 0, Math.PI * 2);
    if (hollow) { g.strokeStyle = color; g.lineWidth = 2; g.stroke(); } else { g.fillStyle = color; g.fill(); }
  };
  mark(res.zStart, C.go, true);
  mark(res.zEnd, C.info, false);
  mark(res.zLand, C.stop, false);
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function exportCsv() {
  const res = R.result; if (!res) return;
  const rows = [['t_s', 'x_px', 'y_px', `speed_${res.units === 'm' ? 'm_s' : 'px_s'}`, 'phase', 'zone', 'field_x_m', 'field_y_m']];
  const parts = R.play ? [R.play.ball, R.play.hit].filter(Boolean) : [res], t0 = parts[0].points[0].t;
  for (const part of parts) part.points.forEach((p, i) => {
    const z = zoneOf(p), sp = part.series[i];
    const phase = part.part ? (part.part === 'hit' ? 'hit' : game().noun) + (sp.inFlight ? '' : '-after-bounce') : sp.inFlight ? 'flight' : 'after-landing';
    rows.push([(p.t - t0).toFixed(4), p.x.toFixed(1), p.y.toFixed(1), sp.v.toFixed(3), phase, short(z), z.m ? z.m.x.toFixed(2) : '', z.m ? z.m.y.toFixed(2) : '']);
  });
  download('throw.csv', rows.map(r => r.join(',')).join('\n'), 'text/csv');
}

function exportJson() {
  const res = R.result; if (!res) return;
  const pack = r => ({
    releaseSpeed: r.releaseSpeed, peakSpeed: r.peakSpeed, avgSpeed: r.avgSpeed, landingSpeed: r.landSpeed,
    flightTime_s: r.flightTime, launchAngle_deg: r.launchAngle, apexHeight: r.apexHeight, horizontalDistance: r.horizDist,
    startZone: r.zStart.label, landingZone: r.zLand.label, landingKind: r.landingKind, endZone: r.zEnd.label,
    landingField_m: r.zLand.m || null,
    ...(r.part === 'ball' ? { speedAtBat: r.batSpeed, timeToBat_s: r.toBat, [game().bounced.toLowerCase() + 'InFrontOfBat']: r.pitched } : {}),
    ...(r.part === 'hit' ? { contactHeight: r.contactHeight, estimatedCarry: r.carry } : {}),
    points: r.points.map(p => ({ t: p.t, x: p.x, y: p.y })),
  });
  const head = { units: res.units === 'm' ? 'm, m/s' : 'px, px/s', scaleSource: res.ppmSource };
  const out = R.play
    ? { ...head, contact: { t: R.play.hit.start.t, x: R.play.contact.x, y: R.play.contact.y }, [game().noun]: R.play.ball && pack(R.play.ball), hit: pack(R.play.hit) }
    : { ...head, ...pack(res) };
  download('throw.json', JSON.stringify(out, null, 2), 'application/json');
}

// ---------- tabs, inputs ----------
const phone = matchMedia('(max-width: 640px)');
function switchTab(name) {
  const was = R.tab;
  R.tab = name;
  const sim = name === 'sim';
  if (!sim) R.lastTab = name;
  $('measure').hidden = sim;
  document.querySelectorAll('#modeNav button').forEach(b => {
    const on = (b.dataset.mode === 'sim') === sim;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  if (sim && R.source === 'file' && !R.analyzing) video.pause();
  if (!sim) layoutStage();
  if (phone.matches && was !== name) window.scrollTo(0, 0);
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('#bottomNav button').forEach(b => {
    const on = b.dataset.go === name;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  document.body.dataset.tab = name;
  document.querySelectorAll('.panel').forEach(p => { p.hidden = p.dataset.panel !== name; });
  if (name === 'results' && R.result) renderResult();
  if (name === 'sim') refreshSim();
  setDirty();
}

function updateTrackLabels() {
  $('seedState').textContent = R.seed ? `Set at ${R.seed.mt.toFixed(2)}s` : '';
  $('trimState').textContent = (R.trimA != null || R.trimB != null) ? `${(R.trimA ?? 0).toFixed(2)}s to ${R.trimB != null ? R.trimB.toFixed(2) + 's' : 'the end'}` : '';
  $('manualState').textContent = R.manual.length ? `${R.manual.length} taps` : '';
  $('hitState').textContent = R.hitMark != null ? `Set at ${R.hitMark.toFixed(2)}s` : '';
  const n = (S.ignore || []).length;
  $('ignoreState').textContent = n ? `${n} area${n > 1 ? 's' : ''} ignored` : '';
}

function syncInputs() {
  $('presetSel').value = S.preset;
  syncRack($('presetRack'), S.preset);
  $('diamInput').value = S.diam || '';
  $('ballisticChk').checked = !!S.ballistic;
  $('batChk').checked = !!S.batting;
  document.querySelectorAll('.batgame').forEach(el => { el.hidden = !(S.preset in BAT_GAMES); });
  $('hitFix').hidden = !batting();
  $('slowInput').value = S.slow;
  $('fpsInput').value = S.fps;
  $('threshInput').value = S.thresh; $('threshVal').textContent = S.thresh;
  $('maxSizeInput').value = S.maxSize; $('maxSizeVal').textContent = S.maxSize + '%';
  $('resSel').value = S.res;
  $('scaleLen').value = S.scaleLen; $('lenUnit').value = S.lenUnit;
  $('fieldW').value = S.fieldW; $('fieldL').value = S.fieldL;
  $('zoneCols').value = S.cols; $('zoneRows').value = S.rows;
  document.querySelectorAll('#unitSeg button').forEach(b => b.classList.toggle('on', b.dataset.unit === S.units));
  updateCalibLabels();
}

function bind(id, key, parse = v => v, after = computeResult) {
  $(id).addEventListener('input', e => {
    S[key] = parse(e.target.type === 'checkbox' ? e.target.checked : e.target.value);
    save();
    syncInputs();
    if (after) after();
  });
}

function setMode(mode) {
  if (!R.vw) { flash('Load a video or open the camera first.'); return; }
  setManual(false);
  R.mode = mode; R.pending = [];
  video.pause();
  if (mode === 'scale') banner('Tap one end of the known distance.');
  if (mode === 'field') banner(`Tap corner 1 of 4: ${CORNER_NAMES[0]}.`);
  if (mode === 'seed') banner('Tap the ball.');
  if (mode === 'ignore') banner('Tap one corner of the area to ignore (watermark, scoreboard, crowd…).');
  setDirty();
}

function onTap(p) {
  const mode = R.mode;
  if (mode === 'scale') {
    R.pending.push(p);
    if (R.pending.length === 1) banner('Now tap the other end.');
    else {
      S.scale = R.pending.map(toNorm); R.pending = []; R.mode = 'none'; banner('');
      save(); updateCalibLabels(); computeResult();
    }
  } else if (mode === 'field') {
    R.pending.push(p);
    if (R.pending.length < 4) banner(`Tap corner ${R.pending.length + 1} of 4: ${CORNER_NAMES[R.pending.length]}.`);
    else {
      S.field = R.pending.map(toNorm); R.pending = []; R.mode = 'none'; banner('');
      save(); updateFieldCache(); computeResult();
    }
  } else if (mode === 'ignore') {
    R.pending.push(p);
    if (R.pending.length === 1) banner('Now tap the opposite corner.');
    else {
      const [a, b] = R.pending.map(toNorm);
      S.ignore = [...(S.ignore || []), { x0: a.x, y0: a.y, x1: b.x, y1: b.y }];
      R.pending = []; R.mode = 'none'; banner('');
      save(); updateTrackLabels();
    }
  } else if (mode === 'seed') {
    R.seed = { mt: R.source === 'file' ? video.currentTime : 0, x: p.x, y: p.y };
    R.mode = 'none'; banner(''); updateTrackLabels();
    // If the clip has been tracked already, pick out the object that was pointed at.
    if (R.raw && !R.raw.manual) {
      buildTracks();
      if (R.tracks[0] && R.tracks[0].pointed) switchTab('results');
      else flash('Nothing was followed right there. Try a frame where the ball is clear of people, or track it by hand.', 8000);
    }
  } else if (mode === 'manual') {
    R.manual.push({ mt: video.currentTime, x: p.x, y: p.y, size: 0 });
    updateTrackLabels();
    stepFrame(1);
  }
  setDirty();
}

function toVideo(e) {
  const r = stage.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * R.vw, y: (e.clientY - r.top) / r.height * R.vh };
}

function hitHandle(p) {
  if (R.tab !== 'calib') return null;
  const tol = 24 * R.vw / stage.getBoundingClientRect().width;
  const cands = [];
  (S.scale || []).forEach((n, i) => cands.push({ list: 'scale', i, d: dist(toPx(n), p) }));
  (S.field || []).forEach((n, i) => cands.push({ list: 'field', i, d: dist(toPx(n), p) }));
  const best = cands.sort((a, b) => a.d - b.d)[0];
  return best && best.d < tol ? best : null;
}

stage.addEventListener('pointerdown', e => {
  if (!R.vw) return;
  const p = toVideo(e);
  if (R.mode === 'none') {
    const h = hitHandle(p);
    if (h) { R.drag = h; stage.setPointerCapture(e.pointerId); return; }
  }
  if (R.mode !== 'none') onTap(p);
});
stage.addEventListener('pointermove', e => {
  if (!R.drag) return;
  S[R.drag.list][R.drag.i] = toNorm(toVideo(e));
  if (R.drag.list === 'field') updateFieldCache(); else updateCalibLabels();
  setDirty();
});
const endDrag = () => { if (R.drag) { R.drag = null; save(); computeResult(); } };
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);

// ---------- wiring ----------
// Live throws have no stored tracks to work from, so they're only measured again.
const rebuild = () => (R.raw ? buildTracks() : computeResult());
$('presetSel').innerHTML = PRESETS.map(([id, name]) => `<option value="${id}">${name}</option>`).join('');
buildRack($('presetRack'), $('presetSel'));
$('presetSel').addEventListener('change', e => {
  const p = PRESETS.find(x => x[0] === e.target.value);
  // Until a line is drawn, suggest this game's own pitch length.
  if (!S.scale && p[0] in BAT_GAMES) { S.scaleLen = BAT_GAMES[p[0]].len; S.lenUnit = 'm'; }
  S.preset = p[0]; S.diam = p[2]; S.ballistic = p[3];
  save(); syncInputs(); rebuild();
});
bind('diamInput', 'diam', v => +v || 0);
bind('ballisticChk', 'ballistic', v => !!v);
bind('slowInput', 'slow', v => Math.max(1, +v || 1), () => { R.tracks.forEach(t => { if (R.source === 'file') t.slow = S.slow; }); rebuild(); });
bind('fpsInput', 'fps', v => Math.max(1, +v || 30), null);
bind('threshInput', 'thresh', v => +v, null);
bind('maxSizeInput', 'maxSize', v => +v, null);
bind('resSel', 'res', v => +v, null);
bind('scaleLen', 'scaleLen', v => +v || 0);
bind('lenUnit', 'lenUnit');
bind('fieldW', 'fieldW', v => v === '' ? '' : +v, () => { setDirty(); computeResult(); });
bind('fieldL', 'fieldL', v => v === '' ? '' : +v, () => { setDirty(); computeResult(); });
bind('zoneCols', 'cols', v => Math.max(1, Math.min(12, +v || 3)), () => { setDirty(); computeResult(); });
bind('zoneRows', 'rows', v => Math.max(1, Math.min(12, +v || 3)), () => { setDirty(); computeResult(); });

$('lenChips').innerHTML = LEN_CHIPS.map(([n, m]) => `<button data-m="${m}">${n}, ${m} m</button>`).join('');
$('lenChips').addEventListener('click', e => {
  const m = e.target.dataset.m; if (!m) return;
  S.scaleLen = +m; S.lenUnit = 'm'; save(); syncInputs(); computeResult();
});

document.querySelectorAll('#unitSeg button').forEach(b => b.addEventListener('click', () => {
  S.units = b.dataset.unit; save(); syncInputs(); renderResult(); renderHistory(); setDirty();
}));
document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
document.querySelectorAll('#modeNav button').forEach(b => b.addEventListener('click', () => { switchTab(b.dataset.mode === 'sim' ? 'sim' : R.lastTab); window.scrollTo(0, 0); }));
document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.go)));
$('btnPoint').addEventListener('click', () => { switchTab('track'); setMode('seed'); });
$('btnToSim').addEventListener('click', () => { switchTab('sim'); simFromVideo(); window.scrollTo(0, 0); });

$('btnCamera').addEventListener('click', startCamera);
$('fileInput').addEventListener('change', e => { const f = e.target.files[0]; if (f) { loadSrc(URL.createObjectURL(f)); switchTab('track'); } e.target.value = ''; });
$('btnLink').addEventListener('click', () => { $('linkForm').hidden = !$('linkForm').hidden; if (!$('linkForm').hidden) $('linkInput').focus(); });
$('btnDemo').addEventListener('click', () => makeDemo('throw'));
$('btnDemoHit').addEventListener('click', () => makeDemo('batting'));
$('linkForm').addEventListener('submit', async e => {
  e.preventDefault();
  const url = $('linkInput').value.trim();
  if (!url) return;
  banner('Fetching video link…');
  try {
    // iPhones may have to copy the whole video, so ask for a smaller one.
    const r = await fetch('/api/resolve?url=' + encodeURIComponent(url) + (APPLE ? '&max=720' : ''));
    const j = await r.json();
    banner('');
    if (!j.ok) { flash(j.error || 'Couldn’t load that link.', 10000); return; }
    loadSrc(j.src);
    $('linkForm').hidden = true;
    switchTab('track');
  } catch {
    // No local server (opened as a file?) — try loading directly; frames are readable only if the host allows CORS.
    banner('');
    loadSrc(url, true);
  }
});

$('btnPlay').addEventListener('click', () => { if (video.paused) { video.playbackRate = S.rate; video.play(); } else video.pause(); });
video.addEventListener('play', () => { $('btnPlay').classList.add('playing'); $('btnPlay').setAttribute('aria-label', 'Pause'); });
video.addEventListener('pause', () => { $('btnPlay').classList.remove('playing'); $('btnPlay').setAttribute('aria-label', 'Play'); setDirty(); });
$('btnPrev').addEventListener('click', () => stepFrame(-1));
$('btnNext').addEventListener('click', () => stepFrame(1));
const syncRate = () => document.querySelectorAll('#rateSeg button').forEach(b => {
  const on = +b.dataset.r === S.rate;
  b.classList.toggle('on', on);
  if (on) $('btnRate').textContent = b.textContent;
});
$('btnRate').addEventListener('click', () => $('btnRate').setAttribute('aria-expanded', $('stageWrap').classList.toggle('rates')));
$('rateSeg').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  S.rate = +b.dataset.r; save(); syncRate();
  if (!R.analyzing) video.playbackRate = S.rate;
});
syncRate();
const bindChk = (id, key, after) => {
  $(id).checked = !!S[key];
  $(id).addEventListener('change', e => { S[key] = e.target.checked; save(); if (after) after(); setDirty(); });
};
bindChk('isoChk', 'isoView', () => { if (!S.isoView) R.isoImage = null; });
bindChk('stabChk', 'stabilize');
bindChk('autoChk', 'autoTrack');
bindChk('batChk', 'batting', () => { syncInputs(); rebuild(); });
for (const id of ['partSeg', 'reading']) $(id).addEventListener('click', e => { const b = e.target.closest('button'); if (b) { R.part = b.dataset.part; computeResult(); } });
$('btnHitMark').addEventListener('click', () => {
  if (R.source !== 'file') { flash('Open a clip first.'); return; }
  video.pause();
  R.hitMark = video.currentTime;
  updateTrackLabels();
  if (!R.raw) return;
  R.part = 'hit';
  buildTracks();
  if (R.play) switchTab('results'); else flash('No ball was tracked leaving the bat just after that. Check the moment, or track it by hand.', 8000);
});
$('btnClearHit').addEventListener('click', () => { R.hitMark = null; updateTrackLabels(); rebuild(); });
$('btnIgnore').addEventListener('click', () => setMode('ignore'));
$('btnClearIgnore').addEventListener('click', () => { S.ignore = []; save(); updateTrackLabels(); setDirty(); });
let scrubbing = false;
$('scrub').addEventListener('input', e => { scrubbing = true; if (video.duration) video.currentTime = e.target.value / 1000 * video.duration; });
$('scrub').addEventListener('change', () => { scrubbing = false; });
const onTime = () => {
  if (R.source !== 'file') return;
  $('timeLabel').textContent = video.currentTime.toFixed(2) + 's';
  if (!scrubbing && isFinite(video.duration) && video.duration) $('scrub').value = Math.round(video.currentTime / video.duration * 1000);
  setDirty();
};
video.addEventListener('timeupdate', onTime);
video.addEventListener('seeked', onTime);

$('btnScale').addEventListener('click', () => setMode('scale'));
$('btnField').addEventListener('click', () => setMode('field'));
$('btnClearCal').addEventListener('click', () => { S.scale = null; S.field = null; save(); updateFieldCache(); computeResult(); setDirty(); });
$('btnSeed').addEventListener('click', () => setMode('seed'));
$('btnTrimA').addEventListener('click', () => { R.trimA = video.currentTime; if (R.trimB != null && R.trimB <= R.trimA) R.trimB = null; updateTrackLabels(); });
$('btnTrimB').addEventListener('click', () => { R.trimB = video.currentTime; if (R.trimA != null && R.trimA >= R.trimB) R.trimA = null; updateTrackLabels(); });
$('btnAnalyze').addEventListener('click', analyze);
$('btnCancel').addEventListener('click', () => { R.cancel = true; });
$('btnManual').addEventListener('click', () => setManual(R.mode !== 'manual'));
$('btnUndo').addEventListener('click', async () => {
  const p = R.manual.pop();
  if (p) await seekTo(p.mt);
  updateTrackLabels(); setDirty();
});
$('btnManualDone').addEventListener('click', () => {
  if (R.manual.length < 3) { flash('Tap the ball on at least 3 frames (6+ is better).'); return; }
  setManual(false);
  R.raw = { manual: [...R.manual].sort((a, b) => a.mt - b.mt) };
  buildTracks();
  switchTab('results');
});
$('btnTrackPrev').addEventListener('click', () => { if (R.tracks.length) { R.trackIdx = (R.trackIdx - 1 + R.tracks.length) % R.tracks.length; computeResult(); } });
$('btnTrackNext').addEventListener('click', () => { if (R.tracks.length) { R.trackIdx = (R.trackIdx + 1) % R.tracks.length; computeResult(); } });
$('btnCsv').addEventListener('click', exportCsv);
$('btnJson').addEventListener('click', exportJson);
$('btnLive').addEventListener('click', () => (R.live ? stopLive() : startLive()));
$('btnRecord').addEventListener('click', toggleRecord);
$('btnFlip').addEventListener('click', () => { R.facing = R.facing === 'environment' ? 'user' : 'environment'; startCamera(); });
window.addEventListener('resize', () => { layoutStage(); if (R.result) renderResult(); });

// "Open on your phone" card when viewed on the computer; camera hint when not on HTTPS.
(async () => {
  let info = null;
  try { info = await (await fetch('/api/info')).json(); } catch { }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const urls = info ? info.ips.map(ip => `https://${ip}:${info.httpsPort}`) : [];
  if (info && local && urls.length) {
    $('phoneCard').hidden = false;
    $('phoneLinks').innerHTML = urls.map(u => `<a href="${u}">${u}</a>`).join('');
    const tryQr = () => {
      if (window.QRCode) new window.QRCode($('qr'), { text: urls[0], width: 96, height: 96, correctLevel: window.QRCode.CorrectLevel.M });
      else setTimeout(tryQr, 500);
    };
    tryQr();
  }
  if (!window.isSecureContext) {
    $('secureWarn').hidden = false;
    $('secureWarn').innerHTML = `Camera needs the secure address${urls.length ? `: <a href="${urls[0]}">${urls[0]}</a>` : ' (https://…:8443)'}. Upload and links work here.`;
  }
})();

window.throwTracker = { S, R }; // handy for debugging from the console

syncInputs();
layoutStage();
loop();
onThemeChange(() => { if (R.result) renderResult(); });
initSim({
  getTracked: () => R.result,
  getVideo: () => (R.source === 'file' && isFinite(video.duration) && video.duration > 0 ? { duration: video.duration } : null),
  getPreset: () => S.preset,
  getSpeedUnit: () => S.units,
});
