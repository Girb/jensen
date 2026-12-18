// A headless Chromium (Edge or Chrome) driven over the DevTools protocol, for the end-to-end tests.
// No dependencies: Node's built-in fetch and WebSocket.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = ms => new Promise(r => setTimeout(r, ms));

const candidates = [
    process.env.BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

/** Starts the browser. `close()` it when done. */
export async function launch() {
    const exe = candidates.find(existsSync);
    if (!exe) throw new Error('No Chromium-based browser found; set BROWSER=<path>.');
    const profile = mkdtempSync(join(tmpdir(), 'kniksen-e2e-'));
    const port = 9300 + Math.floor(Math.random() * 500);
    const proc = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
    const http = `http://127.0.0.1:${port}`;

    let targets;
    for (let i = 0; i < 50 && !targets; i++) {
        await sleep(200);
        targets = await fetch(`${http}/json/list`).then(r => r.json()).catch(() => null);
    }
    if (!targets) throw new Error('The browser did not start.');
    const pages = [];

    return {
        /** The first tab. */
        page: () => connect(targets.find(t => t.type === 'page').webSocketDebuggerUrl, pages),
        /** Another tab in the same profile (same cookies): a second phone for the same member. */
        async newPage() {
            const target = await fetch(`${http}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json());
            return connect(target.webSocketDebuggerUrl, pages);
        },
        async close() {
            for (const p of pages) p.ws.close();
            proc.kill();
            await sleep(300);
            rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        },
    };
}

async function connect(url, pages) {
    const ws = new WebSocket(url);
    let nextId = 1;
    const waiting = new Map();
    ws.onmessage = e => {
        const msg = JSON.parse(e.data);
        if (msg.id && waiting.has(msg.id)) {
            const { resolve, reject } = waiting.get(msg.id);
            waiting.delete(msg.id);
            msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
        }
    };
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = nextId++;
        waiting.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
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
    /** fetch() from inside the page, so it carries the page's cookies and Origin. */
    const api = (method, path, body) => evaluate(`fetch(${JSON.stringify(path)}, {
        method: ${JSON.stringify(method)}, credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' } ${body ? `, body: ${JSON.stringify(JSON.stringify(body))}` : ''}
    }).then(async r => ({ status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) }))`);
    /** A virtual passkey authenticator that always approves (with user verification). */
    const addAuthenticator = async () => {
        await send('WebAuthn.enable');
        await send('WebAuthn.addVirtualAuthenticator', { options: {
            protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
            hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
        } });
    };

    await send('Page.enable');
    const page = { ws, send, evaluate, waitFor, navigate, api, addAuthenticator };
    pages.push(page);
    return page;
}

/** Redeems an invite link with a fresh virtual passkey, which signs the page in. Returns the greeting shown. */
export async function redeemInvite(page, inviteUrl) {
    await page.navigate(inviteUrl);
    await page.waitFor(`!document.getElementById('step-create').hidden`, 'invite page');
    const greeting = await page.evaluate(`document.getElementById('title').textContent`);
    await page.evaluate(`document.getElementById('create').click()`);
    await page.waitFor(`!document.getElementById('step-done').hidden || document.getElementById('message').textContent`, 'registration');
    const error = await page.evaluate(`document.getElementById('message').textContent`);
    if (error) throw new Error(`registration failed: ${error}`);
    return greeting;
}
