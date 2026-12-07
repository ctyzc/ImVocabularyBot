// Рисунок котёнка (SVG) и комнаты. Цветной «контент» внутри монохромного интерфейса.

const FUR = '#18181d';
const FUR_HI = '#2a2a33';
const EYE = '#b6e04a';
const PINK = '#f29bb0';
const LINE = '#8d8d9a';

const STAGE = {
  kitten: { r: 38, rx: 30, ry: 29, by: 161, hy: 110, s: 0.78 },
  teen: { r: 34, rx: 35, ry: 36, by: 154, hy: 99, s: 0.9 },
  adult: { r: 32, rx: 41, ry: 43, by: 147, hy: 90, s: 1 },
};

function ears(cx, cy, r, droop) {
  const side = (k) => {
    const p = droop
      ? [[cx + k * r * 0.95, cy - r * 0.15], [cx + k * r * 1.38, cy - r * 0.72], [cx + k * r * 0.42, cy - r * 0.82]]
      : [[cx + k * r * 0.9, cy - r * 0.32], [cx + k * r * 0.8, cy - r * 1.28], [cx + k * r * 0.16, cy - r * 0.86]];
    const inner = p.map(([x, y]) => [x + (cx + k * r * 0.62 - x) * 0.38, y + (cy - r * 0.68 - y) * 0.38]);
    const pts = (a) => a.map((q) => q.map((v) => v.toFixed(1)).join(',')).join(' ');
    return `<polygon points="${pts(p)}" fill="${FUR}" stroke="${FUR}" stroke-width="5" stroke-linejoin="round"/>
            <polygon points="${pts(inner)}" fill="${PINK}" opacity=".75"/>`;
  };
  return side(-1) + side(1);
}

function face(cx, cy, r, pose) {
  const ex = r * 0.38, ey = cy + r * 0.02;
  let eyes;
  if (pose === 'happy' || pose === 'sleep') {
    const up = pose === 'happy' ? -1 : 1;
    eyes = [-1, 1].map((k) => `<path d="M${cx + k * ex - r * 0.17},${ey} q${r * 0.17},${up * r * 0.16} ${r * 0.34},0" stroke="${LINE}" stroke-width="3.2" fill="none" stroke-linecap="round"/>`).join('');
  } else {
    const sad = pose === 'sad';
    eyes = [-1, 1].map((k) => `
      <ellipse cx="${cx + k * ex}" cy="${ey}" rx="${r * 0.2}" ry="${r * (sad ? 0.2 : 0.24)}" fill="${EYE}"/>
      <ellipse cx="${cx + k * ex}" cy="${ey + (sad ? r * 0.04 : 0)}" rx="${r * 0.075}" ry="${r * (sad ? 0.15 : 0.19)}" fill="#0b0b0d"/>
      <circle cx="${cx + k * ex + r * 0.06}" cy="${ey - r * 0.09}" r="${r * 0.05}" fill="#fff"/>
      ${sad ? `<path d="M${cx + k * ex - k * r * 0.24},${ey - r * 0.36} l${k * r * 0.3},${r * 0.1}" stroke="${LINE}" stroke-width="2.5" stroke-linecap="round"/>` : ''}`).join('');
  }
  const ny = cy + r * 0.32;
  const mouth = pose === 'sad'
    ? `<path d="M${cx - r * 0.14},${ny + r * 0.24} q${r * 0.14},-${r * 0.12} ${r * 0.28},0" stroke="${LINE}" stroke-width="2.2" fill="none" stroke-linecap="round"/>`
    : `<path d="M${cx},${ny + r * 0.06} q-${r * 0.06},${r * 0.14} -${r * 0.16},${r * 0.08} M${cx},${ny + r * 0.06} q${r * 0.06},${r * 0.14} ${r * 0.16},${r * 0.08}" stroke="${LINE}" stroke-width="2.2" fill="none" stroke-linecap="round"/>`;
  const whiskers = [-1, 1].map((k) => [-0.06, 0.06, 0.18].map((d) =>
    `<line x1="${cx + k * r * 0.34}" y1="${ny + r * 0.06}" x2="${cx + k * r * 1.05}" y2="${ny + r * (d * 2.2)}" stroke="${LINE}" stroke-width="1.4" stroke-linecap="round" opacity=".7"/>`).join('')).join('');
  const blush = pose === 'happy' ? [-1, 1].map((k) => `<ellipse cx="${cx + k * r * 0.58}" cy="${ny}" rx="${r * 0.15}" ry="${r * 0.08}" fill="${PINK}" opacity=".55"/>`).join('') : '';
  return `${eyes}${blush}
    <path d="M${cx - r * 0.08},${ny - r * 0.05} h${r * 0.16} l-${r * 0.08},${r * 0.1} z" fill="${PINK}" stroke="${PINK}" stroke-width="2" stroke-linejoin="round"/>
    ${mouth}${whiskers}`;
}

function wear(cx, cy, r, items) {
  let out = '';
  if (items.includes('scarf')) out += `<text x="${cx}" y="${cy + r * 1.28}" font-size="${r * 0.85}" text-anchor="middle">🧣</text>`;
  if (items.includes('bow')) out += `<text x="${cx + r * 0.62}" y="${cy - r * 0.5}" font-size="${r * 0.55}" text-anchor="middle">🎀</text>`;
  if (items.includes('crown')) out += `<text x="${cx}" y="${cy - r * 0.78}" font-size="${r * 0.72}" text-anchor="middle">👑</text>`;
  return out;
}

/** SVG котёнка. stage: kitten|teen|adult; pose: sit|happy|sad|sleep; worn: ключи аксессуаров. */
export function petSVG({ stage = 'kitten', pose = 'sit', worn = [] } = {}) {
  const P = STAGE[stage] || STAGE.kitten;
  const { r, rx, ry, by, hy } = P;
  const cx = 100;
  let body;
  if (pose === 'sleep') {
    const hx = cx - rx * 0.95, hyy = 158, hr = r * 0.86;
    body = `
      <ellipse cx="${cx + 6}" cy="190" rx="${rx * 1.6}" ry="6" fill="#000" opacity=".18"/>
      <path d="M${cx + rx * 1.35},176 C${cx + rx * 1.9},150 ${cx + rx * 0.4},196 ${cx - rx * 0.5},186" stroke="${FUR}" stroke-width="11" fill="none" stroke-linecap="round"/>
      <ellipse cx="${cx + 8}" cy="168" rx="${rx * 1.45}" ry="${ry * 0.68}" fill="${FUR}"/>
      <ellipse cx="${cx + 18}" cy="158" rx="${rx * 0.8}" ry="${ry * 0.25}" fill="${FUR_HI}" opacity=".6"/>
      ${ears(hx, hyy, hr, false)}
      <circle cx="${hx}" cy="${hyy}" r="${hr}" fill="${FUR}"/>
      ${face(hx, hyy, hr, 'sleep')}
      ${wear(hx, hyy, hr, worn.filter((w) => w !== 'scarf'))}
      <text x="${hx + hr * 0.9}" y="${hyy - hr * 1.1}" font-size="16" fill="#7e8aa8" font-weight="700" font-family="system-ui">z</text>
      <text x="${hx + hr * 1.35}" y="${hyy - hr * 1.55}" font-size="22" fill="#7e8aa8" font-weight="700" font-family="system-ui">Z</text>`;
  } else {
    body = `
      <ellipse cx="${cx}" cy="190" rx="${rx * 1.25}" ry="6" fill="#000" opacity=".18"/>
      <path d="M${cx + rx * 0.75},${by + ry * 0.75} C${cx + rx * 1.9},${by + ry * 0.95} ${cx + rx * 1.85},${by - ry * 0.55} ${cx + rx * 1.25},${by - ry * 0.95}"
            stroke="${FUR}" stroke-width="${r * 0.3}" fill="none" stroke-linecap="round"/>
      <ellipse cx="${cx}" cy="${by}" rx="${rx}" ry="${ry}" fill="${FUR}"/>
      <ellipse cx="${cx - rx * 0.25}" cy="${by - ry * 0.35}" rx="${rx * 0.35}" ry="${ry * 0.45}" fill="${FUR_HI}" opacity=".55"/>
      <ellipse cx="${cx - rx * 0.38}" cy="${by + ry * 0.9}" rx="${r * 0.28}" ry="${r * 0.17}" fill="${FUR_HI}"/>
      <ellipse cx="${cx + rx * 0.38}" cy="${by + ry * 0.9}" rx="${r * 0.28}" ry="${r * 0.17}" fill="${FUR_HI}"/>
      ${ears(cx, hy, r, pose === 'sad')}
      <circle cx="${cx}" cy="${hy}" r="${r}" fill="${FUR}"/>
      <ellipse cx="${cx - r * 0.35}" cy="${hy - r * 0.45}" rx="${r * 0.3}" ry="${r * 0.16}" fill="${FUR_HI}" opacity=".5"/>
      ${face(cx, hy, r, pose)}
      ${wear(cx, hy, r, worn)}`;
  }
  return `<svg class="kitty" viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <g transform="translate(100 192) scale(${P.s}) translate(-100 -192)">${body}</g></svg>`;
}

// Места предметов в комнате (в процентах от сцены)
const SLOTS = {
  garland: { x: 50, y: 5, size: 7, repeat: 7 },
  shelf: { x: 15, y: 30, size: 15 },
  plant: { x: 7, y: 66, size: 13 },
  scratcher: { x: 22, y: 66, size: 14 },
  sofa: { x: 82, y: 62, size: 21 },
  aquarium: { x: 36, y: 34, size: 11 },
  bed: { x: 70, y: 82, size: 14 },
  bowl: { x: 30, y: 86, size: 9 },
  box: { x: 88, y: 88, size: 11 },
  yarn: { x: 63, y: 92, size: 7 },
  mouse: { x: 40, y: 93, size: 7 },
  teaser: { x: 10, y: 88, size: 9 },
};

/** Комната с котёнком. pet — view.pet из /api/game. */
export function sceneHTML(pet, { pose } = {}) {
  const owned = new Set(pet.owned);
  const items = Object.entries(SLOTS)
    .filter(([k]) => owned.has(k))
    .map(([k, s]) => {
      const emoji = { garland: '✨', shelf: '📚', plant: '🪴', scratcher: '🪵', sofa: '🛋️', aquarium: '🐠', bed: '🧺', bowl: '🍽️', box: '📦', yarn: '🧶', mouse: '🐭', teaser: '🪶' }[k];
      const txt = s.repeat ? Array(s.repeat).fill(emoji).join(' ') : emoji;
      return `<span class="room-item" style="left:${s.x}%;top:${s.y}%;font-size:${s.size}cqw">${txt}</span>`;
    })
    .join('');
  const view = owned.has('bigben')
    ? `<svg viewBox="0 0 60 50" class="win-view"><rect width="60" height="50" fill="#f6b38a"/><circle cx="46" cy="14" r="7" fill="#ffe2a6"/>
       <rect x="22" y="10" width="12" height="40" fill="#6e5440"/><polygon points="22,10 28,1 34,10" fill="#6e5440"/>
       <circle cx="28" cy="18" r="4" fill="#ffe9b8" stroke="#4a3828"/><rect x="0" y="40" width="60" height="10" fill="#7f6550"/></svg>`
    : `<svg viewBox="0 0 60 50" class="win-view"><rect width="60" height="50" fill="#9cc7ea"/><circle cx="46" cy="14" r="7" fill="#fff1b5"/>
       <ellipse cx="18" cy="18" rx="10" ry="4" fill="#fff" opacity=".9"/><ellipse cx="25" cy="30" rx="12" ry="4" fill="#fff" opacity=".7"/></svg>`;
  return `<div class="room">
    <div class="room-wall"></div><div class="room-floor"></div>
    <div class="room-window">${view}</div>
    ${owned.has('rug') ? '<div class="room-rug"></div>' : ''}
    ${items}
    <div class="room-cat" data-act="pet-cat">${petSVG({ stage: pet.stage, pose: pose || pet.pose, worn: pet.owned.filter((k) => ['bow', 'scarf', 'crown'].includes(k)) })}</div>
  </div>`;
}
