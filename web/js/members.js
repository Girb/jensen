// Member administration (admins): invite links and passkey status.
import { h } from './dom.js';
import { listMembers, createInvite, revokePasskeys, renderSessionLink, describeError } from './auth.js';

const date = new Intl.DateTimeFormat('nb-NO', { day: 'numeric', month: 'short', year: 'numeric' });
const fmt = iso => date.format(new Date(iso));
const container = document.getElementById('members');

async function load() {
    let members;
    try {
        members = await listMembers();
    } catch (err) {
        container.replaceChildren(err.status === 401 || err.status === 403
            ? h('p', {}, 'Bare administratorer har tilgang. ', h('a', { href: `logg-inn.html?neste=${encodeURIComponent(location.pathname)}` }, 'Logg inn'))
            : h('p', { className: 'error' }, describeError(err)));
        return;
    }
    const active = members.filter(m => m.active), former = members.filter(m => !m.active);
    container.replaceChildren(
        h('ul', { className: 'member-list' }, active.map(row)),
        former.length ? h('details', { className: 'former' },
            h('summary', {}, `Tidligere medlemmer (${former.length})`),
            h('ul', { className: 'member-list' }, former.map(row))) : null,
    );
}

function status(m) {
    if (m.passkeys) return `${m.passkeys === 1 ? '1 passkey' : `${m.passkeys} passkeys`} · sist brukt ${fmt(m.lastSignIn)}`;
    if (m.inviteExpires) return `Invitert, lenken utløper ${fmt(m.inviteExpires)}`;
    return 'Ingen tilgang';
}

function row(m) {
    const out = h('div', { className: 'invite-out' });
    const invite = async role => {
        try {
            const { url } = await createInvite(m.playerId, role);
            const text = `Hei ${m.firstName}! Her er lenken for å logge inn på kniksen.no: ${url}`;
            out.replaceChildren(
                h('input', { className: 'invite-url', value: url, readOnly: true, onfocus: e => e.target.select() }),
                h('button', { className: 'btn small', type: 'button', onclick: async e => {
                    await navigator.clipboard.writeText(url);
                    e.target.textContent = 'Kopiert';
                } }, 'Kopier'),
                navigator.share ? h('button', { className: 'btn small', type: 'button',
                    onclick: () => navigator.share({ text }).catch(() => {}) }, 'Del …') : null,
            );
        } catch (err) {
            out.replaceChildren(h('span', { className: 'error' }, describeError(err)));
        }
    };
    const revoke = async () => {
        if (!confirm(`Fjerne alle passkeys for ${m.firstName} ${m.lastName}? Hen blir logget ut overalt og trenger en ny invitasjon.`)) return;
        try { await revokePasskeys(m.playerId); await load(); } catch (err) { alert(describeError(err)); }
    };

    return h('li', {},
        h('div', { className: 'member-head' },
            h('span', { className: 'member-name' }, `${m.firstName} ${m.lastName}`),
            m.role === 'admin' ? h('span', { className: 'badge' }, 'admin') : null),
        h('div', { className: 'muted member-status' }, status(m)),
        h('div', { className: 'member-actions' },
            h('button', { className: 'btn small', type: 'button', onclick: () => invite('member') },
                m.passkeys ? 'Ny lenke (ny enhet)' : 'Lag invitasjonslenke'),
            m.role !== 'admin' ? h('button', { className: 'btn small subtle', type: 'button', onclick: () => invite('admin') }, 'Inviter som admin') : null,
            m.passkeys ? h('button', { className: 'btn small danger', type: 'button', onclick: revoke }, 'Fjern passkeys') : null),
        out,
    );
}

renderSessionLink(document.getElementById('session'));
load();
