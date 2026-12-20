import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeStandings } from '../web/js/standings.js';
import { explainChanges } from '../web/js/explain.js';

// Builds sessions from { playerId: [attendances, scorePerSeries] }.
function season(spec, { sessions = 10 } = {}) {
    const list = Array.from({ length: sessions }, () => ({ results: [] }));
    for (const [id, [attend, score]] of Object.entries(spec)) {
        for (let i = 0; i < attend; i++) list[i].results.push({ playerId: Number(id), scores: [score, score] });
    }
    return list;
}
const NAMES = { 1: 'Loy', 2: 'Marås', 3: 'Lien', 4: 'Prestegard', 5: 'Ervik', 6: 'Brandt' };
const name = id => NAMES[id];
const formatAverage = v => v.toFixed(2).replace('.', ',');

/** Explains the season `spec` plus today's session `today` ({ playerId: [score, score] }). */
function explain(spec, today) {
    const sessions = season(spec);
    const todaySession = { results: Object.entries(today).map(([id, scores]) => ({ playerId: Number(id), scores })) };
    return explainChanges(computeStandings(sessions), computeStandings([...sessions, todaySession]), {
        name, formatAverage, playing: new Set(Object.keys(today).map(Number)),
    });
}
const item = (result, id) => result.items.find(i => i.playerId === id);

test('passing someone who was level in attendance costs them a point', () => {
    // Loy and Marås both have 9; Loy comes today and has 10.
    const r = explain({ 1: [9, 60], 2: [9, 70], 3: [6, 65] }, { 1: [70, 70] });
    assert.deepEqual(item(r, 2), {
        playerId: 2,
        title: '1. plass, 5 poeng (var 6)',
        lines: ['9 oppmøter: blir passert av Loy (10). 2 oppmøtepoeng (var 3).'],
    });
    // Loy played today and passed Marås, so Loy is explained too, though the tie already gave the higher points.
    assert.deepEqual(item(r, 1), {
        playerId: 1,
        title: '2. plass, 4 poeng',
        lines: ['10 oppmøter (var 9): går forbi Marås (9). Fortsatt 3 oppmøtepoeng.'],
    });
    assert.equal(item(r, 3), undefined, 'Lien neither played nor moved');
    assert.deepEqual(r.notes, []);
});

test('a slager who played but passed nobody is left out', () => {
    const r = explain({ 1: [9, 60], 2: [7, 70], 3: [5, 65] }, { 2: [70, 70] });
    assert.equal(item(r, 2), undefined);
});

test('a change at the top is called out', () => {
    // Loy and Marås share first place; Marås comes today and leads alone.
    const alone = explain({ 1: [9, 60], 2: [8, 70] }, { 2: [70, 70] });
    assert.equal(alone.notes[0], 'Marås leder nå alene (var delt med Loy).');
    // Lien led alone; Loy passes him.
    const over = explain({ 1: [8, 70], 2: [5, 50], 3: [9, 71] }, { 1: [80, 80] });
    assert.equal(over.notes[0], 'Loy tar over ledelsen fra Lien.');
});

test('several kinds of moves in one line are separated by a comma', () => {
    const r = explain({ 1: [8, 60], 2: [8, 62], 3: [9, 70], 4: [7, 50] }, { 1: [61, 61] });
    assert.match(item(r, 1).lines[0], /^9 oppmøter \(var 8\): går forbi Marås \(8\), og tar igjen Lien \(9\)\./);
});

test('a better average passes someone and moves up the table', () => {
    const r = explain({ 1: [6, 60], 2: [6, 62], 3: [6, 70] }, { 1: [90, 90] });
    assert.deepEqual(item(r, 1), {
        playerId: 1,
        title: '1. plass (var 3.), 5 poeng (var 4)',
        lines: [
            '7 oppmøter (var 6): går forbi Lien (6) og Marås (6). Fortsatt 3 oppmøtepoeng.',
            'Snitt 64,29 (var 60,00): går forbi Marås (62,00). 2 snittpoeng (var 1).',
        ],
    });
    assert.deepEqual(item(r, 2), {
        playerId: 2,
        title: '3. plass (var 2.), 3 poeng (var 5)',
        lines: [
            '6 oppmøter: blir passert av Loy (7). 2 oppmøtepoeng (var 3).',
            'Snitt 62,00: blir passert av Loy (64,29). 1 snittpoeng (var 2).',
        ],
    });
    assert.deepEqual(item(r, 3), {
        playerId: 3,
        title: '1. plass, 5 poeng (var 6)',
        lines: ['6 oppmøter: blir passert av Loy (7). 2 oppmøtepoeng (var 3).'],
    });
    assert.deepEqual(r.notes, ['Delt førsteplass mellom Lien og Loy: avgjøres med påskerenn.']);
});

test('reaching the minimum attendance adds a slager and raises the top points', () => {
    const r = explain({ 1: [9, 60], 2: [8, 70], 4: [4, 50] }, { 4: [50, 50] });
    assert.equal(r.notes[0], 'Prestegard når 5 oppmøter og kommer med i tabellen. '
        + 'Det er da 3 kvalifiserte slagere (var 2), så flest oppmøter og best snitt gir nå 3 poeng hver.');
    assert.deepEqual(item(r, 4), {
        playerId: 4,
        title: 'ny i tabellen: 3. plass, 2 poeng',
        lines: ['5 oppmøter gir 1 oppmøtepoeng, snitt 50,00 gir 1 snittpoeng.'],
    });
    assert.deepEqual(item(r, 1).lines, [
        '9 oppmøter. 3 oppmøtepoeng (var 2), fordi flere er kvalifisert.',
        'Snitt 60,00. 2 snittpoeng (var 1), fordi flere er kvalifisert.',
    ]);
});

test("today's slagere outside the table are told how many attendances they need", () => {
    const r = explain({ 1: [9, 60], 2: [8, 70], 5: [2, 60] }, { 5: [60, 60], 6: [55, 55] });
    assert.deepEqual(item(r, 5), { playerId: 5, title: '3 oppmøter', lines: ['Trenger to oppmøter til for å komme med i tabellen.'] });
    assert.deepEqual(item(r, 6), { playerId: 6, title: 'første oppmøte i år', lines: ['Trenger fire oppmøter til for å komme med i tabellen.'] });
    const four = explain({ 1: [9, 60], 5: [3, 60] }, { 5: [60, 60] });
    assert.deepEqual(item(four, 5).lines, ['Trenger ett oppmøte til for å komme med i tabellen.']);
});

test('nothing to explain without results today', () => {
    const r = explain({ 1: [9, 60], 2: [8, 70] }, {});
    assert.deepEqual(r, { notes: [], items: [] });
});
