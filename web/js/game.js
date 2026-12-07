// Игра: монетки, задания дня, достижения и общий котёнок.
// Чистые функции без хранилища — их используют и Worker, и демо-режим.
// Монетки не хранятся: «заработано» каждый раз считается из журнала ответов и достижений,
// поэтому офлайн-очередь и повторная отправка не дают лишних монеток.

import { dayKey, MATURE_DAYS } from './core.js';
import { State } from './fsrs.js';

const HOUR = 3_600_000;
const DAY = 86_400_000;

// ───────── Магазин ─────────
// kind: food — расходуется; toy — навсегда, открывает «поиграть»; furniture — навсегда, стоит в комнате; wear — надевается на котёнка
export const ITEMS = [
  { key: 'kibble', kind: 'food', emoji: '🥣', title: 'Корм', price: 10, food: 25, mood: 0 },
  { key: 'cream', kind: 'food', emoji: '🥛', title: 'Сливки', price: 15, food: 20, mood: 10 },
  { key: 'fish', kind: 'food', emoji: '🐟', title: 'Рыбка', price: 20, food: 45, mood: 5 },
  { key: 'shrimp', kind: 'food', emoji: '🍤', title: 'Креветки', price: 35, food: 60, mood: 15 },

  { key: 'box', kind: 'toy', emoji: '📦', title: 'Коробка', price: 25, play: 12 },
  { key: 'yarn', kind: 'toy', emoji: '🧶', title: 'Клубок', price: 40, play: 15 },
  { key: 'mouse', kind: 'toy', emoji: '🐭', title: 'Мышка', price: 60, play: 18 },
  { key: 'teaser', kind: 'toy', emoji: '🪶', title: 'Дразнилка', price: 90, play: 25 },

  { key: 'plant', kind: 'furniture', emoji: '🪴', title: 'Цветок', price: 40 },
  { key: 'bowl', kind: 'furniture', emoji: '🍽️', title: 'Миска с именем', price: 50 },
  { key: 'sofa', kind: 'furniture', emoji: '🛋️', title: 'Диванчик', price: 60 },
  { key: 'rug', kind: 'furniture', emoji: '🟫', title: 'Коврик', price: 70 },
  { key: 'bed', kind: 'furniture', emoji: '🧺', title: 'Лежанка', price: 80 },
  { key: 'garland', kind: 'furniture', emoji: '✨', title: 'Гирлянда', price: 90 },
  { key: 'scratcher', kind: 'furniture', emoji: '🪵', title: 'Когтеточка', price: 120 },
  { key: 'shelf', kind: 'furniture', emoji: '📚', title: 'Книжная полка', price: 150 },
  { key: 'aquarium', kind: 'furniture', emoji: '🐠', title: 'Аквариум', price: 200 },
  { key: 'bigben', kind: 'furniture', emoji: '🕰️', title: 'Вид на Биг-Бен', price: 300 },

  { key: 'bow', kind: 'wear', emoji: '🎀', title: 'Бантик', price: 60 },
  { key: 'scarf', kind: 'wear', emoji: '🧣', title: 'Шарфик', price: 80 },
  { key: 'crown', kind: 'wear', emoji: '👑', title: 'Корона', price: 500 },
];
export const itemByKey = Object.fromEntries(ITEMS.map((i) => [i.key, i]));

// ───────── Котёнок ─────────
export const PET_RULES = {
  fullnessPerHour: 4, // ~25 ч от полной миски до пустой
  moodPerHour: 2.5,
  petMood: 6,
  petsPerDay: 5, // на каждого
  playCooldown: 2 * HOUR,
  bothStudiedBonus: 15,
};
export const STAGES = [
  { key: 'kitten', title: 'котёнок', from: 0 },
  { key: 'teen', title: 'подросток', from: 500 },
  { key: 'adult', title: 'взрослый кот', from: 2000 },
];

const clamp = (x) => Math.max(0, Math.min(100, x));

/** Состояние котёнка на момент now (без бонусов). */
export function decayPet(pet, now) {
  const h = Math.max(0, (now - pet.updated_at) / HOUR);
  return {
    ...pet,
    fullness: clamp(pet.fullness - h * PET_RULES.fullnessPerHour),
    mood: clamp(pet.mood - h * PET_RULES.moodPerHour),
    updated_at: now,
  };
}

export function stageFor(totalCorrect) {
  let s = STAGES[0];
  for (const st of STAGES) if (totalCorrect >= st.from) s = st;
  const next = STAGES[STAGES.indexOf(s) + 1];
  return { ...s, next: next ? { title: next.title, at: next.from } : null };
}

export function poseFor({ fullness, mood }, localHour) {
  if (localHour >= 1 && localHour < 7) return 'sleep';
  if (fullness < 25 || mood < 25) return 'sad';
  if (mood >= 75 && fullness >= 50) return 'happy';
  return 'sit';
}

// ───────── Задания дня ─────────
export const QUEST_REWARD = 20;
const QUESTS = [
  { key: 'answers30', title: 'Ответить на 30 карточек', target: 30 },
  { key: 'new10', title: 'Начать 10 новых слов', target: 10 },
  { key: 'type10', title: '10 верных в режиме «Напиши слово»', target: 10 },
  { key: 'combo15', title: '15 верных ответов подряд', target: 15 },
  { key: 'acc85', title: '20 ответов с точностью от 85%', target: 20 },
  { key: 'morning', title: 'Позаниматься до 12:00', target: 1 },
];

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function questsForDay(userId, day) {
  return [...QUESTS]
    .map((q) => ({ q, r: hash(`${userId}:${day}:${q.key}`) }))
    .sort((a, b) => a.r - b.r)
    .slice(0, 3)
    .map((x) => x.q);
}

function maxCombo(logs) {
  let best = 0, cur = 0;
  for (const l of logs) {
    cur = l.rating > 1 ? cur + 1 : 0;
    best = Math.max(best, cur);
  }
  return best;
}

/** Прогресс заданий по ответам одного дня (logs отсортированы по времени). */
export function questProgress(quests, dayLogs, tz) {
  const correct = dayLogs.filter((l) => l.rating > 1).length;
  return quests.map((q) => {
    let progress = 0, done = false;
    switch (q.key) {
      case 'answers30': progress = dayLogs.length; break;
      case 'new10': progress = dayLogs.filter((l) => l.prev_state === 0).length; break;
      case 'type10': progress = dayLogs.filter((l) => l.mode === 'type' && l.rating > 1).length; break;
      case 'combo15': progress = maxCombo(dayLogs); break;
      case 'acc85':
        progress = dayLogs.length;
        done = dayLogs.length >= 20 && correct / dayLogs.length >= 0.85;
        break;
      case 'morning': progress = dayLogs.some((l) => localHour(l.ts, tz) < 12) ? 1 : 0; break;
    }
    if (q.key !== 'acc85') done = progress >= q.target;
    // Для точности: когда 20 ответов уже есть, показываем текущий процент, а не «20/20»
    const hint = q.key === 'acc85' && dayLogs.length >= 20 && !done ? `точность ${Math.round((correct / dayLogs.length) * 100)}%` : null;
    return { key: q.key, title: q.title, target: q.target, progress: Math.min(progress, q.target), done, hint, reward: QUEST_REWARD };
  });
}

export const localHour = (ts, tz) => new Date(ts + tz * 60_000).getUTCHours();

function groupByDay(logs, tz) {
  const m = new Map();
  for (const l of logs) {
    const k = dayKey(l.ts, tz);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(l);
  }
  return m;
}

// ───────── Достижения ─────────
export const ACHIEVEMENTS = [
  { key: 'first', emoji: '🌱', title: 'Первый шаг', desc: 'Первый ответ', reward: 10, test: (c) => c.answers >= 1 },
  { key: 'a100', emoji: '💯', title: 'Сотня', desc: '100 ответов', reward: 20, test: (c) => c.answers >= 100 },
  { key: 'a500', emoji: '🚀', title: 'Разгон', desc: '500 ответов', reward: 50, test: (c) => c.answers >= 500 },
  { key: 'a1000', emoji: '🏔️', title: 'Тысячник', desc: '1000 ответов', reward: 100, test: (c) => c.answers >= 1000 },
  { key: 'a5000', emoji: '🌋', title: 'Машина', desc: '5000 ответов', reward: 300, test: (c) => c.answers >= 5000 },
  { key: 'm10', emoji: '📗', title: 'Первые слова', desc: 'Выучить 10 слов', reward: 20, test: (c) => c.mature >= 10 },
  { key: 'm50', emoji: '📘', title: 'Словарный запас', desc: 'Выучить 50 слов', reward: 50, test: (c) => c.mature >= 50 },
  { key: 'm100', emoji: '📙', title: 'Band 6', desc: 'Выучить 100 слов', reward: 100, test: (c) => c.mature >= 100 },
  { key: 'm300', emoji: '🎓', title: 'Band 7+', desc: 'Выучить 300 слов', reward: 250, test: (c) => c.mature >= 300 },
  { key: 's3', emoji: '🔥', title: 'Разогрев', desc: 'Серия 3 дня', reward: 15, test: (c) => c.bestStreak >= 3 },
  { key: 's7', emoji: '🔥', title: 'Неделя', desc: 'Серия 7 дней', reward: 40, test: (c) => c.bestStreak >= 7 },
  { key: 's30', emoji: '☄️', title: 'Месяц', desc: 'Серия 30 дней', reward: 150, test: (c) => c.bestStreak >= 30 },
  { key: 's100', emoji: '🌟', title: 'Легенда', desc: 'Серия 100 дней', reward: 500, test: (c) => c.bestStreak >= 100 },
  { key: 'perfect', emoji: '🎯', title: 'Без единой ошибки', desc: 'День без ошибок (от 20 ответов)', reward: 30, test: (c) => c.perfectDay },
  { key: 'typer', emoji: '⌨️', title: 'Снайпер', desc: '50 верных в режиме «Напиши слово»', reward: 40, test: (c) => c.typeCorrect >= 50 },
  { key: 'early', emoji: '🌅', title: 'Ранняя пташка', desc: 'Позаниматься до 8 утра', reward: 15, test: (c) => c.early },
  { key: 'owl', emoji: '🦉', title: 'Сова', desc: 'Позаниматься после 23:00', reward: 15, test: (c) => c.owl },
  { key: 'together7', emoji: '💞', title: 'Вместе', desc: '7 дней, когда занимались оба', reward: 50, test: (c) => c.bothDays >= 7 },
  { key: 'teen', emoji: '🐈‍⬛', title: 'Подрос!', desc: 'Котёнок стал подростком', reward: 50, test: (c) => c.petStage !== 'kitten' },
  { key: 'adult', emoji: '🐾', title: 'Взрослый кот', desc: 'Котёнок вырос', reward: 150, test: (c) => c.petStage === 'adult' },
  { key: 'feeder', emoji: '🍽️', title: 'Кормилец', desc: 'Покормить котёнка 10 раз', reward: 30, test: (c) => c.feeds >= 10 },
  { key: 'purr', emoji: '💤', title: 'Мурлыка', desc: 'Погладить котёнка 50 раз', reward: 30, test: (c) => c.pets >= 50 },
  { key: 'shopper', emoji: '🛍️', title: 'Обустройство', desc: 'Сделать 10 покупок', reward: 30, test: (c) => c.purchases >= 10 },
];
export const achievementByKey = Object.fromEntries(ACHIEVEMENTS.map((a) => [a.key, a]));

function bestStreak(daySet) {
  const days = [...daySet].sort();
  let best = 0, cur = 0, prev = null;
  for (const d of days) {
    const t = Date.parse(d + 'T00:00:00Z');
    cur = prev !== null && t - prev === DAY ? cur + 1 : 1;
    best = Math.max(best, cur);
    prev = t;
  }
  return best;
}

/**
 * Собирает всё состояние игры для пользователя meId.
 * users: [{id,name,tz_offset}]; logs: Map(uid → журнал, по возрастанию ts);
 * states: Map(uid → строки review_state активных карточек); purchases, events, achievements: все строки; pet: строка или null.
 * Возвращает { view, unlock } — unlock: новые достижения, которые надо записать в хранилище.
 */
export function buildGame({ meId, users, logs, states, purchases, events, achievements, pet, now }) {
  const me = users.find((u) => u.id === meId);
  const tz = me?.tz_offset ?? 180;

  const daysByUser = new Map();
  let totalCorrect = 0;
  for (const u of users) {
    const ls = logs.get(u.id) || [];
    totalCorrect += ls.filter((l) => l.rating > 1).length;
    daysByUser.set(u.id, groupByDay(ls, u.tz_offset ?? 180));
  }
  const stage = stageFor(totalCorrect);

  // Дни, когда занимались оба (по дате каждого)
  const daySets = users.map((u) => new Set(daysByUser.get(u.id).keys()));
  const bothDays = users.length >= 2 ? [...daySets[0]].filter((d) => daySets.slice(1).every((s) => s.has(d))).length : 0;
  const todayKey = dayKey(now, tz);
  const bothToday = users.length >= 2 && users.every((u) => daysByUser.get(u.id).has(dayKey(now, u.tz_offset ?? 180)));

  const unlock = [];
  const perUser = new Map();
  for (const u of users) {
    const utz = u.tz_offset ?? 180;
    const ls = logs.get(u.id) || [];
    const byDay = daysByUser.get(u.id);

    let questCoins = 0;
    for (const [day, dl] of byDay) questCoins += questProgress(questsForDay(u.id, day), dl, utz).filter((q) => q.done).length * QUEST_REWARD;

    const ctx = {
      answers: ls.length,
      mature: (states.get(u.id) || []).filter((s) => s.state === State.Review && s.stability >= MATURE_DAYS).length,
      bestStreak: bestStreak(new Set(byDay.keys())),
      perfectDay: [...byDay.values()].some((dl) => dl.length >= 20 && dl.every((l) => l.rating > 1)),
      typeCorrect: ls.filter((l) => l.mode === 'type' && l.rating > 1).length,
      early: ls.some((l) => localHour(l.ts, utz) < 8 && localHour(l.ts, utz) >= 4),
      owl: ls.some((l) => localHour(l.ts, utz) >= 23),
      bothDays,
      petStage: stage.key,
      feeds: events.filter((e) => e.user_id === u.id && e.action === 'feed').length,
      pets: events.filter((e) => e.user_id === u.id && e.action === 'pet').length,
      purchases: purchases.filter((p) => p.user_id === u.id).length,
    };
    const have = new Set(achievements.filter((a) => a.user_id === u.id).map((a) => a.key));
    for (const a of ACHIEVEMENTS) if (!have.has(a.key) && a.test(ctx)) { unlock.push({ user_id: u.id, key: a.key, ts: now }); have.add(a.key); }

    const achCoins = [...have].reduce((s, k) => s + (achievementByKey[k]?.reward || 0), 0);
    const answerCoins = ls.filter((l) => l.rating > 1).length;
    const spent = purchases.filter((p) => p.user_id === u.id).reduce((s, p) => s + p.price, 0);
    perUser.set(u.id, {
      id: u.id,
      name: u.name,
      earned: answerCoins + questCoins + achCoins,
      spent,
      balance: answerCoins + questCoins + achCoins - spent,
      achievements: have.size,
      unlocked: have,
    });
  }

  // Котёнок
  const basePet = pet || { name: 'Уголёк', fullness: 70, mood: 70, updated_at: now, born_at: now };
  const cur = decayPet(basePet, now);
  const shownMood = clamp(cur.mood + (bothToday ? PET_RULES.bothStudiedBonus : 0));
  const owned = new Set(purchases.filter((p) => itemByKey[p.item] && itemByKey[p.item].kind !== 'food').map((p) => p.item));
  const food = {};
  for (const p of purchases) if (itemByKey[p.item]?.kind === 'food' && !p.used_at) food[p.item] = (food[p.item] || 0) + 1;
  const dayStart = now - ((now + tz * 60_000) % DAY);
  const myPetsToday = events.filter((e) => e.user_id === meId && e.action === 'pet' && e.ts >= dayStart).length;
  const playReady = {};
  for (const key of owned) {
    if (itemByKey[key].kind !== 'toy') continue;
    const last = events.filter((e) => e.action === 'play' && e.item === key).reduce((m, e) => Math.max(m, e.ts), 0);
    playReady[key] = last + PET_RULES.playCooldown;
  }

  const meStats = perUser.get(meId);
  const myQuests = questProgress(questsForDay(meId, todayKey), daysByUser.get(meId)?.get(todayKey) || [], tz);
  const nameOf = (id) => users.find((u) => u.id === id)?.name || '';

  return {
    unlock,
    view: {
      coins: { balance: meStats?.balance ?? 0, earned: meStats?.earned ?? 0, spent: meStats?.spent ?? 0 },
      players: [...perUser.values()].map(({ unlocked, ...rest }) => rest),
      quests: myQuests,
      achievements: ACHIEVEMENTS.map(({ test, ...a }) => ({ ...a, unlocked: meStats?.unlocked.has(a.key) ?? false })),
      pet: {
        name: cur.name,
        fullness: Math.round(cur.fullness),
        mood: Math.round(shownMood),
        bothToday,
        stage: stage.key,
        stageTitle: stage.title,
        next: stage.next,
        progress: totalCorrect,
        pose: poseFor({ fullness: cur.fullness, mood: shownMood }, localHour(now, tz)),
        owned: [...owned],
        food,
        petsLeft: Math.max(0, PET_RULES.petsPerDay - myPetsToday),
        playReady,
      },
      events: events
        .slice()
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 15)
        .map((e) => ({ ...e, name: nameOf(e.user_id), mine: e.user_id === meId })),
      now,
    },
  };
}

/**
 * Применяет действие к котёнку. Возвращает { pet, event, usePurchaseId? } или бросает ошибку с текстом.
 * view — результат buildGame для текущего пользователя (нужен для проверок), purchases — все строки покупок.
 */
export function applyAction({ action, item, pet, view, purchases, meId, now }) {
  const base = decayPet(pet || { name: 'Уголёк', fullness: 70, mood: 70, updated_at: now, born_at: now }, now);
  const next = { ...base };
  if (action === 'pet') {
    if (view.pet.petsLeft <= 0) throw new Error('На сегодня хватит — котёнок хочет поспать 😴');
    next.mood = clamp(next.mood + PET_RULES.petMood);
    return { pet: next, event: { user_id: meId, action, item: null, ts: now } };
  }
  if (action === 'feed') {
    const it = itemByKey[item];
    if (!it || it.kind !== 'food') throw new Error('Это не еда');
    const p = purchases.filter((x) => x.item === item && !x.used_at).sort((a, b) => a.ts - b.ts)[0];
    if (!p) throw new Error('Сначала купи в магазине');
    if (base.fullness >= 98) throw new Error(`${base.name} уже сыт 😺`);
    next.fullness = clamp(next.fullness + it.food);
    next.mood = clamp(next.mood + it.mood);
    return { pet: next, event: { user_id: meId, action, item, ts: now }, usePurchaseId: p.id };
  }
  if (action === 'play') {
    const it = itemByKey[item];
    if (!it || it.kind !== 'toy' || !view.pet.owned.includes(item)) throw new Error('Сначала купи игрушку');
    if ((view.pet.playReady[item] || 0) > now) throw new Error('Котёнок устал от этой игрушки, попробуй позже');
    next.mood = clamp(next.mood + it.play);
    next.fullness = clamp(next.fullness - 3);
    return { pet: next, event: { user_id: meId, action, item, ts: now } };
  }
  throw new Error('Неизвестное действие');
}

/** Проверка покупки. Бросает ошибку с текстом, если нельзя. */
export function checkBuy(item, view) {
  const it = itemByKey[item];
  if (!it) throw new Error('Нет такого товара');
  if (it.kind !== 'food' && view.pet.owned.includes(item)) throw new Error('Это у вас уже есть');
  if (view.coins.balance < it.price) throw new Error(`Не хватает монеток: нужно ${it.price}, у тебя ${view.coins.balance}`);
  return it;
}
