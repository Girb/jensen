// Season table rules for Kiegleklubben Kniksen.
//
// * Attendance (oppmøter): number of final sessions in the season where the player has counted series.
// * Average (snitt): mean score of all counted series (a series is 10 throws).
// * Only players with at least MIN_ATTENDANCE attendances qualify for points.
// * With N qualifying players, attendance and average are each ranked and give
//   N, N-1, ... points. Equal values share the higher points, and the next value
//   skips (N, N-1, N-1, N-3, ...).
// * Total = attendance points + average points. A tie for first place is settled by a
//   head-to-head "påskerenn", and a tie for last place by a "rotterace". Other ties don't matter.
//
// Pure functions, no DOM: imported both by the browser and by tests.

export const MIN_ATTENDANCE = 5;

/**
 * @param {Array<{results: Array<{playerId: number, scores: number[]}>}>} sessions
 *        The season's final sessions; `scores` holds the player's counted series.
 * @returns {{rows: Row[], qualifiedCount: number, tieTop: number[], tieBottom: number[]}}
 *
 * @typedef {{playerId: number, attendance: number, seriesCount: number, scoreSum: number,
 *            average: number, qualified: boolean, attendancePoints: number,
 *            averagePoints: number, total: number, rank: number | null}} Row
 */
export function computeStandings(sessions, { minAttendance = MIN_ATTENDANCE } = {}) {
    const byPlayer = new Map();
    for (const session of sessions) {
        for (const { playerId, scores } of session.results) {
            if (!scores.length) continue;
            let row = byPlayer.get(playerId);
            if (!row) {
                row = { playerId, attendance: 0, seriesCount: 0, scoreSum: 0 };
                byPlayer.set(playerId, row);
            }
            row.attendance += 1;
            row.seriesCount += scores.length;
            row.scoreSum += scores.reduce((a, b) => a + b, 0);
        }
    }

    const rows = [...byPlayer.values()].map(r => ({
        ...r,
        average: r.scoreSum / r.seriesCount,
        qualified: r.attendance >= minAttendance,
        attendancePoints: 0,
        averagePoints: 0,
        total: 0,
        rank: null,
    }));

    const qualified = rows.filter(r => r.qualified);
    const n = qualified.length;
    awardPoints(qualified, (a, b) => b.attendance - a.attendance, n, 'attendancePoints');
    awardPoints(qualified, compareAverageDesc, n, 'averagePoints');
    for (const r of qualified) r.total = r.attendancePoints + r.averagePoints;

    // Competition ranking on total among qualified players.
    qualified.sort((a, b) => b.total - a.total || compareAverageDesc(a, b) || b.attendance - a.attendance);
    qualified.forEach((r, i) => {
        r.rank = i > 0 && qualified[i - 1].total === r.total ? qualified[i - 1].rank : i + 1;
    });

    const others = rows
        .filter(r => !r.qualified)
        .sort((a, b) => b.attendance - a.attendance || compareAverageDesc(a, b));

    const tieTop = n > 1 ? qualified.filter(r => r.rank === 1).map(r => r.playerId) : [];
    const lastRank = n ? qualified[n - 1].rank : null;
    const tieBottom = n > 1 ? qualified.filter(r => r.rank === lastRank).map(r => r.playerId) : [];

    return {
        rows: [...qualified, ...others],
        qualifiedCount: n,
        tieTop: tieTop.length > 1 ? tieTop : [],
        tieBottom: tieBottom.length > 1 && lastRank !== 1 ? tieBottom : [],
    };
}

/** Average rounded to two decimals, half away from zero (as the legacy site did). */
export function roundedAverage(row) {
    // scoreSum * 100 / seriesCount is exact whenever the true value ends in .5,
    // so Math.round never sees a float that is slightly below a half.
    return Math.round((row.scoreSum * 100) / row.seriesCount) / 100;
}

// Exact comparison of averages (sum/count), avoiding floating-point ties going wrong.
function compareAverageDesc(a, b) {
    return b.scoreSum * a.seriesCount - a.scoreSum * b.seriesCount;
}

function awardPoints(rows, compare, top, field) {
    const sorted = [...rows].sort(compare);
    let points = top;
    sorted.forEach((r, i) => {
        if (i > 0 && compare(sorted[i - 1], r) !== 0) points = top - i;
        r[field] = points;
    });
}
