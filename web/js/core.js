// Логика очереди и статистики без привязки к хранилищу.
// Worker передаёт сюда строки из D1, демо-режим — данные из localStorage.

import { State, previews, newCardState } from './fsrs.js';

const DAY = 86_400_000;
export const MATURE_DAYS = 21; // «выучено» = стабильность от 21 дня, как mature в Anki

export function dayKey(ts, tzOffsetMin) {
  return new Date(ts + tzOffsetMin * 60_000).toISOString().slice(0, 10);
}

export function startOfDay(now, tzOffsetMin) {
  const shifted = now + tzOffsetMin * 60_000;
  return shifted - (shifted % DAY) - tzOffsetMin * 60_000;
}

/**
 * cards: активные карточки колоды; states: Map(card_id → state) текущего пользователя;
 * (user и newToday больше не влияют на очередь — дневного лимита нет.)
 */
export function buildQueue({ cards, states, user, newToday, now }) {
  const learning = [];
  const review = [];
  const fresh = [];
  let nextDue = null;

  for (const card of cards) {
    const st = states.get(card.id);
    if (!st) {
      fresh.push(card);
      continue;
    }
    if (st.due <= now) (st.state === State.Review ? review : learning).push([card, st]);
    else if (st.state !== State.Review && (nextDue === null || st.due < nextDue)) nextDue = st.due;
  }

  learning.sort((a, b) => a[1].due - b[1].due);
  review.sort((a, b) => a[1].due - b[1].due);
  fresh.sort((a, b) => a.created_at - b.created_at || a.id - b.id);

  // Лимита новых карточек нет: тренировку можно закончить в любой момент кнопкой «Завершить»
  const newPicked = fresh.map((c) => [c, newCardState()]);

  // Сначала то, что «в изучении», потом повторения вперемешку с новыми (1 новая на 4 повторения)
  const mixed = [];
  let ni = 0;
  review.forEach((item, i) => {
    mixed.push(item);
    if ((i + 1) % 4 === 0 && ni < newPicked.length) mixed.push(newPicked[ni++]);
  });
  while (ni < newPicked.length) mixed.push(newPicked[ni++]);

  const items = [...learning, ...mixed].map(([card, st]) => ({
    card,
    state: st,
    isNew: st.state === State.New,
    previews: previews(st, now),
  }));

  return {
    items,
    counts: { new: newPicked.length, learning: learning.length, review: review.length },
    newLeftInDeck: fresh.length,
    nextLearningDue: nextDue,
  };
}

/** Статистика одного пользователя. logs — его записи журнала за последние ~90 дней. */
export function computeStats({ user, logs, states, totalCards, now }) {
  const tz = user.tz_offset ?? 180;
  const today = dayKey(now, tz);
  const byDay = new Map();
  for (const l of logs) {
    const k = dayKey(l.ts, tz);
    byDay.set(k, (byDay.get(k) || 0) + 1);
  }

  // Стрик: подряд идущие дни с повторениями; сегодняшний день может быть ещё пустым
  let streak = 0;
  let cursor = now;
  if (!byDay.has(today)) cursor -= DAY;
  while (byDay.has(dayKey(cursor, tz))) {
    streak++;
    cursor -= DAY;
  }

  const weekAgo = now - 7 * DAY;
  const monthAgo = now - 30 * DAY;
  const month = logs.filter((l) => l.ts >= monthAgo);
  const correct = month.filter((l) => l.rating > 1).length;

  let learned = 0;
  let inStudy = 0;
  let due = 0;
  for (const st of states) {
    inStudy++;
    if (st.state === State.Review && st.stability >= MATURE_DAYS) learned++;
    if (st.due <= now) due++;
  }

  const heatmap = [];
  for (let i = 83; i >= 0; i--) {
    const k = dayKey(now - i * DAY, tz);
    heatmap.push({ day: k, count: byDay.get(k) || 0 });
  }

  return {
    id: user.id,
    name: user.name,
    today: byDay.get(today) || 0,
    week: logs.filter((l) => l.ts >= weekAgo).length,
    accuracy: month.length ? Math.round((correct / month.length) * 100) : null,
    streak,
    learned,
    inStudy,
    notStarted: Math.max(0, totalCards - inStudy),
    due,
    heatmap,
  };
}

/** Сравнение введённого слова с правильным: 'exact' | 'typo' | 'wrong'. */
export function checkTyped(input, answer) {
  const norm = (s) => s.toLowerCase().trim().replace(/[’']/g, "'").replace(/\s+/g, ' ');
  const a = norm(input);
  const b = norm(answer);
  if (!a) return 'wrong';
  if (a === b) return 'exact';
  // Британское/американское написание засчитываем как верное
  const bri = (s) => s.replace(/ise/g, 'ize').replace(/our/g, 'or').replace(/yse/g, 'yze');
  if (bri(a) === bri(b)) return 'exact';
  const allowed = b.length <= 4 ? 0 : b.length <= 8 ? 1 : 2;
  return levenshtein(a, b) <= allowed ? 'typo' : 'wrong';
}

export function levenshtein(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}
