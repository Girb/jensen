// Copies a SQLite database into one clean file (no -wal/-shm), even while the API has it open.
//   node tools/copy-db.mjs data/kniksen.sqlite artifacts/upload.sqlite
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';

const [src, dest] = process.argv.slice(2);
if (!src || !dest) { console.error('usage: node tools/copy-db.mjs <source.sqlite> <copy.sqlite>'); process.exit(1); }
rmSync(dest, { force: true });
const db = new DatabaseSync(src, { readOnly: true });
db.prepare('VACUUM INTO ?').run(dest);
db.close();
const copy = new DatabaseSync(dest, { readOnly: true });
const { n } = copy.prepare('SELECT COUNT(*) AS n FROM session').get();
console.log(`Copied ${src} -> ${dest} (${n} sessions)`);
