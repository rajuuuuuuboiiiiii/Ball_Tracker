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
function ball(c, x, h, color = '#c1121f', r = 7) {
  c.fillStyle = color;
  c.beginPath(); c.arc(x * PPM, GROUND - h * PPM, r, 0, Math.PI * 2); c.fill();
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

// Per game: pitch length, release point (metres from the batter's end) and height, ball speed and
// downward angle, hit speed and angle, where the ball is met, and how the ball looks.
const GAMES = {
  cricket: { len: 20.12, from: 19.1, high: 2.2, bowl: 31, down: 6, hit: 36, up: 25, at: 1.2, color: '#c1121f', r: 7, threw: 'bowled', line: 'between the stumps' },
  baseball: { len: 18.44, from: 16.8, high: 1.8, bowl: 40, down: 0.8, hit: 44, up: 28, at: 0.4, color: '#fbfaf5', r: 7, threw: 'pitched', line: 'from the plate to the mound' },
  softball: { len: 13.11, from: 11.6, high: 0.7, bowl: 28, down: -4.5, hit: 30, up: 22, at: 0.4, color: '#e8f03c', r: 9, threw: 'pitched', line: 'from the plate to the pitcher’s circle' },
};

// A ball delivered from the right and hit back over whoever sent it. Speeds are in m/s, angles in
// degrees; the defaults are the demos, other values (and miss: a swing that doesn't connect) are for testing.
export function battingDemo({ sport = 'cricket', hidden = 0.03, miss = false, ...over } = {}) {
  const G1 = { ...GAMES[sport], ...over }, { len, bowl, down, hit, up } = G1, cricket = sport === 'cricket';
  const off = 500 / PPM, lead = 0.5, release = off + G1.from, atBat = off + G1.at; // metres from the left edge
  const come = flight(release, G1.high, -bowl * Math.cos(rad(down)), -bowl * Math.sin(rad(down)), 0.5, 0.9);
  let tc = 0;
  while (come(tc).x > atBat) tc += 1e-4;
  const c0 = come(tc), go = flight(c0.x, c0.h, hit * Math.cos(rad(up)), hit * Math.sin(rad(up)), 0.45, 0.8);
  const caught = tc + (G1.at + 1.3) / bowl; // into the gloves behind the batter, on a miss
  const stumps = (c, m) => { c.fillStyle = '#f3e3b0'; for (const d of [-4, 0, 4]) c.fillRect(m * PPM + d - 1, GROUND - 21, 2, 21); };
  const limb = (c, x, y, a, l, w, color) => { c.strokeStyle = color; c.lineWidth = w; c.lineCap = 'round'; c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); c.stroke(); };
  const mph = v => `${(v * 3.6).toFixed(0)} km/h (${(v * 2.23694).toFixed(0)} mph)`;
  return {
    W, H, total: lead + tc + 1.25, len, truth: { bowl, hit, up, tc: lead + tc, contact: { x: c0.x * PPM, y: GROUND - c0.h * PPM }, height: c0.h, pitched: come.tHit },
    scale: [{ x: off * PPM / W, y: GROUND / H }, { x: (off + len) * PPM / W, y: GROUND / H }],
    message: `Demo: ${G1.threw} at ${mph(bowl)}, hit at ${mph(hit)}, ${up}° up. Scale line is set ${G1.line}.`,
    draw(c, t) {
      const s = t - lead, shirt = cricket ? '#20304a' : '#7a1f2b';
      backdrop(c);
      c.fillStyle = '#c9b27a';
      if (cricket) {
        c.fillRect((off - 1.5) * PPM, GROUND - 5, 23.1 * PPM, 16);
        stumps(c, off); stumps(c, off + len);
      } else {
        c.fillRect((off - 2.5) * PPM, GROUND - 5, 6 * PPM, 16); c.fillRect((off + len - 2.5) * PPM, GROUND - 5, 5 * PPM, 16);
        c.fillStyle = '#fff'; c.fillRect(off * PPM - 6, GROUND - 1, 12, 3); c.fillRect((off + len) * PPM - 8, GROUND - 2, 16, 3);
      }
      // bowler or pitcher: the arm comes over the top, or right round and under for softball
      const run = cricket ? 4 : 0.6;
      const bx = (release + 0.6 - Math.min(0, s) * run - Math.min(0.5, Math.max(0, s)) * run / 2) * PPM;
      c.fillStyle = shirt; c.fillRect(bx - 8, GROUND - 50, 16, 50);
      c.beginPath(); c.arc(bx, GROUND - 58, 8, 0, Math.PI * 2); c.fill();
      const swing = Math.max(-2.6, Math.min(2.2, s * 14));
      if (sport === 'softball') limb(c, bx, GROUND - 44, Math.PI / 2 + Math.max(-6, Math.min(1.6, s * 18)), 22, 6, shirt);
      else limb(c, bx, GROUND - 46, -Math.PI / 2 - swing, 20, 6, shirt);
      if (!cricket) { // catcher
        c.fillStyle = '#20304a'; c.fillRect((off - 1.9) * PPM, GROUND - 26, 16, 26);
        c.beginPath(); c.arc((off - 1.6) * PPM, GROUND - 32, 7, 0, Math.PI * 2); c.fill();
      }
      const b = s < 0 ? null : miss ? (s < caught ? come(s) : null) : s < tc - hidden ? come(s) : s >= tc + hidden ? go(s - tc) : null;
      if (b) ball(c, b.x, b.h, G1.color, G1.r);
      // batter, and the bat coming through the ball
      const px = (off + (cricket ? 0.25 : -0.35)) * PPM, hy = GROUND - 33;
      c.fillStyle = cricket ? '#e9edf3' : '#5b6472'; c.fillRect(px - 9, GROUND - 48, 17, 48);
      c.fillStyle = '#123a7a'; c.beginPath(); c.arc(px, GROUND - 56, 8, 0, Math.PI * 2); c.fill();
      const reach = Math.atan2(GROUND - c0.h * PPM - hy, c0.x * PPM - px), sw = Math.max(-0.16, Math.min(0.12, s - tc));
      limb(c, px, hy, reach - (miss ? 0.7 : 0) - sw * 17, 32, 6, cricket ? '#d9b36c' : '#c08a4a');
    },
  };
}

export const demo = (kind, sport) => (kind === 'batting' ? battingDemo({ sport: sport in GAMES ? sport : 'cricket' }) : throwDemo());
