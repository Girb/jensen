// Score entry for one session (slagning.html?id=N).
//
// Made for a phone at the lane: every slager has a row with their series so far and a box
// for the next one. Enter (or ✓) saves and jumps to the next slager, so a round is typed straight
// through; leaving the box also saves (iPhones have no Enter key on the number pad).
// Several phones can enter at once: the page polls the server (cheap: 204 when nothing
// changed) and updates rows in place without disturbing what is being typed.
// Also works for catching up afterwards from a photo of the scoreboard.
import { h, sanitizeHtml } from './dom.js';
import { api } from './api.js';
import { getSession, renderSessionLink } from './auth.js';
import { getIndex, getPlayers, getSeason } from './data.js';
import { computeStandings, roundedAverage, MIN_ATTENDANCE } from './standings.js';
import { fetchLog, logItems } from './auditlog.js';
import { explainChanges } from './explain.js';

const MAX_SCORE = 90;
const POLL_MS = 3000, POLL_FINAL_MS = 15000;

const $ = id => document.getElementById(id);
const sessionId = Number(new URLSearchParams(location.search).get('id'));
const nb = new Intl.NumberFormat('nb-NO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const longDate = new Intl.DateTimeFormat('nb-NO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const stamp = new Intl.DateTimeFormat('nb-NO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const formatDate = iso => { const s = longDate.format(new Date(`${iso}T00:00:00Z`)); return s[0].toUpperCase() + s.slice(1); };
const sum = xs => xs.reduce((a, b) => a + b, 0);

let me = null;            // signed-in member
let players = new Map();  // id -> player (published players.json)
let state = null;         // the session as the server last described it
let year = null;
let seasonSessions = null;            // the season's other final sessions (for the Tabell tab)
// Players added on this phone who have no series yet (kept if the phone reloads the page).
const pendingKey = `kniksen:pending:${sessionId}`;
const pending = (() => { try { return JSON.parse(sessionStorage.getItem(pendingKey)) ?? []; } catch { return []; } })();
const saving = new Map();             // playerId -> scores on their way to the server
let busy = 0;                         // requests in flight; polling waits for them
let pollTimer = null;

const isFinal = () => state?.status === 'final';
const isAdmin = () => me?.role === 'admin';
const player = id => players.get(id) ?? { id, firstName: '', lastName: `Slager ${id}`, nick: '' };
const shortName = id => player(id).lastName;
const fullName = id => { const p = player(id); return `${p.firstName} ${p.lastName}`.trim(); };
const listNames = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} og ${names.at(-1)}` : names[0]);

/** Series grouped by player, in the order the players got their first series. */
function seriesByPlayer() {
    const groups = new Map();
    for (const s of state?.series ?? []) {
        if (!groups.has(s.playerId)) groups.set(s.playerId, []);
        groups.get(s.playerId).push(s);
    }
    return groups;
}

/** The series that count: the two best (ties: the first entered). For a final session, as stored. */
function countedOf(series) {
    if (isFinal()) return series.filter(s => s.counted);
    return [...series].sort((a, b) => b.score - a.score || a.id - b.id).slice(0, 2);
}

// ---------- Server state ----------

function applyState(next) {
    if (!next) return;
    if (state && next.version < state.version) return;   // an older answer arriving late
    const wasFinal = isFinal();
    state = next;
    if (wasFinal !== isFinal()) route();
    render();
}

// Changes go to the server one at a time, in the order they were made: a quickly typed round
// arrives in typing order, so each slager's series keep their order.
let queue = Promise.resolve();
const inOrder = fn => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };

/** Runs a change on the server. `settle` runs first, also on failure (clears optimistic UI). */
async function mutate(method, path, body, settle) {
    busy++;
    try {
        const next = await inOrder(() => api(method, `/api/sessions/${sessionId}${path}`, body));
        settle?.();
        applyState(next);
        return next;
    } catch (err) {
        settle?.();
        render();
        throw err;
    } finally {
        busy--;
    }
}

async function poll() {
    clearTimeout(pollTimer);
    if (!document.hidden && !busy && state) {
        try {
            applyState(await api('GET', `/api/sessions/${sessionId}?since=${state.version}`));
            setSync(true);
        } catch (err) {
            if (err.status === 404) { showGone(); return; }
            setSync(false, err);
        }
    }
    pollTimer = setTimeout(poll, isFinal() ? POLL_FINAL_MS : POLL_MS);
}

function setSync(ok, err) {
    const el = $('sync');
    el.className = `sync ${ok ? 'ok' : 'down'}`;
    el.textContent = ok ? (isFinal() ? '' : 'Live') : err?.status === 401 ? 'Logget ut' : 'Frakoblet';
    el.title = ok ? 'Oppdateres automatisk fra alle som registrerer' : 'Får ikke kontakt med serveren. Prøver igjen …';
}

function showError(err, what) {
    if (err?.status === 401) {
        toast(h('span', {}, 'Du er ikke logget inn lenger. ',
            h('a', { href: `logg-inn.html?neste=${encodeURIComponent(location.pathname + location.search)}` }, 'Logg inn')), 0);
        return;
    }
    toast(what ? `${what} ${err?.message ?? ''}` : err?.message ?? 'Noe gikk galt.');
    if (err?.status === 409) poll();
}

let toastTimer;
function toast(content, ms = 6000) {
    const el = $('toast');
    el.replaceChildren(content);
    el.hidden = false;
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function showGone() {
    clearTimeout(pollTimer);
    document.querySelector('main').replaceChildren(
        h('p', { className: 'loading' }, 'Slagningen finnes ikke (lenger). ', h('a', { href: 'registrer.html' }, 'Til registrering')));
}

// ---------- Rendering ----------

function render() {
    if (!state) return;
    const groups = seriesByPlayer();
    document.body.classList.toggle('is-final', isFinal());
    $('title').textContent = formatDate(state.date);
    const count = state.series.length;
    $('summary-line').textContent = `${isFinal() ? 'Avsluttet' : 'Pågår'} · ${groups.size} ${groups.size === 1 ? 'slager' : 'slagere'} · ${count} tier`;
    renderFinalNote();
    renderRows(groups);
    renderChoices(groups);
    renderResult(groups);
    renderSummary();
    renderTable(groups);
    renderHistory();
    $('delete').hidden = isFinal() || !(count === 0 || isAdmin());
    $('finish').disabled = count === 0;
}

function renderFinalNote() {
    const note = $('final-note');
    note.hidden = !isFinal();
    if (!isFinal()) return;
    note.replaceChildren(...[
        h('p', {}, 'Slagningen er avsluttet og publisert. ',
            h('a', { href: `./?y=${year}#slagning-${sessionId}` }, 'Se den på forsiden ›')),
        isAdmin() ? h('button', { type: 'button', className: 'btn small', onclick: reopen }, 'Gjenåpne for retting') : null,
    ].filter(Boolean));
}

// Rows are kept by player and updated in place, so polling never steals focus or eats typing.
const rowEls = new Map();

function renderRows(groups) {
    for (const id of groups.keys()) {
        const i = pending.indexOf(id);
        if (i >= 0) pending.splice(i, 1);
    }
    const order = [...groups.keys(), ...pending];
    const list = $('rows');
    order.forEach((id, i) => {
        const row = rowEls.get(id) ?? createRow(id);
        updateRow(row, groups.get(id) ?? []);
        if (list.children[i] !== row.li) list.insertBefore(row.li, list.children[i] ?? null);
    });
    for (const [id, row] of rowEls) {
        if (!order.includes(id)) { row.li.remove(); rowEls.delete(id); }
    }
    $('rows-empty').hidden = order.length > 0 || isFinal();
    sessionStorage.setItem(pendingKey, JSON.stringify(pending));
}

function createRow(id) {
    const input = h('input', {
        type: 'text', className: 'score-input', autocomplete: 'off', maxLength: 2,
        attrs: { inputmode: 'numeric', pattern: '[0-9]*', enterkeyhint: 'next', placeholder: '+', 'aria-label': `Ny tier for ${fullName(id)}` },
    });
    input.addEventListener('input', () => input.classList.remove('invalid'));
    // iPhones have no Enter key on the number pad: a typed score is also saved when the box loses
    // focus ("Ferdig", the arrows above the keyboard, or tapping elsewhere), and with the ✓ button.
    input.addEventListener('blur', () => addScore(id, input, { advance: false }));
    const save = h('button', {
        type: 'submit', className: 'save-btn', textContent: '✓',
        // Keep the focus in the box, so the button stays put and the keyboard stays up.
        onpointerdown: e => e.preventDefault(), onmousedown: e => e.preventDefault(),
        attrs: { 'aria-label': `Lagre tieren for ${fullName(id)}` },
    });
    const form = h('form', { className: 'row-form', noValidate: true, onsubmit: e => { e.preventDefault(); addScore(id, input); } }, input, save);
    const row = {
        id, input, form,
        chips: h('div', { className: 'chips' }),
        total: h('span', { className: 'row-sum', attrs: { 'aria-label': 'Sum av de to beste' } }),
        key: null,
    };
    row.li = h('li', { className: 'entry-row' },
        h('span', { className: 'row-name', title: fullName(id) }, shortName(id)),
        row.chips, form, row.total);
    rowEls.set(id, row);
    return row;
}

function updateRow(row, series) {
    const inFlight = saving.get(row.id) ?? [];
    const key = `${isFinal()}|${series.map(s => `${s.id}:${s.score}:${s.counted}`).join(',')}|${inFlight.join(',')}`;
    row.form.hidden = isFinal();
    if (row.key === key) return;
    row.key = key;

    const counted = countedOf(series);
    const chips = series.map(s => {
        const counts = counted.includes(s);
        return h('button', {
            type: 'button',
            className: `chip ${counts ? 'counted' : 'extra'}`,
            disabled: isFinal(),
            onclick: () => editSeries(row.id, s),
            attrs: { 'aria-label': `${s.score}${counts ? '' : ', teller ikke'}. Endre` },
        }, s.score);
    });
    const waiting = inFlight.map(v => h('span', { className: 'chip saving', title: 'Lagrer …' }, v));
    row.chips.replaceChildren(...chips, ...waiting);
    if (!series.length && !inFlight.length) {
        row.chips.append(h('button', {
            type: 'button', className: 'link-btn',
            onclick: () => { pending.splice(pending.indexOf(row.id), 1); render(); },
            attrs: { 'aria-label': `Fjern ${fullName(row.id)}` },
        }, 'Fjern'));
    }
    row.total.textContent = series.length ? sum(counted.map(s => s.score)) : '';
}

function renderChoices(groups) {
    const box = $('choices');
    const taken = new Set([...groups.keys(), ...pending]);
    const free = [...players.values()].filter(p => !taken.has(p.id))
        .sort((a, b) => a.lastName.localeCompare(b.lastName, 'nb'));
    const key = free.map(p => p.id).join(',');
    if (box.dataset.key === key) return;
    box.dataset.key = key;

    const chip = p => h('button', { type: 'button', className: 'choice', title: fullName(p.id), onclick: () => addPlayer(p.id) }, p.lastName);
    const active = free.filter(p => p.active), former = free.filter(p => !p.active);
    const wasOpen = box.querySelector('details')?.open;
    box.replaceChildren(...[
        active.length ? h('div', { className: 'choices' }, active.map(chip)) : h('p', { className: 'muted' }, 'Alle aktive slagere er med.'),
        former.length ? h('details', { className: 'former', open: wasOpen },
            h('summary', {}, `Tidligere slagere (${former.length})`),
            h('div', { className: 'choices' }, former.map(chip))) : null,
    ].filter(Boolean));
}

function renderResult(groups) {
    const rows = [...groups].map(([id, series]) => {
        const counted = countedOf(series);
        return { id, scores: counted.map(s => s.score), extra: series.filter(s => !counted.includes(s)).map(s => s.score), total: sum(counted.map(s => s.score)) };
    }).sort((a, b) => b.total - a.total || a.id - b.id);

    if (!rows.length) { $('result').replaceChildren(h('p', { className: 'muted rows-empty' }, 'Ingen resultater ennå.')); return; }
    let rank = 0;
    $('result').replaceChildren(h('table', { className: 'results' },
        h('thead', {}, h('tr', {},
            h('th', { scope: 'col', className: 'rank' }, h('span', { className: 'visually-hidden' }, 'Plass')),
            h('th', { scope: 'col', className: 'name' }, 'Slager'),
            h('th', { scope: 'col', className: 'n' }, '1. tier'),
            h('th', { scope: 'col', className: 'n' }, '2. tier'),
            h('th', { scope: 'col', className: 'n total' }, 'Sum'))),
        h('tbody', {}, rows.map((r, k) => {
            if (k === 0 || rows[k - 1].total !== r.total) rank = k + 1;
            return h('tr', { className: rank === 1 ? 'leader' : '' },
                h('td', { className: 'rank' }, rank),
                h('th', { scope: 'row', className: 'name' }, h('span', { title: fullName(r.id) }, shortName(r.id)),
                    r.extra.length ? h('small', { className: 'extra-note' }, ` +${r.extra.join(', ')}`) : null),
                h('td', { className: 'n' }, r.scores[0] ?? ''),
                h('td', { className: 'n' }, r.scores[1] ?? h('span', { className: 'muted', title: 'Mangler, blir 0 når slagningen avsluttes' }, '–')),
                h('td', { className: 'n total' }, r.total));
        }))));
}

// The summary is edited as plain text; the server keeps it as simple HTML.
let summaryDirty = false;

function renderSummary() {
    const text = $('summary');
    $('summary-form').hidden = isFinal();
    const view = document.querySelector('#summary-view .summary');
    view.hidden = !isFinal() || !state.summary;
    if (isFinal()) view.replaceChildren(sanitizeHtml(state.summary));
    if (!summaryDirty && document.activeElement !== text) text.value = state.summaryText ?? '';
}

function renderTable(groups) {
    const box = $('table');
    if (!seasonSessions) return;
    const today = { results: [...groups].map(([playerId, series]) => ({ playerId, scores: countedOf(series).map(s => s.score) })) };
    const beforeStandings = computeStandings(seasonSessions);
    const before = new Map(beforeStandings.rows.map(r => [r.playerId, r]));
    const after = computeStandings([...seasonSessions, today]);
    const { rows, qualifiedCount } = after;
    const playing = new Set(groups.keys());

    const move = r => {
        const prev = before.get(r.playerId);
        if (!r.rank) return '';
        if (!prev?.rank) return h('span', { className: 'up', title: 'Kvalifisert med dagens slagning' }, 'ny');
        const d = prev.rank - r.rank;
        return d > 0 ? h('span', { className: 'up', title: `Opp ${d}` }, `▲${d}`)
             : d < 0 ? h('span', { className: 'down', title: `Ned ${-d}` }, `▼${-d}`) : '';
    };
    const trs = [];
    let divider = false;
    for (const r of rows) {
        if (!r.qualified && !divider) {
            divider = true;
            trs.push(h('tr', { className: 'divider' }, h('td', { colSpan: 6 }, `Under ${MIN_ATTENDANCE} oppmøter`)));
        }
        trs.push(h('tr', { className: !r.qualified ? 'unqualified' : r.rank === 1 ? 'leader' : '' },
            h('td', { className: 'rank' }, r.rank ?? ''),
            h('th', { scope: 'row', className: 'name' }, h('span', { title: fullName(r.playerId) }, shortName(r.playerId)),
                playing.has(r.playerId) ? h('span', { className: 'today-dot', title: 'Med i dag' }, '●') : null),
            h('td', { className: 'move' }, move(r)),
            h('td', { className: 'n' }, r.attendance),
            h('td', { className: 'n' }, nb.format(roundedAverage(r))),
            h('td', { className: 'n total' }, r.qualified ? r.total : '–')));
    }
    box.replaceChildren(
        h('p', { className: 'muted table-note' }, isFinal()
            ? `Sesongen ${year} etter denne slagningen. ● var med, pilene viser endring.`
            : `Foreløpig tabell for ${year} hvis slagningen avsluttes nå. ● er med i dag, pilene viser endring.`),
        h('div', { className: 'table-wrap' }, h('table', { className: 'standings' },
            h('thead', {}, h('tr', {},
                h('th', { scope: 'col', className: 'rank' }, h('span', { className: 'visually-hidden' }, 'Plass')),
                h('th', { scope: 'col', className: 'name' }, 'Slager'),
                h('th', { scope: 'col' }, h('span', { className: 'visually-hidden' }, 'Endring')),
                h('th', { scope: 'col', className: 'n' }, h('abbr', { title: 'Oppmøter' }, 'Opp')),
                h('th', { scope: 'col', className: 'n' }, 'Snitt'),
                h('th', { scope: 'col', className: 'n total' }, 'Poeng'))),
            h('tbody', {}, trs))),
        h('p', { className: 'muted table-note' }, `${qualifiedCount} kvalifiserte slagere · minst ${MIN_ATTENDANCE} oppmøter for å oppnå poeng`),
        renderExplanation(beforeStandings, after, playing));
}

/** Why the table moves: who passes whom, in attendance and in average (explain.js). */
function renderExplanation(before, after, playing) {
    const { notes, items } = explainChanges(before, after, { name: shortName, playing, formatAverage: v => nb.format(v) });
    if (!notes.length && !items.length) return null;
    return h('section', { className: 'explain' },
        h('h2', {}, isFinal() ? 'Dette endret slagningen' : 'Hvis dette står seg'),
        notes.map(n => h('p', { className: 'explain-note' }, n)),
        h('ul', { className: 'explain-list' }, items.map(i => h('li', {},
            h('p', { className: 'explain-title' }, h('strong', {}, shortName(i.playerId)), ` – ${i.title}`),
            i.lines.map(l => h('p', {}, l))))));
}

// The session's change log, under the results. Loaded when opened, and refreshed on every change.
let historyVersion = null;

async function renderHistory() {
    if (!$('history').open || historyVersion === state.version) return;
    historyVersion = state.version;
    try {
        const { entries, more } = await fetchLog({ session: sessionId });
        $('history-list').replaceChildren(...logItems(entries, players),
            ...(more ? [h('li', { className: 'muted' }, h('a', { href: 'logg.html' }, 'Eldre endringer i den samlede loggen'))] : []));
    } catch (err) {
        historyVersion = null;
        $('history-list').replaceChildren(h('li', { className: 'error' }, err.message));
    }
}

// ---------- Actions ----------

function addPlayer(id) {
    if (!pending.includes(id)) pending.push(id);
    render();
    rowEls.get(id)?.input.focus();
}

/**
 * Saves the score typed in a row's box. Enter and ✓ (advance) then move on to the next slager;
 * leaving the box (blur) just saves, and does nothing if the box is empty.
 */
async function addScore(id, input, { advance = true } = {}) {
    const value = input.value.trim();
    if (value === '') { if (advance) focusNext(id); return; }
    if (!/^\d{1,2}$/.test(value) || Number(value) > MAX_SCORE) {
        input.classList.add('invalid');
        if (advance || input.dataset.warned !== value) toast(`En tier er et tall fra 0 til ${MAX_SCORE}.`);
        input.dataset.warned = value;   // don't repeat the toast for the same value on every blur
        if (advance) input.select();
        return;
    }
    const score = Number(value);
    input.value = '';
    input.classList.remove('invalid');
    delete input.dataset.warned;
    if (advance) focusNext(id);
    saving.set(id, [...(saving.get(id) ?? []), score]);
    render();
    const settle = () => {
        const list = saving.get(id) ?? [];
        list.splice(list.indexOf(score), 1);
        if (!list.length) saving.delete(id);
    };
    try {
        await mutate('POST', '/series', { playerId: id, score }, settle);
    } catch (err) {
        showError(err, `${score} for ${shortName(id)} ble ikke lagret.`);
    }
}

/** Enter moves on to the next slager (a round is thrown in order), wrapping around. */
function focusNext(id) {
    const rows = [...$('rows').children];
    const i = rows.indexOf(rowEls.get(id)?.li);
    if (rows.length < 2 || i < 0) return;
    rows[(i + 1) % rows.length].querySelector('input')?.focus();
}

async function editSeries(id, series) {
    const dialog = $('edit');
    const input = $('edit-score');
    const n = seriesByPlayer().get(id)?.findIndex(s => s.id === series.id) ?? 0;
    $('edit-title').textContent = `${fullName(id)} · ${Math.max(n, 0) + 1}. tier`;
    $('edit-error').textContent = '';
    $('edit-meta').textContent = [
        series.enteredBy ? `Sist lagret av ${fullName(series.enteredBy)}${series.enteredAt ? `, ${stamp.format(new Date(series.enteredAt))}` : ''}.` : '',
        'Endringen lagres i loggen med ditt navn.',
    ].filter(Boolean).join(' ');
    input.value = series.score;
    const answer = await openDialog(dialog, () => input.select());
    if (answer === 'save') {
        const score = Number(input.value);
        if (score === series.score) return;
        await mutate('PUT', `/series/${series.id}`, { score }).catch(err => showError(err));
    } else if (answer === 'delete') {
        await mutate('DELETE', `/series/${series.id}`).then(() => {
            if (!seriesByPlayer().has(id) && !pending.includes(id)) { pending.push(id); render(); }   // keep the row
        }, err => showError(err));
    }
}

// The edit dialog refuses to close on an invalid score.
$('edit-form').addEventListener('submit', e => {
    if (e.submitter?.value !== 'save') return;
    const v = $('edit-score').value.trim();
    if (!/^\d{1,2}$/.test(v) || Number(v) > MAX_SCORE) {
        e.preventDefault();
        $('edit-error').textContent = `Skriv et tall fra 0 til ${MAX_SCORE}.`;
        $('edit-score').select();
    }
});

function openDialog(dialog, onOpen) {
    return new Promise(resolve => {
        dialog.returnValue = '';
        dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
        dialog.showModal();
        onOpen?.();
    });
}

async function ask({ title, body, ok, danger = false }) {
    $('ask-title').textContent = title;
    $('ask-body').replaceChildren(...body.filter(Boolean));
    $('ask-ok').textContent = ok;
    $('ask-ok').className = `btn ${danger ? 'danger' : 'primary'}`;
    return (await openDialog($('ask'))) === 'ok';
}

async function finish() {
    if (busy) { toast('Vent til alle tier er lagret.'); return; }
    const groups = seriesByPlayer();
    const single = [...groups].filter(([, s]) => s.length === 1).map(([id]) => shortName(id));
    const extra = [...groups].filter(([, s]) => s.length > 2).map(([id]) => shortName(id));
    const ok = await ask({
        title: 'Avslutte slagningen?',
        body: [
            h('p', {}, `${groups.size} slagere. Resultatet publiseres på forsiden og teller i tabellen.`),
            single.length ? h('p', {}, `Bare én tier: ${listNames(single)}. Andre tier settes til 0.`) : null,
            extra.length ? h('p', {}, `Mer enn to tier: ${listNames(extra)}. Bare de to beste teller.`) : null,
            pending.length ? h('p', { className: 'muted' }, `Uten tier, tas ikke med: ${listNames(pending.map(shortName))}.`) : null,
        ],
        ok: 'Avslutt og publiser',
    });
    if (!ok) return;
    try {
        if (summaryDirty) {
            await mutate('PUT', '/summary', { text: $('summary').value });
            summaryDirty = false;
        }
        await mutate('POST', '/finalize');
        location.href = `./?y=${year}#slagning-${sessionId}`;
    } catch (err) { showError(err); }
}

async function reopen() {
    const ok = await ask({
        title: 'Gjenåpne slagningen?',
        body: [h('p', {}, 'Den forsvinner fra forsiden til den avsluttes igjen. Tier som ble satt til 0 blir stående – slett dem om de ikke skal være med.')],
        ok: 'Gjenåpne',
    });
    if (ok) await mutate('POST', '/reopen').catch(err => showError(err));
}

async function remove() {
    const ok = await ask({
        title: 'Slette slagningen?',
        body: [h('p', {}, state.series.length ? `Alle ${state.series.length} tier blir borte. Dette kan ikke angres.` : 'Den har ingen resultater.')],
        ok: 'Slett', danger: true,
    });
    if (!ok) return;
    try {
        await api('DELETE', `/api/sessions/${sessionId}`);
        location.href = 'registrer.html';
    } catch (err) { showError(err); }
}

async function saveSummary(e) {
    e.preventDefault();
    const status = $('summary-status');
    status.textContent = 'Lagrer …';
    try {
        await mutate('PUT', '/summary', { text: $('summary').value });
        summaryDirty = false;
        status.textContent = 'Lagret';
        renderSummary();
    } catch (err) {
        status.textContent = '';
        showError(err, 'Referatet ble ikke lagret.');
    }
}

// ---------- Tabs (#, #resultat, #tabell) ----------

const TABS = [['entry', 'tab-entry', 'panel-entry', '#'], ['result', 'tab-result', 'panel-result', '#resultat'], ['table', 'tab-table', 'panel-table', '#tabell']];

function route() {
    let tab = location.hash === '#resultat' ? 'result' : location.hash === '#tabell' ? 'table' : 'entry';
    if (tab === 'entry' && isFinal()) tab = 'result';   // nothing to enter in a finished session
    $('tab-entry').hidden = isFinal();
    for (const [name, tabId, panelId] of TABS) {
        const selected = name === tab;
        $(tabId).setAttribute('aria-selected', String(selected));
        $(tabId).tabIndex = selected ? 0 : -1;
        $(panelId).hidden = !selected;
    }
}

function setupTabKeys() {
    const tabs = TABS.map(([, id]) => $(id));
    tabs.forEach((tab, i) => tab.addEventListener('keydown', e => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const visible = tabs.filter(t => !t.hidden);
        const next = visible[(visible.indexOf(tab) + d + visible.length) % visible.length];
        next.focus();
        next.click();
    }));
}

// ---------- Start ----------

async function main() {
    if (!sessionId) { showGone(); return; }
    me = await getSession();
    if (!me) {
        location.replace(`logg-inn.html?neste=${encodeURIComponent(location.pathname + location.search)}`);
        return;
    }
    renderSessionLink($('session'));

    let first;
    try {
        [players, first] = await Promise.all([getPlayers(), api('GET', `/api/sessions/${sessionId}`)]);
    } catch (err) {
        if (err.status === 404) { showGone(); return; }
        throw err;
    }
    year = Number(first.date.slice(0, 4));
    document.title = `Slagning ${first.date} – Kiegleklubben Kniksen`;

    $('finish').addEventListener('click', finish);
    $('delete').addEventListener('click', remove);
    $('summary-form').addEventListener('submit', saveSummary);
    $('summary').addEventListener('input', () => { summaryDirty = true; $('summary-status').textContent = 'Ikke lagret'; });
    window.addEventListener('hashchange', route);
    window.addEventListener('beforeunload', e => { if (busy || summaryDirty) e.preventDefault(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
    setupTabKeys();
    $('history').addEventListener('toggle', renderHistory);
    $('to-history').addEventListener('click', () => { $('history').open = true; });

    applyState(first);
    route();
    setSync(true);
    pollTimer = setTimeout(poll, POLL_MS);

    // The Tabell tab needs the rest of the season (published data, without this session).
    const index = await getIndex();
    const season = index.years.includes(year) ? await getSeason(year) : { sessions: [] };
    seasonSessions = season.sessions.filter(s => s.id !== sessionId);
    render();
}

main().catch(err => {
    console.error(err);
    document.querySelector('main').replaceChildren(h('p', { className: 'error' }, 'Klarte ikke å laste slagningen.'));
});
