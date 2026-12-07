// Демо-сервер в браузере: тот же API, что у Worker'а, но данные в localStorage.
// Нужен, чтобы посмотреть приложение без Telegram и проверить логику локально.

import { schedule, newCardState } from './fsrs.js';
import { buildQueue, computeStats, startOfDay } from './core.js';
import { buildGame, applyAction, checkBuy } from './game.js';

const KEY = 'iv.demoDb';
const DAY = 86_400_000;
const ME = 1;
const PARTNER = 2;

function load() {
  try { const v = localStorage.getItem(KEY); if (v) return JSON.parse(v); } catch { /* ignore */ }
  return null;
}

export function createDemoBackend() {
  let db = load();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* ignore */ } };
  let seedCache = null;
  const getSeed = async () => (seedCache ||= await (await fetch(new URL('../data/seed.json', import.meta.url))).json());

  if (!db) {
    const now = Date.now();
    db = {
      nextId: 1,
      users: [
        { id: ME, name: 'Ты (демо)', tz_offset: -new Date().getTimezoneOffset(), new_per_day: 15, created_at: now },
        { id: PARTNER, name: 'Партнёр (демо)', tz_offset: -new Date().getTimezoneOffset(), new_per_day: 15, created_at: now },
      ],
      cards: [],
      states: [],
      logs: [],
    };
    // Немного фейковой истории у партнёра, чтобы было что сравнивать
    for (let d = 1; d < 40; d++) {
      if (Math.random() < 0.25) continue;
      const n = 5 + Math.floor(Math.random() * 30);
      for (let i = 0; i < n; i++) db.logs.push({ user_id: PARTNER, card_id: 0, rating: Math.random() < 0.85 ? 3 : 1, prev_state: 2, ts: now - d * DAY + i * 60_000 });
    }
    save();
  }

  const user = (id = ME) => db.users.find((u) => u.id === id);
  const active = () => db.cards.filter((c) => !c.deleted_at);
  const statesOf = (uid) => db.states.filter((s) => s.user_id === uid);

  const err = (status, error, extra = {}) => { const e = new Error(error); e.status = status; e.data = { error, ...extra }; throw e; };

  // ── Игра (те же правила, что на сервере — общий модуль game.js)
  db.purchases ||= [];
  db.events ||= [];
  db.achievements ||= [];
  db.pet ||= null;
  db.nextPurchase ||= 1;
  const gameData = () => {
    const group = (rows) => {
      const m = new Map();
      for (const r of rows) { if (!m.has(r.user_id)) m.set(r.user_id, []); m.get(r.user_id).push(r); }
      return m;
    };
    const ids = new Set(active().map((c) => c.id));
    return {
      users: db.users,
      logs: group([...db.logs].sort((a, b) => a.ts - b.ts)),
      states: group(db.states.filter((s) => ids.has(s.card_id))),
      purchases: db.purchases,
      events: db.events,
      achievements: db.achievements,
      pet: db.pet,
    };
  };
  const gameView = () => {
    const now = Date.now();
    const { view, unlock } = buildGame({ meId: ME, ...gameData(), now });
    if (!unlock.length) return view;
    db.achievements.push(...unlock);
    save();
    return buildGame({ meId: ME, ...gameData(), now }).view;
  };
  const gameErr = (fn) => { try { return fn(); } catch (e) { return err(400, e.message); } };

  const routes = {
    'GET /game': () => gameView(),
    'POST /game/buy': (b) => {
      const it = gameErr(() => checkBuy(String(b.item || ''), gameView()));
      const now = Date.now();
      db.purchases.push({ id: db.nextPurchase++, user_id: ME, item: it.key, price: it.price, ts: now, used_at: null });
      db.events.push({ user_id: ME, action: 'buy', item: it.key, ts: now });
      save();
      return gameView();
    },
    'POST /game/act': (b) => {
      const now = Date.now();
      const res = gameErr(() => applyAction({ action: b.action, item: b.item, pet: db.pet, view: gameView(), purchases: db.purchases, meId: ME, now }));
      db.pet = res.pet;
      db.events.push(res.event);
      if (res.usePurchaseId) db.purchases.find((p) => p.id === res.usePurchaseId).used_at = now;
      save();
      return gameView();
    },
    'PUT /game/name': (b) => {
      const name = String(b.name || '').trim().slice(0, 24);
      if (!name) err(400, 'Пустое имя');
      const now = Date.now();
      db.pet = { ...(db.pet || { fullness: 70, mood: 70, updated_at: now, born_at: now }), name };
      db.events.push({ user_id: ME, action: 'rename', item: name, ts: now });
      save();
      return gameView();
    },
    'GET /me': () => ({ user: user(), partners: db.users.filter((u) => u.id !== ME) }),
    'PUT /settings': (b) => { user().new_per_day = Math.max(0, Math.min(200, +b.new_per_day || 0)); save(); return { ok: true, new_per_day: user().new_per_day }; },
    'GET /queue': () => {
      const now = Date.now();
      const u = user();
      const newToday = db.logs.filter((l) => l.user_id === ME && l.prev_state === 0 && l.ts >= startOfDay(now, u.tz_offset)).length;
      return buildQueue({ cards: active(), states: new Map(statesOf(ME).map((s) => [s.card_id, s])), user: u, newToday, now });
    },
    'POST /review': (b) => ({
      results: (b.reviews || [b]).map((r) => {
        if (db.logs.some((l) => l.client_id === r.client_id)) return { ok: true, duplicate: true, client_id: r.client_id };
        const idx = db.states.findIndex((s) => s.user_id === ME && s.card_id === r.card_id);
        const prev = idx >= 0 ? db.states[idx] : { ...newCardState(), user_id: ME, card_id: r.card_id };
        const next = schedule(prev, r.rating, Math.min(Date.now(), r.ts || Date.now()));
        if (idx >= 0) db.states[idx] = next; else db.states.push(next);
        db.logs.push({ user_id: ME, card_id: r.card_id, rating: r.rating, mode: r.mode, prev_state: prev.state, ts: r.ts, client_id: r.client_id });
        save();
        return { ok: true, client_id: r.client_id, due: next.due };
      }),
    }),
    'GET /cards': () => {
      const m = new Map(statesOf(ME).map((s) => [s.card_id, s]));
      return { cards: active().map((c) => ({ ...c, my: m.get(c.id) || null })) };
    },
    'POST /cards': (b) => {
      const word = String(b.word || '').trim();
      if (!word) err(400, 'Пустое слово');
      const ex = db.cards.find((c) => c.word.toLowerCase() === word.toLowerCase());
      if (ex && !ex.deleted_at) err(409, 'Это слово уже есть в колоде', { card: ex });
      const now = Date.now();
      if (ex) { Object.assign(ex, b, { word, deleted_at: null, updated_at: now, added_by: ME }); save(); return { card: ex }; }
      const card = { ...blank(), ...b, word, id: db.nextId++, added_by: ME, created_at: now, updated_at: now, deleted_at: null };
      db.cards.push(card);
      save();
      return { card };
    },
    'GET /stats': () => {
      const now = Date.now();
      const total = active().length;
      const ids = new Set(active().map((c) => c.id));
      return {
        me: ME,
        totalCards: total,
        users: db.users.map((u) => computeStats({
          user: u,
          logs: db.logs.filter((l) => l.user_id === u.id && l.ts >= now - 90 * DAY),
          states: statesOf(u.id).filter((s) => ids.has(s.card_id)),
          totalCards: total,
          now,
        })),
      };
    },
    'GET /seed': async () => {
      const s = await getSeed();
      const groups = {};
      for (const w of s.words) for (const t of w.tags.split(' ')) groups[t] = (groups[t] || 0) + 1;
      return { groups, labels: s.labels };
    },
    'POST /seed': async (b) => {
      const s = await getSeed();
      const have = new Set(db.cards.map((c) => c.word.toLowerCase()));
      const base = Date.now();
      let added = 0;
      s.words.forEach((w, i) => {
        if (b.tags?.length && !w.tags.split(' ').some((t) => b.tags.includes(t))) return;
        if (have.has(w.word.toLowerCase())) return;
        db.cards.push({ ...blank(), id: db.nextId++, word: w.word, ru: w.ru, definition_en: w.def, example: w.ex, ipa: w.ipa || '', tags: w.tags, added_by: null, created_at: base + i, updated_at: base + i, deleted_at: null });
        added++;
      });
      save();
      return { added, total: db.cards.length };
    },
    'POST /session-done': () => ({ ok: true }),
    'GET /export': () => ({ exported_at: new Date().toISOString(), user: user(), cards: active(), review_state: statesOf(ME), review_log: db.logs.filter((l) => l.user_id === ME) }),
  };

  return {
    async handle(method, path, body) {
      await new Promise((r) => setTimeout(r, 60));
      const m = path.match(/^\/cards\/(\d+)$/);
      if (m) {
        const card = db.cards.find((c) => c.id === +m[1]);
        if (!card) err(404, 'Нет такой карточки');
        if (method === 'DELETE') card.deleted_at = Date.now();
        else Object.assign(card, body, { id: card.id, updated_at: Date.now() });
        save();
        return method === 'DELETE' ? { ok: true } : { card };
      }
      const fn = routes[`${method} ${path}`];
      if (!fn) err(404, 'Неизвестный запрос');
      return fn(body || {});
    },
  };
}

const blank = () => ({ word: '', ru: '', definition_en: '', example: '', ipa: '', audio_url: '', tags: '' });
