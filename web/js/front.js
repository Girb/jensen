// Front page: the season table, and the season's sessions in a second tab.
import { h, sanitizeHtml } from './dom.js';
import { getIndex, getPlayers, getSeason } from './data.js';
import { computeStandings, roundedAverage, MIN_ATTENDANCE } from './standings.js';
import { renderSessionLink } from './auth.js';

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

// The page has two tabs, kept in the URL hash so links and the back button work:
//   (none)          the season table
//   #slagning       the season's latest session
//   #slagning-<id>  a specific session
function parseHash() {
    const m = /^#slagning(?:-(\d+))?$/.exec(location.hash);
    return m ? { tab: 'session', sessionId: m[1] ? Number(m[1]) : null } : { tab: 'table' };
}

async function main() {
    const index = await getIndex();
    const requested = Number(new URLSearchParams(location.search).get('y'));
    const year = index.years.includes(requested) ? requested : index.years[0];

    const [players, season] = await Promise.all([getPlayers(), getSeason(year)]);
    const standings = computeStandings(season.sessions);

    document.title = `Kiegleklubben Kniksen – ${year}`;
    renderTable(standings, players, season);
    setupTabKeys();

    const route = () => {
        const state = parseHash();
        renderYearNav(index.years, year, state.tab === 'session' ? '#slagning' : '');
        showTab(state.tab);
        if (state.tab === 'session') renderSession(season, state.sessionId, players);
    };
    window.addEventListener('hashchange', route);
    route();
}

function showTab(tab) {
    for (const [name, tabId, panelId] of [['table', 'tab-table', 'panel-table'], ['session', 'tab-session', 'panel-session']]) {
        const selected = name === tab;
        const el = document.getElementById(tabId);
        el.setAttribute('aria-selected', String(selected));
        el.tabIndex = selected ? 0 : -1;
        document.getElementById(panelId).hidden = !selected;
    }
}

// Arrow keys move between the tabs (WAI-ARIA tabs pattern).
function setupTabKeys() {
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    for (const [i, tab] of tabs.entries()) {
        tab.addEventListener('keydown', e => {
            const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (!d) return;
            e.preventDefault();
            const next = tabs[(i + d + tabs.length) % tabs.length];
            next.focus();
            next.click();
        });
    }
}

function renderYearNav(years, year, hash) {
    const i = years.indexOf(year);
    const newer = years[i - 1], older = years[i + 1];
    const link = (y, label, rel) =>
        y ? h('a', { href: `?y=${y}${hash}`, className: 'step', rel, attrs: { 'aria-label': `Sesong ${y}` } }, label)
          : h('span', { className: 'step', attrs: { 'aria-hidden': 'true' } }, label);
    const select = h('select', {
        id: 'year',
        attrs: { 'aria-label': 'Velg sesong' },
        onchange: e => { location.href = `?y=${e.target.value}${hash}`; },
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

function renderSession(season, sessionId, players) {
    const panel = document.getElementById('panel-session');
    const list = season.sessions;
    if (!list.length) { panel.replaceChildren(h('p', { className: 'notes' }, 'Ingen slagninger denne sesongen.')); return; }

    let i = list.findIndex(s => s.id === sessionId);
    if (i < 0) i = list.length - 1;
    const session = list[i];
    const step = (j, label, name) => list[j]
        ? h('a', { href: `#slagning-${list[j].id}`, className: 'step', attrs: { 'aria-label': `${name} slagning` } }, label)
        : h('span', { className: 'step', attrs: { 'aria-hidden': 'true' } }, label);

    const total = scores => scores.reduce((a, b) => a + b, 0);
    let rank = 0;
    const rows = session.results.map(({ playerId, scores }, k, all) => {
        if (k === 0 || total(all[k - 1].scores) !== total(scores)) rank = k + 1;
        return h('tr', { className: rank === 1 ? 'leader' : '' },
            h('td', { className: 'rank' }, rank),
            h('th', { scope: 'row', className: 'name' }, playerCell(players.get(playerId))),
            h('td', { className: 'n' }, scores[0] ?? ''),
            h('td', { className: 'n' }, scores[1] ?? ''),
            h('td', { className: 'n total' }, total(scores)),
        );
    });

    panel.replaceChildren(...[
        h('div', { className: 'session-nav' },
            step(i - 1, '‹', 'Forrige'),
            h('div', {},
                h('h2', {}, h('time', { dateTime: session.date }, formatDate(session.date))),
                h('p', { className: 'muted' }, `Slagning ${i + 1} av ${list.length} · ${session.results.length} slagere`)),
            step(i + 1, '›', 'Neste')),
        session.summary ? h('div', { className: 'summary' }, sanitizeHtml(session.summary)) : null,
        h('table', { className: 'results' },
            h('thead', {}, h('tr', {},
                h('th', { scope: 'col', className: 'rank' }, h('span', { className: 'visually-hidden' }, 'Plass')),
                h('th', { scope: 'col', className: 'name' }, 'Slager'),
                h('th', { scope: 'col', className: 'n' }, '1. tier'),
                h('th', { scope: 'col', className: 'n' }, '2. tier'),
                h('th', { scope: 'col', className: 'n total' }, 'Sum'))),
            h('tbody', {}, rows)),
    ].filter(Boolean));
}

renderSessionLink(document.getElementById('session'));
main().catch(err => {
    console.error(err);
    document.getElementById('standings').replaceChildren(
        h('tr', {}, h('td', { colSpan: 7, className: 'error' }, 'Klarte ikke å laste tabellen.')));
});
