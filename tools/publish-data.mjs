// Writes the read-only JSON files the website loads, from the SQLite database.
//
//   node tools/publish-data.mjs data/kniksen.sqlite web/data
//
// Output:
//   index.json           { generatedAt, years: [newest..oldest], latest: { year, sessionId } }
//   players.json         [{ id, firstName, lastName, nick, active }]
//   seasons/<year>.json  { year, sessions: [{ id, date, summary, results: [{ playerId, scores }] }] }
//
// Only final sessions and counted series are published; drafts stay private.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const [dbPath, outDir] = process.argv.slice(2);
if (!dbPath || !outDir) {
    console.error('usage: node tools/publish-data.mjs <kniksen.sqlite> <out dir>');
    process.exit(1);
}

const db = new DatabaseSync(dbPath, { readOnly: true });

const players = db.prepare('SELECT id, first_name, last_name, nick, active FROM player ORDER BY id').all()
    .map(p => ({ id: p.id, firstName: p.first_name, lastName: p.last_name, nick: p.nick, active: p.active === 1 }));

const sessions = db.prepare(`SELECT id, date, summary FROM session WHERE status = 'final' ORDER BY date, id`).all();
const series = db.prepare(`
    SELECT session_id, player_id, score FROM counted_series
    ORDER BY session_id, player_id, score DESC`).all();
db.close();

const resultsBySession = new Map();
for (const s of series) {
    let results = resultsBySession.get(s.session_id);
    if (!results) resultsBySession.set(s.session_id, (results = new Map()));
    if (!results.has(s.player_id)) results.set(s.player_id, []);
    results.get(s.player_id).push(s.score);
}

const seasons = new Map();
for (const s of sessions) {
    const year = Number(s.date.slice(0, 4));
    if (!seasons.has(year)) seasons.set(year, []);
    const results = [...(resultsBySession.get(s.id) ?? new Map())]
        .map(([playerId, scores]) => ({ playerId, scores }))
        .sort((a, b) => sum(b.scores) - sum(a.scores) || a.playerId - b.playerId);
    seasons.get(year).push({ id: s.id, date: s.date, summary: s.summary, results });
}

rmSync(join(outDir, 'seasons'), { recursive: true, force: true });
mkdirSync(join(outDir, 'seasons'), { recursive: true });

const write = (file, data) => writeFileSync(join(outDir, file), JSON.stringify(data));
write('players.json', players);
for (const [year, list] of seasons) write(`seasons/${year}.json`, { year, sessions: list });

const years = [...seasons.keys()].sort((a, b) => b - a);
const last = sessions.at(-1);
write('index.json', {
    generatedAt: new Date().toISOString(),
    years,
    latest: last ? { year: Number(last.date.slice(0, 4)), sessionId: last.id } : null,
});

console.log(`Published ${players.length} players, ${sessions.length} sessions in ${years.length} seasons -> ${outDir}`);

function sum(a) { return a.reduce((x, y) => x + y, 0); }
