// Player page (slager.html?id=N): key figures, season-by-season, and every session.
import { h } from './dom.js';
import { getPlayers, getAllSeasons } from './data.js';
import { playerStats } from './playerstats.js';
import { roundedAverage } from './standings.js';
import { lineChart } from './chart.js';
import { renderSessionLink } from './auth.js';

const nb2 = new Intl.NumberFormat('nb-NO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = new Intl.NumberFormat('nb-NO', { style: 'percent', maximumFractionDigits: 1 });
const shortDate = new Intl.DateTimeFormat('nb-NO', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const fmtDate = iso => shortDate.format(new Date(`${iso}T00:00:00Z`));
const avg = (scoreSum, seriesCount) => (seriesCount ? roundedAverage({ scoreSum, seriesCount }) : null);

async function main() {
    const id = Number(new URLSearchParams(location.search).get('id'));
    const [players, seasons] = await Promise.all([getPlayers(), getAllSeasons()]);
    const player = players.get(id);
    const stats = player && playerStats(id, player.active, seasons);
    if (!stats) {
        document.getElementById('player').replaceChildren(h('p', { className: 'error' }, 'Fant ingen slager med denne id-en.'));
        return;
    }

    document.title = `${player.firstName} ${player.lastName} – Kiegleklubben Kniksen`;
    const { totals } = stats;
    const firstYear = totals.from.slice(0, 4), lastYear = totals.to.slice(0, 4);

    document.getElementById('player').replaceChildren(
        h('h1', {}, `${player.firstName} ${player.lastName}`),
        h('p', { className: 'subtitle' },
            player.nick ? `«${player.nick}» · ` : '',
            player.active ? `Medlem siden ${firstYear}` : `Tidligere medlem (${firstYear}–${lastYear})`),
        renderTiles(totals),
        h('section', { className: 'block' },
            h('h2', {}, 'Snitt per sesong'),
            h('div', { id: 'chart', className: 'chart' })),
        h('section', { className: 'block' },
            h('h2', {}, 'Sesonger'),
            renderSeasons(stats.seasons)),
        h('section', { className: 'block' },
            h('h2', {}, 'Slagninger'),
            renderLog(stats.log)),
    );

    const chartSeasons = [...stats.seasons].reverse();
    lineChart(document.getElementById('chart'), {
        label: `Snitt per sesong for ${player.lastName} sammenlignet med klubbens snitt`,
        series: [{ name: player.lastName, className: 's-player' }, { name: 'Klubben', className: 's-club' }],
        format: v => nb2.format(v),
        points: chartSeasons.map(s => ({
            x: s.year,
            values: [avg(s.scoreSum, s.seriesCount), avg(s.clubScoreSum, s.clubSeriesCount)],
            detail: `${s.attended} av ${s.sessions} oppmøter${s.rank ? ` · ${s.rank}. plass` : ''}`,
        })),
    });
}

function tile(label, value, sub) {
    return h('div', { className: 'tile' },
        h('div', { className: 'tile-label' }, label),
        h('div', { className: 'tile-value' }, value),
        sub ? h('div', { className: 'tile-sub' }, sub) : null);
}

function renderTiles(t) {
    const shared = (n, word) => (n ? `+ ${n} ${word}` : null);
    return h('div', { className: 'tiles' },
        tile('Oppmøter', t.attended, `av ${t.sessionsInWindow} (${pct.format(t.attended / t.sessionsInWindow)})`),
        tile('Snitt per tier', nb2.format(roundedAverage(t)), `${t.seriesCount} tiere`),
        tile('Beste tier', t.bestSeries.score, fmtDate(t.bestSeries.date)),
        tile('Beste slagning', t.bestSession.total, fmtDate(t.bestSession.date)),
        tile('Sesongseire', t.seasonWins, shared(t.sharedSeasonWins, 'delt (påskerenn)')),
        tile('Dagens beste', t.dayWins, 'slagninger vunnet'),
        tile('Sisteplasser', t.lastPlaces, shared(t.sharedLastPlaces, 'delt (rotterace)')),
    );
}

function renderSeasons(seasons) {
    const rows = seasons.map(s => h('tr', { className: s.qualified ? '' : 'unqualified' },
        h('th', { scope: 'row' }, h('a', { href: `./?y=${s.year}` }, s.year)),
        h('td', { className: 'n' }, `${s.attended}/${s.sessions}`),
        h('td', { className: 'n strong' }, s.seriesCount ? nb2.format(avg(s.scoreSum, s.seriesCount)) : '–'),
        h('td', { className: 'n muted' }, nb2.format(avg(s.clubScoreSum, s.clubSeriesCount))),
        h('td', { className: 'n' }, s.best ?? '–'),
        h('td', { className: 'n' }, s.rank ? `${s.rank}.` : '–'),
        h('td', { className: 'n' }, s.total ?? '–'),
    ));
    return h('div', { className: 'table-wrap' }, h('table', { className: 'seasons' },
        h('thead', {}, h('tr', {},
            h('th', { scope: 'col' }, 'Sesong'),
            h('th', { scope: 'col', className: 'n' }, h('abbr', { title: 'Oppmøter av slagninger' }, 'Oppm.')),
            h('th', { scope: 'col', className: 'n' }, 'Snitt'),
            h('th', { scope: 'col', className: 'n' }, 'Klubben'),
            h('th', { scope: 'col', className: 'n' }, h('abbr', { title: 'Beste tier' }, 'Beste')),
            h('th', { scope: 'col', className: 'n' }, 'Plass'),
            h('th', { scope: 'col', className: 'n' }, 'Poeng'))),
        h('tbody', {}, rows)));
}

function renderLog(log) {
    return h('div', { className: 'log' }, log.map((season, i) => {
        const attended = season.entries.filter(e => e.scores).length;
        return h('details', { open: i === 0 },
            h('summary', {}, h('span', {}, season.year), h('span', { className: 'muted' }, `${attended} av ${season.entries.length}`)),
            h('table', { className: 'sessions' }, h('tbody', {}, season.entries.map(e => e.scores
                ? h('tr', {},
                    h('td', {}, h('time', { dateTime: e.date }, fmtDate(e.date))),
                    h('td', { className: 'n' }, e.scores[0]),
                    h('td', { className: 'n' }, e.scores[1] ?? ''),
                    h('td', { className: 'n strong' }, e.total),
                    h('td', { className: `n muted${e.dayRank === 1 ? ' win' : ''}`, title: `${e.dayRank}. plass av ${e.participants}` },
                        `${e.dayRank}. av ${e.participants}`))
                : h('tr', { className: 'absent' },
                    h('td', {}, h('time', { dateTime: e.date }, fmtDate(e.date))),
                    h('td', { colSpan: 4 }, 'Ikke møtt'))))));
    }));
}

renderSessionLink(document.getElementById('session'));
main().catch(err => {
    console.error(err);
    document.getElementById('player').replaceChildren(h('p', { className: 'error' }, 'Klarte ikke å laste data.'));
});
