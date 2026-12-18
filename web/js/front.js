// Front page: the season table and the latest session.
import { h, sanitizeHtml } from './dom.js';
import { getIndex, getPlayers, getSeason } from './data.js';
import { computeStandings, roundedAverage, MIN_ATTENDANCE } from './standings.js';

const nb = new Intl.NumberFormat('nb-NO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const longDate = new Intl.DateTimeFormat('nb-NO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const formatDate = iso => longDate.format(new Date(`${iso}T00:00:00Z`));

// Tradition from the old site: one time in four a player shows up under their nickname.
const nameCache = new Map();
function displayName(player) {
    if (!nameCache.has(player.id)) {
        nameCache.set(player.id, player.nick && Math.random() < 0.25 ? player.nick : player.lastName);
    }
    return nameCache.get(player.id);
}

const playerCell = player =>
    h('a', { href: `slager.html?id=${player.id}`, title: `${player.firstName} ${player.lastName} («${player.nick}»)` }, displayName(player));

function listNames(ids, players) {
    const names = ids.map(id => displayName(players.get(id)));
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} og ${names.at(-1)}` : names[0];
}

async function main() {
    const index = await getIndex();
    const requested = Number(new URLSearchParams(location.search).get('y'));
    const year = index.years.includes(requested) ? requested : index.years[0];

    const [players, season] = await Promise.all([getPlayers(), getSeason(year)]);
    const standings = computeStandings(season.sessions);

    document.title = `Kiegleklubben Kniksen – ${year}`;
    renderYearNav(index.years, year);
    renderTable(standings, players, season);
    renderLatest(season.sessions.at(-1), players);
}

function renderYearNav(years, year) {
    const i = years.indexOf(year);
    const newer = years[i - 1], older = years[i + 1];
    const link = (y, label, rel) =>
        y ? h('a', { href: `?y=${y}`, className: 'step', rel, attrs: { 'aria-label': `Sesong ${y}` } }, label)
          : h('span', { className: 'step', attrs: { 'aria-hidden': 'true' } }, label);
    const select = h('select', {
        id: 'year',
        attrs: { 'aria-label': 'Velg sesong' },
        onchange: e => { location.search = `?y=${e.target.value}`; },
    }, years.map(y => h('option', { value: y, selected: y === year }, y)));
    document.getElementById('season').replaceChildren(link(older, '‹', 'prev'), select, link(newer, '›', 'next'));
}

function renderTable({ rows, qualifiedCount, tieTop, tieBottom }, players, season) {
    const trs = [];
    let shownDivider = false;
    for (const r of rows) {
        const p = players.get(r.playerId);
        if (!r.qualified && !shownDivider) {
            shownDivider = true;
            trs.push(h('tr', { className: 'divider' },
                h('td', { colSpan: 7 }, `Under ${MIN_ATTENDANCE} oppmøter`)));
        }
        const pts = v => (r.qualified ? v : '–');
        trs.push(h('tr', { className: !r.qualified ? 'unqualified' : r.rank === 1 ? 'leader' : '' },
            h('td', { className: 'rank' }, r.rank ?? ''),
            h('th', { scope: 'row', className: 'name' }, playerCell(p)),
            h('td', { className: 'n' }, r.attendance),
            h('td', { className: 'n pts' }, pts(r.attendancePoints)),
            h('td', { className: 'n' }, nb.format(roundedAverage(r))),
            h('td', { className: 'n pts' }, pts(r.averagePoints)),
            h('td', { className: 'n total' }, pts(r.total)),
        ));
    }
    document.getElementById('standings').replaceChildren(...trs);

    const notes = [
        `${season.sessions.length} slagninger · ${qualifiedCount} kvalifiserte slagere · minst ${MIN_ATTENDANCE} oppmøter for å oppnå poeng`,
    ];
    if (tieTop.length) notes.push(`Delt førsteplass mellom ${listNames(tieTop, players)} – avgjøres i påskerenn.`);
    if (tieBottom.length) notes.push(`Delt sisteplass mellom ${listNames(tieBottom, players)} – avgjøres i rotterace.`);
    document.getElementById('notes').replaceChildren(...notes.map(n => h('p', {}, n)));
}

function renderLatest(session, players) {
    const section = document.getElementById('latest');
    if (!session) { section.hidden = true; return; }

    const rows = session.results.map(({ playerId, scores }) => {
        const p = players.get(playerId);
        return h('tr', {},
            h('th', { scope: 'row', className: 'name' }, playerCell(p)),
            h('td', { className: 'n' }, scores[0] ?? ''),
            h('td', { className: 'n' }, scores[1] ?? ''),
            h('td', { className: 'n total' }, scores.reduce((a, b) => a + b, 0)),
        );
    });

    section.replaceChildren(
        h('h2', {}, 'Slagning ', h('time', { dateTime: session.date }, formatDate(session.date))),
        session.summary ? h('div', { className: 'summary' }, sanitizeHtml(session.summary)) : null,
        h('table', { className: 'results' },
            h('thead', {}, h('tr', {},
                h('th', { scope: 'col', className: 'name' }, 'Slager'),
                h('th', { scope: 'col', className: 'n' }, '1. tier'),
                h('th', { scope: 'col', className: 'n' }, '2. tier'),
                h('th', { scope: 'col', className: 'n' }, 'Sum'))),
            h('tbody', {}, rows)),
    );
    section.hidden = false;
}

main().catch(err => {
    console.error(err);
    document.getElementById('standings').replaceChildren(
        h('tr', {}, h('td', { colSpan: 7, className: 'error' }, 'Klarte ikke å laste tabellen.')));
});
