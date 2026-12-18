// Loads the published JSON data (see tools/publish-data.mjs).
// index.json is always revalidated; other files are versioned by its timestamp so
// browsers pick up new results right after a sync but cache them otherwise.

const base = new URL('../data/', import.meta.url);
const cache = new Map();

function load(path, init) {
    if (!cache.has(path)) {
        cache.set(path, fetch(new URL(path, base), init).then(res => {
            if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${path}`);
            return res.json();
        }));
    }
    return cache.get(path);
}

export const getIndex = () => load('index.json', { cache: 'no-cache' });

async function versioned(path) {
    const { generatedAt } = await getIndex();
    return load(`${path}?v=${encodeURIComponent(generatedAt)}`);
}

/** @returns {Promise<Map<number, {id, firstName, lastName, nick, active}>>} */
export async function getPlayers() {
    const list = await versioned('players.json');
    return new Map(list.map(p => [p.id, p]));
}

export const getSeason = year => versioned(`seasons/${year}.json`);

/** All seasons, oldest first. */
export async function getAllSeasons() {
    const { years } = await getIndex();
    return Promise.all([...years].sort((a, b) => a - b).map(getSeason));
}
