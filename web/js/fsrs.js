// FSRS-5 — тот же алгоритм интервальных повторений, что в современном Anki.
// Общий модуль: его использует и Cloudflare Worker, и демо-режим в браузере.

export const W = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
];
const DECAY = -0.5;
const FACTOR = 19 / 81;
export const RETENTION = 0.9;
const MAX_INTERVAL = 365 * 3;

const MIN = 60_000;
const DAY = 86_400_000;
// Шаги изучения как в Anki: 1 мин → 10 мин; «Трудно» на первом шаге — 6 мин.
const LEARN_AGAIN = 1 * MIN;
const LEARN_HARD = 6 * MIN;
const LEARN_GOOD = 10 * MIN;
const RELEARN = 10 * MIN;

export const State = { New: 0, Learning: 1, Review: 2, Relearning: 3 };
export const Rating = { Again: 1, Hard: 2, Good: 3, Easy: 4 };

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function retrievability(elapsedDays, s) {
  return Math.pow(1 + (FACTOR * elapsedDays) / s, DECAY);
}

function intervalDays(s) {
  const i = (s / FACTOR) * (Math.pow(RETENTION, 1 / DECAY) - 1);
  return clamp(Math.round(i), 1, MAX_INTERVAL);
}

const initS = (g) => Math.max(W[g - 1], 0.1);
const initD = (g) => clamp(W[4] - Math.exp(W[5] * (g - 1)) + 1, 1, 10);

function nextD(d, g) {
  const delta = -W[6] * (g - 3);
  const dp = d + (delta * (10 - d)) / 9;
  return clamp(W[7] * initD(4) + (1 - W[7]) * dp, 1, 10);
}

function recallS(d, s, r, g) {
  const hard = g === 2 ? W[15] : 1;
  const easy = g === 4 ? W[16] : 1;
  return s * (Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1) * hard * easy + 1);
}

function forgetS(d, s, r) {
  const f = W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - r));
  return Math.min(f, s);
}

const shortTermS = (s, g) => s * Math.exp(W[17] * (g - 3 + W[18]));

export function newCardState() {
  return { state: State.New, step: 0, due: 0, stability: 0, difficulty: 0, reps: 0, lapses: 0, last_review: null };
}

/** Возвращает новое состояние карточки после ответа с оценкой g (1..4) в момент now (ms). */
export function schedule(card, g, now) {
  const c = { ...card };
  c.reps = (c.reps || 0) + 1;

  if (c.state === State.New) {
    c.stability = initS(g);
    c.difficulty = initD(g);
    c.last_review = now;
    return learningStep(c, g, now, false);
  }

  if (c.state === State.Learning || c.state === State.Relearning) {
    c.stability = shortTermS(c.stability, g);
    c.difficulty = nextD(c.difficulty, g);
    c.last_review = now;
    return learningStep(c, g, now, c.state === State.Relearning);
  }

  // Review
  const elapsed = Math.max(0, (now - (c.last_review ?? now)) / DAY);
  const r = retrievability(elapsed, c.stability);
  const d0 = c.difficulty;
  c.difficulty = nextD(d0, g);
  c.last_review = now;

  if (g === Rating.Again) {
    c.stability = forgetS(d0, c.stability, r);
    c.lapses = (c.lapses || 0) + 1;
    c.state = State.Relearning;
    c.step = 0;
    c.due = now + RELEARN;
    return c;
  }

  // Интервалы «Трудно» < «Хорошо» < «Легко», как в Anki
  const sH = recallS(d0, c.stability, r, 2);
  const sG = recallS(d0, c.stability, r, 3);
  const sE = recallS(d0, c.stability, r, 4);
  let iH = intervalDays(sH);
  let iG = intervalDays(sG);
  let iE = intervalDays(sE);
  iH = Math.min(iH, iG);
  iG = Math.max(iG, iH + 1);
  iE = Math.max(iE, iG + 1);
  const pick = { 2: [sH, iH], 3: [sG, iG], 4: [sE, iE] }[g];
  c.stability = pick[0];
  c.state = State.Review;
  c.due = now + pick[1] * DAY;
  return c;
}

function learningStep(c, g, now, relearning) {
  const graduate = () => {
    c.state = State.Review;
    c.step = 0;
    c.due = now + intervalDays(c.stability) * DAY;
    return c;
  };
  if (g === Rating.Easy) return graduate();
  if (g === Rating.Again) {
    c.state = relearning ? State.Relearning : State.Learning;
    c.step = 0;
    c.due = now + LEARN_AGAIN;
    return c;
  }
  if (g === Rating.Hard) {
    c.state = relearning ? State.Relearning : State.Learning;
    c.due = now + (c.step === 0 ? LEARN_HARD : LEARN_GOOD);
    return c;
  }
  // Good
  if (relearning || c.step >= 1) return graduate();
  c.state = State.Learning;
  c.step = 1;
  c.due = now + LEARN_GOOD;
  return c;
}

/** Подписи на кнопках: через сколько карточка вернётся при каждой оценке. */
export function previews(card, now) {
  const out = {};
  for (const g of [1, 2, 3, 4]) out[g] = formatInterval(schedule(card, g, now).due - now);
  return out;
}

export function formatInterval(ms) {
  const m = Math.round(ms / MIN);
  if (m < 60) return `${Math.max(1, m)} мин`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ч`;
  const d = Math.round(ms / DAY);
  if (d < 31) return `${d} д`;
  if (d < 365) return `${(d / 30).toFixed(d < 300 ? 1 : 0).replace('.0', '')} мес`;
  return `${(d / 365).toFixed(1).replace('.0', '')} г`;
}
