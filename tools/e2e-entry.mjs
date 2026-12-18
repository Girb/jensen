// End-to-end test of score entry (registrer.html, slagning.html and /api/sessions) in headless Edge/Chrome.
//
//   1. Start the API:              dotnet run --project api
//   2. Create an admin invite:     dotnet run --project api --no-build -- invite <player id> --admin
//      Pick a player who is not you: the test removes that player's passkeys at the end.
//   3. Run:                        node tools/e2e-entry.mjs <invite url> [date]
//
// Two tabs act as two phones at the lane. Exercises: start a session -> add slagere -> enter series
// (Enter moves on) -> the other phone sees them without losing what it is typing -> edit and delete
// a series -> summary -> results and the provisional table -> finish (publishes; front page shows it)
// -> a finished session refuses changes -> reopen -> delete.
// Cleans up after itself: the test session is deleted (which republishes web/data) and the test
// member's passkeys are revoked. Locally, web/data/index.json keeps a new timestamp: `git checkout web/data`.
// Works against a deployed site too (the invite URL decides which).

import assert from 'node:assert/strict';
import { launch, redeemInvite, sleep } from './lib/browser.mjs';

const [inviteUrl, date = '2026-12-16'] = process.argv.slice(2);
if (!inviteUrl) { console.error('usage: node tools/e2e-entry.mjs <invite url> [yyyy-mm-dd]'); process.exit(1); }
const origin = new URL(inviteUrl).origin;
const year = date.slice(0, 4);
const step = name => console.log(`✓ ${name}`);
// The season as the site publishes it (works against a local or a deployed server).
const publishedSeason = () => fetch(`${origin}/data/seasons/${year}.json?t=${Date.now()}`, { cache: 'no-store' }).then(r => r.json());

// What a row on the entry page shows: name, chips, sum.
const ROWS = `[...document.querySelectorAll('#rows .entry-row')].map(li => ({
    name: li.querySelector('.row-name').textContent,
    chips: [...li.querySelectorAll('.chip:not(.saving)')].map(c => c.textContent + (c.classList.contains('extra') ? '*' : '')).join(' '),
    sum: li.querySelector('.row-sum').textContent }))`;
const typeScore = (row, value) => `(() => {
    const li = document.querySelectorAll('#rows .entry-row')[${row}];
    const input = li.querySelector('input');
    input.focus(); input.value = ${JSON.stringify(String(value))};
    li.querySelector('form').requestSubmit();
})()`;

// Each "phone" is a tab; only the front tab is visible, and hidden pages pause polling.
const show = page => page.send('Page.bringToFront');

const browser = await launch();
let sessionId = null, phoneA = null;
try {
    const a = phoneA = await browser.page();
    await a.addAuthenticator();

    // Signed out: the API refuses.
    assert.equal((await fetch(`${origin}/api/sessions`)).status, 401);

    await redeemInvite(a, inviteUrl);
    const me = (await a.api('GET', '/api/session')).body;
    assert.equal(me.role, 'admin', 'use an admin invite');
    step(`signed in as ${me.name}`);

    // 1. Start a session from "Registrer".
    const existing = (await a.api('GET', '/api/sessions')).body.find(s => s.date === date);
    assert.ok(!existing, `there is already a session on ${date}; pick another date`);
    await a.navigate(`${origin}/registrer.html`);
    await a.waitFor(`document.querySelector('.session-list')`, 'session list');
    await a.evaluate(`document.getElementById('date').value = ${JSON.stringify(date)}; document.querySelector('#start button').click()`);
    await a.waitFor(`location.pathname === '/slagning.html' && document.getElementById('choices').children.length`, 'entry page');
    sessionId = Number(await a.evaluate(`new URLSearchParams(location.search).get('id')`));
    // Starting the same date again opens the same draft.
    assert.equal((await a.api('POST', '/api/sessions', { date })).body.id, sessionId);
    step(`session ${sessionId} started for ${date}: "${await a.evaluate(`document.getElementById('title').textContent`)}"`);

    // 2. Add three slagere and enter the first round; Enter moves to the next slager.
    const names = await a.evaluate(`[...document.querySelectorAll('#choices .choice')].slice(0, 3).map(b => b.textContent)`);
    for (let i = 0; i < 3; i++) await a.evaluate(`document.querySelector('#choices .choice').click()`);
    assert.deepEqual((await a.evaluate(ROWS)).map(r => r.name), names);
    await a.evaluate(typeScore(0, 45));
    assert.equal(await a.evaluate(`document.activeElement === document.querySelectorAll('#rows .entry-row input')[1]`), true, 'focus moved to the next slager');
    await a.evaluate(typeScore(1, 50));
    await a.evaluate(typeScore(2, 38));
    await a.evaluate(typeScore(0, 52));
    await a.evaluate(typeScore(1, 41));
    await a.evaluate(typeScore(0, 60));   // a third series for the first slager: only the best two count
    await a.waitFor(`document.querySelectorAll('#rows .chip:not(.saving)').length === 6`, 'six series saved');
    let rows = await a.evaluate(ROWS);
    assert.deepEqual(rows.map(r => [r.chips, r.sum]), [['45* 52 60', '112'], ['50 41', '91'], ['38', '38']]);
    step(`round entered: ${rows.map(r => `${r.name} ${r.chips} = ${r.sum}`).join(' · ')}`);

    // 3. Invalid input is refused without a request.
    const before = (await a.api('GET', `/api/sessions/${sessionId}`)).body.version;
    await a.evaluate(typeScore(2, 95));
    await a.waitFor(`!document.getElementById('toast').hidden`, 'error toast');
    assert.equal((await a.api('GET', `/api/sessions/${sessionId}`)).body.version, before);
    step(`95 refused: "${await a.evaluate(`document.getElementById('toast').textContent`)}"`);
    await a.evaluate(`document.querySelectorAll('#rows .entry-row input')[2].value = ''`);

    // 4. A second phone: sees everything, and its half-typed score survives updates from the first.
    const b = await browser.newPage();
    await b.navigate(`${origin}/slagning.html?id=${sessionId}`);
    await b.waitFor(`document.querySelectorAll('#rows .chip').length === 6`, 'second phone loaded');
    await b.evaluate(`(() => { const i = document.querySelectorAll('#rows .entry-row input')[2]; i.focus(); i.value = '4'; })()`);
    await show(a);
    await a.evaluate(typeScore(2, 44));
    await show(b);
    await b.waitFor(`document.querySelectorAll('#rows .chip').length === 7`, 'second phone picks up the new series', 8000);
    assert.equal(await b.evaluate(`document.activeElement === document.querySelectorAll('#rows .entry-row input')[2] && document.activeElement.value`), '4');
    step('second phone updated by polling; its focused input kept "4"');

    // 5. Correct a series on phone B (tap the chip), delete one on phone A.
    await b.evaluate(`(() => { const i = document.querySelectorAll('#rows .entry-row input')[2]; i.value = ''; i.blur(); })()`);
    await b.evaluate(`document.querySelectorAll('#rows .entry-row')[1].querySelector('.chip').click()`);
    await b.waitFor(`document.getElementById('edit').open`, 'edit dialog');
    await b.evaluate(`document.getElementById('edit-score').value = '57'; document.querySelector('#edit button[value=save]').click()`);
    await b.waitFor(`!document.getElementById('edit').open`, 'dialog closed');
    await sleep(500);
    const bToast = await b.evaluate(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`);
    assert.equal(bToast, '', 'phone B error');
    await show(a);
    await a.waitFor(`document.querySelectorAll('#rows .entry-row')[1].querySelector('.chip').textContent === '57'`, 'phone A sees the correction', 8000);
    await a.evaluate(`[...document.querySelectorAll('#rows .entry-row')[1].querySelectorAll('.chip')].find(c => c.textContent === '41').click()`);
    await a.waitFor(`document.getElementById('edit').open`, 'edit dialog');
    await a.evaluate(`document.querySelector('#edit button[value=delete]').click()`);
    await a.waitFor(`document.querySelectorAll('#rows .chip:not(.saving)').length === 6`, 'series deleted');
    rows = await a.evaluate(ROWS);
    assert.deepEqual(rows.map(r => [r.chips, r.sum]), [['45* 52 60', '112'], ['57', '57'], ['38 44', '82']]);
    step(`edited on phone B, deleted on phone A: ${rows.map(r => `${r.name} ${r.chips}`).join(' · ')}`);

    // 6. Results tab, summary and provisional table.
    await a.evaluate(`location.hash = '#resultat'`);
    await a.waitFor(`!document.getElementById('panel-result').hidden`, 'result tab');
    const result = await a.evaluate(`[...document.querySelectorAll('#result tbody tr')].map(tr => tr.textContent)`);
    assert.equal(result.length, 3);
    await a.evaluate(`document.getElementById('summary').value = 'Første linje.\\n\\nAndre avsnitt med <b>tagg</b>.'; document.getElementById('summary').dispatchEvent(new Event('input')); document.querySelector('#summary-form button').click()`);
    await a.waitFor(`document.getElementById('summary-status').textContent === 'Lagret'`, 'summary saved');
    const saved = (await a.api('GET', `/api/sessions/${sessionId}`)).body;
    assert.equal(saved.summary, '<p>Første linje.</p>\n<p>Andre avsnitt med &lt;b&gt;tagg&lt;/b&gt;.</p>');
    await a.evaluate(`location.hash = '#tabell'`);
    await a.waitFor(`document.querySelectorAll('#table tbody tr').length > 3`, 'table tab');
    step(`results: ${result.join(' | ')}; summary saved as HTML; table shows ${await a.evaluate(`document.querySelectorAll('#table tbody tr:not(.divider)').length`)} slagere`);

    // 6b. The change log under the results names who did what.
    await a.evaluate(`location.hash = '#resultat'`);
    await a.evaluate(`document.getElementById('history').open = true`);
    await a.waitFor(`document.querySelectorAll('#history-list li time').length >= 10`, 'session history');
    const history = await a.evaluate(`[...document.querySelectorAll('#history-list li')].map(li => li.querySelector('.log-text').textContent)`);
    assert.ok(history.some(t => /endret .+ fra 50 til 57/.test(t)), 'correction logged');
    assert.ok(history.some(t => /slettet 41 for/.test(t)), 'deletion logged');
    assert.ok(history.every(t => t.startsWith(me.name)), 'every entry names the member');
    step(`history: ${history.length} entries, e.g. "${history.find(t => /fra 50 til 57/.test(t))}"`);

    // 7. Finish: the confirmation names who has one series (gets a 0) and who has extras; then the front page shows it.
    await a.evaluate(`location.hash = ''`);
    await a.evaluate(`document.getElementById('finish').click()`);
    await a.waitFor(`document.getElementById('ask').open`, 'confirm dialog');
    const confirmText = await a.evaluate(`document.getElementById('ask-body').textContent`);
    assert.match(confirmText, /Bare én tier: \S+/);
    assert.match(confirmText, /Mer enn to tier: \S+/);
    await a.evaluate(`document.getElementById('ask-ok').click()`);
    await a.waitFor(`location.pathname === '/' && location.hash === '#slagning-${sessionId}'`, 'redirect to the front page');
    await a.waitFor(`document.querySelector('#panel-session .results')`, 'session on the front page');
    const front = await a.evaluate(`document.getElementById('panel-session').textContent`);
    assert.match(front, /Første linje/);
    const published = (await publishedSeason()).sessions.find(s => s.id === sessionId);
    assert.deepEqual(published.results.map(r => r.scores), [[60, 52], [44, 38], [57, 0]]);
    step(`finished and published ${JSON.stringify(published.results.map(r => r.scores))} after confirming "${confirmText}"`);

    // 8. Finished: the API refuses changes; phone B switches to read-only; reopen and delete (admin).
    assert.equal((await a.api('POST', `/api/sessions/${sessionId}/series`, { playerId: 1, score: 30 })).status, 409);
    await show(b);
    await b.waitFor(`document.body.classList.contains('is-final') && document.getElementById('tab-entry').hidden`, 'phone B read-only', 8000);
    assert.equal((await a.api('POST', `/api/sessions/${sessionId}/reopen`)).body.status, 'draft');
    assert.ok(!(await publishedSeason()).sessions.some(s => s.id === sessionId), 'reopened session unpublished');
    await b.waitFor(`!document.body.classList.contains('is-final')`, 'phone B editable again', 20000);
    step('finished session refused changes (409); phone B went read-only, and editable again after reopening');

    assert.equal((await a.api('DELETE', `/api/sessions/${sessionId}`)).status, 204);
    const log = (await a.api('GET', `/api/log?session=${sessionId}`)).body.entries;
    const changesOnly = (await a.api('GET', `/api/log?session=${sessionId}&changes=true`)).body.entries;
    const deleted = sessionId;
    sessionId = null;
    assert.equal(log[0].action, 'session.delete');
    assert.equal(log[0].detail.series.length, 7, 'the delete entry keeps a copy of the series');
    assert.deepEqual([...new Set(log.map(e => e.action))].sort(),
        ['series.add', 'series.delete', 'series.update', 'session.create', 'session.delete', 'session.finalize', 'session.reopen', 'summary.update']);
    assert.ok(changesOnly.every(e => !['series.add', 'session.create'].includes(e.action)) && changesOnly.length === 5, `changes: ${changesOnly.map(e => e.action)}`);
    await sleep(100);
    step(`test session ${deleted} deleted; its log (${log.length} entries) remains, with a copy of the ${log[0].detail.series.length} series`);

    console.log('\nAll score-entry checks passed.');
} catch (err) {
    console.error('✗', err.message);
    process.exitCode = 1;
} finally {
    if (phoneA) {
        if (sessionId) await phoneA.api('DELETE', `/api/sessions/${sessionId}`).catch(() => {});
        const me = await phoneA.api('GET', '/api/session').catch(() => null);
        if (me?.body?.playerId) await phoneA.api('DELETE', `/api/members/${me.body.playerId}/passkeys`).catch(() => {});
    }
    await browser.close();
}
