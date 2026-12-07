import { api, isDemo, flushReviews } from './api.js';
import { schedule, previews, State } from './fsrs.js';
import { checkTyped, MATURE_DAYS } from './core.js';
import { lookup, speak } from './dict.js';
import { ITEMS, itemByKey, PET_RULES } from './game.js';
import { petSVG, sceneHTML } from './pet.js';

const tg = window.Telegram?.WebApp;
const $main = document.getElementById('main');
const $tabbar = document.getElementById('tabbar');

const ls = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

const S = {
  tab: 'learn',
  mode: ls.get('iv.mode', 'flip'),
  me: null,
  partners: [],
  queue: null,
  stats: null,
  session: null,
  cards: null,
  filter: 'all',
  search: '',
  draft: null,
  game: null, // состояние игры с /api/game
  petPose: null, // временная поза после действия (мурчит, ест)
};

// ───────── утилиты ─────────
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const initials = (name) => ((name || '').match(/[\p{L}\p{N}]+/gu) || ['?']).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
const exampleFirst = () => ls.get('iv.exampleFirst', '0') === '1';
const showRu = () => ls.get('iv.showRu', '1') === '1';
const haptic = (kind = 'light') => { try { tg?.HapticFeedback?.impactOccurred(kind); } catch { /* ignore */ } };

function stemRegex(word) {
  // Подсветка/скрытие слова в примере вместе с формами: analyse → analysed, analysis
  const w = word.trim().toLowerCase();
  const stem = w.length > 5 ? w.slice(0, Math.max(4, w.length - 3)) : w;
  return new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[a-z]*`, 'gi');
}
const highlight = (text, word) => esc(text).replace(stemRegex(word), (m) => `<b>${m}</b>`);
const mask = (text, word) => esc(text).replace(stemRegex(word), (m) => '_'.repeat(Math.min(10, m.length)));

let toastTimer;
function toast(text, isErr = false) {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = `toast glass${isErr ? ' err' : ''}`;
  el.textContent = text;
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 2600);
}

const errText = (e) => e?.data?.error || e?.message || 'Что-то пошло не так';

const ICON = {
  learn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="14" height="15" rx="3"/><path d="M7 3h11a3 3 0 0 1 3 3v11"/></svg>',
  words: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r=".6" fill="currentColor"/><circle cx="4" cy="12" r=".6" fill="currentColor"/><circle cx="4" cy="18" r=".6" fill="currentColor"/></svg>',
  add: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>',
  stats: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M5 20V11M12 20V4M19 20v-6"/></svg>',
  sound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>',
  pet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 10V4l4 3h6l4-3v6"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M9.5 12.5h.01M14.5 12.5h.01"/><path d="M11 15.5h2l-1 1z"/></svg>',
};

// ───────── навигация ─────────
const TABS = [
  ['learn', 'Учить'],
  ['pet', 'Котик'],
  ['words', 'Слова'],
  ['add', 'Добавить'],
  ['stats', 'Мы'],
];

function renderTabbar() {
  $tabbar.innerHTML =
    '<i class="plate"></i>' +
    TABS.map(([id, label]) => `<button data-tab="${id}" class="${S.tab === id ? 'on' : ''}" aria-label="${label}">${ICON[id]}<span>${label}</span></button>`).join('');
  movePlate();
}
function movePlate() {
  const btn = $tabbar.querySelector(`[data-tab="${S.tab}"]`);
  const plate = $tabbar.querySelector('.plate');
  if (!btn || !plate) return;
  plate.style.width = btn.offsetWidth + 'px';
  plate.style.transform = `translateX(${btn.offsetLeft - 6}px)`;
  $tabbar.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.tab));
}
$tabbar.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (b) go(b.dataset.tab);
});
window.addEventListener('resize', movePlate);

function go(tab) {
  S.tab = tab;
  S.session = null;
  $tabbar.hidden = false;
  tg?.BackButton?.hide();
  movePlate();
  haptic('soft');
  load(tab);
}

async function load(tab) {
  if (tab === 'learn') {
    render();
    try {
      [S.queue, S.stats, S.game] = await Promise.all([api.queue(), api.stats().catch(() => S.stats), api.game().catch(() => S.game)]);
    } catch (e) {
      return renderError(e);
    }
  } else if (tab === 'pet') {
    render();
    try { S.game = await api.game(); } catch (e) { return renderError(e); }
  } else if (tab === 'words') {
    render();
    try { S.cards = (await api.cards()).cards; } catch (e) { return renderError(e); }
  } else if (tab === 'stats') {
    render();
    try { [S.stats, S.game] = await Promise.all([api.stats(), api.game().catch(() => S.game)]); } catch (e) { return renderError(e); }
  }
  if (S.tab === tab) render();
}

function render() {
  const view = S.session ? viewSession() : { learn: viewLearn, pet: viewPet, words: viewWords, add: viewAdd, stats: viewStats }[S.tab]();
  $main.innerHTML = view;
  $main.querySelector('[autofocus]')?.focus();
}

const loader = () => '<div class="loader">' + [8, 16, 24, 12, 20, 8].map((h, i) => `<i style="height:${h}px;animation-delay:${i * 90}ms"></i>`).join('') + '</div>';

function renderError(e) {
  const forbidden = e?.status === 403 && e.data?.your_id;
  $main.innerHTML = `<div class="page">
    <h1 class="title">Нет доступа</h1>
    <p class="subtitle">${esc(errText(e))}</p>
    ${forbidden ? `<div class="tile">Твой Telegram ID: <b>${esc(e.data.your_id)}</b><br><span class="muted small">Добавь его в секрет ALLOWED_IDS и перезапусти деплой (README).</span></div>` : ''}
    <button class="btn accent mt" data-act="retry">Повторить</button>
  </div>`;
}

// ───────── экран «Учить» ─────────
function viewLearn() {
  const q = S.queue;
  if (!q) return loader();
  const total = q.items.length;
  const deckEmpty = total === 0 && q.newLeftInDeck === 0 && !q.counts.review && !(S.stats?.totalCards > 0);
  const mine = S.stats?.users?.find((u) => u.id === S.stats.me);
  const others = S.stats?.users?.filter((u) => u.id !== S.stats.me) || [];

  return `<div class="page">
    ${isDemo ? '<div class="banner"><b>Демо-режим.</b> Открыто не из Telegram — данные хранятся только в этом браузере.</div>' : ''}
    ${q.offline ? '<div class="banner"><b>Нет сети.</b> Ответы сохранятся и отправятся позже.</div>' : ''}
    <div class="home-train glass">
    <h1 class="title">Сегодня</h1>
    <p class="subtitle">${mine ? `Стрик ${mine.streak} ${plural(mine.streak, 'день', 'дня', 'дней')} · сегодня ${mine.today} ${plural(mine.today, 'карта', 'карты', 'карт')}` : 'IELTS-словарь на двоих'}</p>

    <div class="label">Режим</div>
    <div class="segment" id="mode">
      <i class="plate"></i>
      <button data-mode="flip" class="${S.mode === 'flip' ? 'on' : ''}">Карточки</button>
      <button data-mode="type" class="${S.mode === 'type' ? 'on' : ''}">Напиши слово</button>
    </div>

    <div class="mt">
      ${total
        ? `<button class="btn accent big block" data-act="start">Начать</button>`
        : deckEmpty
          ? `<button class="btn accent big block" data-act="seed">Загрузить стартовую колоду IELTS</button>`
          : `<div class="tile center">На сегодня всё 🎉${q.nextLearningDue ? `<br><span class="muted small">Следующая карточка в изучении — в ${new Date(q.nextLearningDue).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}</span>` : ''}</div>`}
    </div>
    </div>

    <div class="home-rest">
      ${S.game ? homePet(S.game) : ''}
      ${S.game ? `<div class="label">Задания дня</div>${S.game.quests.map(questRow).join('')}` : ''}
      ${others.length ? `<div class="label">Вместе</div>${others.map(partnerRow).join('')}` : ''}
    </div>
  </div>`;
}

// ───────── котёнок: общие куски ─────────
const COIN = '🪙';

function petStatus(p) {
  if (p.pose === 'sleep') return 'спит 💤';
  if (p.fullness < 25) return 'проголодался 🥺';
  if (p.mood < 25) return 'скучает';
  if (p.pose === 'happy') return 'доволен 😺';
  return 'ждёт тебя';
}

function homePet(g) {
  const p = g.pet;
  return `<div class="home-pet" data-act="go-pet">
    <div class="mini">${petSVG({ stage: p.stage, pose: p.pose, worn: p.owned.filter((k) => itemByKey[k]?.kind === 'wear') })}</div>
    <div class="grow"><div class="nm">${esc(p.name)}</div><div class="muted small">${petStatus(p)}${p.bothToday ? ' · вы оба занимались 💞' : ''}</div></div>
    <div class="coins">${COIN} ${g.coins.balance}</div>
  </div>`;
}

function questRow(q, won = false) {
  return `<div class="quest${won ? ' won' : q.done ? ' done' : ''}">
    <div class="check">${q.done ? '✓' : ''}</div>
    <div class="grow"><div class="t">${esc(q.title)}</div>${q.done ? '' : `<div class="bar"><i style="width:${Math.round((q.progress / q.target) * 100)}%"></i></div>`}</div>
    <div class="rw">${q.done ? 'готово' : q.hint || `${q.progress}/${q.target}`} · +${q.reward} ${COIN}</div>
  </div>`;
}

function timeAgo(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'только что';
  if (m < 60) return `${m} мин назад`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ч назад`;
  return new Date(ts).toLocaleDateString('ru', { day: 'numeric', month: 'short' });
}

function eventText(e, petName) {
  const it = itemByKey[e.item];
  const who = e.mine ? 'Ты' : esc(e.name);
  const what = {
    buy: `купил(а) ${it ? `${it.emoji} ${esc(it.title.toLowerCase())}` : ''}`,
    feed: `покормил(а) котёнка ${it?.emoji || ''}`,
    pet: 'погладил(а) котёнка 🤍',
    play: `поиграл(а) с котёнком ${it?.emoji || ''}`,
    rename: `назвал(а) котёнка «${esc(e.item || '')}»`,
  }[e.action] || e.action;
  return `<div><b>${who}</b> ${what} · ${timeAgo(e.ts)}</div>`;
}

// ───────── экран «Котик» ─────────
function viewPet() {
  const g = S.game;
  if (!g) return loader();
  const p = g.pet;
  const toys = ITEMS.filter((i) => i.kind === 'toy' && p.owned.includes(i.key));
  const foodCount = Object.values(p.food).reduce((a, b) => a + b, 0);
  const unlocked = g.achievements.filter((a) => a.unlocked).length;
  const nextLine = p.next
    ? `<div class="grow-line">Сейчас: ${esc(p.stageTitle)} · до стадии «${esc(p.next.title)}» ещё ${p.next.at - p.progress} ${plural(p.next.at - p.progress, 'верный ответ', 'верных ответа', 'верных ответов')} (ваших вместе)
         <div class="bar"><i style="width:${Math.min(100, Math.round((p.progress / p.next.at) * 100))}%"></i></div></div>`
    : `<div class="grow-line">Взрослый кот — вырос благодаря вам обоим 🐾</div>`;
  return `<div class="page">
    <div class="pet-head">
      <h1 class="title" data-act="rename" title="Переименовать">${esc(p.name)}</h1>
      <div class="coins">${COIN} ${g.coins.balance}</div>
    </div>
    ${sceneHTML(p, { pose: S.petPose })}
    <div class="meters">
      <div class="meter"><div class="row"><span>Сытость</span><span>${p.fullness}%</span></div><div class="bar"><i style="width:${p.fullness}%"></i></div></div>
      <div class="meter"><div class="row"><span>Настроение</span><span>${p.mood}%</span></div><div class="bar"><i style="width:${p.mood}%"></i></div></div>
    </div>
    ${p.bothToday ? '<div class="grow-line">💞 Вы оба сегодня занимались — котёнку радостно</div>' : ''}
    ${nextLine}
    <div class="pet-actions">
      <button class="btn" data-act="pet-cat"${p.petsLeft ? '' : ' disabled'}>Погладить${p.petsLeft < PET_RULES.petsPerDay ? ` · ${p.petsLeft}` : ''}</button>
      <button class="btn" data-act="feed-sheet">Покормить${foodCount ? ` · ${foodCount}` : ''}</button>
      <button class="btn" data-act="play-sheet">Поиграть${toys.length ? '' : ''}</button>
    </div>
    <button class="btn accent big block mt" data-act="shop">Магазин</button>

    <div class="label">Задания дня</div>
    ${g.quests.map(questRow).join('')}

    <div class="label">Достижения · ${unlocked}/${g.achievements.length}</div>
    <div class="ach-grid">${g.achievements
      .slice()
      .sort((a, b) => b.unlocked - a.unlocked)
      .map((a) => `<div class="ach${a.unlocked ? '' : ' locked'}"><div class="em">${a.emoji}</div><div class="nm">${esc(a.title)}</div><div class="ds">${esc(a.desc)} · ${a.reward} ${COIN}</div></div>`)
      .join('')}</div>

    ${g.events.length ? `<div class="label">Что происходило</div><div class="feed">${g.events.map((e) => eventText(e, p.name)).join('')}</div>` : ''}
  </div>`;
}

function shopItemBtn(it, g, { action } = {}) {
  const owned = it.kind !== 'food' && g.pet.owned.includes(it.key);
  const cant = !owned && g.coins.balance < it.price;
  const have = it.kind === 'food' ? g.pet.food[it.key] || 0 : 0;
  const label = action === 'feed' && have ? `есть ×${have}` : action === 'play' && owned ? playLabel(it, g) : owned ? 'уже есть' : `${it.price} ${COIN}`;
  const act = action === 'feed' && have ? `data-feed="${it.key}"` : action === 'play' && owned ? `data-play="${it.key}"` : `data-buy="${it.key}"`;
  const dim = owned && !action ? ' owned' : cant && !(action === 'feed' && have) && !(action === 'play' && owned) ? ' cant' : '';
  return `<button class="shop-item${dim}" ${act}><div class="em">${it.emoji}</div><div class="nm">${esc(it.title)}</div><div class="pr">${label}</div></button>`;
}

function playLabel(it, g) {
  const ready = g.pet.playReady[it.key] || 0;
  if (ready <= Date.now()) return 'поиграть';
  const m = Math.ceil((ready - Date.now()) / 60000);
  return `через ${m >= 60 ? Math.ceil(m / 60) + ' ч' : m + ' мин'}`;
}

function openShop() {
  const g = S.game;
  const sec = (kind, title) => `<div class="label">${title}</div><div class="shop-grid">${ITEMS.filter((i) => i.kind === kind).map((i) => shopItemBtn(i, g)).join('')}</div>`;
  openSheet(`<div style="display:flex;align-items:center;gap:10px"><h2 style="flex:1;margin:0">Магазин</h2><div class="coins">${COIN} ${g.coins.balance}</div></div>
    <p class="muted small">Монетки: +1 за верный ответ, +${g.quests[0]?.reward ?? 20} за задание дня, награды за достижения. Покупки общие.</p>
    ${sec('food', 'Еда')}${sec('toy', 'Игрушки')}${sec('furniture', 'Для комнаты')}${sec('wear', 'Для котёнка')}`);
}

function openFoodSheet() {
  const g = S.game;
  openSheet(`<h2>Чем покормить?</h2><p class="muted small">Сытость ${g.pet.fullness}%. Еду можно купить прямо здесь.</p>
    <div class="shop-grid">${ITEMS.filter((i) => i.kind === 'food').map((i) => shopItemBtn(i, g, { action: 'feed' })).join('')}</div>`);
}

function openPlaySheet() {
  const g = S.game;
  openSheet(`<h2>Во что поиграть?</h2><p class="muted small">Каждую игрушку можно брать раз в ${PET_RULES.playCooldown / 3600000} часа.</p>
    <div class="shop-grid">${ITEMS.filter((i) => i.kind === 'toy').map((i) => shopItemBtn(i, g, { action: 'play' })).join('')}</div>`);
}

let poseTimer;
function showReaction(pose = 'happy', hearts = '💗') {
  S.petPose = pose;
  if (S.tab === 'pet' && !S.session) render();
  const room = document.querySelector('.room');
  if (room && hearts) {
    const h = document.createElement('div');
    h.className = 'hearts';
    h.textContent = hearts;
    room.append(h);
    setTimeout(() => h.remove(), 1200);
  }
  document.querySelector('.room-cat')?.classList.add('bump');
  clearTimeout(poseTimer);
  poseTimer = setTimeout(() => { S.petPose = null; if (S.tab === 'pet' && !S.session) render(); }, 2500);
}

async function petAction(action, item) {
  try {
    S.game = await api.act(action, item);
    closeSheet();
    haptic(action === 'pet' ? 'soft' : 'medium');
    showReaction(action === 'feed' ? 'happy' : 'happy', action === 'feed' ? '😋' : action === 'play' ? '✨' : '💗');
  } catch (e) {
    toast(errText(e), true);
  }
}

async function buyItem(key, reopen) {
  try {
    S.game = await api.buy(key);
    const it = itemByKey[key];
    haptic('medium');
    toast(`${it.emoji} ${it.title} — куплено`);
    if (reopen) reopen(); else closeSheet();
    if (S.tab === 'pet' && !S.session) render();
  } catch (e) {
    toast(errText(e), true);
  }
}

function partnerRow(u) {
  return `<div class="partner">
    <div class="avatar">${esc(initials(u.name))}</div>
    <div class="grow"><div class="name">${esc(u.name)}</div><div class="muted small">сегодня ${u.today} · неделя ${u.week}${u.accuracy != null ? ` · ${u.accuracy}% верно` : ''}</div></div>
    <div class="streak">🔥 ${u.streak}</div>
  </div>`;
}

function placeSegmentPlate() {
  const seg = document.getElementById('mode');
  if (!seg) return;
  const on = seg.querySelector('button.on');
  const plate = seg.querySelector('.plate');
  plate.style.width = on.offsetWidth + 'px';
  plate.style.transform = `translateX(${on.offsetLeft - 4}px)`;
}

// ───────── сессия ─────────
async function startSession() {
  const [q, before] = await Promise.all([api.queue(), api.game().catch(() => S.game)]);
  if (!q.items.length) return load('learn');
  S.session = { items: q.items, i: 0, revealed: false, typed: '', verdict: null, shownAt: Date.now(), answered: 0, correct: 0, newSeen: 0, finished: false, before, after: null, startedAt: Date.now() };
  $tabbar.hidden = true;
  tg?.BackButton?.show();
  render();
}

function current() {
  const s = S.session;
  return s?.items[s.i];
}

const canType = (card) => !!(card.ru || card.definition_en);

function viewSession() {
  const s = S.session;
  const it = current();
  if (!it || s.finished) return viewDone();
  const c = it.card;
  const typeMode = S.mode === 'type' && canType(c);
  const left = s.items.length - s.i;
  const progress = s.answered / (s.answered + left);
  const badge = it.isNew ? '<span class="badge on">новое</span>' : it.state.state === State.Review ? '<span class="badge">повторение</span>' : '<span class="badge">изучаю</span>';

  let front;
  if (typeMode) {
    front = `${badge}
      <div class="prompt-ru">${esc(c.ru || '—')}</div>
      ${c.definition_en ? `<div class="prompt-def">${mask(c.definition_en, c.word)}</div>` : ''}
      ${c.example && !s.revealed ? `<div class="answer ex" style="animation:none">${mask(c.example, c.word)}</div>` : ''}
      ${s.revealed ? `<div class="word">${esc(c.word)}</div>${ipaLine(c)}` : ''}`;
  } else {
    // Переключатель прямо на карточке: показывать ли пример до «Показать ответ»
    const exSwitch = c.example && !s.revealed
      ? `<div class="card-switch" data-act="toggle-example" role="switch" aria-checked="${exampleFirst()}" tabindex="0">Пример<span class="switch sm${exampleFirst() ? ' on' : ''}" aria-hidden="true"><i></i></span></div>`
      : s.revealed && c.ru && c.definition_en
        ? `<div class="card-switch" data-act="toggle-ru" role="checkbox" aria-checked="${showRu()}" tabindex="0"><span class="tick${showRu() ? ' on' : ''}" aria-hidden="true">✓</span>Перевод</div>`
        : '';
    front = `<div class="card-top">${badge}${exSwitch}</div><div class="word">${esc(c.word)}</div>${ipaLine(c)}${
      exampleFirst() && c.example ? `<div class="ex front-ex">${highlight(c.example, c.word)}</div>` : ''}`;
  }

  const back = s.revealed
    ? `<div class="answer">
        ${typeMode ? '' : c.definition_en
          ? `<div class="ru">${highlight(c.definition_en, c.word)}</div>${c.ru && showRu() ? `<div class="def">${esc(c.ru)}</div>` : ''}`
          : `<div class="ru">${esc(c.ru || '—')}</div>`}
        ${c.example && !(exampleFirst() && !typeMode) ? `<div class="ex">${highlight(c.example, c.word)}</div>` : ''}
      </div>`
    : '';

  const verdict = s.verdict
    ? `<div class="verdict ${s.verdict === 'wrong' ? 'danger-text' : 'ok'}">${
        s.verdict === 'exact' ? 'Верно' : s.verdict === 'typo' ? `Почти: «${esc(s.typed)}» — опечатка` : `Неверно${s.typed ? `: «${esc(s.typed)}»` : ''}`
      }</div>`
    : '';

  const suggested = s.verdict ? { exact: 3, typo: 2, wrong: 1 }[s.verdict] : 3;
  const names = { 1: 'Снова', 2: 'Трудно', 3: 'Хорошо', 4: 'Легко' };
  const controls = s.revealed
    ? `<div class="ratings">${[1, 2, 3, 4]
        .map((g) => `<button class="btn${g === suggested ? ' accent' : ''}" data-rate="${g}">${names[g]}</button>`)
        .join('')}</div>`
    : typeMode
      ? `<form class="typed" data-form="type"><input class="input" name="answer" placeholder="Напиши слово по-английски" autocomplete="off" autocapitalize="off" spellcheck="false" autofocus><button class="btn accent">Проверить</button></form>
         <button class="btn text block mt-s" data-act="giveup">Не помню — показать</button>`
      : `<button class="btn accent big block reveal" data-act="reveal">Показать ответ</button>`;

  return `<div>
    <div class="session-top">
      <div class="progress"><i style="transform:scaleX(${progress.toFixed(3)})"></i></div>
      <div class="session-counts">отвечено <b>${s.answered}</b></div>
      <button class="btn sm" data-act="quit">Завершить</button>
    </div>
    <div class="flash glass">
      ${front}
      ${back}
      ${verdict}
      <div class="spacer"></div>
    </div>
    ${controls}
  </div>`;
}

function ipaLine(c) {
  return `<div class="ipa">${c.ipa ? esc(c.ipa) : ''}<button class="icon-btn" data-act="speak" aria-label="Произнести">${ICON.sound}</button></div>`;
}

function viewDone() {
  const s = S.session;
  const pct = s.answered ? Math.round((s.correct / s.answered) * 100) : 0;
  return `<div class="page done">
    <div class="big-emoji">${s.finished ? '✅' : '🎉'}</div>
    <h1 class="title">${s.finished ? 'Тренировка завершена' : 'Всё повторено!'}</h1>
    <p class="subtitle">Прогресс сохранён</p>
    <div class="grid2" style="text-align:left">
      <div class="stat"><b>${s.answered}</b><span>${plural(s.answered, 'ответ', 'ответа', 'ответов')}</span></div>
      <div class="stat"><b>${pct}%</b><span>верных ответов</span></div>
      <div class="stat"><b>${s.newSeen}</b><span>новых слов</span></div>
      <div class="stat"><b>${Math.max(1, Math.round((Date.now() - s.startedAt) / 60000))} мин</b><span>на тренировку</span></div>
    </div>
    ${rewardsBlock(s)}
    <button class="btn accent big mt" data-act="finish">На главную</button>
  </div>`;
}

// Итоги в монетках: сравниваем состояние игры до и после тренировки
function rewardsBlock(s) {
  if (!s.before) return '';
  if (!s.after) return `<div class="mt">${loader()}</div>`;
  const b = s.before, a = s.after;
  const coins = a.coins.earned - b.coins.earned;
  const doneBefore = new Set(b.quests.filter((q) => q.done).map((q) => q.key));
  const quests = a.quests.filter((q) => q.done && !doneBefore.has(q.key));
  const had = new Set(b.achievements.filter((x) => x.unlocked).map((x) => x.key));
  const ach = a.achievements.filter((x) => x.unlocked && !had.has(x.key));
  const p = a.pet;
  const grew = a.pet.stage !== b.pet.stage;
  return `<div class="label" style="text-align:left">Награда</div>
    <div class="reward">+${coins} ${COIN}</div>
    ${quests.map((q) => questRow(q, true)).join('')}
    ${ach.map((x) => `<div class="unlocked"><div class="em">${x.emoji}</div><div class="grow"><b>${esc(x.title)}</b><div class="muted small">${esc(x.desc)}</div></div><div class="rw muted small">+${x.reward} ${COIN}</div></div>`).join('')}
    <div class="home-pet mt" data-act="go-pet">
      <div class="mini">${petSVG({ stage: p.stage, pose: grew ? 'happy' : p.pose === 'sleep' ? 'sleep' : 'happy', worn: p.owned.filter((k) => itemByKey[k]?.kind === 'wear') })}</div>
      <div class="grow" style="text-align:left"><div class="nm">${esc(p.name)}</div><div class="muted small">${grew ? `вырос — теперь ${esc(p.stageTitle)}! 🎉` : `рад за тебя · у тебя ${a.coins.balance} ${COIN}`}</div></div>
    </div>`;
}

async function loadRewards(s) {
  await flushReviews();
  api.sessionDone(s.answered);
  try {
    s.after = await api.game();
    S.game = s.after;
  } catch {
    s.before = null; // без сети — просто без блока наград
  }
  if (S.session === s) render();
}

function reveal() {
  const s = S.session;
  if (!s || s.revealed) return;
  s.revealed = true;
  haptic('light');
  render();
}

function checkAnswer(value) {
  const s = S.session;
  s.typed = value.trim();
  s.verdict = checkTyped(s.typed, current().card.word);
  try { tg?.HapticFeedback?.notificationOccurred(s.verdict === 'wrong' ? 'error' : 'success'); } catch { /* ignore */ }
  s.revealed = true;
  render();
}

async function rate(g) {
  const s = S.session;
  const it = current();
  if (!s || !it || !s.revealed) return;
  haptic(g === 1 ? 'heavy' : 'light');
  const now = Date.now();
  const mode = S.mode === 'type' && canType(it.card) ? 'type' : 'flip';
  api.review({ card_id: it.card.id, rating: g, mode, elapsed_ms: now - s.shownAt });
  s.answered++;
  if (g > 1) s.correct++;
  if (it.isNew) s.newSeen++;

  // Карточки «в изучении» с коротким интервалом возвращаются в эту же сессию, как в Anki
  const next = schedule(it.state, g, now);
  if (next.state !== State.Review && next.due - now < 20 * 60_000) {
    const again = { ...it, state: next, isNew: false, previews: previews(next, next.due) };
    const pos = Math.min(s.items.length, s.i + 1 + Math.max(3, Math.round((next.due - now) / 60_000)));
    s.items.splice(pos, 0, again);
  }

  s.i++;
  s.revealed = false;
  s.verdict = null;
  s.typed = '';
  s.shownAt = Date.now();
  if (!current()) {
    loadRewards(s);
    tg?.BackButton?.hide();
  }
  render();
}

function quitSession() {
  const s = S.session;
  // Уже на экране итогов или ещё ничего не ответили — просто домой
  if (!s || s.finished || !current() || !s.answered) {
    S.session = null;
    return go('learn');
  }
  s.finished = true;
  loadRewards(s);
  tg?.BackButton?.hide();
  haptic('medium');
  render();
}

// ───────── экран «Слова» ─────────
function statusOf(c) {
  if (!c.my) return 'new';
  if (c.my.state === State.Review && c.my.stability >= MATURE_DAYS) return 'learned';
  return 'learning';
}

function viewWords() {
  if (!S.cards) return loader();
  const q = S.search.trim().toLowerCase();
  const counts = { all: S.cards.length, new: 0, learning: 0, learned: 0 };
  for (const c of S.cards) counts[statusOf(c)]++;
  const list = S.cards
    .filter((c) => S.filter === 'all' || statusOf(c) === S.filter)
    .filter((c) => !q || c.word.toLowerCase().includes(q) || c.ru.toLowerCase().includes(q))
    .sort((a, b) => a.word.localeCompare(b.word));
  const names = { all: 'Все', new: 'Новые', learning: 'Изучаю', learned: 'Выучено' };
  const badge = { new: '<span class="badge">новое</span>', learning: '<span class="badge">изучаю</span>', learned: '<span class="badge on">выучено</span>' };
  const shown = list.slice(0, 300);
  return `<div class="page">
    <h1 class="title">Слова</h1>
    <p class="subtitle">Общая колода · ${S.cards.length} ${plural(S.cards.length, 'слово', 'слова', 'слов')}</p>
    <div class="search glass"><input class="input" id="search" placeholder="Поиск по слову или переводу" value="${esc(S.search)}" autocomplete="off"></div>
    <div class="chips">${Object.keys(names).map((k) => `<button class="chip${S.filter === k ? ' on' : ''}" data-filter="${k}">${names[k]} ${counts[k]}</button>`).join('')}</div>
    <div class="list">
      ${shown.map((c, i) => `<div class="item" data-card="${c.id}" style="animation-delay:${i < 20 ? i * 22 : 0}ms">
          <div class="grow"><div class="w">${esc(c.word)}</div><div class="t">${esc(c.ru || c.definition_en || '—')}</div></div>
          ${badge[statusOf(c)]}
        </div>`).join('') || '<div class="tile muted center">Ничего не найдено</div>'}
      ${list.length > shown.length ? `<div class="muted small center mt">…и ещё ${list.length - shown.length}. Уточни поиск.</div>` : ''}
    </div>
  </div>`;
}

function cardForm(c, { lookupBtn = false } = {}) {
  const f = (name, label, value, multi = false, hint = '') => `<div class="field"><label for="f-${name}">${label}</label>${
    multi
      ? `<textarea class="input" id="f-${name}" name="${name}" rows="2">${esc(value)}</textarea>`
      : `<input class="input" id="f-${name}" name="${name}" value="${esc(value)}" autocomplete="off"${name === 'word' ? ' autocapitalize="off" spellcheck="false"' : ''}>`
  }${hint ? `<div class="hint">${hint}</div>` : ''}</div>`;
  return `
    ${lookupBtn
      ? `<div class="field"><label for="f-word">Слово</label><div class="typed" style="margin:0"><input class="input" id="f-word" name="word" value="${esc(c.word)}" placeholder="например, mitigate" autocomplete="off" autocapitalize="off" spellcheck="false" autofocus><button type="button" class="btn" data-act="lookup">Найти</button></div><div class="hint">«Найти» подтянет определение, пример, транскрипцию и подсказку перевода</div></div>`
      : f('word', 'Слово', c.word)}
    ${f('ru', 'Перевод', c.ru, false, lookupBtn ? 'Перевод подсказывается автоматически — проверь и поправь' : '')}
    ${f('definition_en', 'Определение (англ.)', c.definition_en, true)}
    ${f('example', 'Пример', c.example, true)}
    ${f('ipa', 'Транскрипция', c.ipa)}
    <input type="hidden" name="audio_url" value="${esc(c.audio_url || '')}">
    <input type="hidden" name="tags" value="${esc(c.tags || '')}">`;
}

function openSheet(html) {
  closeSheet();
  const back = document.createElement('div');
  back.className = 'sheet-back';
  back.dataset.act = 'close-sheet';
  const sheet = document.createElement('div');
  sheet.className = 'sheet glass';
  sheet.innerHTML = html;
  document.body.append(back, sheet);
  sheet.querySelector('[autofocus]')?.focus();
  return sheet;
}
function closeSheet() {
  document.querySelectorAll('.sheet, .sheet-back').forEach((e) => e.remove());
}

function openCard(id) {
  const c = S.cards.find((x) => x.id === id);
  if (!c) return;
  const who = c.added_by ? ([S.me, ...S.partners].find((u) => u?.id === c.added_by)?.name || '') : 'стартовая колода';
  const st = c.my ? `ошибок ${c.my.lapses ?? 0} · следующее повторение ${new Date(c.my.due).toLocaleDateString('ru')}` : 'ты ещё не изучал(а)';
  openSheet(`<form data-form="edit" data-id="${c.id}">
    <h2>${esc(c.word)}</h2>
    <div class="muted small">${who ? `Добавлено: ${esc(who)} · ` : ''}${esc(st)}</div>
    ${cardForm(c)}
    <div class="row-actions mt"><button type="button" class="btn danger" data-act="delete">Удалить</button><button class="btn accent">Сохранить</button></div>
  </form>`);
}

// ───────── экран «Добавить» ─────────
function viewAdd() {
  const d = (S.draft ||= { word: '', ru: '', definition_en: '', example: '', ipa: '', audio_url: '', tags: 'mine' });
  return `<div class="page">
    <h1 class="title">Новое слово</h1>
    <p class="subtitle">Появится в общей колоде у обоих</p>
    <form data-form="add" class="panel glass">
      ${cardForm(d, { lookupBtn: true })}
      <button class="btn accent big block mt">Добавить в колоду</button>
    </form>
  </div>`;
}

function readForm(form) {
  return Object.fromEntries(new FormData(form).entries());
}

async function doLookup(form) {
  const word = form.word.value.trim();
  if (!word) return toast('Сначала введи слово', true);
  const btn = form.querySelector('[data-act="lookup"]');
  btn.disabled = true;
  btn.textContent = '…';
  try {
    const r = await lookup(word);
    S.draft = { ...readForm(form) };
    for (const k of ['ru', 'definition_en', 'example', 'ipa', 'audio_url']) if (r[k] && !S.draft[k]) S.draft[k] = r[k];
    if (!r.definition_en && !r.ru) toast('Словарь ничего не нашёл — заполни вручную', true);
    render();
  } catch {
    toast('Словарь недоступен — заполни вручную', true);
    btn.disabled = false;
    btn.textContent = 'Найти';
  }
}

// ───────── экран «Мы» (статистика + настройки) ─────────
function viewStats() {
  const st = S.stats;
  if (!st) return loader();
  const users = st.users;
  const maxWeek = Math.max(1, ...users.map((u) => u.week));
  const shades = ['var(--accent)', 'rgb(255 255 255 / .45)'];
  return `<div class="page">
    <h1 class="title">Мы</h1>
    <p class="subtitle">В колоде ${st.totalCards} ${plural(st.totalCards, 'слово', 'слова', 'слов')}</p>

    ${users.length > 1 ? `<div class="tile">
      <div class="muted small">Повторений за неделю</div>
      ${users.map((u, i) => `<div class="mt-s" style="display:flex;justify-content:space-between"><span>${esc(u.name)}</span><b>${u.week}</b></div>
        <div class="bar-cmp"><i style="width:${(u.week / maxWeek) * 100}%;background:${shades[i % 2]}"></i></div>`).join('')}
    </div>` : ''}

    ${users.map(userPanel).join('')}

    <div class="label">Колода</div>
    <div class="row-actions">
      <button class="btn" data-act="seed">Стартовые колоды</button>
      <button class="btn" data-act="export">Экспорт</button>
    </div>
    <p class="muted small center mt">Бэкап базы делается автоматически каждый день в GitHub.</p>
  </div>`;
}

function userPanel(u) {
  const max = Math.max(1, ...u.heatmap.map((d) => d.count));
  const level = (n) => (n === 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4)));
  // Выравниваем сетку по неделям: первый столбец начинается с понедельника
  const first = new Date(u.heatmap[0].day + 'T00:00:00Z').getUTCDay();
  const pad = (first + 6) % 7;
  const cells = [...Array(pad).fill('<i style="visibility:hidden"></i>'), ...u.heatmap.map((d) => `<i data-l="${level(d.count)}" title="${d.day}: ${d.count}"></i>`)];
  return `<div class="panel glass user-stats">
    <div class="user-head"><div class="avatar">${esc(initials(u.name))}</div><div class="name">${esc(u.name)}</div><div class="streak">🔥 ${u.streak}</div></div>
    <div class="grid2">
      <div class="stat"><b>${u.today}</b><span>сегодня</span></div>
      <div class="stat"><b>${u.week}</b><span>за 7 дней</span></div>
      <div class="stat"><b>${u.learned}</b><span>выучено (≥ ${MATURE_DAYS} д)</span></div>
      <div class="stat"><b>${u.accuracy == null ? '—' : u.accuracy + '%'}</b><span>верно за 30 дней</span></div>
      <div class="stat"><b>${u.inStudy}</b><span>в изучении всего</span></div>
      <div class="stat"><b>${u.due}</b><span>ждут повторения</span></div>
      ${(() => {
        const pl = S.game?.players?.find((x) => x.id === u.id);
        return pl ? `<div class="stat"><b>${pl.earned} ${COIN}</b><span>заработано монеток</span></div>
          <div class="stat"><b>${pl.achievements}/${S.game.achievements.length}</b><span>достижений</span></div>` : '';
      })()}
    </div>
    <div class="heat">${cells.join('')}</div>
  </div>`;
}

async function openSeed() {
  const sheet = openSheet(`<h2>Стартовые колоды</h2><div class="muted">Загрузка…</div>`);
  try {
    const { groups, labels } = await api.seedInfo();
    const keys = [...Object.keys(labels || {}).filter((k) => groups[k]), ...Object.keys(groups).filter((k) => !labels?.[k])];
    sheet.innerHTML = `<h2>Стартовые колоды</h2>
      <p class="muted">Слова добавятся в общую колоду. Уже имеющиеся не задублируются.</p>
      <div class="chips" id="seed-chips">${keys.map((k) => `<button class="chip on" data-seed="${k}">${esc(labels?.[k] || k)} · ${groups[k]}</button>`).join('')}</div>
      <button class="btn accent big block" data-act="seed-go">Добавить выбранное</button>`;
  } catch (e) {
    sheet.innerHTML = `<h2>Стартовые колоды</h2><p class="danger-text">${esc(errText(e))}</p>`;
  }
}

async function doExport() {
  if (!isDemo) {
    // Внутри Telegram скачивание файлов работает не везде — бот пришлёт файлы в чат
    try {
      await api.exportToChat();
      toast('Бот прислал файлы в чат');
    } catch (e) {
      toast(errText(e), true);
    }
    return;
  }
  try {
    const data = await api.exportAll();
    const stamp = new Date().toISOString().slice(0, 10);
    download(`ielts-vocab-${stamp}.json`, JSON.stringify(data, null, 2), 'application/json');
    // CSV для импорта в настоящий Anki: «Файл → Импорт», разделитель — точка с запятой
    const cell = (s) => `"${String(s || '').replace(/"/g, '""')}"`;
    const back = (c) => [c.ru, c.definition_en, c.example && `<i>${c.example}</i>`].filter(Boolean).join('<br>');
    const csv = data.cards.map((c) => [cell(c.word + (c.ipa ? ` ${c.ipa}` : '')), cell(back(c)), cell(c.tags)].join(';')).join('\n');
    download(`ielts-vocab-anki-${stamp}.csv`, csv, 'text/csv');
    toast('Экспорт готов');
  } catch (e) {
    toast(errText(e), true);
  }
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ───────── события ─────────
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act],[data-rate],[data-mode],[data-filter],[data-card],[data-step],[data-seed],[data-buy],[data-feed],[data-play]');
  if (!t) return;

  if (t.dataset.buy) {
    const sheetTitle = document.querySelector('.sheet h2')?.textContent || '';
    const reopen = sheetTitle.startsWith('Чем') ? openFoodSheet : sheetTitle.startsWith('Во что') ? openPlaySheet : openShop;
    return buyItem(t.dataset.buy, reopen);
  }
  if (t.dataset.feed) return petAction('feed', t.dataset.feed);
  if (t.dataset.play) return petAction('play', t.dataset.play);

  if (t.dataset.rate) return rate(+t.dataset.rate);
  if (t.dataset.mode) {
    S.mode = t.dataset.mode;
    ls.set('iv.mode', S.mode);
    document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
    placeSegmentPlate();
    return haptic('soft');
  }
  if (t.dataset.filter) { S.filter = t.dataset.filter; return render(); }
  if (t.dataset.card) return openCard(+t.dataset.card);
  if (t.dataset.seed) return t.classList.toggle('on');

  switch (t.dataset.act) {
    case 'retry': return boot();
    case 'go-pet': return go('pet');
    case 'toggle-ru':
      ls.set('iv.showRu', showRu() ? '0' : '1');
      haptic('soft');
      return render();
    case 'toggle-example': {
      const on = !exampleFirst();
      ls.set('iv.exampleFirst', on ? '1' : '0');
      haptic('soft');
      return render();
    }
    case 'pet-cat':
      if (!S.game?.pet.petsLeft) return toast(`${S.game?.pet.name || 'Котёнок'} хочет поспать — погладишь завтра 😴`);
      return petAction('pet');
    case 'feed-sheet': return openFoodSheet();
    case 'play-sheet': return openPlaySheet();
    case 'shop': return openShop();
    case 'rename':
      return openSheet(`<form data-form="rename"><h2>Как назовём котёнка?</h2>
        <input class="input mt" name="name" maxlength="24" value="${esc(S.game?.pet.name || '')}" autocomplete="off" autofocus>
        <button class="btn accent big block mt">Сохранить</button></form>`);
    case 'start': return startSession().catch((err) => toast(errText(err), true));
    case 'reveal': return reveal();
    case 'giveup': S.session.verdict = 'wrong'; S.session.typed = ''; S.session.revealed = true; return render();
    case 'speak': return speak(current()?.card.word ?? '', current()?.card.audio_url);
    case 'quit': return quitSession();
    case 'finish': S.session = null; return go('learn');
    case 'lookup': return doLookup(t.closest('form'));
    case 'close-sheet': return closeSheet();
    case 'seed': return openSeed();
    case 'export': return doExport();
    case 'seed-go': {
      const tags = [...document.querySelectorAll('#seed-chips .chip.on')].map((c) => c.dataset.seed);
      if (!tags.length) return toast('Выбери хотя бы одну колоду', true);
      t.disabled = true;
      try {
        const r = await api.seed(tags);
        closeSheet();
        toast(r.added ? `Добавлено ${r.added} ${plural(r.added, 'слово', 'слова', 'слов')}` : 'Эти слова уже в колоде');
        S.cards = null;
        load(S.tab);
      } catch (err) {
        t.disabled = false;
        toast(errText(err), true);
      }
      return;
    }
    case 'delete': {
      const form = t.closest('form');
      const ok = await confirmBox('Удалить слово из общей колоды? Оно пропадёт у обоих.');
      if (!ok) return;
      try {
        await api.deleteCard(+form.dataset.id);
        S.cards = S.cards.filter((c) => c.id !== +form.dataset.id);
        closeSheet();
        render();
        toast('Удалено');
      } catch (err) { toast(errText(err), true); }
      return;
    }
  }
});

function confirmBox(text) {
  if (tg?.showConfirm && tg.isVersionAtLeast?.('6.2')) return new Promise((r) => tg.showConfirm(text, r));
  return Promise.resolve(window.confirm(text));
}

document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form;

  if (kind === 'type') return checkAnswer(form.answer.value);
  if (kind === 'rename') {
    try {
      S.game = await api.renamePet(form.name.value);
      closeSheet();
      render();
    } catch (err) {
      toast(errText(err), true);
    }
    return;
  }

  const data = readForm(form);
  if (!data.word?.trim()) return toast('Введи слово', true);
  const btn = form.querySelector('button:not([type=button])');
  btn.disabled = true;
  try {
    if (kind === 'add') {
      await api.addCard(data);
      S.draft = null;
      S.cards = null;
      toast(`«${data.word.trim()}» добавлено`);
      render();
    } else if (kind === 'edit') {
      const { card } = await api.updateCard(+form.dataset.id, data);
      S.cards = S.cards.map((c) => (c.id === card.id ? { ...card, my: c.my } : c));
      closeSheet();
      render();
      toast('Сохранено');
    }
  } catch (err) {
    btn.disabled = false;
    toast(errText(err), true);
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'search') {
    S.search = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const el = document.getElementById('search');
    el.focus();
    el.setSelectionRange(pos, pos);
  }
});

document.addEventListener('keydown', (e) => {
  if (!S.session || !current()) return;
  if (e.target.closest?.('input, textarea')) return;
  if (!S.session.revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); return reveal(); }
  if (S.session.revealed && ['1', '2', '3', '4'].includes(e.key)) return rate(+e.key);
  if (S.session.revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); return rate(+document.querySelector('.ratings .btn.accent')?.dataset.rate || 3); }
});

tg?.BackButton?.onClick(() => quitSession());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushReviews(); });
window.addEventListener('pagehide', () => flushReviews());

// ───────── старт ─────────
async function boot() {
  if (tg) {
    tg.ready();
    tg.expand();
    try { tg.setHeaderColor('#090A0D'); tg.setBackgroundColor('#090A0D'); tg.setBottomBarColor?.('#090A0D'); } catch { /* старые клиенты */ }
    try { tg.disableVerticalSwipes?.(); } catch { /* ignore */ }
  }
  renderTabbar();
  $main.innerHTML = loader();
  try {
    const me = await api.me();
    S.me = me.user;
    S.partners = me.partners;
  } catch (e) {
    return renderError(e);
  }
  go('learn');
}

// Плашка сегмента ставится после каждой отрисовки «Учить»
new MutationObserver(() => placeSegmentPlate()).observe($main, { childList: true });

boot();
