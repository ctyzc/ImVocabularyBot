// Превращает backups/db.json в SQL, который полностью заменяет данные в D1.
// Использование: node scripts/backup-to-sql.mjs backups/db.json > restore.sql
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/backup-to-sql.mjs <backup.json>');
  process.exit(1);
}
const dump = JSON.parse(readFileSync(file, 'utf8'));
if (dump.version !== 1 || !dump.tables) throw new Error('Не похоже на бэкап IELTS Vocab');

const ORDER = ['users', 'cards', 'review_state', 'review_log', 'pet', 'purchases', 'pet_events', 'achievements'];
const lit = (v) =>
  v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`;

const out = [];
for (const t of [...ORDER].reverse()) out.push(`DELETE FROM ${t};`);
for (const t of ORDER) {
  const rows = dump.tables[t] || [];
  for (const row of rows) {
    const cols = Object.keys(row);
    out.push(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map((c) => lit(row[c])).join(', ')});`);
  }
}
process.stdout.write(out.join('\n') + '\n');
