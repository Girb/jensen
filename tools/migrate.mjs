// Builds a fresh SQLite database from the raw JSON written by export-mdb.ps1.
//
//   node tools/migrate.mjs data/legacy.json data/kniksen.sqlite
//
// Legacy status codes:
//   tbl_slager.status_id   1 = active, 2 = has left the club
//   tbl_slagning.status_id 0 = draft, 1 = final, 2 = deleted  (deleted sessions are dropped)
//   tbl_tier.status_id     0 = draft / not among the two best, 1 = counted, 2 = deleted (dropped)

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, rmSync, renameSync, existsSync } from 'node:fs';

const [src, dest] = process.argv.slice(2);
if (!src || !dest) {
    console.error('usage: node tools/migrate.mjs <legacy.json> <out.sqlite>');
    process.exit(1);
}

const legacy = JSON.parse(readFileSync(src, 'utf8').replace(/^\uFEFF/, ''));
const schema = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

const tmp = `${dest}.tmp`;
rmSync(tmp, { force: true });
const db = new DatabaseSync(tmp);
db.exec(schema);

const SESSION_STATUS = { 0: 'draft', 1: 'final' };
const stats = { players: 0, sessions: 0, droppedSessions: 0, series: 0, droppedSeries: 0, extraSeries: 0 };

db.exec('BEGIN');
const insPlayer = db.prepare('INSERT INTO player (id, first_name, last_name, nick, active) VALUES (?, ?, ?, ?, ?)');
for (const p of legacy.players) {
    insPlayer.run(p.id, p.firstName.trim(), p.lastName.trim(), p.nick?.trim() || null, p.status === 2 ? 0 : 1);
    stats.players++;
}

const keptSessions = new Map();
const insSession = db.prepare('INSERT INTO session (id, date, status, summary) VALUES (?, ?, ?, ?)');
for (const s of legacy.sessions) {
    const status = SESSION_STATUS[s.status];
    if (!status) { stats.droppedSessions++; continue; }
    insSession.run(s.id, s.date, status, s.summary?.trim() || null);
    keptSessions.set(s.id, status);
    stats.sessions++;
}

const insSeries = db.prepare('INSERT INTO series (id, session_id, player_id, score, counted) VALUES (?, ?, ?, ?, ?)');
for (const t of legacy.series) {
    const sessionStatus = keptSessions.get(t.sessionId);
    if (!sessionStatus || t.status === 2) { stats.droppedSeries++; continue; }
    const counted = sessionStatus === 'final' && t.status === 1 ? 1 : 0;
    if (sessionStatus === 'final' && !counted) stats.extraSeries++;
    insSeries.run(t.id, t.sessionId, t.playerId, t.score, counted);
    stats.series++;
}

// An attendance is 2 x 10. If a player has only one series in a final session, the
// missing one scores 0. The club later recorded it that way (e.g. 2011-11-27), but not in 2007.
const singles = db.prepare(`
    SELECT s.session_id, s.player_id, ss.date FROM series s JOIN session ss ON ss.id = s.session_id
    WHERE ss.status = 'final' AND s.counted = 1
    GROUP BY s.session_id, s.player_id HAVING COUNT(*) = 1`).all();
const insZero = db.prepare('INSERT INTO series (session_id, player_id, score, counted) VALUES (?, ?, 0, 1)');
for (const s of singles) {
    insZero.run(s.session_id, s.player_id);
    stats.zeroSeriesAdded = (stats.zeroSeriesAdded ?? 0) + 1;
    console.log(`  added a 0-series for player ${s.player_id} in session ${s.session_id} (${s.date}), who played only one series`);
}

// Sessions recorded in db/added-sessions.json instead of the old site (see the notes in that file).
const added = JSON.parse(readFileSync(new URL('../db/added-sessions.json', import.meta.url), 'utf8'));
const playerByLastName = new Map();
for (const p of db.prepare('SELECT id, last_name FROM player').all()) {
    const key = p.last_name.toLowerCase();
    playerByLastName.set(key, playerByLastName.has(key) ? null : p.id);   // null: ambiguous
}
const escapeHtml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const textToHtml = text => text?.trim()
    ? text.trim().split(/\n\s*\n/).map(p => `<p>${escapeHtml(p.trim()).replaceAll('\n', '<br>')}</p>`).join('\n')
    : null;
const insAddedSeries = db.prepare('INSERT INTO series (session_id, player_id, score, counted) VALUES (?, ?, ?, ?)');
for (const a of added.sessions) {
    const sameDay = db.prepare('SELECT id, status FROM session WHERE date = ?').all(a.date);
    if (sameDay.some(s => s.status === 'final')) {
        console.warn(`  skipped added session ${a.date}: the old site already has a final session that day`);
        continue;
    }
    const draft = sameDay.find(s => s.status === 'draft');
    let id;
    if (draft) {
        id = draft.id;
        db.prepare('DELETE FROM series WHERE session_id = ?').run(id);
        db.prepare(`UPDATE session SET status = 'final', summary = ? WHERE id = ?`).run(textToHtml(a.summary), id);
    } else {
        id = Number(db.prepare(`INSERT INTO session (date, status, summary) VALUES (?, 'final', ?)`).run(a.date, textToHtml(a.summary)).lastInsertRowid);
    }
    for (const [name, thrown] of Object.entries(a.results)) {
        const playerId = playerByLastName.get(name.toLowerCase());
        if (!playerId) throw new Error(`added session ${a.date}: ${playerId === null ? 'ambiguous' : 'unknown'} player "${name}"`);
        const scores = thrown.length === 1 ? [...thrown, 0] : thrown;
        const counted = new Set(scores.map((score, i) => ({ score, i })).sort((x, y) => y.score - x.score || x.i - y.i).slice(0, 2).map(x => x.i));
        scores.forEach((score, i) => insAddedSeries.run(id, playerId, score, counted.has(i) ? 1 : 0));
    }
    stats.addedSessions = (stats.addedSessions ?? 0) + 1;
    console.log(`  ${draft ? 'completed draft' : 'added'} session ${id} (${a.date}) from db/added-sessions.json`);
}
db.exec('COMMIT');

// Sign-in data (accounts, passkeys, invites) and the audit log live only in the SQLite database,
// so carry them over from the previous file when re-migrating from the legacy .mdb.
if (existsSync(dest)) {
    db.exec(`ATTACH DATABASE '${dest.replaceAll("'", "''")}' AS old`);
    db.exec('BEGIN');
    for (const table of ['account', 'invite', 'passkey', 'audit_log']) {
        if (!db.prepare(`SELECT 1 FROM old.sqlite_master WHERE type = 'table' AND name = ?`).get(table)) continue;
        const oldCols = new Set(db.prepare(`SELECT name FROM pragma_table_info(?, 'old')`).all(table).map(c => c.name));
        const cols = db.prepare(`SELECT name FROM pragma_table_info(?, 'main')`).all(table)
            .map(c => c.name).filter(c => oldCols.has(c)).join(', ');
        const { changes } = db.prepare(`INSERT INTO main.${table} (${cols}) SELECT ${cols} FROM old.${table}`).run();
        stats[`kept_${table}`] = changes;
    }
    db.exec('COMMIT');
    db.exec('DETACH DATABASE old');
}

// Sanity checks: in final sessions each player should have at most two counted
// series, and they should be that player's two best.
const problems = db.prepare(`
    WITH ranked AS (
        SELECT s.session_id, s.player_id, s.score, s.counted,
               ROW_NUMBER() OVER (PARTITION BY s.session_id, s.player_id ORDER BY s.score DESC, s.counted DESC) AS rn
        FROM series s JOIN session ss ON ss.id = s.session_id
        WHERE ss.status = 'final')
    SELECT ss.date, r.session_id, r.player_id, SUM(r.counted) AS n_counted,
           SUM(CASE WHEN r.rn <= 2 AND r.counted = 0 THEN 1 ELSE 0 END) AS best_not_counted
    FROM ranked r JOIN session ss ON ss.id = r.session_id
    GROUP BY r.session_id, r.player_id
    HAVING n_counted <> 2 OR best_not_counted > 0`).all();

db.close();
if (existsSync(dest)) rmSync(dest);
renameSync(tmp, dest);

console.log(`Migrated to ${dest}:`, stats);
for (const p of problems) {
    console.warn(`  note: session ${p.session_id} (${p.date}) player ${p.player_id}: ${p.n_counted} counted series, ${p.best_not_counted} of the two best not counted`);
}
