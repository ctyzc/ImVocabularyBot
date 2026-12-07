// Клиент API. В Telegram — настоящий сервер; в обычном браузере — демо-режим (данные в localStorage).
// Ответы на карточки сначала кладутся в локальную очередь и досылаются, когда есть сеть.

import { createDemoBackend } from './demo.js';

const tg = window.Telegram?.WebApp;
const initData = tg?.initData || '';
const params = new URLSearchParams(location.search);
export const isDemo = !initData || params.has('demo');
// Если фронтенд лежит отдельно (например, на GitHub Pages), укажи адрес Worker'а в config.js
const API_BASE = (window.APP_CONFIG?.apiBase || '').replace(/\/$/, '');

const demo = isDemo ? createDemoBackend() : null;
const PENDING_KEY = 'iv.pendingReviews';
const QUEUE_CACHE_KEY = 'iv.queueCache';

const store = {
  get(k, d) {
    try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* приватный режим — живём без кэша */ }
  },
};

export class ApiError extends Error {
  constructor(status, data) {
    super(data?.error || `Ошибка ${status}`);
    this.status = status;
    this.data = data;
  }
}

async function call(method, path, body, { keepalive = false } = {}) {
  if (demo) return demo.handle(method, path, body);
  const res = await fetch(API_BASE + '/api' + path, {
    method,
    // keepalive: запрос доходит до сервера, даже если приложение закрыли сразу после нажатия
    keepalive,
    headers: {
      'content-type': 'application/json',
      'x-telegram-init-data': initData,
      'x-tz-offset': String(-new Date().getTimezoneOffset()),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export const api = {
  me: () => call('GET', '/me'),
  cards: () => call('GET', '/cards'),
  addCard: (c) => call('POST', '/cards', c),
  updateCard: (id, c) => call('PUT', `/cards/${id}`, c),
  deleteCard: (id) => call('DELETE', `/cards/${id}`),
  stats: () => call('GET', '/stats'),
  settings: (s) => call('PUT', '/settings', s),
  seedInfo: () => call('GET', '/seed'),
  seed: (tags) => call('POST', '/seed', { tags }),
  exportAll: () => call('GET', '/export'),
  exportToChat: () => call('POST', '/export-to-chat'),
  game: () => call('GET', '/game'),
  buy: (item) => call('POST', '/game/buy', { item }),
  act: (action, item) => call('POST', '/game/act', { action, item }),
  renamePet: (name) => call('PUT', '/game/name', { name }),
  sessionDone: (count) => call('POST', '/session-done', { count }).catch(() => {}),

  async queue() {
    await flushReviews();
    try {
      const q = await call('GET', '/queue');
      store.set(QUEUE_CACHE_KEY, q);
      return q;
    } catch (e) {
      // Нет сети — показываем последнюю сохранённую очередь без уже отвеченных карточек
      const cached = store.get(QUEUE_CACHE_KEY, null);
      if (!cached || e instanceof ApiError) throw e;
      const answered = new Set(pending().map((r) => r.card_id));
      cached.items = cached.items.filter((it) => !answered.has(it.card.id));
      cached.offline = true;
      return cached;
    }
  },

  review(r) {
    const item = { ...r, ts: Date.now(), client_id: crypto.randomUUID?.() || String(Math.random()).slice(2) + Date.now() };
    store.set(PENDING_KEY, [...pending(), item]);
    return flushReviews();
  },

  pendingCount: () => pending().length,
};

const pending = () => store.get(PENDING_KEY, []);

let flushing = null;
let again = false;
export function flushReviews() {
  // Если отправка уже идёт — помечаем, что после неё нужно отправить ещё раз (новые ответы не теряются)
  if (flushing) {
    again = true;
    return flushing;
  }
  flushing = (async () => {
    let sent = 0;
    do {
      again = false;
      // Небольшие пачки: у keepalive-запросов ограничен размер тела
      const list = pending().slice(0, 100);
      if (!list.length) break;
      try {
        const { results } = await call('POST', '/review', { reviews: list }, { keepalive: true });
        const done = new Set(results.filter((r) => r.ok).map((r) => r.client_id));
        // bad review (ok:false) тоже убираем, чтобы не застрять навсегда
        const bad = new Set(list.filter((_, i) => results[i] && !results[i].ok).map((r) => r.client_id));
        store.set(PENDING_KEY, pending().filter((r) => !done.has(r.client_id) && !bad.has(r.client_id)));
        sent += done.size;
        if (pending().length) again = true;
      } catch {
        return { sent, offline: true };
      }
    } while (again);
    return { sent };
  })().finally(() => (flushing = null));
  return flushing;
}

window.addEventListener('online', () => flushReviews());
