-- IELTS Vocab — схема D1 (SQLite). Идемпотентна: можно применять повторно.

CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY,          -- Telegram user id
  name        TEXT NOT NULL,
  tz_offset   INTEGER NOT NULL DEFAULT 180, -- минуты к UTC (Москва = +180)
  new_per_day INTEGER NOT NULL DEFAULT 15,
  created_at  INTEGER NOT NULL
);

-- Общая колода
CREATE TABLE IF NOT EXISTS cards (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  word          TEXT NOT NULL,
  ru            TEXT NOT NULL DEFAULT '',
  definition_en TEXT NOT NULL DEFAULT '',
  example       TEXT NOT NULL DEFAULT '',
  ipa           TEXT NOT NULL DEFAULT '',
  audio_url     TEXT NOT NULL DEFAULT '',
  tags          TEXT NOT NULL DEFAULT '',
  added_by      INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER                     -- мягкое удаление
);
CREATE UNIQUE INDEX IF NOT EXISTS cards_word ON cards(lower(word));

-- FSRS-состояние: у каждого пользователя своё
CREATE TABLE IF NOT EXISTS review_state (
  user_id     INTEGER NOT NULL,
  card_id     INTEGER NOT NULL,
  state       INTEGER NOT NULL,   -- 0 new, 1 learning, 2 review, 3 relearning
  step        INTEGER NOT NULL DEFAULT 0,
  due         INTEGER NOT NULL,   -- ms
  stability   REAL NOT NULL,
  difficulty  REAL NOT NULL,
  reps        INTEGER NOT NULL DEFAULT 0,
  lapses      INTEGER NOT NULL DEFAULT 0,
  last_review INTEGER,
  PRIMARY KEY (user_id, card_id)
);
CREATE INDEX IF NOT EXISTS review_state_due ON review_state(user_id, due);

-- Журнал ответов (для статистики и возможного пересчёта)
CREATE TABLE IF NOT EXISTS review_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  card_id    INTEGER NOT NULL,
  rating     INTEGER NOT NULL,    -- 1 again, 2 hard, 3 good, 4 easy
  mode       TEXT NOT NULL,       -- 'flip' | 'type'
  prev_state INTEGER NOT NULL,
  ts         INTEGER NOT NULL,    -- ms
  elapsed_ms INTEGER NOT NULL DEFAULT 0,
  client_id  TEXT                 -- защита от двойной отправки из офлайн-очереди
);
CREATE INDEX IF NOT EXISTS review_log_user_ts ON review_log(user_id, ts);
CREATE UNIQUE INDEX IF NOT EXISTS review_log_client ON review_log(client_id);

-- ── Игра: общий котёнок, покупки, достижения ──
-- Монетки не хранятся: «заработано» вычисляется из review_log и achievements, «потрачено» — из purchases.

CREATE TABLE IF NOT EXISTS pet (
  id         INTEGER PRIMARY KEY CHECK (id = 1),  -- один котёнок на пару
  name       TEXT NOT NULL DEFAULT 'Уголёк',
  fullness   REAL NOT NULL DEFAULT 70,            -- сытость на момент updated_at
  mood       REAL NOT NULL DEFAULT 70,            -- настроение на момент updated_at
  updated_at INTEGER NOT NULL,
  born_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS purchases (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  item    TEXT NOT NULL,
  price   INTEGER NOT NULL,
  ts      INTEGER NOT NULL,
  used_at INTEGER                                  -- для еды: когда скормили
);
CREATE INDEX IF NOT EXISTS purchases_user ON purchases(user_id);

CREATE TABLE IF NOT EXISTS pet_events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  action  TEXT NOT NULL,                           -- pet | feed | play | buy | rename
  item    TEXT,
  ts      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pet_events_ts ON pet_events(ts);

CREATE TABLE IF NOT EXISTS achievements (
  user_id INTEGER NOT NULL,
  key     TEXT NOT NULL,
  ts      INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
