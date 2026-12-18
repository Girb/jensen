import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playerStats } from '../web/js/playerstats.js';

const session = (id, date, results) => ({ id, date, results: Object.entries(results).map(([p, scores]) => ({ playerId: +p, scores })) });

const seasons = [
    { year: 2020, sessions: [
        session(1, '2020-01-05', { 1: [70, 60], 2: [65, 64] }),
        session(2, '2020-01-19', { 2: [80, 70] }),
    ] },
    { year: 2021, sessions: [
        session(3, '2021-01-03', { 1: [75, 75], 2: [80, 70] }),   // shared best of the day
        session(4, '2021-01-17', { 2: [60, 60], 3: [61, 60] }),
    ] },
];

test('window starts at first attendance and runs to the latest session for active players', () => {
    const s = playerStats(3, true, seasons);
    assert.equal(s.totals.from, '2021-01-17');
    assert.equal(s.totals.sessionsInWindow, 1);
    assert.equal(s.seasons.length, 1);
});

test('players who left are measured up to their last session', () => {
    const s = playerStats(1, false, seasons);
    assert.equal(s.totals.to, '2021-01-03');
    assert.equal(s.totals.sessionsInWindow, 3);
    assert.equal(s.totals.attended, 2);
});

test('records, day wins and the session log', () => {
    const s = playerStats(1, true, seasons);
    assert.deepEqual(s.totals.bestSeries, { score: 75, date: '2021-01-03' });
    assert.deepEqual(s.totals.bestSession, { total: 150, date: '2021-01-03' });
    assert.equal(s.totals.dayWins, 2); // 2020-01-05 outright, 2021-01-03 shared
    assert.equal(s.totals.scoreSum, 280);
    const log2020 = s.log.find(l => l.year === 2020).entries;
    assert.equal(log2020[0].scores, null);          // newest first: 2020-01-19, not attended
    assert.equal(log2020[1].dayRank, 1);
});

test('unknown player gives null', () => {
    assert.equal(playerStats(99, true, seasons), null);
});
