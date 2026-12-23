// Demo clips with known speeds, drawn frame by frame and recorded in the browser (app.js makeDemo).
// Each: W, H, total seconds, draw(ctx, t), the scale line, its length in metres, and what to tell the user.
const W = 1280, H = 720, PPM = 30, GROUND = 620, G = 9.81;
const rad = d => d * Math.PI / 180;

// Path of a ball from (x, h) metres that bounces once: returns t => {x, h}.
function flight(x, h, vx, vy, bounce, keep) {
  const tHit = (vy + Math.sqrt(vy * vy + 2 * G * h)) / G, up = (G * tHit - vy) * bounce;
  return Object.assign(t => {
    if (t < tHit) return { x: x + vx * t, h: h + vy * t - G * t * t / 2 };
    const s = t - tHit;
    return { x: x + vx * tHit + vx * keep * s, h: Math.max(0, up * s - G * s * s / 2) };
  }, { tHit });
}

function backdrop(c) {
  const sky = c.createLinearGradient(0, 0, 0, GROUND);
  sky.addColorStop(0, '#6aa6d8'); sky.addColorStop(1, '#bcd9ee');
  c.fillStyle = sky; c.fillRect(0, 0, W, GROUND);
  c.fillStyle = '#3f7d3a'; c.fillRect(0, GROUND - 40, W, H);
}
function ball(c, x, h) {
  c.fillStyle = '#c1121f';
  c.beginPath(); c.arc(x * PPM, GROUND - h * PPM, 7, 0, Math.PI * 2); c.fill();
}

function throwDemo() {
  const x0 = 4, lead = 0.6, a = rad(8), fly = flight(x0, 2, 30 * Math.cos(a), 30 * Math.sin(a), 0.45, 0.8);
  const px0 = x0 * PPM, y0 = GROUND - 2 * PPM;
  return {
    W, H, total: 2.4, len: 20, truth: { release: 30, angle: 8 },
    scale: [{ x: px0 / W, y: GROUND / H }, { x: (px0 + 20 * PPM) / W, y: GROUND / H }],
    message: 'Demo: ball released at 108 km/h (30 m/s), 8° up, from 2 m. Scale line is set on the cones.',
    draw(c, t) {
      backdrop(c);
      c.fillStyle = '#c9b27a'; c.fillRect(60, GROUND - 6, 720, 18);
      c.fillStyle = '#fff'; c.fillRect(px0 - 2, GROUND - 10, 4, 26); c.fillRect(px0 + 20 * PPM - 2, GROUND - 10, 4, 26);
      c.fillStyle = '#ff7a00';
      for (const cx of [px0, px0 + 20 * PPM]) { c.beginPath(); c.moveTo(cx - 9, GROUND + 12); c.lineTo(cx + 9, GROUND + 12); c.lineTo(cx, GROUND - 12); c.fill(); }
      c.fillStyle = '#123'; c.font = '20px sans-serif'; c.fillText('0 m', px0 - 14, GROUND + 40); c.fillText('20 m', px0 + 20 * PPM - 20, GROUND + 40);
      // thrower: a big moving shape the tracker should ignore
      const sway = Math.sin(t * 6) * 6;
      c.fillStyle = '#20304a'; c.fillRect(px0 - 60 + sway, y0 - 40, 34, 100);
      c.beginPath(); c.arc(px0 - 43 + sway, y0 - 55, 16, 0, Math.PI * 2); c.fill();
      if (t >= lead) { const b = fly(t - lead); ball(c, b.x, b.h); }
    },
  };
}

// A delivery that pitches short of the batter and is driven back over the bowler.
// Speeds in m/s, angles in degrees; the defaults are the demo, other values are for testing.
export function battingDemo({ bowl = 31, down = 6, hit = 36, up = 25, hidden = 0.03 } = {}) {
  const off = 500 / PPM, lead = 0.5, release = off + 19.1, atBat = off + 1.2; // metres from the left edge
  const come = flight(release, 2.2, -bowl * Math.cos(rad(down)), -bowl * Math.sin(rad(down)), 0.5, 0.9);
  let tc = 0;
  while (come(tc).x > atBat) tc += 1e-4;
  const c0 = come(tc), go = flight(c0.x, c0.h, hit * Math.cos(rad(up)), hit * Math.sin(rad(up)), 0.45, 0.8);
  const total = lead + tc + 1.25;
  const stumps = (c, m) => { c.fillStyle = '#f3e3b0'; for (const d of [-4, 0, 4]) c.fillRect(m * PPM + d - 1, GROUND - 21, 2, 21); };
  const limb = (c, x, y, a, l, w, color) => { c.strokeStyle = color; c.lineWidth = w; c.lineCap = 'round'; c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); c.stroke(); };
  return {
    W, H, total, len: 20.12, truth: { bowl, hit, up, tc: lead + tc, contact: { x: c0.x * PPM, y: GROUND - c0.h * PPM }, height: c0.h, pitched: come.tHit },
    scale: [{ x: off * PPM / W, y: GROUND / H }, { x: (off + 20.12) * PPM / W, y: GROUND / H }],
    message: `Demo: bowled at ${(bowl * 3.6).toFixed(0)} km/h, hit at ${(hit * 3.6).toFixed(0)} km/h, ${up}° up. Scale line is set between the stumps.`,
    draw(c, t) {
      const s = t - lead;
      backdrop(c);
      c.fillStyle = '#c9b27a'; c.fillRect((off - 1.5) * PPM, GROUND - 5, 23.1 * PPM, 16);
      stumps(c, off); stumps(c, off + 20.12);
      // bowler: runs in, arm comes over, follows through
      const bx = (release + 0.6 - Math.min(0, s) * 4 - Math.min(0.5, Math.max(0, s)) * 2) * PPM;
      c.fillStyle = '#20304a'; c.fillRect(bx - 8, GROUND - 50, 16, 50);
      c.beginPath(); c.arc(bx, GROUND - 58, 8, 0, Math.PI * 2); c.fill();
      limb(c, bx, GROUND - 46, -Math.PI / 2 - Math.max(-2.6, Math.min(2.2, s * 14)), 20, 6, '#20304a');
      if (s >= 0 && s < tc - hidden) { const b = come(s); ball(c, b.x, b.h); }
      if (s >= tc + hidden) { const b = go(s - tc); ball(c, b.x, b.h); }
      // batter, and the bat coming through the ball
      const px = (off + 0.25) * PPM, hy = GROUND - 33;
      c.fillStyle = '#e9edf3'; c.fillRect(px - 9, GROUND - 48, 17, 48);
      c.fillStyle = '#123a7a'; c.beginPath(); c.arc(px, GROUND - 56, 8, 0, Math.PI * 2); c.fill();
      const reach = Math.atan2(GROUND - c0.h * PPM - hy, c0.x * PPM - px), sw = Math.max(-0.16, Math.min(0.12, s - tc));
      limb(c, px, hy, reach - sw * 17, 32, 6, '#d9b36c');
    },
  };
}

export const demo = kind => (kind === 'batting' ? battingDemo() : throwDemo());
