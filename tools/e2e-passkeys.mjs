// End-to-end test of passkey sign-in, using a headless Chromium browser (Edge or Chrome) with a
// virtual authenticator from the DevTools protocol, so no phone or security key is needed.
//
//   1. Start the API:              dotnet run --project api
//   2. Create an admin invite:     dotnet run --project api --no-build -- invite <player id> --admin
//      Pick a player who is not you: the test removes that player's passkeys at the end.
//   3. Run:                        node tools/e2e-passkeys.mjs <invite url> [other player id]
//
// Exercises: invite -> create passkey -> session -> sign out -> sign in -> admin invite for another
// player -> reusing the used invite fails -> revoking passkeys ends the session.
// Leaves the test player WITHOUT passkeys at the end (they were revoked).

import assert from 'node:assert/strict';
import { launch, redeemInvite } from './lib/browser.mjs';

const [inviteUrl, otherPlayer = '16'] = process.argv.slice(2);
if (!inviteUrl) { console.error('usage: node tools/e2e-passkeys.mjs <invite url> [other player id]'); process.exit(1); }
const origin = new URL(inviteUrl).origin;

const step = (name) => console.log(`✓ ${name}`);

const browser = await launch();
try {
    const { evaluate, waitFor, navigate, api, addAuthenticator } = await browser.page();
    await addAuthenticator();

    // 1. Redeem the admin invite.
    const greeting = await redeemInvite({ evaluate, waitFor, navigate }, inviteUrl);
    assert.equal(await evaluate('location.hash'), '', 'token removed from the address bar');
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
    await browser.close();
}
