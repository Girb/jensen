// Renders audit-log entries (GET /api/log) as readable lines: "17. des. 21:14 · Eivind Sommersten endret Berg fra 50 til 57".
import { h } from './dom.js';
import { api } from './api.js';

const when = new Intl.DateTimeFormat('nb-NO', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const shortDate = new Intl.DateTimeFormat('nb-NO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** @param {{ session?: number, before?: number, changes?: boolean }} query */
export function fetchLog({ session, before, changes } = {}) {
    const q = new URLSearchParams();
    if (session) q.set('session', session);
    if (before) q.set('before', before);
    if (changes) q.set('changes', 'true');
    return api('GET', `/api/log?${q}`);
}

// Corrections, deletions and other changes stand out from plain additions.
const CHANGES = new Set(['series.update', 'series.delete', 'summary.update', 'session.reopen', 'session.delete', 'passkeys.revoke']);

/**
 * One <li> per entry.
 * @param players Map of player id -> { firstName, lastName }
 * @param withSession show which session each entry is about (the site-wide log)
 */
export function logItems(entries, players, { withSession = false } = {}) {
    const full = id => { const p = players.get(id); return p ? `${p.firstName} ${p.lastName}` : `spiller ${id}`; };
    const last = id => players.get(id)?.lastName ?? `spiller ${id}`;
    const list = ids => { const n = ids.map(last); return n.length > 1 ? `${n.slice(0, -1).join(', ')} og ${n.at(-1)}` : n[0]; };

    const describe = ({ action, playerId: p, detail: d = {} }) => {
        switch (action) {
            case 'session.create': return 'startet slagningen';
            case 'series.add': return `la inn ${d.score} for ${last(p)}`;
            case 'series.update': return `endret ${last(p)} fra ${d.from} til ${d.to}`;
            case 'series.delete': return `slettet ${d.score} for ${last(p)}`;
            case 'summary.update': return d.from ? 'endret referatet' : 'skrev referat';
            case 'session.finalize': return `avsluttet slagningen${d.zeroAdded?.length ? ` (0 i andre tier for ${list(d.zeroAdded)})` : ''}`;
            case 'session.reopen': return 'gjenåpnet slagningen';
            case 'session.delete': return `slettet slagningen ${d.date ? shortDate.format(new Date(`${d.date}T00:00:00Z`)) : ''} (${d.series?.length ?? 0} tier)`;
            case 'signin': return 'logget inn';
            case 'invite.create': return `laget invitasjonslenke for ${full(p)}${d.role === 'admin' ? ' (admin)' : ''}`;
            case 'invite.redeem': return 'tok i bruk invitasjonslenke og laget passkey';
            case 'passkeys.revoke': return `fjernet passkeys for ${full(p)}`;
            default: return action;
        }
    };

    return entries.map(e => {
        const session = withSession && e.sessionId && e.action !== 'session.delete'
            ? (e.sessionDate
                ? h('a', { href: `slagning.html?id=${e.sessionId}` }, shortDate.format(new Date(`${e.sessionDate}T00:00:00Z`)))
                : h('span', { className: 'muted' }, 'slettet slagning'))
            : null;
        const what = describe(e);
        return h('li', { className: CHANGES.has(e.action) ? 'log-change' : '' },
            h('time', { dateTime: e.at, className: 'log-time' }, when.format(new Date(e.at))),
            h('div', { className: 'log-text' },
                h('b', {}, e.actorId ? full(e.actorId) : 'Kommandolinjen'), ' ', what,
                e.action === 'summary.update' && e.detail?.to != null ? h('details', { className: 'log-detail' },
                    h('summary', {}, 'vis'),
                    e.detail.from ? h('p', {}, h('span', { className: 'muted' }, 'Før: '), e.detail.from) : null,
                    h('p', {}, h('span', { className: 'muted' }, 'Etter: '), e.detail.to || '(tomt)')) : null),
            session ? h('span', { className: 'log-session' }, session) : null);
    });
}
