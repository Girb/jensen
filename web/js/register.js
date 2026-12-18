// "Registrer": start a session (or catch up on an old one) and list the open ones.
import { h } from './dom.js';
import { api } from './api.js';
import { getSession, renderSessionLink } from './auth.js';

const longDate = new Intl.DateTimeFormat('nb-NO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const formatDate = iso => longDate.format(new Date(`${iso}T00:00:00Z`));
const today = () => new Date().toLocaleDateString('sv-SE');   // yyyy-mm-dd, local time

const message = document.getElementById('message');

async function main() {
    if (!(await getSession())) {
        location.replace(`logg-inn.html?neste=${encodeURIComponent(location.pathname)}`);
        return;
    }
    renderSessionLink(document.getElementById('session'));

    const date = document.getElementById('date');
    date.value = date.max = today();
    document.getElementById('start').addEventListener('submit', async e => {
        e.preventDefault();
        const button = e.target.querySelector('button');
        button.disabled = true;
        message.textContent = '';
        try {
            const session = await api('POST', '/api/sessions', { date: date.value });
            location.href = `slagning.html?id=${session.id}`;
        } catch (err) {
            message.textContent = err.message;
            button.disabled = false;
        }
    });

    const list = await api('GET', '/api/sessions');
    const drafts = list.filter(s => s.status === 'draft'), finals = list.filter(s => s.status === 'final');
    const item = s => h('li', {},
        h('a', { href: `slagning.html?id=${s.id}` },
            h('span', { className: 'session-date' }, formatDate(s.date)),
            h('span', { className: 'muted' }, s.series ? `${s.players} slagere · ${s.series} tier` : 'Ingen resultater ennå')));
    document.getElementById('sessions').replaceChildren(...[
        h('h2', {}, 'Pågår'),
        drafts.length ? h('ul', { className: 'session-list' }, drafts.map(item)) : h('p', { className: 'muted' }, 'Ingen påbegynte slagninger.'),
        h('h2', {}, 'Sist avsluttet'),
        h('ul', { className: 'session-list' }, finals.map(item)),
    ]);
}

main().catch(err => {
    console.error(err);
    document.getElementById('sessions').replaceChildren(h('p', { className: 'error' }, err.message || 'Noe gikk galt.'));
});
