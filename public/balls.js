// Drawings of every object, sized in centimetres so the rack shows them at true relative size.
const arcStitch = (color) => `<g fill="none" stroke="${color}" stroke-width="3"><path d="M22 9C42 32 42 68 22 91M78 9C58 32 58 68 78 91"/><path stroke-width="9" stroke-dasharray="2.500 6" d="M22 9C42 32 42 68 22 91M78 9C58 32 58 68 78 91"/></g>`;
const dimples = [30, 43, 57, 70].flatMap((y, r) => [22, 36, 50, 64, 78].map(x => `<circle cx="${x + (r % 2) * 7 - 3}" cy="${y}" r="3.500"/>`)).join('');

// name, width and height in cm, colour of its flight line, [viewBox, drawing], and whether it points along its flight
export const BALLS = {
  cricket: { name: 'Cricket', w: 7.2, h: 7.2, line: '#b3202c', box: '0 0 100 100', art: `<circle cx="50" cy="50" r="50" fill="#a81c29"/><g transform="rotate(18 50 50)" fill="none" stroke="#f6e9d2"><path stroke-width="3" d="M50 0v100"/><path stroke-width="4" stroke-dasharray="4 5" d="M42 3v94M58 3v94"/></g>` },
  baseball: { name: 'Baseball', w: 7.4, h: 7.4, line: '#ffffff', box: '0 0 100 100', art: `<circle cx="50" cy="50" r="48" fill="#fdfcf7" stroke="#8c93a3" stroke-width="4"/>${arcStitch('#c8202f')}` },
  softball: { name: 'Softball', w: 9.7, h: 9.7, line: '#e8e13c', box: '0 0 100 100', art: `<circle cx="50" cy="50" r="50" fill="#e8e13c"/>${arcStitch('#c8202f')}` },
  tennis: { name: 'Tennis', w: 6.7, h: 6.7, line: '#d3e53a', box: '0 0 100 100', art: `<circle cx="50" cy="50" r="50" fill="#c6da2f"/><path d="M12 17C44 30 44 70 12 83M88 17C56 30 56 70 88 83" fill="none" stroke="#fff" stroke-width="6"/>` },
  soccer: { name: 'Soccer', w: 22, h: 22, line: '#ffffff', box: '0 0 100 100', art: `<clipPath id="cs"><circle cx="50" cy="50" r="49"/></clipPath><circle cx="50" cy="50" r="49" fill="#fff" stroke="#14213d" stroke-width="2"/><g clip-path="url(#cs)"><path fill="#14213d" d="m50 33 16 12-6 19H40l-6-19zM50 0l14 8-14 9-14-9zM100 36l-4 18-14-9 2-16zM0 36l4 18 14-9-2-16zM76 92l-18 6 3-16 15-3zM24 92l18 6-3-16-15-3z"/><path fill="none" stroke="#14213d" stroke-width="2.500" d="M50 17v16M82 45l-16 0M18 45h16M61 82l-1-18M39 82l1-18M64 8l20 21M36 8 16 29M96 54 76 79M4 54l20 25"/></g>` },
  amfootball: { name: 'Football', w: 28, h: 17, line: '#8a4a22', along: true, box: '0 0 168 100', art: `<path fill="#8a4a22" d="M0 50C30 8 60 0 84 0s54 8 84 50c-30 42-60 50-84 50S30 92 0 50z"/><path fill="none" stroke="#fff" stroke-width="7" d="M34 15c7 22 7 48 0 70M134 15c-7 22-7 48 0 70"/><path stroke="#fff" stroke-width="5" d="M58 32h52M64 23v18M75 23v18M84 23v18M93 23v18M104 23v18"/>` },
  rugby: { name: 'Rugby', w: 28, h: 19, line: '#ffffff', along: true, box: '0 0 148 100', art: `<ellipse cx="74" cy="50" rx="72.500" ry="48.500" fill="#fff" stroke="#8c93a3" stroke-width="3"/><path fill="#1d5fae" d="M44 6c-9 26-9 62 0 88l14 4c-9-28-9-68 0-96zM104 6c9 26 9 62 0 88l-14 4c9-28 9-68 0-96z"/>` },
  basketball: { name: 'Basketball', w: 24, h: 24, line: '#dd7a2c', box: '0 0 100 100', art: `<circle cx="50" cy="50" r="49" fill="#dd7a2c" stroke="#3a1d0c" stroke-width="2"/><path fill="none" stroke="#3a1d0c" stroke-width="2.500" d="M50 1v98M1 50h98M18 13c20 22 20 52 0 74M82 13c-20 22-20 52 0 74"/>` },
  volleyball: { name: 'Volleyball', w: 21, h: 21, line: '#ffffff', box: '0 0 100 100', art: `<clipPath id="cv"><circle cx="50" cy="50" r="49"/></clipPath><g clip-path="url(#cv)"><path fill="#ffd23f" d="M0 0h100v100H0z"/><path fill="#1d5fae" d="M50 50C46 24 60 4 84-4L10-6C2 20 18 44 50 50z"/><path fill="#fff" d="M50 50c24 9 48 1 60-22l-6 70C80 98 56 80 50 50z"/><path fill="none" stroke="#14213d" stroke-width="2" d="M50 50C46 24 60 4 84-4M50 50c24 9 48 1 60-22M50 50c-20 16-24 38-12 60M50 50C18 44 2 20 10-6M50 50c6 30 30 48 54 48M50 50C32 62 12 60-6 48M32 47C22 26 30 6 48-4M56 74c16 18 34 22 50 8M36 66C24 72 10 72-4 66"/></g><circle cx="50" cy="50" r="49" fill="none" stroke="#14213d" stroke-width="2"/>` },
  golf: { name: 'Golf', w: 4.3, h: 4.3, line: '#ffffff', box: '0 0 100 100', art: `<circle cx="50" cy="50" r="47" fill="#fff" stroke="#8c93a3" stroke-width="6"/><g fill="#c3c9d6">${dimples}</g>` },
  vortex: { name: 'Vortex', w: 31, h: 9, line: '#f26b21', along: true, box: '0 0 310 90', art: `<path fill="#2a74c9" d="M0 8h62l22 28h76v18H84L62 82H0l14-26V34z"/><path fill="#f26b21" d="M138 45C160 4 196 0 224 0c34 0 64 18 86 45-22 27-52 45-86 45-28 0-64-4-86-45z"/><path fill="none" stroke="#14213d" stroke-width="5" d="M186 5c-10 24-10 56 0 80M246 3c10 26 10 58 0 84"/>` },
  frisbee: { name: 'Frisbee', w: 27, h: 7, line: '#1d5fae', box: '0 0 270 70', art: `<path fill="#154a8a" d="M0 32c0 22 60 38 135 38s135-16 135-38z"/><ellipse cx="135" cy="32" rx="135" ry="32" fill="#2a74c9"/><ellipse cx="135" cy="28" rx="96" ry="20" fill="none" stroke="#fff" stroke-width="4"/>` },
  other: { name: 'Anything', w: 8, h: 7, line: '#6d7484', box: '0 0 100 88', art: `<path fill="#7b8292" d="M12 30 38 4l34 2 26 30-6 34-30 18-40-6L0 58z"/><path fill="#99a0ae" d="M12 30 38 4l34 2-20 26z"/>` },
};

let uid = 0; // clip ids must be unique, because each ball can be on the page twice
export const ballSvg = (id, attrs = '') => { const b = BALLS[id]; uid++; return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.box}" ${attrs}>${b.art.replace(/(id="|url\(#)(c[sv])/g, `$1$2${uid}`)}</svg>`; };

// Canvas needs an image; the callback redraws once it has loaded.
const sprites = {};
export function ballSprite(id, ready) {
  if (!sprites[id]) {
    const im = new Image(), b = BALLS[id];
    im.onload = () => ready && ready();
    im.src = 'data:image/svg+xml,' + encodeURIComponent(ballSvg(id, `width="${b.w * 12}" height="${b.h * 12}"`));
    sprites[id] = im;
  }
  return sprites[id].complete && sprites[id].naturalWidth ? sprites[id] : null;
}

// A row of balls that drives a hidden <select>, so the rest of the app only deals with the select.
export function buildRack(el, select) {
  el.innerHTML = Object.entries(BALLS).map(([id, b]) =>
    `<button type="button" data-id="${id}">${ballSvg(id, `aria-hidden="true" style="width:calc(var(--cm)*${b.w});height:calc(var(--cm)*${b.h})"`)}<span>${b.name}</span></button>`).join('');
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    select.value = b.dataset.id;
    select.dispatchEvent(new Event('change'));
  });
}
export function syncRack(el, id) {
  el.querySelectorAll('button').forEach(b => {
    const on = b.dataset.id === id, was = b.classList.contains('on');
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    // Keep the chosen ball visible when the rack scrolls sideways on a phone.
    if (on && !was && el.scrollWidth > el.clientWidth) el.scrollLeft = b.offsetLeft - el.offsetLeft - (el.clientWidth - b.offsetWidth) / 2;
  });
}
