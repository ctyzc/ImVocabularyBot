// Генерирует SQL, который добавляет в общую колоду все слова из web/data/seed.json, которых там ещё нет.
// Уже существующие (в том числе удалённые вами) слова не трогаются — INSERT OR IGNORE по уникальному слову.
// Запускается при каждом деплое: node scripts/seed-to-sql.mjs > seed.sql
import { readFileSync } from 'node:fs';

const seed = JSON.parse(readFileSync(new URL('../web/data/seed.json', import.meta.url), 'utf8'));
const lit = (v) => `'${String(v ?? '').replace(/'/g, "''")}'`;
const base = Date.now();

const rows = seed.words.map((w, i) => {
  const ts = base + i; // порядок слов в колоде = порядок в seed.json
  return `INSERT OR IGNORE INTO cards (word, ru, definition_en, example, ipa, tags, added_by, created_at, updated_at) VALUES (${[
    lit(w.word), lit(w.ru), lit(w.def), lit(w.ex), lit(w.ipa), lit(w.tags),
  ].join(', ')}, NULL, ${ts}, ${ts});`;
});
process.stdout.write(rows.join('\n') + '\n');
