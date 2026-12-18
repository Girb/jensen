// Passkey sign-in against the API (api/). Uses the browser's WebAuthn JSON helpers
// (PublicKeyCredential.parse…OptionsFromJSON and credential.toJSON).

const json = async (method, url, body) => {
    const res = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 204) return null;
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    if (!res.ok) throw Object.assign(new Error(data?.detail ?? data?.title ?? `${res.status}`), { status: res.status });
    return data;
};

export const passkeysSupported = () =>
    typeof PublicKeyCredential !== 'undefined' && typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function';

/** The signed-in member ({ playerId, name, firstName, role }), or null. Null also when there is no API (static hosting). */
export async function getSession() {
    try { return await json('GET', '/api/session'); } catch { return null; }
}

export async function signIn() {
    const { options, state } = await json('POST', '/api/session/options', {});
    const credential = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) });
    return json('POST', '/api/session', { state, credential: credential.toJSON() });
}

export const signOut = () => json('DELETE', '/api/session');

export const getInvite = token => json('GET', `/api/invites/${encodeURIComponent(token)}`);

export async function acceptInvite(token) {
    const base = `/api/invites/${encodeURIComponent(token)}`;
    const { options, state } = await json('POST', `${base}/options`, {});
    const credential = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) });
    return json('POST', `${base}/passkey`, { state, credential: credential.toJSON() });
}

// Admin
export const listMembers = () => json('GET', '/api/members');
export const createInvite = (playerId, role = 'member') => json('POST', `/api/members/${playerId}/invite`, { role });
export const revokePasskeys = playerId => json('DELETE', `/api/members/${playerId}/passkeys`);

/** Friendly message for WebAuthn errors (user cancelled, timed out, …). */
export function describeError(err) {
    if (err?.name === 'NotAllowedError') return 'Avbrutt, eller passkeyen ble ikke godkjent.';
    if (err?.name === 'InvalidStateError') return 'Denne enheten har allerede en passkey for kniksen.no.';
    if (err?.status === 404) return 'Lenken er ugyldig, allerede brukt eller utløpt. Be om en ny.';
    if (err?.status === 429) return 'For mange forsøk. Vent litt og prøv igjen.';
    return err?.message || 'Noe gikk galt.';
}

/** Fills a header slot with "Logg inn" or "Navn · Logg ut". Stays empty when there is no API (static hosting). */
export async function renderSessionLink(el) {
    if (!el) return;
    const res = await fetch('/api/session', { credentials: 'same-origin' }).catch(() => null);
    const a = (text, href) => Object.assign(document.createElement('a'), { textContent: text, href });
    if (res?.status === 204) {
        el.replaceChildren(a('Logg inn', `logg-inn.html?neste=${encodeURIComponent(location.pathname + location.search + location.hash)}`));
        return;
    }
    if (res?.status !== 200) return;
    const session = await res.json();
    const out = a('Logg ut', '#');
    out.addEventListener('click', async e => { e.preventDefault(); await signOut(); location.reload(); });
    el.replaceChildren(
        ...(session.role === 'admin' ? [a('Medlemmer', 'medlemmer.html'), ' · '] : []),
        Object.assign(document.createElement('span'), { textContent: session.firstName }), ' · ', out);
}
