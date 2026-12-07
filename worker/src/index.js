// IELTS Vocab — Cloudflare Worker: API для Mini App, Telegram-бот, ежедневные напоминания, бэкап.

import { schedule, newCardState } from '../../web/js/fsrs.js';
import { buildQueue, computeStats, startOfDay } from '../../web/js/core.js';
import seed from '../../web/data/seed.json';
import { buildGame, applyAction, checkBuy } from '../../web/js/game.js';
import { verifyInitData, allowedIds } from './auth.js';

const DAY = 86_400_000;
const CARD_FIELDS = ['word', 'ru', 'definition_en', 'example', 'ipa', 'audio_url', 'tags'];

// Доступ проверяется по подписи Telegram в заголовке, cookie не используются — поэтому CORS открыт
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, x-telegram-init-data, x-tz-offset',
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) return new Response(null, { status: 204, headers: CORS });
      if (url.pathname.startsWith('/bot/')) return await handleBot(request, env, url);
      if (url.pathname === '/api/backup') return await handleBackup(request, env);
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env, ctx, url);
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
      console.error(e);
      return json({ error: 'internal', detail: String(e?.message || e) }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(sendReminders(env));
  },
};

// ───────────────────────── API ─────────────────────────

async function authenticate(request, env) {
  const tgUser = await verifyInitData(request.headers.get('x-telegram-init-data'), env.BOT_TOKEN);
  if (!tgUser) throw new HttpError(401, 'Открой приложение через Telegram-бота');
  const allowed = allowedIds(env);
  if (!allowed.includes(tgUser.id)) {
    throw new HttpError(403, 'Этот Telegram-аккаунт не добавлен в ALLOWED_IDS', { your_id: tgUser.id });
  }
  const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ') || tgUser.username || String(tgUser.id);
  const tz = clampInt(request.headers.get('x-tz-offset'), -720, 840, 180);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO users (id, name, tz_offset, created_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(id) DO UPDATE SET name = ?2, tz_offset = ?3`,
  )
    .bind(tgUser.id, name, tz, now)
    .run();
  return env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(tgUser.id).first();
}

async function handleApi(request, env, ctx, url) {
  const user = await authenticate(request, env);
  const method = request.method;
  const path = url.pathname.replace(/^\/api/, '');
  const body = method === 'GET' || method === 'DELETE' ? null : await request.json().catch(() => ({}));

  if (path === '/me' && method === 'GET') {
    const users = await allUsers(env);
    return json({ user, partners: users.filter((u) => u.id !== user.id) });
  }

  if (path === '/settings' && method === 'PUT') {
    const n = clampInt(body.new_per_day, 0, 200, user.new_per_day);
    await env.DB.prepare('UPDATE users SET new_per_day = ? WHERE id = ?').bind(n, user.id).run();
    return json({ ok: true, new_per_day: n });
  }

  if (path === '/queue' && method === 'GET') return json(await queueFor(env, user));

  if (path === '/review' && method === 'POST') {
    const list = Array.isArray(body.reviews) ? body.reviews : [body];
    const results = [];
    for (const r of list.slice(0, 500)) results.push(await applyReview(env, user, r));
    return json({ results });
  }

  if (path === '/cards' && method === 'GET') {
    const cards = await activeCards(env);
    const states = await statesMap(env, user.id);
    return json({
      cards: cards.map((c) => {
        const s = states.get(c.id);
        return { ...c, my: s ? { state: s.state, due: s.due, stability: s.stability, lapses: s.lapses } : null };
      }),
    });
  }

  if (path === '/cards' && method === 'POST') {
    const card = sanitizeCard(body);
    if (!card.word) throw new HttpError(400, 'Пустое слово');
    const existing = await env.DB.prepare('SELECT * FROM cards WHERE lower(word) = lower(?)').bind(card.word).first();
    const now = Date.now();
    if (existing && !existing.deleted_at) throw new HttpError(409, 'Это слово уже есть в колоде', { card: existing });
    if (existing) {
      await env.DB.prepare(
        `UPDATE cards SET ru=?, definition_en=?, example=?, ipa=?, audio_url=?, tags=?, added_by=?, updated_at=?, deleted_at=NULL WHERE id=?`,
      )
        .bind(card.ru, card.definition_en, card.example, card.ipa, card.audio_url, card.tags, user.id, now, existing.id)
        .run();
      return json({ card: await cardById(env, existing.id) });
    }
    const res = await env.DB.prepare(
      `INSERT INTO cards (word, ru, definition_en, example, ipa, audio_url, tags, added_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(card.word, card.ru, card.definition_en, card.example, card.ipa, card.audio_url, card.tags, user.id, now, now)
      .run();
    return json({ card: await cardById(env, res.meta.last_row_id) });
  }

  const cardMatch = path.match(/^\/cards\/(\d+)$/);
  if (cardMatch && method === 'PUT') {
    const id = Number(cardMatch[1]);
    const card = sanitizeCard(body);
    if (!card.word) throw new HttpError(400, 'Пустое слово');
    await env.DB.prepare(
      `UPDATE cards SET word=?, ru=?, definition_en=?, example=?, ipa=?, audio_url=?, tags=?, updated_at=? WHERE id=?`,
    )
      .bind(card.word, card.ru, card.definition_en, card.example, card.ipa, card.audio_url, card.tags, Date.now(), id)
      .run();
    return json({ card: await cardById(env, id) });
  }
  if (cardMatch && method === 'DELETE') {
    // Мягкое удаление: прогресс и журнал остаются, слово можно вернуть, добавив его снова
    await env.DB.prepare('UPDATE cards SET deleted_at = ? WHERE id = ?').bind(Date.now(), Number(cardMatch[1])).run();
    return json({ ok: true });
  }

  if (path === '/stats' && method === 'GET') {
    const users = await allUsers(env);
    const total = (await env.DB.prepare('SELECT COUNT(*) AS n FROM cards WHERE deleted_at IS NULL').first()).n;
    const since = Date.now() - 90 * DAY;
    const out = [];
    for (const u of users) {
      const logs = (await env.DB.prepare('SELECT rating, ts FROM review_log WHERE user_id = ? AND ts >= ?').bind(u.id, since).all()).results;
      const states = (
        await env.DB.prepare(
          `SELECT s.state, s.due, s.stability FROM review_state s JOIN cards c ON c.id = s.card_id
           WHERE s.user_id = ? AND c.deleted_at IS NULL`,
        )
          .bind(u.id)
          .all()
      ).results;
      out.push(computeStats({ user: u, logs, states, totalCards: total, now: Date.now() }));
    }
    out.sort((a, b) => (a.id === user.id ? -1 : b.id === user.id ? 1 : 0));
    return json({ me: user.id, totalCards: total, users: out });
  }

  if (path === '/seed' && method === 'POST') {
    const tags = Array.isArray(body.tags) && body.tags.length ? body.tags : null;
    const words = seed.words.filter((w) => !tags || w.tags.split(' ').some((t) => tags.includes(t)));
    const before = (await env.DB.prepare('SELECT COUNT(*) AS n FROM cards').first()).n;
    const base = Date.now();
    const stmt = env.DB.prepare(
      `INSERT OR IGNORE INTO cards (word, ru, definition_en, example, ipa, tags, added_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    );
    const batch = words.map((w, i) => stmt.bind(w.word, w.ru, w.def, w.ex, w.ipa || '', w.tags, base + i, base + i));
    for (let i = 0; i < batch.length; i += 50) await env.DB.batch(batch.slice(i, i + 50));
    const after = (await env.DB.prepare('SELECT COUNT(*) AS n FROM cards').first()).n;
    return json({ added: after - before, total: after });
  }

  if (path === '/seed' && method === 'GET') {
    const groups = {};
    for (const w of seed.words) for (const t of w.tags.split(' ')) groups[t] = (groups[t] || 0) + 1;
    return json({ groups, labels: seed.labels });
  }

  if (path === '/session-done' && method === 'POST') {
    const count = clampInt(body.count, 0, 10000, 0);
    if (count > 0) ctx.waitUntil(notifyPartners(env, user, count));
    return json({ ok: true });
  }

  if (path === '/export' && method === 'GET') return json(await exportData(env, user));

  if (path === '/export-to-chat' && method === 'POST') {
    const data = await exportData(env, user);
    const stamp = data.exported_at.slice(0, 10);
    await sendDocument(env, user.id, `ielts-vocab-${stamp}.json`, JSON.stringify(data, null, 2), 'application/json',
      'Полный экспорт: колода + твой прогресс.');
    await sendDocument(env, user.id, `ielts-vocab-anki-${stamp}.csv`, ankiCsv(data.cards), 'text/csv',
      'CSV для импорта в Anki (Файл → Импорт, разделитель «;», HTML разрешён).');
    return json({ ok: true });
  }

  // ── Игра: котёнок, монетки, задания, достижения
  if (path === '/game' && method === 'GET') return json(await gameView(env, user));

  if (path === '/game/buy' && method === 'POST') {
    const view = await gameView(env, user);
    let it;
    try { it = checkBuy(String(body.item || ''), view); } catch (e) { throw new HttpError(400, e.message); }
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO purchases (user_id, item, price, ts) VALUES (?, ?, ?, ?)').bind(user.id, it.key, it.price, now),
      env.DB.prepare("INSERT INTO pet_events (user_id, action, item, ts) VALUES (?, 'buy', ?, ?)").bind(user.id, it.key, now),
    ]);
    return json(await gameView(env, user));
  }

  if (path === '/game/act' && method === 'POST') {
    const data = await loadGame(env);
    const view = buildGame({ meId: user.id, ...data, now: Date.now() }).view;
    let res;
    try {
      res = applyAction({ action: body.action, item: body.item, pet: data.pet, view, purchases: data.purchases, meId: user.id, now: Date.now() });
    } catch (e) {
      throw new HttpError(400, e.message);
    }
    const p = res.pet;
    const stmts = [
      env.DB.prepare(
        `INSERT INTO pet (id, name, fullness, mood, updated_at, born_at) VALUES (1, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET fullness = excluded.fullness, mood = excluded.mood, updated_at = excluded.updated_at`,
      ).bind(p.name, p.fullness, p.mood, p.updated_at, p.born_at),
      env.DB.prepare('INSERT INTO pet_events (user_id, action, item, ts) VALUES (?, ?, ?, ?)').bind(user.id, res.event.action, res.event.item, res.event.ts),
    ];
    if (res.usePurchaseId) stmts.push(env.DB.prepare('UPDATE purchases SET used_at = ? WHERE id = ?').bind(res.event.ts, res.usePurchaseId));
    await env.DB.batch(stmts);
    return json(await gameView(env, user));
  }

  if (path === '/game/name' && method === 'PUT') {
    const name = String(body.name || '').trim().slice(0, 24);
    if (!name) throw new HttpError(400, 'Пустое имя');
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO pet (id, name, fullness, mood, updated_at, born_at) VALUES (1, ?, 70, 70, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name`,
      ).bind(name, now, now),
      env.DB.prepare("INSERT INTO pet_events (user_id, action, item, ts) VALUES (?, 'rename', ?, ?)").bind(user.id, name, now),
    ]);
    return json(await gameView(env, user));
  }

  throw new HttpError(404, 'Неизвестный запрос');
}

async function queueFor(env, user) {
  const now = Date.now();
  const cards = await activeCards(env);
  const states = await statesMap(env, user.id);
  const newToday = (
    await env.DB.prepare('SELECT COUNT(*) AS n FROM review_log WHERE user_id = ? AND prev_state = 0 AND ts >= ?')
      .bind(user.id, startOfDay(now, user.tz_offset))
      .first()
  ).n;
  return buildQueue({ cards, states, user, newToday, now });
}

async function applyReview(env, user, r) {
  const cardId = Number(r.card_id);
  const rating = Number(r.rating);
  if (!cardId || ![1, 2, 3, 4].includes(rating)) return { ok: false, error: 'bad review' };
  const clientId = r.client_id ? String(r.client_id).slice(0, 64) : null;
  if (clientId) {
    const dup = await env.DB.prepare('SELECT id FROM review_log WHERE client_id = ?').bind(clientId).first();
    if (dup) return { ok: true, duplicate: true, client_id: clientId };
  }
  const now = Date.now();
  // Офлайн-ответы приходят с исходным временем; будущее время не принимаем
  const ts = Math.min(now, Number(r.ts) || now);
  const prev =
    (await env.DB.prepare('SELECT * FROM review_state WHERE user_id = ? AND card_id = ?').bind(user.id, cardId).first()) ||
    newCardState();
  const next = schedule(prev, rating, ts);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO review_state (user_id, card_id, state, step, due, stability, difficulty, reps, lapses, last_review)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, card_id) DO UPDATE SET state=excluded.state, step=excluded.step, due=excluded.due,
         stability=excluded.stability, difficulty=excluded.difficulty, reps=excluded.reps, lapses=excluded.lapses,
         last_review=excluded.last_review`,
    ).bind(user.id, cardId, next.state, next.step, next.due, next.stability, next.difficulty, next.reps, next.lapses, next.last_review),
    env.DB.prepare(
      'INSERT INTO review_log (user_id, card_id, rating, mode, prev_state, ts, elapsed_ms, client_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(user.id, cardId, rating, r.mode === 'type' ? 'type' : 'flip', prev.state, ts, clampInt(r.elapsed_ms, 0, 3_600_000, 0), clientId),
  ]);
  return { ok: true, client_id: clientId, card_id: cardId, due: next.due, state: next.state };
}

// ───────────────────────── Game ─────────────────────────

async function loadGame(env) {
  const [users, logRows, stateRows, purchases, events, achievements, pet] = await Promise.all([
    allUsers(env),
    env.DB.prepare('SELECT user_id, rating, mode, prev_state, ts FROM review_log ORDER BY ts').all(),
    env.DB.prepare(
      'SELECT s.user_id, s.state, s.stability FROM review_state s JOIN cards c ON c.id = s.card_id WHERE c.deleted_at IS NULL',
    ).all(),
    env.DB.prepare('SELECT * FROM purchases').all(),
    env.DB.prepare('SELECT * FROM pet_events').all(),
    env.DB.prepare('SELECT * FROM achievements').all(),
    env.DB.prepare('SELECT * FROM pet WHERE id = 1').first(),
  ]);
  const group = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.user_id)) m.set(r.user_id, []);
      m.get(r.user_id).push(r);
    }
    return m;
  };
  return {
    users,
    logs: group(logRows.results),
    states: group(stateRows.results),
    purchases: purchases.results,
    events: events.results,
    achievements: achievements.results,
    pet,
  };
}

/** Состояние игры для пользователя; заодно записывает только что заработанные достижения. */
async function gameView(env, user) {
  const data = await loadGame(env);
  const now = Date.now();
  const { view, unlock } = buildGame({ meId: user.id, ...data, now });
  if (!unlock.length) return view;
  const stmt = env.DB.prepare('INSERT OR IGNORE INTO achievements (user_id, key, ts) VALUES (?, ?, ?)');
  await env.DB.batch(unlock.map((a) => stmt.bind(a.user_id, a.key, a.ts)));
  return buildGame({ meId: user.id, ...data, achievements: [...data.achievements, ...unlock], now }).view;
}

// ───────────────────────── Helpers ─────────────────────────

const allUsers = async (env) => (await env.DB.prepare('SELECT * FROM users ORDER BY created_at').all()).results;
const activeCards = async (env) => (await env.DB.prepare('SELECT * FROM cards WHERE deleted_at IS NULL').all()).results;
const cardById = (env, id) => env.DB.prepare('SELECT * FROM cards WHERE id = ?').bind(id).first();

async function statesMap(env, userId) {
  const rows = (await env.DB.prepare('SELECT * FROM review_state WHERE user_id = ?').bind(userId).all()).results;
  return new Map(rows.map((r) => [r.card_id, r]));
}

function sanitizeCard(b = {}) {
  const c = {};
  for (const f of CARD_FIELDS) c[f] = String(b[f] ?? '').trim().slice(0, f === 'example' || f === 'definition_en' ? 1000 : 300);
  if (c.audio_url && !/^https:\/\//.test(c.audio_url)) c.audio_url = '';
  return c;
}

function clampInt(v, min, max, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
}

async function exportData(env, user) {
  const [cards, states, logs] = await Promise.all([
    env.DB.prepare('SELECT * FROM cards WHERE deleted_at IS NULL ORDER BY id').all(),
    env.DB.prepare('SELECT * FROM review_state WHERE user_id = ?').bind(user.id).all(),
    env.DB.prepare('SELECT * FROM review_log WHERE user_id = ? ORDER BY id').bind(user.id).all(),
  ]);
  return { exported_at: new Date().toISOString(), user, cards: cards.results, review_state: states.results, review_log: logs.results };
}

function ankiCsv(cards) {
  const cell = (s) => `"${String(s || '').replace(/"/g, '""')}"`;
  const back = (c) => [c.ru, c.definition_en, c.example && `<i>${c.example}</i>`].filter(Boolean).join('<br>');
  return cards.map((c) => [cell(c.word + (c.ipa ? ` ${c.ipa}` : '')), cell(back(c)), cell(c.tags)].join(';')).join('\n');
}

async function sendDocument(env, chatId, filename, text, type, caption) {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('caption', caption);
  form.append('document', new Blob([text], { type }), filename);
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: form });
  if (!res.ok) throw new HttpError(502, 'Бот не смог отправить файл. Напиши боту /start и попробуй снова.');
}

// ───────────────────────── Backup ─────────────────────────

async function handleBackup(request, env) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!env.BACKUP_TOKEN || token !== env.BACKUP_TOKEN) throw new HttpError(401, 'bad backup token');
  const tables = {};
  for (const t of ['users', 'cards', 'review_state', 'review_log', 'pet', 'purchases', 'pet_events', 'achievements']) {
    tables[t] = (await env.DB.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()).results;
  }
  return json({ version: 1, exported_at: new Date().toISOString(), tables });
}

// ───────────────────────── Telegram bot ─────────────────────────

async function tg(env, method, payload) {
  if (!env.BOT_TOKEN) return null;
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json().catch(() => null);
}

const openButton = (env, text = 'Открыть словарь') =>
  env.APP_URL ? { inline_keyboard: [[{ text, web_app: { url: env.APP_URL } }]] } : undefined;

async function handleBot(request, env, url) {
  const secret = url.pathname.slice('/bot/'.length);
  if (!env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
  const update = await request.json().catch(() => ({}));
  const msg = update.message;
  if (!msg?.text || !msg.from) return new Response('ok');

  const id = msg.from.id;
  const allowed = allowedIds(env).includes(id);
  const cmd = msg.text.split(/[\s@]/)[0];

  if (cmd === '/start' || cmd === '/id') {
    const text = allowed
      ? 'Привет! Это ваш общий IELTS-словарь. Жми кнопку ниже, чтобы начать повторение.'
      : `Твой Telegram ID: ${id}\nДобавь его в ALLOWED_IDS (см. README), чтобы получить доступ.`;
    await tg(env, 'sendMessage', { chat_id: id, text, reply_markup: allowed ? openButton(env) : undefined });
  } else if (cmd === '/today' && allowed) {
    const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    if (user) {
      const q = await queueFor(env, user);
      await tg(env, 'sendMessage', {
        chat_id: id,
        text: `На сегодня: ${q.counts.review} повторений, ${q.counts.learning} в изучении, ${q.counts.new} новых.`,
        reply_markup: openButton(env),
      });
    }
  }
  return new Response('ok');
}

async function notifyPartners(env, user, count) {
  const users = await allUsers(env);
  for (const p of users) {
    if (p.id === user.id) continue;
    await tg(env, 'sendMessage', {
      chat_id: p.id,
      text: `${user.name} закончил(а) повторение: ${count} карт. Твоя очередь 😉`,
      reply_markup: openButton(env, 'Повторить'),
    });
  }
}

async function sendReminders(env) {
  const users = await allUsers(env);
  const now = Date.now();
  const todayCounts = new Map();
  for (const u of users) {
    const n = (
      await env.DB.prepare('SELECT COUNT(*) AS n FROM review_log WHERE user_id = ? AND ts >= ?')
        .bind(u.id, startOfDay(now, u.tz_offset))
        .first()
    ).n;
    todayCounts.set(u.id, n);
  }
  for (const u of users) {
    if (todayCounts.get(u.id) > 0) continue;
    const q = await queueFor(env, u);
    const total = q.counts.review + q.counts.learning + q.counts.new;
    if (!total) continue;
    const others = users
      .filter((p) => p.id !== u.id && todayCounts.get(p.id) > 0)
      .map((p) => `${p.name} уже позанимался(ась) сегодня.`);
    let petLine = '📚 Пора повторить слова!';
    try {
      const { view } = buildGame({ meId: u.id, ...(await loadGame(env)), now });
      const p = view.pet;
      petLine = p.fullness < 30 ? `🐈‍⬛ ${p.name} проголодался и ждёт тебя.` : p.mood < 40 ? `🐈‍⬛ ${p.name} скучает.` : `🐈‍⬛ ${p.name} ждёт, когда ты позанимаешься.`;
      const open = view.quests.filter((x) => !x.done).length;
      if (open) petLine += ` Задания дня: ${3 - open}/3.`;
    } catch (e) {
      console.error('reminder game', e);
    }
    await tg(env, 'sendMessage', {
      chat_id: u.id,
      text: [petLine, ...others, 'Не теряй стрик!'].join('\n'),
      reply_markup: openButton(env, 'Начать'),
    });
  }
}
