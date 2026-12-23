// Flight physics: atmosphere model + 3-D projectile with quadratic air drag (and lift for discs).
// Axes: x = downrange along the throw direction, y = up, z = to the thrower's right. SI units throughout.

// Mass (kg), diameter (m), drag coefficient, lift coefficient (discs only).
export const OBJECTS = {
  cricket: { m: 0.160, d: 0.072, cd: 0.45, cl: 0 },
  baseball: { m: 0.145, d: 0.074, cd: 0.35, cl: 0 },
  softball: { m: 0.190, d: 0.097, cd: 0.40, cl: 0 },
  tennis: { m: 0.058, d: 0.067, cd: 0.55, cl: 0 },
  soccer: { m: 0.430, d: 0.220, cd: 0.25, cl: 0 },
  amfootball: { m: 0.410, d: 0.170, cd: 0.15, cl: 0 },
  rugby: { m: 0.440, d: 0.190, cd: 0.20, cl: 0 },
  basketball: { m: 0.620, d: 0.240, cd: 0.47, cl: 0 },
  volleyball: { m: 0.270, d: 0.210, cd: 0.47, cl: 0 },
  golf: { m: 0.0459, d: 0.0427, cd: 0.25, cl: 0 },
  vortex: { m: 0.125, d: 0.060, cd: 0.30, cl: 0 },
  frisbee: { m: 0.175, d: 0.270, cd: 0.22, cl: 0.39 },
  other: { m: 0.150, d: 0.070, cd: 0.45, cl: 0 },
};

export const RHO_STD = 1.225;   // kg/m³, ISA sea level 15 °C
export const G_STD = 9.80665;
export const P_STD = 1013.25;   // hPa

// Saturation vapour pressure over water, hPa (Buck 1996).
export function satVap(Tc) {
  return 6.1121 * Math.exp((18.678 - Tc / 234.5) * (Tc / (257.14 + Tc)));
}

// Moist-air density: dry-air and water-vapour partial pressures as ideal gases.
export function airDensity(Tc, pHpa, rh) {
  const TK = Tc + 273.15;
  const pv = Math.min(pHpa, Math.max(0, rh) / 100 * satVap(Tc));
  return ((pHpa - pv) * 100) / (287.058 * TK) + (pv * 100) / (461.495 * TK);
}

// International gravity formula (latitude) with free-air altitude correction.
export function gravity(latDeg, h) {
  const s = Math.sin(latDeg * Math.PI / 180), s2 = Math.sin(2 * latDeg * Math.PI / 180);
  return 9.780327 * (1 + 0.0053024 * s * s - 0.0000058 * s2 * s2) - 3.086e-6 * h;
}

// Barometric formula: pressure at altitude h given a reading at the site's own elevation.
export function pressureAt(h, siteH, siteP, siteTc) {
  const base = 1 - 0.0065 * (h - siteH) / (siteTc + 273.15);
  return siteP * Math.pow(Math.max(0.02, base), 5.2559);
}

// Standard pressure for an altitude when no reading exists.
export const stdPressure = h => pressureAt(h, 0, P_STD, 15);

// Dynamic viscosity of air (Sutherland), Pa·s — used for the Reynolds number.
export const viscosity = Tc => { const T = Tc + 273.15; return 1.716e-5 * Math.pow(T / 273.15, 1.5) * (273.15 + 110.4) / (T + 110.4); };

// Spin axis for a spin type: tilt 0° = backspin (lifts), 90° = curves right, 180° = topspin (dips), 270° = curves left.
export const SPIN_TILT = { back: 0, curveR: 90, top: 180, curveL: 270 };
export function spinVector(rpm, tiltDeg) {
  const w = rpm * 2 * Math.PI / 60, a = tiltDeg * Math.PI / 180;
  return { x: 0, y: -w * Math.sin(a), z: w * Math.cos(a) };
}

// Magnus lift coefficient of a spinning sphere from the spin parameter S = r·ω / v (saturating fit).
export const magnusCL = S => (S > 0 ? 1 / (2 + 1 / S) : 0);

// Falling rain or snow as a cloud of water: mass per m³ of air (kg/m³) and fall speed (m/s).
// rain in mm/h; snow as water-equivalent mm/h.
export function precipitation(rainMmH, snowWaterMmH) {
  const out = [];
  if (rainMmH > 0) {
    const D = 0.9 * Math.pow(rainMmH, 0.21);               // median drop diameter, mm
    const vf = Math.max(2, 9.65 - 10.3 * Math.exp(-0.6 * D)); // drop terminal speed (Atlas)
    out.push({ W: rainMmH / 3600 / vf, vf, kind: 'rain' });
  }
  if (snowWaterMmH > 0) out.push({ W: snowWaterMmH / 3600 / 1.0, vf: 1.0, kind: 'snow' });
  return out;
}

// env: {rho, g, wx, wz, precip?: [{W, vf}]}; obj: {m, d, cd, cl, wet? (mass gain fraction)};
// launch: {v0, angle (deg), h0, spin?: {rpm, tilt, gyro}}
export function simulate(launch, obj, env, opts = {}) {
  const dt = opts.dt || 0.0005, every = opts.sampleEvery || 0.005, tMax = opts.tMax || 120;
  const A = Math.PI * obj.d * obj.d / 4, r = obj.d / 2;
  const m = obj.m * (1 + (obj.wet || 0));                 // a wet ball carries absorbed water
  const kd = 0.5 * env.rho * obj.cd * A / m;              // drag accel = kd·|v_rel|·v_rel
  const kl = 0.5 * env.rho * (obj.cl || 0) * A / m;
  const km = 0.5 * env.rho * A / m;                       // Magnus accel = km·C_L·|v_rel|²
  const g = env.g, wx = env.wx || 0, wz = env.wz || 0;
  const th = launch.angle * Math.PI / 180;
  const sp0 = launch.spin && launch.spin.rpm > 0 && !launch.spin.gyro ? spinVector(launch.spin.rpm, launch.spin.tilt || 0) : null;
  const spinDecay = 1 / 25; // spin fades ~4% per second
  const precip = (env.precip || []).map(p => ({ k: p.W * A / m, vf: p.vf }));

  // Forces as accelerations; returns [drag, magnus, precip] magnitudes too when asked.
  const forces = (s, t, parts) => {
    const rx = s[3] - wx, ry = s[4], rz = s[5] - wz;
    const sp = Math.hypot(rx, ry, rz);
    let ax = -kd * sp * rx, ay = -kd * sp * ry - g, az = -kd * sp * rz;
    if (kl) {
      // Disc lift acts perpendicular to the relative airflow, on the "up" side.
      const h2 = rx * rx + rz * rz, nx = -rx * ry, ny = h2, nz = -rz * ry, nn = Math.hypot(nx, ny, nz) || 1, L = kl * sp * sp;
      ax += L * nx / nn; ay += L * ny / nn; az += L * nz / nn;
    }
    let fm = 0;
    if (sp0 && sp > 1e-6) {
      // Magnus: pushes toward ω × v (backspin lifts, topspin dips, sidespin curves).
      const decay = Math.exp(-spinDecay * t), wxs = sp0.x * decay, wys = sp0.y * decay, wzs = sp0.z * decay;
      const w = Math.hypot(wxs, wys, wzs);
      const cx = wys * rz - wzs * ry, cy = wzs * rx - wxs * rz, cz = wxs * ry - wys * rx;
      const cn = Math.hypot(cx, cy, cz);
      if (cn > 1e-9) {
        const M = km * magnusCL(r * w / sp) * sp * sp;
        ax += M * cx / cn; ay += M * cy / cn; az += M * cz / cn;
        fm = M * m;
      }
    }
    let fp = 0;
    for (const p of precip) {
      // Raindrops/snowflakes hit the ball and transfer their momentum (they fall and drift with the wind).
      const ux = s[3] - wx, uy = s[4] + p.vf, uz = s[5] - wz, un = Math.hypot(ux, uy, uz);
      ax -= p.k * un * ux; ay -= p.k * un * uy; az -= p.k * un * uz;
      fp += p.k * un * un * m;
    }
    if (parts) { parts.fm = fm; parts.fp = fp; }
    return [s[3], s[4], s[5], ax, ay, az];
  };
  const add = (s, k, f) => s.map((v, i) => v + k[i] * f);

  let s = [0, launch.h0, 0, launch.v0 * Math.cos(th), launch.v0 * Math.sin(th), 0];
  let t = 0, nextSample = 0, path = 0;
  const samples = [];
  const record = (st, tt) => {
    const rx = st[3] - wx, ry = st[4], rz = st[5] - wz, vr = Math.hypot(rx, ry, rz);
    const parts = {};
    forces(st, tt, parts);
    samples.push({
      t: tt, x: st[0], y: st[1], z: st[2], v: Math.hypot(st[3], st[4], st[5]), vy: st[4],
      fd: 0.5 * env.rho * obj.cd * A * vr * vr, fm: parts.fm, fp: parts.fp, path,
    });
  };
  record(s, 0);
  nextSample = every;
  let landed = null;
  while (t < tMax) {
    const k1 = forces(s, t), k2 = forces(add(s, k1, dt / 2), t + dt / 2), k3 = forces(add(s, k2, dt / 2), t + dt / 2), k4 = forces(add(s, k3, dt), t + dt);
    const n = s.map((v, i) => v + dt / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
    if (n[1] < 0 && t > 0) {
      const f = s[1] / (s[1] - n[1]);
      const ls = s.map((v, i) => v + (n[i] - v) * f);
      ls[1] = 0;
      path += Math.hypot(ls[0] - s[0], ls[1] - s[1], ls[2] - s[2]);
      t += dt * f;
      record(ls, t);
      landed = ls;
      break;
    }
    path += Math.hypot(n[0] - s[0], n[1] - s[1], n[2] - s[2]);
    s = n; t += dt;
    if (t >= nextSample) { record(s, t); nextSample += every; }
  }
  const end = samples[samples.length - 1];
  let apex = samples[0], vmax = samples[0], vmin = samples[0];
  for (const p of samples) {
    if (p.y > apex.y) apex = p;
    if (p.v > vmax.v) vmax = p;
    if (p.v < vmin.v) vmin = p;
  }
  const lv = landed ? { x: landed[3], y: landed[4], z: landed[5] } : { x: 0, y: 0, z: 0 };
  const ke = v => 0.5 * m * v * v;
  const S0 = sp0 ? r * Math.hypot(sp0.x, sp0.y, sp0.z) / Math.max(1e-6, launch.v0) : 0;
  return {
    samples, apex, vmax, vmin, landed: !!landed,
    flightTime: end.t, range: Math.hypot(end.x, end.z), downrange: end.x, drift: end.z, pathLength: end.path,
    landSpeed: end.v, impactAngle: Math.atan2(-lv.y, Math.hypot(lv.x, lv.z)) * 180 / Math.PI,
    dragLoss: ke(launch.v0) + m * g * launch.h0 - ke(end.v),
    kd, km, A, mass: m, spinParam: S0, magnusCL0: magnusCL(S0), precipK: precip.reduce((a, p) => a + p.k, 0),
    terminal: env.rho > 0 ? Math.sqrt(2 * m * g / (env.rho * obj.cd * A)) : Infinity,
  };
}

// State at time t (s after release); after landing the object stays where it landed.
export function stateAt(sim, t) {
  const S = sim.samples;
  if (t <= 0) return { ...S[0], phase: 'release' };
  const last = S[S.length - 1];
  if (t >= last.t) return { ...last, v: 0, phase: sim.landed ? 'landed' : 'end' };
  let lo = 0, hi = S.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (S[mid].t <= t) lo = mid; else hi = mid; }
  const a = S[lo], b = S[hi], f = (t - a.t) / (b.t - a.t || 1);
  const out = {};
  for (const k of ['x', 'y', 'z', 'v', 'vy', 'fd', 'path']) out[k] = a[k] + (b[k] - a[k]) * f;
  out.t = t;
  out.phase = out.vy > 0.05 ? 'rising' : out.vy < -0.05 ? 'falling' : 'at the top';
  return out;
}
