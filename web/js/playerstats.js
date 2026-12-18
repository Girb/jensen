// Statistics for one player across all seasons. Pure functions, no DOM.
import { computeStandings } from './standings.js';

const sum = a => a.reduce((x, y) => x + y, 0);

/**
 * @param {number} playerId
 * @param {boolean} active  players who have left the club are only measured up to their last session
 * @param {Array<{year: number, sessions: Array<{id, date, results: Array<{playerId, scores}>}>}>} seasons any order
 */
export function playerStats(playerId, active, seasons) {
    seasons = [...seasons].sort((a, b) => a.year - b.year);
    const allSessions = seasons.flatMap(s => s.sessions);
    const attendedDates = allSessions.filter(s => s.results.some(r => r.playerId === playerId)).map(s => s.date);
    if (!attendedDates.length) return null;

    // Membership window: the first session attended, up to the latest session
    // (or the last one attended, for players who have left).
    const from = attendedDates[0];
    const to = active ? allSessions.at(-1).date : attendedDates.at(-1);

    const totals = {
        from, to,
        sessionsInWindow: 0, attended: 0, seriesCount: 0, scoreSum: 0,
        bestSeries: null, bestSession: null,
        dayWins: 0, seasonWins: 0, sharedSeasonWins: 0, lastPlaces: 0, sharedLastPlaces: 0,
    };
    const perSeason = [];
    const log = [];

    for (const season of seasons) {
        const inWindow = season.sessions.filter(s => s.date >= from && s.date <= to);
        if (!inWindow.length) continue;

        const standings = computeStandings(season.sessions);
        const row = standings.rows.find(r => r.playerId === playerId) ?? null;
        const club = season.sessions.flatMap(s => s.results.flatMap(r => r.scores));
        const entries = [];
        let best = null;

        for (const session of inWindow) {
            totals.sessionsInWindow++;
            const mine = session.results.find(r => r.playerId === playerId);
            if (!mine) { entries.push({ sessionId: session.id, date: session.date, scores: null }); continue; }

            const total = sum(mine.scores);
            const dayRank = 1 + session.results.filter(r => sum(r.scores) > total).length;
            entries.push({ sessionId: session.id, date: session.date, scores: mine.scores, total, dayRank, participants: session.results.length });

            totals.attended++;
            totals.seriesCount += mine.scores.length;
            totals.scoreSum += total;
            if (dayRank === 1 && session.results.length > 1) totals.dayWins++;
            for (const score of mine.scores) {
                if (best === null || score > best) best = score;
                if (!totals.bestSeries || score > totals.bestSeries.score) totals.bestSeries = { score, date: session.date };
            }
            if (!totals.bestSession || total > totals.bestSession.total) totals.bestSession = { total, date: session.date };
        }

        if (row?.rank === 1) standings.tieTop.includes(playerId) ? totals.sharedSeasonWins++ : totals.seasonWins++;
        if (row?.rank != null && standings.qualifiedCount > 1 && row.rank !== 1) {
            const lastRank = standings.rows.filter(r => r.qualified).at(-1).rank;
            if (row.rank === lastRank) standings.tieBottom.includes(playerId) ? totals.sharedLastPlaces++ : totals.lastPlaces++;
        }

        perSeason.push({
            year: season.year,
            sessions: season.sessions.length,
            attended: row?.attendance ?? 0,
            scoreSum: row?.scoreSum ?? 0,
            seriesCount: row?.seriesCount ?? 0,
            best,
            qualified: row?.qualified ?? false,
            rank: row?.rank ?? null,
            total: row?.qualified ? row.total : null,
            qualifiedCount: standings.qualifiedCount,
            clubScoreSum: sum(club),
            clubSeriesCount: club.length,
        });
        log.push({ year: season.year, entries: entries.reverse() });
    }

    return { totals, seasons: perSeason.reverse(), log: log.reverse() };
}
