// The site-wide audit log (logg.html), for signed-in members.
import { h } from './dom.js';
import { getSession, renderSessionLink } from './auth.js';
import { getPlayers } from './data.js';
import { fetchLog, logItems } from './auditlog.js';

const list = document.getElementById('log');
const more = document.getElementById('more');
const changes = document.getElementById('changes');
let players, oldest = null;

async function load(append) {
    const { entries, more: hasMore } = await fetchLog({ before: append ? oldest : null, changes: changes.checked });
    const items = logItems(entries, players, { withSession: true });
    if (append) list.append(...items);
    else list.replaceChildren(...(items.length ? items : [h('li', { className: 'muted' }, 'Ingenting å vise.')]));
    oldest = entries.at(-1)?.id ?? oldest;
    more.hidden = !hasMore;
}

async function main() {
    if (!(await getSession())) {
        location.replace(`logg-inn.html?neste=${encodeURIComponent(location.pathname)}`);
        return;
    }
    renderSessionLink(document.getElementById('session'));
    players = await getPlayers();
    changes.addEventListener('change', () => load(false));
    more.addEventListener('click', () => load(true));
    await load(false);
}

main().catch(err => {
    console.error(err);
    list.replaceChildren(h('li', { className: 'error' }, err.message || 'Klarte ikke å laste loggen.'));
});
