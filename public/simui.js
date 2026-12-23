// "Simulate" tab: place + weather + altitude -> air density -> drag-model flight, with graphs,
// equations, a height-at-time query, per-factor explanations and what-if comparisons.
import { OBJECTS, RHO_STD, G_STD, P_STD, SPIN_TILT, satVap, airDensity, gravity, pressureAt, stdPressure, viscosity, precipitation, magnusCL, simulate, stateAt } from './sim.js';
import { pal, font, isDark, onThemeChange } from './theme.js';
import { BALLS, buildRack, syncRack } from './balls.js';
import { drawScene, drawAltitude, armSpeed, niceStep, ALT_MIN, ALT_MAX } from './scene.js';

const $ = id => document.getElementById(id);

const OBJ_NAMES = {
  cricket: 'Cricket ball', baseball: 'Baseball', softball: 'Softball', tennis: 'Tennis ball', soccer: 'Soccer ball / football',
  amfootball: 'American football (spiral)', rugby: 'Rugby ball (spiral)', basketball: 'Basketball', volleyball: 'Volleyball',
  golf: 'Golf ball', vortex: 'Vortex / howler', frisbee: 'Frisbee / disc', other: 'Other object',
};
const DIST = {
  m: [1, 'm'], ft: [3.28084, 'ft'], yd: [1.09361, 'yd'], cm: [100, 'cm'], in: [39.3701, 'in'],
  km: [0.001, 'km'], mi: [0.000621371, 'mi'], pitch: [1 / 20.12, 'pitches'], field: [1 / 91.44, 'fields'],
};
const SPEED = { kmh: [3.6, 'km/h'], mph: [2.23694, 'mph'], ms: [1, 'm/s'] };
// [rpm, spin type, what it is]
const TYPICAL_SPIN = {
  cricket: [1800, 'curveL', 'a spinner’s delivery (fast bowlers’ swing comes from the seam, roughly like sidespin)'],
  baseball: [2300, 'back', 'a four-seam fastball'], softball: [1200, 'back', 'a fastpitch rise ball'],
  tennis: [2500, 'top', 'a topspin forehand'], soccer: [600, 'curveR', 'a curling free kick'],
  amfootball: [600, 'gyro', 'a tight spiral'], rugby: [500, 'gyro', 'a spiral pass'],
  basketball: [150, 'back', 'a jump shot'], volleyball: [300, 'top', 'a topspin serve'],
  golf: [2700, 'back', 'a driver shot'], vortex: [0, 'gyro', 'a vortex (stabilised by its tail)'],
  frisbee: [0, 'none', 'a disc (its lift is set by C_L instead)'], other: [0, 'none', 'no typical spin'],
};
// How much water a soaked object absorbs (fraction of mass).
const WET = { cricket: 0.03, baseball: 0.03, softball: 0.03, tennis: 0.10, soccer: 0.03, amfootball: 0.02, rugby: 0.04, basketball: 0.01, volleyball: 0.02, golf: 0, vortex: 0, frisbee: 0, other: 0.01 };
// Rough launch speeds in km/h for [an easy throw, a strong amateur, a top-level player].
const TYPICAL_SPEED = {
  cricket: [70, 115, 145], baseball: [65, 115, 155], softball: [50, 80, 110], tennis: [80, 140, 200], soccer: [45, 80, 115],
  amfootball: [40, 70, 90], rugby: [30, 50, 70], basketball: [20, 30, 45], volleyball: [40, 75, 115], golf: [130, 210, 280],
  vortex: [45, 80, 110], frisbee: [40, 70, 110], other: [30, 60, 100],
};
const WMO = c => c == null ? '' : c === 0 ? 'clear sky' : c <= 3 ? 'partly cloudy' : c <= 48 ? 'fog' : c <= 57 ? 'drizzle' : c <= 67 ? 'rain' : c <= 77 ? 'snow' : c <= 82 ? 'rain showers' : c <= 86 ? 'snow showers' : 'thunderstorm';

const PLACES = [
  { name: 'Standard sea level', why: 'The conditions textbooks use: 15 °C, 1013 hPa, dry and still.', alt: 0, T: 15, rh: 0, lat: 45 },
  { name: 'Dead Sea', why: 'The lowest land on Earth. Pressure is up around 1065 hPa, though the heat cancels some of it.', alt: -430, T: 32, rh: 35, lat: 31.5 },
  { name: 'Mumbai in the monsoon', why: 'Hot and very humid, at sea level.', alt: 14, T: 29, rh: 88, lat: 19.1 },
  { name: 'London in winter', why: 'Cold air at sea level is about as thick as it gets for most games.', alt: 11, T: 5, rh: 85, lat: 51.5 },
  { name: 'Dubai in summer', why: 'The heat thins the air a lot, even at sea level.', alt: 5, T: 42, rh: 45, lat: 25.2 },
  { name: 'Sydney Cricket Ground', why: 'Mild and near the coast, so close to standard.', alt: 40, T: 22, rh: 60, lat: -33.9 },
  { name: 'Coors Field, Denver', why: 'A mile up, and known for its home runs.', alt: 1609, T: 20, rh: 35, lat: 39.7 },
  { name: 'Johannesburg', why: 'Cricket and rugby are played here at about 1750 m.', alt: 1753, T: 18, rh: 50, lat: -26.2 },
  { name: 'Estadio Azteca, Mexico City', why: 'Jumping records tumbled at this city’s 1968 Olympics.', alt: 2240, T: 18, rh: 50, lat: 19.3 },
  { name: 'La Paz, Bolivia', why: 'One of the highest big stadiums in the world, with a third less air.', alt: 3640, T: 10, rh: 50, lat: -16.5 },
  { name: 'Top of Everest', why: 'A third of the pressure at sea level, and bitterly cold.', alt: 8849, T: -27, rh: 50, lat: 28.0 },
  { name: 'McMurdo Station, Antarctica', why: 'Polar cold thickens the air, and gravity is strongest near the poles.', alt: 10, T: -25, rh: 70, lat: -77.8 },
  { name: 'The Moon', why: 'No air, and a sixth of the gravity.', special: { rho: 0, g: 1.62 } },
  { name: 'Mars', why: 'Very little air, and 38% of the gravity.', special: { rho: 0.020, g: 3.71 } },
];

let api = null;
const C = {
  name: 'Standard sea level', lat: 45, lon: null, siteElev: 0, alt: 0, live: false, hourly: null, current: null, nowHour: 12,
  hour: 12, refHour: 12, T: 15, rh: 50, p: P_STD, wind: 0, windFrom: 0, heading: 0, lapse: true, weather: '', tz: '',
  rain: 0, snow: 0,
};
const L = { v0: 30, angle: 35, h0: 1.8, obj: 'cricket', ...OBJECTS.cricket, spin: { rpm: 0, type: 'none', tilt: 0 }, wet: null,
  src: 'custom', custom: null, gen: null }; // src: where the speed comes from; custom: your values, kept while the video's are in use; gen: random range (m/s)
const V = { distUnit: 'm', chart: 'path', overlay: null, cursor: null, tSim: null, rate: 1, aiming: false };
const play = { t: null, on: false, last: 0 }; // simulated-flight replay; its speed is separate from the clip's
const state = {};

function load() {
  try {
    const s = JSON.parse(localStorage.getItem('throwTrackerSim') || '{}');
    Object.assign(C, s.C || {}, { live: false, hourly: null, current: null });
    Object.assign(L, s.L || {});
    if (!L.spin) L.spin = { rpm: 0, type: 'none', tilt: 0 };
    if (s.distUnit) V.distUnit = s.distUnit;
    if (s.rate > 0) V.rate = s.rate;
    if (L.src === 'video') restoreCustom(); // no clip is loaded yet
  } catch { }
}
function save() {
  try {
    const { hourly, current, ...c } = C;
    localStorage.setItem('throwTrackerSim', JSON.stringify({ C: c, L, distUnit: V.distUnit, rate: V.rate }));
  } catch { }
}

// ---------- formatting ----------
function fmtD(m, unit = V.distUnit) {
  const [f, u] = DIST[unit];
  const v = m * f, a = Math.abs(v);
  const dec = a >= 1000 ? 0 : a >= 100 ? 1 : a >= 10 ? 1 : a >= 1 || ['m', 'ft', 'yd', 'cm', 'in'].includes(unit) ? 2 : 3;
  return `${v.toFixed(dec)} ${u}`;
}
const spdU = () => SPEED[api.getSpeedUnit()] || SPEED.kmh;
const fmtS = mps => `${(mps * spdU()[0]).toFixed(1)} ${spdU()[1]}`;
const esc = s => String(s).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
// Formulas are written as plain text; this sets their subscripts and powers of ten.
const maths = h => h.replace(/_([A-Za-z]+(?:,[xyz])?)/g, '<sub>$1</sub>').replace(/(\d)e([+-]\d+)/g, (_, d, p) => `${d} × 10<sup>${+p < 0 ? '−' : ''}${Math.abs(p)}</sup>`);
const pct = (a, b) => (a / b - 1) * 100;
const signed = (v, s) => (v >= 0 ? '+' : '−') + s;
const clockStr = h => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; };

// ---------- conditions ----------
const swing = h => 5 * Math.cos(2 * Math.PI * (h - 15) / 24); // typical ±5 °C daily cycle, warmest ~15:00

// Weather at the site's ground level at the chosen time of day.
function siteAt(hour) {
  if (C.live && C.hourly) {
    const H = C.hourly, i = Math.max(0, Math.min(H.time.length - 1, Math.round(hour)));
    const wet = { rain: (H.rain[i] || 0) + (H.showers[i] || 0), snow: H.snowfall[i] || 0 };
    if (C.current && Math.abs(hour - C.nowHour) < 0.5) return { ...C.current, ...wet };
    return { T: H.temperature_2m[i], rh: H.relative_humidity_2m[i], p: H.surface_pressure[i], wind: H.wind_speed_10m[i], windFrom: H.wind_direction_10m[i], ...wet };
  }
  // Manual values apply at refHour; other hours follow a daily cycle with constant dew point.
  const T = C.T + swing(hour) - swing(C.refHour);
  const pv = C.rh / 100 * satVap(C.T);
  return { T, rh: Math.min(100, pv / satVap(T) * 100), p: C.p, wind: C.wind, windFrom: C.windFrom, rain: C.rain, snow: C.snow };
}

function envFrom(site, alt = C.alt) {
  const dh = alt - C.siteElev;
  const T = site.T - (C.lapse ? 0.0065 * dh : 0);
  const p = pressureAt(alt, C.siteElev, site.p, site.T);
  const rel = (site.windFrom + 180 - C.heading) * Math.PI / 180;
  return {
    T, p, rh: site.rh, rho: airDensity(T, p, site.rh), g: gravity(C.lat, alt),
    wind: site.wind, wx: site.wind * Math.cos(rel), wz: site.wind * Math.sin(rel),
    rain: site.rain || 0, snow: site.snow || 0,
    // snowfall in cm/h ≈ water mm/h × 0.7
    precip: precipitation(site.rain || 0, (site.snow || 0) * 10 / 7),
  };
}
const currentEnv = () => envFrom(siteAt(C.hour));
const isWet = env => (env.rain || 0) > 0 || (env.snow || 0) > 0;
const wetFrac = env => L.wet != null ? L.wet / 100 : isWet(env) ? WET[L.obj] || 0 : 0;
const objNow = (env = state.env) => ({ m: L.m, d: L.d, cd: L.cd, cl: L.cl, wet: env ? wetFrac(env) : 0 });
const spinNow = () => ({ rpm: L.spin.type === 'none' ? 0 : L.spin.rpm, tilt: L.spin.type === 'custom' ? L.spin.tilt : SPIN_TILT[L.spin.type] || 0, gyro: L.spin.type === 'gyro' });
const launchNow = (spin = spinNow()) => ({ v0: L.v0, angle: L.angle, h0: L.h0, spin });
const quick = (env, launch = launchNow()) => simulate(launch, objNow(env), env, { dt: 0.001, sampleEvery: 0.02 });

// ---------- main run ----------
let pending = 0;
function schedule() {
  if (pending) return;
  pending = requestAnimationFrame(() => { pending = 0; run(); });
}

function run() {
  const env = currentEnv();
  state.env = env;
  state.sim = simulate(launchNow(), objNow(env), env);
  state.vac = simulate(launchNow(), objNow(env), { ...env, rho: 0, wx: 0, wz: 0, precip: [] });
  state.noSpin = spinNow().rpm > 0 && !spinNow().gyro ? simulate(launchNow({ rpm: 0 }), objNow(env), env) : null;
  if (play.t != null) play.t = Math.min(play.t, state.sim.flightTime);
  syncInputs();
  syncSpeed();
  syncReplay();
  renderAir();
  renderFinals();
  renderFlight();
  renderEquations();
  renderFactors();
  renderWhatIfs();
  updateTRange();
  if (!$('tAnswer').hidden) answerT();
  drawGauge();
  drawChart();
  save();
}

// ---------- inputs ----------
function syncInputs() {
  const site = siteAt(C.hour), act = document.activeElement;
  const set = (id, v) => { if ($(id) !== act) $(id).value = v; };
  set('altInput', C.alt);
  $('altVal').textContent = `${Math.round(C.alt)} m${C.alt < 0 ? ' (below sea level)' : ''}`;
  set('hourInput', C.hour);
  $('hourVal').textContent = clockStr(C.hour) + (C.live ? ' local' : '') + (C.live && Math.abs(C.hour - C.nowHour) < 0.5 ? ' (now)' : '');
  set('tempInput', +site.T.toFixed(1));
  set('rhInput', Math.round(site.rh));
  set('presInput', +site.p.toFixed(1));
  set('latInput', +C.lat.toFixed(2));
  set('windInput', +site.wind.toFixed(1));
  set('windDirInput', Math.round(site.windFrom));
  set('headingInput', Math.round(C.heading));
  set('rainInput', +(site.rain || 0).toFixed(1));
  set('snowInput', +(site.snow || 0).toFixed(2));
  set('rpmInput', L.spin.rpm);
  $('spinType').value = L.spin.type;
  set('tiltInput', L.spin.type === 'custom' ? L.spin.tilt : SPIN_TILT[L.spin.type] ?? 0);
  $('tiltInput').disabled = L.spin.type !== 'custom';
  $('rpmInput').disabled = L.spin.type === 'none';
  if ($('wetInput') !== act) $('wetInput').value = L.wet != null ? L.wet : '';
  $('wetInput').placeholder = `auto (${(wetFrac(currentEnv()) * 100).toFixed(1)}%)`;
  $('lapseChk').checked = C.lapse;
  const f = spdU();
  document.querySelectorAll('.spdUnit').forEach(e => { e.textContent = f[1]; });
  set('v0Input', +(L.v0 * f[0]).toFixed(1));
  set('angInput', +L.angle.toFixed(1));
  set('angRange', L.angle);
  $('angVal').textContent = `${+L.angle.toFixed(1)}°`;
  set('h0Input', +L.h0.toFixed(2));
  $('simObjSel').value = L.obj;
  syncRack($('simRack'), L.obj);
  set('massInput', +(L.m * 1000).toFixed(1));
  set('diaInput', +(L.d * 100).toFixed(2));
  set('cdInput', L.cd);
  set('clInput', L.cl);
  $('distUnit').value = V.distUnit;
}

// Editing weather by hand switches off live data, keeping the values you typed.
function editWeather(key, v) {
  if (C.live) {
    const site = siteAt(C.hour);
    Object.assign(C, { T: site.T, rh: site.rh, p: site.p, wind: site.wind, windFrom: site.windFrom, rain: site.rain, snow: site.snow, live: false, refHour: C.hour });
    $('placeState').textContent = `${C.name}, with your own weather`;
  } else if (key === 'T' || key === 'rh') C.refHour = C.hour;
  C[key] = v;
  schedule();
}

// ---------- location & weather (Open-Meteo, no key needed) ----------
async function searchPlace(q) {
  $('placeState').textContent = 'Searching…';
  $('placeResults').innerHTML = '';
  try {
    const j = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en&format=json`)).json();
    const res = j.results || [];
    $('placeState').textContent = res.length ? 'Pick one:' : 'No places found.';
    $('placeResults').innerHTML = res.map((r, i) => `<li><button data-i="${i}">${esc([r.name, r.admin1, r.country].filter(Boolean).join(', '))} <span>${Math.round(r.elevation ?? 0)} m</span></button></li>`).join('');
    $('placeResults').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      const r = res[+b.dataset.i];
      $('placeResults').innerHTML = '';
      loadPlace({ name: [r.name, r.country].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude, elevation: r.elevation });
    };
  } catch {
    $('placeState').textContent = 'Couldn’t search (no internet?). You can still type the conditions in below.';
  }
}

async function loadPlace(pl) {
  $('placeState').textContent = `Getting weather for ${pl.name}…`;
  C.name = pl.name; C.lat = pl.lat; C.lon = pl.lon;
  try {
    const q = 'temperature_2m,relative_humidity_2m,surface_pressure,wind_speed_10m,wind_direction_10m,rain,showers,snowfall';
    const j = await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${pl.lat}&longitude=${pl.lon}&current=${q},pressure_msl,weather_code,is_day&hourly=${q}&wind_speed_unit=ms&timezone=auto&forecast_days=1`)).json();
    if (!j.current) throw new Error('no data');
    const cur = j.current, tm = cur.time.split('T')[1].split(':');
    C.siteElev = j.elevation ?? pl.elevation ?? 0;
    C.alt = C.siteElev;
    C.hourly = j.hourly;
    C.current = { T: cur.temperature_2m, rh: cur.relative_humidity_2m, p: cur.surface_pressure, wind: cur.wind_speed_10m, windFrom: cur.wind_direction_10m };
    C.nowHour = Math.round((+tm[0] + +tm[1] / 60) * 2) / 2 % 24;
    C.hour = C.refHour = C.nowHour;
    Object.assign(C, C.current, { live: true, tz: j.timezone_abbreviation || j.timezone || '', weather: WMO(cur.weather_code), mslp: cur.pressure_msl });
    $('placeState').textContent = `${pl.name}, weather right now: ${C.weather}`;
  } catch {
    C.live = false; C.hourly = null; C.current = null;
    if (pl.elevation != null) { C.siteElev = C.alt = pl.elevation; C.p = stdPressure(pl.elevation); }
    $('placeState').textContent = `Couldn’t get live weather for ${pl.name}. These are typical values, which you can change.`;
  }
  V.overlay = null;
  schedule();
}

function useMyLocation() {
  if (!navigator.geolocation) { $('placeState').textContent = 'Location isn’t available in this browser.'; return; }
  $('placeState').textContent = 'Finding you…';
  navigator.geolocation.getCurrentPosition(
    pos => loadPlace({ name: 'Your location', lat: pos.coords.latitude, lon: pos.coords.longitude, elevation: pos.coords.altitude }),
    err => { $('placeState').textContent = 'Couldn’t get your location: ' + err.message; },
    { enableHighAccuracy: false, timeout: 15000 });
}

// ---------- altitude meter ----------
function drawGauge() {
  const cv = $('altGauge'), dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = w > 340 ? 290 : 240;
  if (!w) return;
  cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + 'px';
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  cv._toAlt = drawAltitude(g, w, h, { alt: C.alt, dark: isDark() });
}

// ---------- rendering ----------
function tiles(el, list) {
  $(el).innerHTML = list.map(([k, v, c]) => `<div class="stat"><div class="k">${k}</div><div class="v ${c || ''}">${v}</div></div>`).join('');
}

function windText(env) {
  if (env.wind < 0.05) return 'calm';
  const along = Math.abs(env.wx) < 0.05 ? '' : `${Math.abs(env.wx).toFixed(1)} m/s ${env.wx >= 0 ? 'tailwind' : 'headwind'}`;
  const cross = Math.abs(env.wz) < 0.05 ? '' : `${Math.abs(env.wz).toFixed(1)} m/s from the ${env.wz > 0 ? 'left' : 'right'}`;
  return [along, cross].filter(Boolean).join(', ');
}

function renderAir() {
  const e = state.env, s = state.sim;
  const Re = e.rho * L.v0 * L.d / viscosity(e.T);
  tiles('airStats', [
    ['Air density ρ', `${e.rho.toFixed(3)} kg/m³`],
    ['Compared with standard air', `${signed(pct(e.rho, RHO_STD), Math.abs(pct(e.rho, RHO_STD)).toFixed(1))}%`, e.rho < RHO_STD ? 'go' : 'stop'],
    ['Pressure at altitude', `${e.p.toFixed(1)} hPa`],
    ['Temperature at altitude', `${e.T.toFixed(1)} °C`],
    ['Humidity', `${Math.round(e.rh)}%`],
    ['Gravity g', `${e.g.toFixed(4)} m/s²`],
    ['Wind on the throw', windText(e)],
    ['Terminal velocity', isFinite(s.terminal) ? fmtS(s.terminal) : '∞ (no air)'],
    ['Reynolds number', e.rho > 0 ? maths(Re.toExponential(2)) : 'none'],
    ['Rain and snow', isWet(e) ? `${e.rain.toFixed(1)} mm/h rain${e.snow ? `, ${e.snow.toFixed(1)} cm/h snow` : ''}, ball ${(wetFrac(e) * 100).toFixed(1)}% heavier` : 'dry'],
    ['Spin', spinNow().rpm > 0 ? `${spinNow().rpm} rpm ${L.spin.type === 'gyro' ? 'spiral' : `(factor ${s.spinParam.toFixed(3)}, lift ${s.magnusCL0.toFixed(3)})`}` : 'none'],
    ['Where and when', `${esc(C.name)}, ${clockStr(C.hour)}${C.live && C.weather ? ', ' + C.weather : ''}`],
  ]);
}

function renderFinals() {
  const s = state.sim;
  $('fTime').textContent = `${s.flightTime.toFixed(2)} s`;
  $('fPath').textContent = fmtD(s.pathLength);
  $('fRange').textContent = fmtD(s.range);
  $('fApex').textContent = fmtD(s.apex.y);
  const all = m => ['m', 'ft', 'yd', 'in'].filter(u => u !== V.distUnit).map(u => fmtD(m, u)).join(', ');
  $('finalsAll').innerHTML = `Distance: ${all(s.range)}<br>Highest: ${all(s.apex.y)}<br>Through the air: ${all(s.pathLength)}`;
}

function renderFlight() {
  const s = state.sim, v = state.vac, th = L.angle * Math.PI / 180, m = L.m;
  const ke0 = 0.5 * m * L.v0 * L.v0 + m * state.env.g * L.h0;
  const peakDrag = Math.max(...s.samples.map(p => p.fd));
  tiles('flightStats', [
    ['Launch velocity', fmtS(L.v0)],
    ['Forward / upward', `${fmtS(L.v0 * Math.cos(th))} / ${fmtS(L.v0 * Math.sin(th))}`],
    ['Launch angle', `${L.angle.toFixed(1)}°`],
    ['Max velocity', `${fmtS(s.vmax.v)} at ${s.vmax.t.toFixed(2)} s`],
    ['Slowest (near the top)', `${fmtS(s.vmin.v)} at ${s.vmin.t.toFixed(2)} s`],
    ['Landing speed', fmtS(s.landSpeed), 'stop'],
    ['Time in the air', `${s.flightTime.toFixed(3)} s`],
    ['Time to highest point', `${s.apex.t.toFixed(3)} s`],
    ['Highest point is', `${fmtD(s.apex.x)} out`],
    ['Impact angle', `${s.impactAngle.toFixed(1)}° below horizontal`],
    ['Sideways drift (wind)', Math.abs(s.drift) < 0.005 ? 'none' : `${fmtD(Math.abs(s.drift))} ${s.drift > 0 ? 'right' : 'left'}`],
    ['Peak air drag', `${peakDrag.toFixed(2)} N (${(peakDrag / (m * state.env.g)).toFixed(2)}× its weight)`],
    ['Energy taken by drag', `${s.dragLoss.toFixed(1)} J (${(s.dragLoss / ke0 * 100).toFixed(0)}%)`],
    ['With no air it would land', `${fmtD(v.range)} (${signed(v.range - s.range, fmtD(Math.abs(v.range - s.range)))})`, 'info'],
    ...(state.noSpin ? [
      ['Spin changes landing by', signed(s.range - state.noSpin.range, fmtD(Math.abs(s.range - state.noSpin.range))), s.range >= state.noSpin.range ? 'go' : 'stop'],
      ['Spin changes peak by', signed(s.apex.y - state.noSpin.apex.y, fmtD(Math.abs(s.apex.y - state.noSpin.apex.y)))],
      ['Curve from spin', `${fmtD(Math.abs(s.drift - state.noSpin.drift))} ${s.drift - state.noSpin.drift >= 0 ? 'right' : 'left'}`],
      ['Peak Magnus force', `${Math.max(...s.samples.map(p => p.fm)).toFixed(2)} N`],
    ] : []),
    ...(isWet(state.env) ? [['Peak rain/snow impact force', `${Math.max(...s.samples.map(p => p.fp)).toFixed(3)} N`]] : []),
  ]);
}

// Least-squares polynomial with raw (un-centred) coefficients, via x scaled to [0,1].
function fitPoly(xs, ys, deg) {
  const X = Math.max(...xs.map(Math.abs)) || 1, n = deg + 1;
  const M = Array.from({ length: n }, () => new Array(n + 1).fill(0));
  xs.forEach((x, i) => {
    const u = x / X, p = [1];
    for (let k = 1; k < 2 * n; k++) p[k] = p[k - 1] * u;
    for (let r = 0; r < n; r++) { for (let c = 0; c < n; c++) M[r][c] += p[r + c]; M[r][n] += p[r] * ys[i]; }
  });
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const coef = M.map((row, i) => row[n] / row[i] / Math.pow(X, i));
  const at = x => coef.reduce((s, c, k) => s + c * Math.pow(x, k), 0);
  const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
  const ssr = ys.reduce((s, y, i) => s + (y - at(xs[i])) ** 2, 0), sst = ys.reduce((s, y) => s + (y - mean) ** 2, 0) || 1;
  return { coef, at, r2: 1 - ssr / sst };
}

const num = (v, d = 4) => {
  if (v === 0) return '0';
  const a = Math.abs(v);
  return a >= 0.001 && a < 1e5 ? v.toFixed(Math.max(0, d - Math.floor(Math.log10(a)) - 1)) : v.toExponential(3);
};
function polyText(coef, x = 'x') {
  return coef.map((c, k) => {
    const term = k === 0 ? num(Math.abs(c)) : `${num(Math.abs(c))}·${x}${k > 1 ? (k === 2 ? '²' : '³') : ''}`;
    return k === 0 ? (c < 0 ? '−' : '') + term : (c < 0 ? ' − ' : ' + ') + term;
  }).join('');
}

function renderEquations() {
  const e = state.env, s = state.sim, th = L.angle * Math.PI / 180;
  const vx0 = L.v0 * Math.cos(th), vy0 = L.v0 * Math.sin(th);
  const pts = s.samples.filter((_, i) => i % Math.max(1, Math.floor(s.samples.length / 300)) === 0).concat(s.samples.slice(-1));
  const fit = fitPoly(pts.map(p => p.x), pts.map(p => p.y), 3);
  state.fit = fit;
  const vac = [L.h0, Math.tan(th), -e.g / (2 * vx0 * vx0)];
  const k = s.kd, sp = spinNow(), spinOn = sp.rpm > 0 && !sp.gyro, wet = isWet(e);
  const terms = ['−½·ρ·C_d·A·|v − w|·(v − w)', '− m·g·y'];
  if (L.cl > 0) terms.push('+ ½·ρ·C_L·A·|v − w|²·n (n points up, square to the airflow)');
  if (spinOn) terms.push('+ ½·ρ·A·C_M(S)·|v − w|²·(ω × v_r) / |ω × v_r|');
  if (wet) terms.push('− W·A·|v − u|·(v − u)');
  const mag = spinOn ? `
    <div>Spin (Magnus effect). The ball drags air around with it, so the air is deflected one way and the ball is pushed the other:</div>
    <div class="f">ω = ${sp.rpm} rpm = ${(sp.rpm * 2 * Math.PI / 60).toFixed(1)} rad/s, axis tilt ${sp.tilt}°  (fades e^(−t/25 s))
S = r·ω / v_r = ${s.spinParam.toFixed(3)} at launch
C_M = 1 / (2 + 1/S) = ${s.magnusCL0.toFixed(3)}
Magnus force at launch = ½·ρ·A·C_M·v² = ${s.samples[0].fm.toFixed(3)} N</div>` : '';
  const pr = wet ? `
    <div>Rain/snow. The ball sweeps through falling water and absorbs its momentum. W is water mass per m³ of air, u is the drops’ velocity (falling, carried by the wind):</div>
    <div class="f">${e.precip.map(p => `${p.kind}: W = ${num(p.W * 1000)} g/m³, falling at ${p.vf.toFixed(1)} m/s`).join('\n')}
soaked ball mass = ${L.m.toFixed(4)} × (1 + ${wetFrac(e).toFixed(3)}) = ${s.mass.toFixed(4)} kg
impact force at launch ≈ ${s.samples[0].fp.toFixed(4)} N (${(s.samples[0].fp / Math.max(1e-9, s.samples[0].fd) * 100).toFixed(2)}% of air drag)</div>` : '';
  $('equations').innerHTML = maths(`
    <div>Newton’s second law: gravity, air drag${L.cl > 0 ? ', disc lift' : ''}${spinOn ? ', spin (Magnus)' : ''}${wet ? ', rain/snow impacts' : ''} (v is velocity, w is wind, y points up):</div>
    <div class="f">m·dv/dt = ${terms.join(' ')}</div>
    <div>With these conditions:</div>
    <div class="f">ρ = ${e.rho.toFixed(4)} kg/m³   C_d = ${L.cd}   A = π·d²/4 = ${num(s.A)} m²   m = ${s.mass.toFixed(4)} kg   g = ${e.g.toFixed(4)} m/s²
w = (${e.wx.toFixed(2)}, 0, ${e.wz.toFixed(2)}) m/s
k = ½·ρ·C_d·A / m = ${num(k)} 1/m
drag slows it by k·v² = ${(k * L.v0 * L.v0).toFixed(2)} m/s² at launch (${(k * L.v0 * L.v0 / e.g).toFixed(2)} g)</div>${mag}${pr}
    <div>Component form (v_r = |v − w|), solved step-by-step with Runge–Kutta (Δt = 0.5 ms)${spinOn || wet ? '; spin and rain terms add to these' : ''}:</div>
    <div class="f">dvx/dt = −k·v_r·(vx − wx)${spinOn ? ' + a_M,x' : ''}${wet ? ' + a_rain,x' : ''}
dvy/dt = −k·v_r·vy − g${spinOn ? ' + a_M,y' : ''}${wet ? ' + a_rain,y' : ''}
dvz/dt = −k·v_r·(vz − wz)${spinOn ? ' + a_M,z' : ''}${wet ? ' + a_rain,z' : ''}
x(0) = 0,  y(0) = ${L.h0.toFixed(2)} m,  vx(0) = v0·cos θ = ${vx0.toFixed(3)} m/s,  vy(0) = v0·sin θ = ${vy0.toFixed(3)} m/s</div>
    <div>With drag there is no exact formula. The simulated path is fitted very closely by (x, y in metres, R² = ${fit.r2.toFixed(5)}):</div>
    <div class="f">y(x) ≈ ${polyText(fit.coef)}</div>
    <div>Without air (ρ = 0) the path is an exact parabola:</div>
    <div class="f">y(x) = ${polyText(vac)}
lands at x = ${state.vac.range.toFixed(2)} m, peaks at ${state.vac.apex.y.toFixed(2)} m</div>
    <div>Drag force along the path, and the speed it would fall at forever (terminal velocity):</div>
    <div class="f">F_d(t) = ½·ρ·C_d·A·v_r(t)²
${s.samples[0].fd.toFixed(2)} N at launch, ${s.apex.fd.toFixed(2)} N at the top, ${s.samples[s.samples.length - 1].fd.toFixed(2)} N at landing
v_t = √(2·m·g / (ρ·C_d·A)) = ${isFinite(s.terminal) ? s.terminal.toFixed(1) + ' m/s' : '∞'}</div>`);
}

// One-at-a-time contribution of each condition, compared with how the throw does right now.
function renderFactors() {
  const e = state.env, base = quick(e).range;
  const with_ = over => quick({ ...e, ...over }).range;
  const f = [
    ['Altitude and pressure', base - with_({ rho: airDensity(e.T, P_STD, e.rh) })],
    ['Temperature', base - with_({ rho: airDensity(15, e.p, e.rh) })],
    ['Humidity', base - with_({ rho: airDensity(e.T, e.p, 0) })],
    ['Wind', base - with_({ wx: 0, wz: 0 })],
    ['Gravity', base - with_({ g: G_STD })],
    ['3 pm instead of 5 am', quick(envFrom(siteAt(15))).range - quick(envFrom(siteAt(5))).range],
    ['Rain and snow', base - with_({ precip: [], rain: 0, snow: 0 })],
    ['Spin', base - quick(e, launchNow({ rpm: 0 })).range],
  ];
  state.factors = f;
  const mx = Math.max(...f.map(x => Math.abs(x[1])), 1e-6);
  $('factors').innerHTML = f.map(([n, d]) => {
    const w = Math.abs(d) / mx * 50;
    return `<div class="factor"><span>${n}</span><div class="bar"><i style="left:${d >= 0 ? 50 : 50 - w}%;width:${w}%;background:${d >= 0 ? 'var(--go)' : 'var(--stop)'}"></i></div><span class="num ${Math.abs(d) < 0.005 ? '' : d > 0 ? 'up' : 'down'}">${Math.abs(d) < 0.005 ? 'none' : signed(d, fmtD(Math.abs(d)))}</span></div>`;
  }).join('') + `<p>Compared with a calm, dry day at 15 °C and 1013 hPa, thrown with no spin.</p>`;

  const dr = pct(e.rho, RHO_STD), drag0 = state.sim.kd * L.v0 * L.v0;
  const site = siteAt(C.hour), s5 = siteAt(5), s15 = siteAt(15);
  const pv = e.rh / 100 * satVap(e.T);
  const ex = [
    ['Air density', `Drag is ½·ρ·C<sub>d</sub>·A·v², so it goes up and down in step with ρ, the density of the air. Here ρ is ${e.rho.toFixed(3)} kg/m³, ${Math.abs(dr).toFixed(1)}% ${dr < 0 ? 'thinner' : 'denser'} than the 1.225 used as standard. As it leaves the hand, this ${OBJ_NAMES[L.obj].toLowerCase()} loses ${drag0.toFixed(1)} m/s of speed every second to the air.`],
    ['Altitude and pressure', `Pressure is the weight of the air above you. At ${Math.round(C.alt)} m it is ${e.p.toFixed(0)} hPa${C.alt < 0 ? ', more than at sea level because there is extra air overhead' : C.alt > 0 ? ', and it drops by about 12% for every 1000 m you climb' : ''}. Half the pressure means half the density and half the drag, which is why balls carry in Denver, Johannesburg and Mexico City.`],
    ['Temperature', `Warm air spreads out. Every extra 10 °C makes it about 3.5% thinner. It is ${e.T.toFixed(1)} °C here${C.lapse && C.alt !== C.siteElev ? ', allowing for 6.5 °C of cooling per 1000 m climbed' : ''}.`],
    ['Humidity', `Humid air is lighter than dry air, because a water molecule weighs less than the nitrogen or oxygen it replaces. At ${Math.round(e.rh)}% humidity the water vapour adds ${pv.toFixed(1)} hPa and makes the air ${((1 - airDensity(e.T, e.p, e.rh) / airDensity(e.T, e.p, 0)) * 100).toFixed(2)}% lighter. You would only notice it somewhere hot and sticky.`],
    ['Time of day', `It is about ${s5.T.toFixed(0)} °C here at 5 am and ${s15.T.toFixed(0)} °C at 3 pm${C.live ? ' in today’s forecast' : ', going by a typical day'}. The warmer afternoon air is thinner. Afternoons also tend to be windier.`],
    ['Wind', `Drag depends on how fast the ball moves through the air, not over the ground. A tailwind means less rushing past, so less drag. A headwind means more. A crosswind carries it sideways. Right now it is ${windText(e)}${site.wind > 0.05 ? `, blowing from ${Math.round(site.windFrom)}° while you throw towards ${Math.round(C.heading)}°` : ''}.`],
    ['Gravity', `The Earth spins and bulges, so gravity is about 0.5% weaker at the equator (9.780 m/s²) than at the poles (9.832). It also fades a little with height. At latitude ${C.lat.toFixed(1)}° and ${Math.round(C.alt)} m it is ${e.g.toFixed(4)} m/s².`],
    ['Rain and snow', `${C.live && C.weather ? `The forecast there says ${C.weather}. ` : ''}Every drop the ball hits takes a little of its momentum, but even a downpour holds only a few grams of water per cubic metre, so that adds 0.1 to 2% to the drag. A soaked ball matters more: a wet tennis ball can be 10% heavier. It is harder to throw fast, but holds its speed better once it is moving. ${isWet(e) ? `Right now: ${e.rain.toFixed(1)} mm/h of rain${e.snow ? ` and ${e.snow.toFixed(1)} cm/h of snow` : ''}.` : 'It’s dry right now.'}`],
    ['Spin', `A spinning ball drags air around with it and throws it off to one side, which pushes the ball the other way (the Magnus effect). Backspin holds a golf drive up. Topspin makes a forehand dip. Sidespin bends a free kick. The spiral on a football or vortex only keeps it steady. Thin air weakens all of this, and on the Moon it does nothing. Cricket swing comes from the seam, though it looks much like a little sidespin. ${spinNow().rpm > 0 && !spinNow().gyro && state.noSpin ? `This throw’s spin moves the landing ${signed(state.sim.range - state.noSpin.range, fmtD(Math.abs(state.sim.range - state.noSpin.range)))} and bends it ${fmtD(Math.abs(state.sim.drift - state.noSpin.drift))} sideways.` : ''}`],
  ];
  $('explain').innerHTML = ex.map(([t, b]) => `<div><h3>${t}</h3><p>${b}</p></div>`).join('');
}

function scenarioEnv(sc) {
  const e = state.env;
  if (sc.special) return { ...e, rho: sc.special.rho, g: sc.special.g, wx: 0, wz: 0, precip: [], rain: 0, snow: 0 };
  if (sc.here) return sc.here(e);
  const p = stdPressure(sc.alt);
  return { T: sc.T, p, rh: sc.rh, rho: airDensity(sc.T, p, sc.rh), g: gravity(sc.lat, sc.alt), wind: 0, wx: 0, wz: 0, precip: [], rain: 0, snow: 0 };
}

function hereScenarios() {
  return [
    { name: 'Here at 5 am', why: 'The coldest part of the day.', here: () => envFrom(siteAt(5)) },
    { name: 'Here at 3 pm', why: 'The warmest part of the day.', here: () => envFrom(siteAt(15)) },
    { name: 'Here in bone-dry air', why: '0% humidity.', here: e => ({ ...e, rh: 0, rho: airDensity(e.T, e.p, 0) }) },
    { name: 'Here in fully humid air', why: '100% humidity.', here: e => ({ ...e, rh: 100, rho: airDensity(e.T, e.p, 100) }) },
    { name: 'Here into a headwind', why: '10 m/s in your face.', here: e => ({ ...e, wx: -10, wz: 0 }) },
    { name: 'Here with a tailwind', why: '10 m/s at your back.', here: e => ({ ...e, wx: 10, wz: 0 }) },
    { name: 'Here in a crosswind', why: '10 m/s from the left.', here: e => ({ ...e, wx: 0, wz: 10 }) },
    { name: 'Here but 2000 m higher', why: 'The same weather, up a mountain.', here: () => envFrom(siteAt(C.hour), C.alt + 2000) },
    { name: 'Here in heavy rain', why: '25 mm/h, with a soaked ball.', here: () => envFrom({ ...siteAt(C.hour), rain: 25, snow: 0, rh: 100 }) },
    { name: 'Here in a snowstorm', why: '3 cm/h at −2 °C.', here: () => envFrom({ ...siteAt(C.hour), rain: 0, snow: 3, T: -2, rh: 95 }) },
    { name: 'No spin', why: 'The ball doesn’t turn at all.', here: e => e, launch: () => launchNow({ rpm: 0 }) },
    { name: 'Strong backspin', why: '3000 rpm, which holds the ball up.', here: e => e, launch: () => launchNow({ rpm: 3000, tilt: 0 }) },
    { name: 'Heavy topspin', why: '3000 rpm, which pulls the ball down.', here: e => e, launch: () => launchNow({ rpm: 3000, tilt: 180 }) },
    { name: 'Sidespin to the right', why: '2000 rpm, like a curling free kick.', here: e => e, launch: () => launchNow({ rpm: 2000, tilt: 90 }) },
  ];
}

function renderWhatIfs() {
  const cur = quick(state.env), e = state.env;
  const rows = [...hereScenarios(), ...PLACES].map(sc => {
    const env = scenarioEnv(sc), launch = sc.launch ? sc.launch() : launchNow(), s = quick(env, launch);
    return { sc, env, launch, s, d: s.range - cur.range };
  });
  state.whatifs = rows;
  const why = r => {
    const parts = [];
    const dr = pct(r.env.rho, e.rho);
    if (Math.abs(dr) >= 0.5) parts.push(`air ${Math.abs(dr).toFixed(0)}% ${dr < 0 ? 'thinner' : 'denser'}`);
    const dg = pct(r.env.g, e.g);
    if (Math.abs(dg) >= 0.1) parts.push(`gravity ${Math.abs(dg).toFixed(dg > 5 || dg < -5 ? 0 : 2)}% ${dg < 0 ? 'weaker' : 'stronger'}`);
    if (Math.abs((r.env.wx || 0) - e.wx) > 0.3) {
      const w = v => Math.abs(v) < 0.05 ? 'calm' : `${Math.abs(v).toFixed(1)} m/s ${v > 0 ? 'tailwind' : 'headwind'}`;
      parts.push(`${w(r.env.wx || 0)} instead of ${w(e.wx)}`);
    }
    if (Math.abs(r.s.drift) > 0.05) parts.push(`drifts ${fmtD(Math.abs(r.s.drift))} sideways`);
    const text = `${parts.length ? parts.join(', ') + '. ' : ''}<span class="phoneonly">Peaks at ${fmtD(r.s.apex.y)}. </span>${r.s.flightTime.toFixed(2)} s in the air.`;
    return text.replace(/^[a-z]/, ch => ch.toUpperCase());
  };
  $('whatifs').innerHTML = `<table><thead><tr><th>Throw</th><th>Air, kg/m³</th><th>Lands</th><th>Highest</th><th>Change</th></tr></thead><tbody>${rows.map((r, i) => `
    <tr data-i="${i}" class="${V.overlay && V.overlay.name === r.sc.name ? 'sel' : ''}">
      <td><button class="pick" aria-pressed="${!!(V.overlay && V.overlay.name === r.sc.name)}">${r.sc.name}</button><div class="why">${r.sc.why} ${why(r)}</div>${r.sc.alt != null ? `<button class="apply" data-apply="${i}">Use these conditions</button>` : ''}</td>
      <td class="n">${r.env.rho.toFixed(3)}</td><td class="n">${fmtD(r.s.range)}</td><td class="n">${fmtD(r.s.apex.y)}</td>
      <td class="n ${Math.abs(r.d) < 0.005 ? '' : r.d > 0 ? 'up' : 'down'}">${Math.abs(r.d) < 0.005 ? 'same' : signed(r.d, fmtD(Math.abs(r.d)))}</td></tr>`).join('')}</tbody></table>`;
}

// ---------- charts ----------
function chartSeries() {
  const s = state.sim, f = DIST[V.distUnit][0], sp = spdU()[0], du = DIST[V.distUnit][1];
  const ov = V.overlay && V.overlay.sim;
  const C2 = {
    height: { xl: 'time (s)', yl: `height (${du})`, xy: p => [p.t, p.y * f] },
    speed: { xl: 'time (s)', yl: `speed (${spdU()[1]})`, xy: p => [p.t, p.v * sp] },
    drag: { xl: 'time (s)', yl: 'force (N)', xy: p => [p.t, p.fd] },
    top: { xl: `forward (${du})`, yl: `right is up (${du})`, xy: p => [p.x * f, p.z * f] },
  }[V.chart];
  const series = [], P = pal();
  if (V.chart === 'top' && state.noSpin) series.push({ pts: state.noSpin.samples.map(C2.xy), color: P.spin, dash: [3, 3], width: 1.5, label: 'without spin' });
  if (ov) series.push({ pts: ov.samples.map(C2.xy), color: P.info, width: 2, label: V.overlay.name });
  series.push({ pts: s.samples.map(C2.xy), color: P.ball, width: 3.5, label: V.chart === 'drag' ? 'air drag' : 'this throw' });
  if (V.chart === 'drag') {
    if (s.samples.some(p => p.fm > 0)) series.push({ pts: s.samples.map(p => [p.t, p.fm]), color: P.spin, width: 2, label: 'spin (Magnus)' });
    if (s.samples.some(p => p.fp > 0)) series.push({ pts: s.samples.map(p => [p.t, p.fp]), color: P.info, width: 2, dash: [4, 3], label: 'rain and snow' });
    series.push({ pts: s.samples.map(p => [p.t, s.mass * state.env.g]), color: P.muted, width: 1.5, dash: [2, 4], label: 'its weight' });
  }
  const markers = [];
  const a = C2.xy(s.apex), l = C2.xy(s.samples[s.samples.length - 1]);
  markers.push({ x: a[0], y: a[1], color: P.go });
  markers.push({ x: l[0], y: l[1], color: P.stop });
  if (V.tSim != null) { const q = C2.xy(stateAt(s, V.tSim)); markers.push({ x: q[0], y: q[1], color: P.info }); }
  if (play.t != null) { const q = C2.xy(stateAt(s, play.t)); markers.push({ x: q[0], y: q[1], color: P.ball, r: 9 }); }
  return { ...C2, series, markers };
}

function legend(items) {
  $('chartLegend').innerHTML = items.map(s => `<span><svg viewBox="0 0 24 8" aria-hidden="true"><path d="M1 4h22" stroke="${s.color}" stroke-width="${Math.min(4, s.width)}" stroke-dasharray="${(s.dash || []).join(' ')}"/></svg>${s.label}</span>`).join('');
}

function drawChart() {
  const cv = $('simChart'), ground = V.chart === 'path';
  $('sceneBox').classList.toggle('plot', !ground);
  if (!cv.clientWidth || !state.sim) return;
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, small = w < 640;
  const h = ground ? (small ? 215 : Math.max(330, Math.min(440, window.innerHeight * 0.44))) : small ? 260 : 380;
  cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + 'px';
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (ground) drawGround(cv, g, w, h); else drawPlot(cv, g, w, h);
}

function drawGround(cv, g, w, h) {
  const s = state.sim, [f, u] = DIST[V.distUnit], P = pal();
  const lines = [{ pts: state.vac.samples, color: 'ink', dash: [2, 7], width: 2, loose: true, label: 'with no air' }];
  if (state.noSpin) lines.push({ pts: state.noSpin.samples, color: '#7a3f9a', night: '#dcb4f2', dash: [9, 6], width: 2.5, label: 'without spin' });
  if (V.overlay) lines.push({ pts: V.overlay.sim.samples, color: '#1d5fae', night: '#8fc0f5', width: 3.5, label: V.overlay.name });
  let ball = null;
  if (play.t != null && play.t < s.flightTime) {
    const a = stateAt(s, play.t), b = stateAt(s, Math.min(s.flightTime, play.t + 0.02)), rpm = spinNow().rpm;
    ball = { ...a, dir: -Math.atan2(b.y - a.y, b.x - a.x), turn: play.t * rpm / 60 * 2 * Math.PI * (SPIN_TILT[L.spin.type] === 180 ? 1 : -1) };
  }
  cv._scene = drawScene(g, w, h, {
    main: s.samples, apex: s.apex, lines, env: state.env, alt: C.alt, hour: C.hour, obj: L.obj, h0: L.h0, v0: L.v0, angle: L.angle,
    unit: [f, u], ball, playing: play.on || ball, aiming: V.aiming, cursor: V.cursor && V.cursor.p, mark: V.tSim != null ? stateAt(s, V.tSim) : null,
    landText: fmtD(s.range), apexText: `${fmtD(s.apex.y)} up`, aimText: `${fmtS(L.v0)} at ${+L.angle.toFixed(1)}°`, redraw: drawChart,
  });
  cv._fromX = px => cv._scene.fromX(px) * f;
  legend([{ color: BALLS[L.obj].line === '#ffffff' ? P.muted : BALLS[L.obj].line, width: 4, label: 'this throw' }, ...lines.map(l => ({ ...l, color: l.color === 'ink' ? P.ink : l.color, dash: l.dash && l.dash[0] < 3 ? [2, 4] : l.dash }))]);
}

function drawPlot(cv, g, w, h) {
  const P = pal(), cfg = chartSeries();
  const xs = cfg.series.flatMap(s => s.pts.map(p => p[0])), ys = cfg.series.flatMap(s => s.pts.map(p => p[1]));
  const x0 = Math.min(0, ...xs), x1 = Math.max(...xs) || 1, y0 = Math.min(0, ...ys), y1 = (Math.max(...ys) || 1) * 1.08;
  const Lm = 50, Rm = 12, T = 34, B = 48;
  const X = x => Lm + (x - x0) / (x1 - x0 || 1) * (w - Lm - Rm), Y = y => h - B - (y - y0) / (y1 - y0 || 1) * (h - T - B);
  const sx = niceStep(x1 - x0, w > 560 ? 8 : 5), sy = niceStep(y1 - y0, 4);
  // Ground-style bands instead of grid lines.
  g.fillStyle = P.wash;
  for (let i = Math.floor(y0 / sy); i * sy < y1; i++) if (((i % 2) + 2) % 2 === 0) { const a = Y(Math.min(y1, (i + 1) * sy)), b = Y(Math.max(y0, i * sy)); g.fillRect(Lm, a, w - Lm - Rm, b - a); }
  g.font = font(14); g.fillStyle = P.muted; g.textBaseline = 'middle'; g.textAlign = 'right';
  for (let v = Math.ceil(y0 / sy) * sy; v <= y1; v += sy) g.fillText(+v.toFixed(6), Lm - 8, Y(v));
  g.textBaseline = 'top'; g.textAlign = 'center';
  for (let v = Math.ceil(x0 / sx) * sx; v <= x1; v += sx) g.fillText(+v.toFixed(6), X(v), h - B + 7);
  g.fillStyle = P.ink; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillText(cfg.yl, 0, 18);
  g.textAlign = 'right'; g.fillText(cfg.xl, w - Rm, h - 6); g.textAlign = 'left';
  legend(cfg.series);
  for (const s of cfg.series) {
    g.strokeStyle = s.color; g.lineWidth = s.width; g.setLineDash(s.dash || []);
    g.beginPath(); s.pts.forEach((p, i) => i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1]))); g.stroke();
  }
  g.setLineDash([]);
  for (const m of cfg.markers) {
    g.fillStyle = m.color; g.beginPath(); g.arc(X(m.x), Y(m.y), m.r || 5, 0, Math.PI * 2); g.fill();
    g.strokeStyle = P.page; g.lineWidth = 2; g.stroke();
  }
  if (V.cursor) {
    const cx = X(V.cursor.cx), cy = Y(V.cursor.cy);
    g.strokeStyle = P.ink; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(cx, T); g.lineTo(cx, h - B); g.stroke();
    g.fillStyle = P.ink; g.beginPath(); g.arc(cx, cy, 5, 0, Math.PI * 2); g.fill();
  }
  cv._fromX = px => x0 + (px - Lm) / (w - Lm - Rm) * (x1 - x0);
}

function chartCursor(e) {
  const cv = $('simChart');
  if (!cv._fromX || !state.sim || play.on) return; // the replay owns the readout while it runs
  const r = cv.getBoundingClientRect(), xv = cv._fromX(e.clientX - r.left);
  const S = state.sim.samples, f = DIST[V.distUnit][0];
  const key = V.chart === 'path' || V.chart === 'top' ? p => p.x * f : p => p.t;
  let best = S[0];
  for (const p of S) if (Math.abs(key(p) - xv) < Math.abs(key(best) - xv)) best = p;
  const xy = { path: [0, 0], height: [best.t, best.y * f], speed: [best.t, best.v * spdU()[0]], drag: [best.t, best.fd], top: [best.x * f, best.z * f] }[V.chart];
  V.cursor = { cx: xy[0], cy: xy[1], p: best };
  const extra = (best.fm > 0 ? `, spin ${best.fm.toFixed(2)} N` : '') + (best.fp > 0 ? `, rain ${best.fp.toFixed(3)} N` : '');
  const side = Math.abs(best.z) > 0.005 ? `, ${fmtD(Math.abs(best.z))} to the ${best.z > 0 ? 'right' : 'left'}` : '';
  $('chartReadout').textContent = `At ${best.t.toFixed(3)} s it is ${fmtD(best.y)} up and ${fmtD(best.x)} out${side}, going ${fmtS(best.v)}. Drag ${best.fd.toFixed(2)} N${extra}. Travelled ${fmtD(best.path)}.`;
  drawChart();
}

// Drag the yellow handle on the ground to set the angle and speed together.
function wireAim() {
  const cv = $('simChart');
  const at = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const near = ([x, y], reach) => { const s = V.chart === 'path' && !play.on && cv._scene; return s && Math.hypot(x - s.tip[0], y - s.tip[1]) < reach; };
  const aim = ([x, y]) => {
    const { hand, cap } = cv._scene, dx = x - hand[0], dy = hand[1] - y, f = spdU()[0];
    L.angle = Math.max(-30, Math.min(90, Math.round(Math.atan2(dy, dx) * 360 / Math.PI) / 2));
    setSpeed(Math.round(armSpeed(Math.hypot(dx, dy), cap) * f) / f);
  };
  cv.addEventListener('pointerdown', e => {
    if (!near(at(e), e.pointerType === 'mouse' ? 20 : 34)) { chartCursor(e); return; }
    V.aiming = true; V.cursor = null; play.t = null; cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', e => {
    if (V.aiming) { aim(at(e)); return; }
    const over = e.pointerType === 'mouse' && near(at(e), 20);
    cv.style.cursor = over ? 'grab' : '';
    if (over) { if (V.cursor) { V.cursor = null; drawChart(); } } else chartCursor(e);
  });
  const stop = () => { if (V.aiming) { V.aiming = false; drawChart(); } };
  for (const ev of ['pointerup', 'pointercancel']) cv.addEventListener(ev, stop);
  cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && V.cursor && !V.aiming) { V.cursor = null; drawChart(); } });
  // Without this a finger on the handle would scroll the page instead.
  cv.addEventListener('touchstart', e => { const t = e.touches[0]; if (near(at(t), 34)) e.preventDefault(); }, { passive: false });
}

// ---------- height at time t ----------
function tLimits() {
  const vid = api.getVideo();
  if (vid && vid.duration > 0) return { max: vid.duration, kind: 'video' };
  return { max: state.sim.flightTime, kind: 'flight' };
}

function updateTRange() {
  const lim = tLimits();
  $('tQuery').max = lim.max.toFixed(2);
  $('tRange').textContent = lim.kind === 'video'
    ? `From 0 to ${lim.max.toFixed(2)} s, the length of your video.`
    : `From 0 to ${lim.max.toFixed(2)} s, the flight time. With a video loaded, its length is used.`;
}

function answerT() {
  const lim = tLimits(), t = parseFloat($('tQuery').value), out = $('tAnswer');
  out.hidden = false;
  if (!isFinite(t) || t < 0 || t > lim.max + 1e-9) {
    out.innerHTML = `Enter a time between <b>0</b> and <b>${lim.max.toFixed(2)} s</b>.`;
    V.tSim = null; drawChart();
    return;
  }
  const tr = api.getTracked();
  const tracked = lim.kind === 'video' && tr && tr.start && tr.start.mt != null;
  const slow = (tr && tr.slow) || 1, hit = tracked && tr.part === 'hit', moment = hit ? 'it was hit' : 'release';
  // Video time → time since release: the tracked release frame, otherwise assume release at 0 s.
  const releaseAt = tracked ? tr.start.mt : 0;
  const tSim = (t - releaseAt) / (lim.kind === 'video' ? slow : 1);
  const lines = [];
  if (tSim < 0) {
    lines.push(`At t = ${t.toFixed(2)} s the ${hit ? 'ball hasn’t been hit' : 'object hasn’t been released'} yet. It leaves the ${hit ? 'bat' : 'hand'} at <b>${releaseAt.toFixed(2)} s</b> in the video.`);
    V.tSim = null;
  } else {
    const st = stateAt(state.sim, tSim);
    V.tSim = tSim;
    const since = lim.kind === 'video' ? ` (${tSim.toFixed(3)} s after ${moment}${tracked ? '' : ', assuming release at 0 s'})` : '';
    if (st.phase === 'landed') {
      lines.push(`At t = ${t.toFixed(2)} s${since} it has already landed. It touched down at <b>${state.sim.flightTime.toFixed(3)} s</b> after ${moment}, <b>${fmtD(state.sim.range)}</b> away. Height now: <b>0</b> (on the ground).`);
    } else {
      lines.push(`At t = ${t.toFixed(2)} s${since}: <b>${fmtD(st.y)}</b> above the ground, ${fmtD(st.x)} out${Math.abs(st.z) > 0.005 ? `, ${fmtD(Math.abs(st.z))} to the ${st.z > 0 ? 'right' : 'left'}` : ''}, moving at <b>${fmtS(st.v)}</b>, ${st.phase}. It has travelled ${fmtD(st.path)} through the air.`);
    }
  }
  // Measured height from the tracked video, when the clip is calibrated.
  if (tracked && tr.units === 'm' && tr.ppm && tr.fit) {
    const tr2 = t / slow;
    if (tr2 >= tr.fit.tA && tr2 <= tr.fit.tB) {
      const hm = L.h0 + (tr.start.y - tr.fit.fy.at(tr2)) / tr.ppm;
      lines.push(`From your video: about <b>${fmtD(hm)}</b> above the ground (measured from the point where it ${hit ? 'was hit' : 'was released'}, ${L.h0} m up).`);
    } else lines.push('From your video: the object isn’t in the tracked flight at that moment.');
  }
  out.innerHTML = lines.map(l => `<div>${l}</div>`).join('');
  drawChart();
}

// ---------- throw speed: your own, generated, or from the tracked video ----------
const CUSTOM_KEYS = ['v0', 'angle', 'h0', 'obj', 'm', 'd', 'cd', 'cl'];
const speedNote = t => { $('spdNote').textContent = t; };

function restoreCustom() {
  if (L.custom) Object.assign(L, L.custom);
  L.custom = null; L.src = 'custom';
}
function useCustom() {
  if (L.src === 'custom') return;
  restoreCustom();
  speedNote(`Back to your own speed, ${fmtS(L.v0)}. The video’s result isn’t used.`);
  schedule();
}
// Any speed you set by hand is a custom one. It never changes what was measured in the video.
function setSpeed(mps, note = '') {
  L.v0 = Math.max(0, mps);
  L.src = 'custom'; L.custom = null;
  speedNote(note || (L.v0 > 270 ? 'Near or above the speed of sound, real drag is much higher than this model’s.' : ''));
  $('v0Input').value = document.activeElement === $('v0Input') ? $('v0Input').value : +(L.v0 * spdU()[0]).toFixed(1);
  syncSpeed();
  schedule();
}

// How far a ball hit like this would carry before touching the ground, in the air that's set here.
export function carryFrom(obj, v0, angle, h0) {
  const env = currentEnv();
  return simulate({ v0, angle, h0, spin: { rpm: 0 } }, { ...OBJECTS[obj], wet: isWet(env) ? WET[obj] : 0 }, env, { dt: 0.002, sampleEvery: 0.05 }).range;
}

export function simFromVideo() {
  const res = api.getTracked();
  if (!res) { speedNote('No tracked throw yet. Track a clip under Measure first.'); return; }
  if (res.units !== 'm') { speedNote('The clip has no scale yet. Draw a line under Scale so its speed is in real units.'); return; }
  if (L.src === 'custom') L.custom = Object.fromEntries(CUSTOM_KEYS.map(k => [k, L[k]]));
  L.src = 'video';
  state.tracked = res;
  L.v0 = res.releaseSpeed;
  L.angle = Math.round(res.launchAngle * 10) / 10;
  setObject(api.getPreset());
  if (res.contactHeight != null) L.h0 = Math.round(res.contactHeight * 100) / 100;
  const what = res.part === 'hit' ? 'Off the bat in your video' : res.part === 'ball' ? `${res.threw} in your video` : 'Measured in your video';
  speedNote(`${what}: ${fmtS(L.v0)} at ${L.angle}°${res.contactHeight != null ? `, hit ${fmtD(L.h0, 'm')} off the ground.` : '. Set the release height yourself; video can’t show it.'}`);

  schedule();
}

const genRange = () => L.gen || [TYPICAL_SPEED[L.obj][0] / 3.6, TYPICAL_SPEED[L.obj][2] / 3.6];
function readGenRange() {
  const f = spdU()[0], a = parseFloat($('genMin').value), b = parseFloat($('genMax').value);
  if (!(a >= 0) || !(b >= 0)) { speedNote('Enter a lowest and a highest speed.'); return; }
  L.gen = [Math.min(a, b) / f, Math.max(a, b) / f];
  schedule();
}
function generateSpeed() {
  if ($('genMin').value === '' || $('genMax').value === '') { speedNote('Enter a lowest and a highest speed.'); return; }
  // Round in the unit on screen, so the number shown is exactly the number simulated.
  const f = spdU()[0], [lo, hi] = genRange().map(v => v * f);
  const v = Math.max(lo, Math.min(hi, Math.round((lo + Math.random() * (hi - lo)) * 10) / 10));
  setSpeed(v / f, `Generated ${v.toFixed(1)} ${spdU()[1]}, picked at random between ${+lo.toFixed(1)} and ${+hi.toFixed(1)}.`);
}

function syncSpeed() {
  const f = spdU()[0], act = document.activeElement;
  $('spdSrc').querySelectorAll('button').forEach(b => { const on = b.dataset.src === L.src; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  const range = $('v0Range');
  range.max = Math.round(400 / 3.6 * f);
  if (range !== act) range.value = L.v0 * f;
  range.setAttribute('aria-valuetext', fmtS(L.v0));
  const lv = TYPICAL_SPEED[L.obj];
  $('spdLevels').innerHTML = ['Easy', 'Strong', 'Top level'].map((n, i) => `<button data-kmh="${lv[i]}">${n} <b>${Math.round(lv[i] / 3.6 * f)}</b></button>`).join('');
  const [lo, hi] = genRange();
  if ($('genMin') !== act) $('genMin').value = +(lo * f).toFixed(1);
  if ($('genMax') !== act) $('genMax').value = +(hi * f).toFixed(1);
}

// ---------- replay of the simulated flight ----------
function setRate(r) { V.rate = r; syncReplay(); save(); }
function syncReplay() {
  if ($('simRate') !== document.activeElement) $('simRate').value = V.rate;
  $('simRateSeg').querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.r === V.rate));
  $('btnSimPlay').classList.toggle('playing', play.on);
  $('btnSimPlay').setAttribute('aria-label', play.on ? 'Pause the flight' : 'Play the flight');
  if (state.sim) $('simScrub').value = (play.t || 0) / (state.sim.flightTime || 1) * 1000;
}
function showReplay() {
  V.cursor = null;
  const p = stateAt(state.sim, play.t), end = play.t >= state.sim.flightTime;
  $('chartReadout').textContent = end
    ? `${play.t.toFixed(2)} s: landed ${fmtD(state.sim.range)} away at ${fmtS(state.sim.landSpeed)}`
    : `${play.t.toFixed(2)} s: ${fmtD(p.y)} high, ${fmtD(p.x)} out, ${fmtS(p.v)}`;
  syncReplay();
  drawChart();
}
function stopPlay() { play.on = false; syncReplay(); }
function togglePlay() {
  if (play.on) { stopPlay(); return; }
  if (play.t == null || play.t >= state.sim.flightTime) play.t = 0;
  play.on = true; play.last = performance.now();
  showReplay();
  requestAnimationFrame(playFrame);
}
function playFrame(now) {
  if (!play.on) return;
  if (!$('simChart').clientWidth) { stopPlay(); return; } // left the simulator
  play.t = Math.min(state.sim.flightTime, play.t + Math.max(0, now - play.last) / 1000 * V.rate);
  play.last = now;
  if (play.t >= state.sim.flightTime) play.on = false;
  showReplay();
  if (play.on) requestAnimationFrame(playFrame);
}

function setObject(id) {
  L.obj = OBJECTS[id] ? id : 'other';
  Object.assign(L, OBJECTS[L.obj]);
}

// ---------- wiring ----------
export function initSim(hooks) {
  api = hooks;
  load();
  if (!localStorage.getItem('throwTrackerSim')) setObject(api.getPreset());
  $('simObjSel').innerHTML = Object.keys(OBJECTS).map(k => `<option value="${k}">${OBJ_NAMES[k]}</option>`).join('');

  buildRack($('simRack'), $('simObjSel'));
  wireAim();

  $('placeForm').addEventListener('submit', e => { e.preventDefault(); const q = $('placeInput').value.trim(); if (q) searchPlace(q); });
  $('btnMyLoc').addEventListener('click', useMyLocation);
  $('altInput').addEventListener('input', e => { C.alt = +e.target.value; schedule(); });
  $('hourInput').addEventListener('input', e => { C.hour = +e.target.value; schedule(); });
  const numIn = (id, fn) => $(id).addEventListener('input', e => { const v = parseFloat(e.target.value); if (isFinite(v)) fn(v); });
  numIn('tempInput', v => editWeather('T', v));
  numIn('rhInput', v => editWeather('rh', Math.max(0, Math.min(100, v))));
  numIn('presInput', v => { if (v > 1) editWeather('p', v); });
  numIn('windInput', v => editWeather('wind', Math.max(0, v)));
  numIn('windDirInput', v => editWeather('windFrom', ((v % 360) + 360) % 360));
  numIn('latInput', v => { C.lat = Math.max(-90, Math.min(90, v)); schedule(); });
  numIn('headingInput', v => { C.heading = ((v % 360) + 360) % 360; schedule(); });
  $('lapseChk').addEventListener('change', e => { C.lapse = e.target.checked; schedule(); });

  numIn('v0Input', v => setSpeed(v / spdU()[0]));
  $('v0Range').addEventListener('input', e => setSpeed(+e.target.value / spdU()[0]));
  $('spdLevels').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setSpeed(+b.dataset.kmh / 3.6); });
  $('spdSrc').addEventListener('click', e => { const b = e.target.closest('button'); if (b) b.dataset.src === 'video' ? simFromVideo() : useCustom(); });
  for (const id of ['genMin', 'genMax']) $(id).addEventListener('change', readGenRange);
  $('btnGenSpeed').addEventListener('click', generateSpeed);
  $('angRange').addEventListener('input', e => { L.angle = +e.target.value; schedule(); });

  $('btnSimPlay').addEventListener('click', togglePlay);
  $('simScrub').addEventListener('input', e => { play.t = e.target.value / 1000 * state.sim.flightTime; stopPlay(); showReplay(); });
  $('simRateSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setRate(+b.dataset.r); });
  $('simRate').addEventListener('input', e => { const v = parseFloat(e.target.value); if (v >= 0.01 && v <= 50) setRate(v); });
  $('simRate').addEventListener('change', syncReplay);
  numIn('angInput', v => { L.angle = Math.max(-89, Math.min(89, v)); schedule(); });
  numIn('h0Input', v => { L.h0 = Math.max(0, v); schedule(); });
  $('simObjSel').addEventListener('change', e => { setObject(e.target.value); L.gen = null; schedule(); });
  numIn('massInput', v => { if (v > 0) { L.m = v / 1000; schedule(); } });
  numIn('diaInput', v => { if (v > 0) { L.d = v / 100; schedule(); } });
  numIn('cdInput', v => { L.cd = Math.max(0, v); schedule(); });
  numIn('clInput', v => { L.cl = Math.max(0, v); schedule(); });
  numIn('rainInput', v => editWeather('rain', Math.max(0, v)));
  numIn('snowInput', v => editWeather('snow', Math.max(0, v)));
  numIn('rpmInput', v => { L.spin.rpm = Math.max(0, v); schedule(); });
  numIn('tiltInput', v => { L.spin.tilt = ((v % 360) + 360) % 360; schedule(); });
  $('spinType').addEventListener('change', e => {
    L.spin.type = e.target.value;
    if (L.spin.type !== 'none' && !L.spin.rpm) L.spin.rpm = 1500;
    schedule();
  });
  $('wetInput').addEventListener('input', e => { const v = parseFloat(e.target.value); L.wet = isFinite(v) ? Math.max(0, v) : null; schedule(); });
  $('btnTypicalSpin').addEventListener('click', () => {
    const [rpm, type, what] = TYPICAL_SPIN[L.obj] || TYPICAL_SPIN.other;
    L.spin = { rpm, type, tilt: SPIN_TILT[type] ?? 0 };
    $('spinNote').textContent = rpm ? `${rpm} rpm, typical of ${what}.` : `Set to no spin: ${what}.`;
    schedule();
  });
  $('distUnit').addEventListener('change', e => { V.distUnit = e.target.value; V.cursor = null; schedule(); });

  $('chartSel').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    V.chart = b.dataset.c; V.cursor = null;
    $('chartSel').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    drawChart();
  });

  $('btnTQuery').addEventListener('click', answerT);
  $('tQuery').addEventListener('keydown', e => { if (e.key === 'Enter') answerT(); });

  $('whatifs').addEventListener('click', e => {
    const ap = e.target.closest('[data-apply]');
    const rows = state.whatifs || [];
    if (ap) {
      const sc = rows[+ap.dataset.apply].sc;
      Object.assign(C, { name: sc.name, lat: sc.lat, lon: null, siteElev: sc.alt, alt: sc.alt, live: false, hourly: null, current: null, T: sc.T, rh: sc.rh, p: stdPressure(sc.alt), wind: 0, rain: 0, snow: 0, refHour: C.hour });
      $('placeState').textContent = `${sc.name}, typical conditions`;
      V.overlay = null;
      schedule();
      return;
    }
    const tr = e.target.closest('tr[data-i]'); if (!tr) return;
    const r = rows[+tr.dataset.i];
    V.overlay = V.overlay && V.overlay.name === r.sc.name ? null : { name: r.sc.name, sim: simulate(r.launch, objNow(r.env), r.env) };
    document.querySelectorAll('.whatifs tbody tr').forEach(x => {
      const on = !!V.overlay && x.dataset.i === tr.dataset.i;
      x.classList.toggle('sel', on); x.querySelector('.pick').setAttribute('aria-pressed', on);
    });
    drawChart();
  });

  // Altitude meter is draggable.
  const gauge = $('altGauge');
  const fromGauge = e => { const r = gauge.getBoundingClientRect(); C.alt = Math.round(Math.max(ALT_MIN, Math.min(ALT_MAX, gauge._toAlt(e.clientY - r.top))) / 5) * 5; schedule(); };
  gauge.addEventListener('pointerdown', e => { gauge.setPointerCapture(e.pointerId); fromGauge(e); });
  gauge.addEventListener('pointermove', e => { if (gauge.hasPointerCapture(e.pointerId)) fromGauge(e); });

  document.querySelectorAll('#unitSeg button').forEach(b => b.addEventListener('click', () => setTimeout(() => { syncInputs(); syncSpeed(); schedule(); })));
  window.addEventListener('resize', () => { drawGauge(); drawChart(); });
  if (!C.live) $('placeState').textContent = C.lon == null && C.name === 'Standard sea level' ? 'Set to standard sea-level air. Search for a place to get its weather right now.' : `${C.name}, as you left it`;
  onThemeChange(() => { drawGauge(); drawChart(); });
  run();
}

// Called when the tab opens (sizes are only known once it's visible) or the tracked throw changes.
export function refreshSim() {
  if (!api) return;
  const res = api.getTracked();
  if (L.src === 'video' && res && res !== state.tracked) simFromVideo(); // a newer throw was tracked
  run();
}
