// "Hvis dette står seg": a plain-language account of how today's results change the season table.
//
// Compares the standings without and with today's session (both from computeStandings) and, for
// every slager whose place or points change, says why: whom they pass (or are passed by) in
// attendance and in average, and what that does to their points. Also says when a slager reaches
// the minimum attendance, which raises the points for first place in both categories.
//
// Pure functions, no DOM: imported both by the browser and by tests.

import { MIN_ATTENDANCE, roundedAverage } from './standings.js';

const ONES = ['null', 'ett', 'to', 'tre', 'fire', 'fem'];
const count = n => ONES[n] ?? String(n);
const cap = s => s[0].toUpperCase() + s.slice(1);
export const listNames = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} og ${names.at(-1)}` : names[0] ?? '');

/**
 * @param {ReturnType<import('./standings.js').computeStandings>} before  the season without today
 * @param {ReturnType<import('./standings.js').computeStandings>} after   the season with today
 * @param {{ name: (id: number) => string, playing?: Set<number>, formatAverage?: (avg: number) => string,
 *           minAttendance?: number }} options
 * @returns {{ notes: string[], items: Array<{ playerId: number, title: string, lines: string[] }> }}
 */
export function explainChanges(before, after, { name, playing = new Set(), formatAverage = String, minAttendance = MIN_ATTENDANCE }) {
    const was = new Map(before.rows.map(r => [r.playerId, r]));
    const fmtAvg = r => formatAverage(roundedAverage(r));
    const categories = [
        {
            points: 'attendancePoints', label: 'oppmøtepoeng',
            compare: (x, y) => x.attendance - y.attendance,          // > 0: x is ahead of y
            value: r => String(r.attendance),
            describe: (now, old) => `${now.attendance} oppmøter${old.attendance !== now.attendance ? ` (var ${old.attendance})` : ''}`,
        },
        {
            points: 'averagePoints', label: 'snittpoeng',
            compare: (x, y) => x.scoreSum * y.seriesCount - y.scoreSum * x.seriesCount,
            value: fmtAvg,
            describe: (now, old) => `Snitt ${fmtAvg(now)}${fmtAvg(old) !== fmtAvg(now) ? ` (var ${fmtAvg(old)})` : ''}`,
        },
    ];

    const qualified = after.rows.filter(r => r.qualified);
    const isNew = r => !was.get(r.playerId)?.qualified;
    const newcomers = qualified.filter(isNew);
    const grew = after.qualifiedCount - before.qualifiedCount;

    const notes = [];
    if (newcomers.length) {
        notes.push(`${listNames(newcomers.map(r => name(r.playerId)))} når ${minAttendance} oppmøter og kommer med i tabellen. `
            + `Det er da ${after.qualifiedCount} kvalifiserte slagere (var ${before.qualifiedCount}), `
            + `så flest oppmøter og best snitt gir nå ${after.qualifiedCount} poeng hver.`);
    }

    const items = [];
    for (const now of qualified) {
        const old = was.get(now.playerId);
        if (isNew(now)) {
            items.push({
                playerId: now.playerId,
                title: `ny i tabellen: ${now.rank}. plass, ${now.total} poeng`,
                lines: [
                    `${now.attendance} oppmøter gir ${now.attendancePoints} oppmøtepoeng, snitt ${fmtAvg(now)} gir ${now.averagePoints} snittpoeng.`,
                ],
            });
            continue;
        }
        const moved = now.rank !== old.rank || now.total !== old.total;
        // Today's slagere are explained even when their own place stands still: they are the ones
        // passing the others.
        if (!moved && !playing.has(now.playerId)) continue;

        // Others who were in the table both before and after, to compare with.
        const rivals = qualified.filter(q => q.playerId !== now.playerId && !isNew(q));
        const lines = [];
        for (const c of categories) {
            const then = q => was.get(q.playerId);
            const passes = rivals.filter(q => c.compare(then(q), old) >= 0 && c.compare(now, q) > 0);
            const catches = rivals.filter(q => c.compare(then(q), old) > 0 && c.compare(now, q) === 0);
            const passedBy = rivals.filter(q => c.compare(old, then(q)) >= 0 && c.compare(q, now) > 0);
            const newAhead = newcomers.filter(q => c.compare(q, now) > 0);
            const delta = now[c.points] - old[c.points];
            if (!passes.length && !catches.length && !passedBy.length && !newAhead.length && !delta) continue;

            const who = qs => listNames(qs.map(q => `${name(q.playerId)} (${c.value(q)})`));
            const moves = [
                passes.length && `går forbi ${who(passes)}`,
                catches.length && `tar igjen ${who(catches)}`,
                passedBy.length && `blir passert av ${who(passedBy)}`,
                newAhead.length && `${listNames(newAhead.map(q => name(q.playerId)))} kommer inn foran`,
            ].filter(Boolean);
            const points = delta
                ? `${now[c.points]} ${c.label} (var ${old[c.points]})${!moves.length && grew ? ', fordi flere er kvalifisert' : ''}`
                : `fortsatt ${now[c.points]} ${c.label}`;
            const clauses = moves.length > 1 ? `${moves.slice(0, -1).join(', ')}, og ${moves.at(-1)}` : moves[0];
            lines.push(moves.length
                ? `${c.describe(now, old)}: ${clauses}. ${cap(points)}.`
                : `${c.describe(now, old)}. ${cap(points)}.`);
        }
        if (!moved && !lines.length) continue;
        if (!lines.length) {
            // Own points unchanged: the place changes because others move past (or fall behind).
            const ahead = q => q.total > now.total;
            const overtakers = qualified.filter(q => q.playerId !== now.playerId && ahead(q) && (isNew(q) || was.get(q.playerId).total <= old.total));
            const fallers = rivals.filter(q => !ahead(q) && was.get(q.playerId).total > old.total);
            if (overtakers.length) lines.push(`Poengene står stille, men ${listNames(overtakers.map(q => name(q.playerId)))} går forbi.`);
            if (fallers.length) lines.push(`Poengene står stille, men ${listNames(fallers.map(q => name(q.playerId)))} faller bak.`);
        }
        const place = now.rank === old.rank ? `${now.rank}. plass` : `${now.rank}. plass (var ${old.rank}.)`;
        const total = now.total === old.total ? `${now.total} poeng` : `${now.total} poeng (var ${old.total})`;
        items.push({ playerId: now.playerId, title: `${place}, ${total}`, lines });
    }

    // Today's slagere who are not in the table yet: how far they have left.
    for (const r of after.rows) {
        if (r.qualified || !playing.has(r.playerId)) continue;
        const left = minAttendance - r.attendance;
        items.push({
            playerId: r.playerId,
            title: r.attendance === 1 ? 'første oppmøte i år' : `${r.attendance} oppmøter`,
            lines: [`Trenger ${count(left)} oppmøte${left > 1 ? 'r' : ''} til for å komme med i tabellen.`],
        });
    }

    if (!items.length && !notes.length) return { notes, items };

    // Who leads (a shared first place is covered by the tie note below).
    const leaders = s => s.rows.filter(r => r.rank === 1).map(r => r.playerId);
    const [led, leads] = [leaders(before), leaders(after)];
    if (leads.length === 1 && (led.length !== 1 || led[0] !== leads[0])) {
        const [leader] = leads;
        const others = led.filter(id => id !== leader);
        notes.push(!led.length ? `${name(leader)} leder tabellen.`
            : led.includes(leader) ? `${name(leader)} leder nå alene (var delt med ${listNames(others.map(name))}).`
            : `${name(leader)} tar over ledelsen fra ${listNames(led.map(name))}.`);
    }
    if (after.tieTop.length) {
        notes.push(`Delt førsteplass mellom ${listNames(after.tieTop.map(name))}: avgjøres med påskerenn.`);
    }
    if (after.tieBottom.length) {
        notes.push(`Delt sisteplass mellom ${listNames(after.tieBottom.map(name))}: avgjøres med rotterace.`);
    }
    return { notes, items };
}
