import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeStandings, roundedAverage } from '../web/js/standings.js';

// Builds sessions from { playerId: [attendances, scorePerSeries] }.
function season(spec, { sessions = 10 } = {}) {
    const list = Array.from({ length: sessions }, () => ({ results: [] }));
    for (const [id, [attend, score]] of Object.entries(spec)) {
        for (let i = 0; i < attend; i++) list[i].results.push({ playerId: Number(id), scores: [score, score] });
    }
    return list;
}
const byId = (result, id) => result.rows.find(r => r.playerId === id);

test('points start at the number of qualifying players', () => {
    const r = computeStandings(season({ 1: [9, 70], 2: [8, 65], 3: [7, 60] }));
    assert.equal(r.qualifiedCount, 3);
    assert.deepEqual([1, 2, 3].map(id => byId(r, id).attendancePoints), [3, 2, 1]);
    assert.deepEqual([1, 2, 3].map(id => byId(r, id).averagePoints), [3, 2, 1]);
    assert.deepEqual([1, 2, 3].map(id => byId(r, id).total), [6, 4, 2]);
});

test('ties share the higher points and the next value skips', () => {
    const r = computeStandings(season({ 1: [9, 70], 2: [8, 66], 3: [8, 64], 4: [6, 60] }));
    assert.deepEqual([1, 2, 3, 4].map(id => byId(r, id).attendancePoints), [4, 3, 3, 1]);
});

test('fewer than 5 attendances: listed, but no points and no rank', () => {
    const r = computeStandings(season({ 1: [5, 60], 2: [4, 80] }));
    assert.equal(r.qualifiedCount, 1);
    assert.equal(byId(r, 2).qualified, false);
    assert.equal(byId(r, 2).total, 0);
    assert.equal(byId(r, 2).rank, null);
    assert.equal(r.rows.at(-1).playerId, 2);
});

test('a session counts once even with a single series', () => {
    const sessions = season({ 1: [5, 70] });
    sessions[5].results.push({ playerId: 1, scores: [50] });
    const row = byId(computeStandings(sessions), 1);
    assert.equal(row.attendance, 6);
    assert.equal(row.seriesCount, 11);
    assert.equal(row.scoreSum, 10 * 70 + 50);
});

test('shared first and last place are reported for påskerenn / rotterace', () => {
    // 1 and 2 swap attendance and average -> equal totals at the top.
    const r = computeStandings(season({ 1: [9, 60], 2: [8, 70], 3: [7, 55], 4: [6, 58], 5: [5, 50] }));
    assert.deepEqual(r.tieTop.sort(), [1, 2]);
    // 3: att 3 + avg 2 = 5 ; 4: att 2 + avg 3 = 5 ; 5: 1 + 1 = 2 -> no bottom tie
    assert.deepEqual(r.tieBottom, []);

    const b = computeStandings(season({ 1: [9, 70], 2: [7, 55], 3: [6, 58] }));
    assert.deepEqual(b.tieTop, []);
    assert.deepEqual(b.tieBottom.sort(), [2, 3]);
});

test('ranks use competition ranking on total', () => {
    const r = computeStandings(season({ 1: [9, 60], 2: [8, 70], 3: [7, 55] }));
    assert.deepEqual(r.rows.map(x => x.rank), [1, 1, 3]);
});

test('averages round half away from zero, like the legacy site', () => {
    assert.equal(roundedAverage({ scoreSum: 2679, seriesCount: 40 }), 66.98); // 66.975
    assert.equal(roundedAverage({ scoreSum: 2927, seriesCount: 40 }), 73.18); // 73.175
    assert.equal(roundedAverage({ scoreSum: 1993, seriesCount: 30 }), 66.43);
});
