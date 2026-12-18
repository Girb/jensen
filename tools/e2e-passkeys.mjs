// End-to-end test of passkey sign-in, using a headless Chromium browser (Edge or Chrome) with a
// virtual authenticator from the DevTools protocol, so no phone or security key is needed.
//
//   1. Start the API:              dotnet run --project api
//   2. Create an admin invite:     dotnet run --project api -- invite <player id> --admin
//   3. Run:                        node tools/e2e-passkeys.mjs <invite url> [other player id]
//
// Exercises: invite -> create passkey -> session -> sign out -> sign in -> admin invite for another
// player -> reusing the used invite fails -> revoking passkeys ends the session.
// Leaves the test player WITHOUT passkeys at the end (they were revoked).

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const [inviteUrl, otherPlayer = '16'] = process.argv.slice(2);
if (!inviteUrl) { console.error('usage: node tools/e2e-passkeys.mjs <invite url> [other player id]'); process.exit(1); }
const origin = new URL(inviteUrl).origin;

const browsers = [
    process.env.BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const exe = browsers.find(existsSync);
if (!exe) throw new Error('No Chromium-based browser found; set BROWSER=<path>.');

const profile = mkdtempSync(join(tmpdir(), 'kniksen-e2e-'));
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, nextId = 1;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
};
const waitFor = async (expression, what, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
        if (await evaluate(expression).catch(() => false)) return;
    }
    throw new Error(`timed out waiting for ${what}`);
};
const navigate = async url => {
    await send('Page.navigate', { url });
    await waitFor(`document.readyState === 'complete' && location.href.startsWith(${JSON.stringify(url.split('#')[0])})`, `load ${url}`);
};
const api = (method, path, body) => evaluate(`fetch(${JSON.stringify(path)}, {
    method: ${JSON.stringify(method)}, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' } ${body ? `, body: ${JSON.stringify(JSON.stringify(body))}` : ''}
}).then(async r => ({ status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) }))`);

const step = (name) => console.log(`✓ ${name}`);

try {
    let targets;
    for (let i = 0; i < 50 && !targets; i++) {
        await sleep(200);
        targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).catch(() => null);
    }
    const page = targets.find(t => t.type === 'page');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    ws.onmessage = e => {
        const msg = JSON.parse(e.data);
        if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
        }
    };
    await new Promise(r => { ws.onopen = r; });
    await send('Page.enable');
    await send('WebAuthn.enable');
    await send('WebAuthn.addVirtualAuthenticator', { options: {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } });

    // 1. Redeem the admin invite.
    await navigate(inviteUrl);
    await waitFor(`!document.getElementById('step-create').hidden`, 'invite page');
    const greeting = await evaluate(`document.getElementById('title').textContent`);
    assert.equal(await evaluate('location.hash'), '', 'token removed from the address bar');
    await evaluate(`document.getElementById('create').click()`);
    await waitFor(`!document.getElementById('step-done').hidden || document.getElementById('message').textContent`, 'registration');
    assert.equal(await evaluate(`document.getElementById('message').textContent`), '', 'registration error');
    let s = await api('GET', '/api/session');
    assert.equal(s.status, 200);
    assert.equal(s.body.role, 'admin');
    step(`invite redeemed (${greeting}) and signed in as ${s.body.name} (${s.body.role})`);

    // 2. The same invite cannot be used again. (Via about:blank: a #fragment-only change would not reload.)
    await navigate('about:blank');
    await navigate(inviteUrl);
    await waitFor(`document.getElementById('message').textContent`, 'used-invite message');
    step(`used invite refused: "${await evaluate(`document.getElementById('message').textContent`)}"`);

    // 3. Sign out, then sign in with the passkey.
    assert.equal((await api('DELETE', '/api/session')).status, 204);
    assert.equal((await api('GET', '/api/session')).status, 204);
    await navigate(`${origin}/logg-inn.html?neste=%2Fslager.html%3Fid%3D11`);
    await evaluate(`document.getElementById('signin').click()`);
    await waitFor(`location.pathname === '/slager.html'`, 'redirect after sign-in');
    s = await api('GET', '/api/session');
    assert.equal(s.status, 200);
    step(`signed out and back in with the passkey; redirected to ${await evaluate('location.pathname + location.search')}`);

    // 4. Header shows the member and the admin link.
    await waitFor(`document.getElementById('session').textContent.includes('Logg ut')`, 'header session link');
    step(`header: "${await evaluate(`document.getElementById('session').textContent`)}"`);

    // 5. Admin: member list and an invite for another player.
    const members = await api('GET', '/api/members');
    assert.equal(members.status, 200);
    const me = members.body.find(m => m.playerId === s.body.playerId);
    assert.ok(me.passkeys >= 1);
    const inv = await api('POST', `/api/members/${otherPlayer}/invite`, { role: 'member' });
    assert.equal(inv.status, 200);
    const token = new URL(inv.body.url).hash.slice(1);
    const look = await api('GET', `/api/invites/${token}`);
    assert.equal(look.status, 200);
    step(`admin: ${members.body.length} players listed; invite for ${look.body.firstName} created`);

    // 6. Cross-site requests are refused (Origin check).
    const evil = await fetch(`${origin}/api/session/options`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(evil.status, 403);
    step('cross-site POST refused (403)');

    // 7. Revoking passkeys signs the member out everywhere.
    assert.equal((await api('DELETE', `/api/members/${s.body.playerId}/passkeys`)).status, 200);
    assert.equal((await api('GET', '/api/session')).status, 204);
    await api('DELETE', `/api/members/${otherPlayer}/passkeys`).catch(() => {});
    step('revoked passkeys: session ended');

    console.log('\nAll passkey checks passed.');
} catch (err) {
    console.error('✗', err.message);
    process.exitCode = 1;
} finally {
    ws?.close();
    proc.kill();
    await sleep(300);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
