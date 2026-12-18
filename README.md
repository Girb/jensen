# Kiegleklubben Kniksen

The new kniksen.no: season table and results for the club's *kiegling* (nine-pin bowling, *Kegelsport*).
It is plain HTML, CSS and JavaScript (ES modules), with no frameworks and no npm dependencies.
It replaces the old ASP.NET + Access site. An earlier Node/Postgres rewrite attempt is kept under the
git tag `legacy-attempt`.

## Glossary

| Norwegian | Here | Meaning |
|---|---|---|
| slager | player | club member |
| slagning | session | an evening of play, every second week |
| tier | series | 10 throws; the score is the number of pins knocked down (0–90) |
| oppmøte | attendance | a session the player took part in |
| snitt | average | mean score per series |

## Table rules

These rules live in [web/js/standings.js](web/js/standings.js), with tests in [test/](test/).

- A season is a calendar year. Only **final** sessions count, and in each session only a player's **two best series**.
- **Attendance**: the number of sessions played. **Average**: the mean of all counted series.
- At least **5 attendances** are needed to earn points.
- With *N* qualifying players, attendance and average are each ranked and give *N*, *N*−1, … points.
  Equal values share the higher points, and the next value skips.
- **Total** = attendance points + average points.
- A tie for first place is settled in a **påskerenn**, and a tie for last place in a **rotterace**.
  The page flags both.

The old site always started at 12 points instead of *N*. Every qualifying player shifts by the same amount, so the order doesn't change.

An attendance means 2 × 10. If someone played only one series, the missing one counts as 0.
The migration adds that 0 automatically; this has happened once, on 2007-12-09.

## Layout

```
web/                 the website (deploy this folder)
  index.html         front page: season table and latest session
  slager.html        player page (?id=N): key figures, chart, seasons, every session
  css/site.css
  js/standings.js    table rules (pure, also used by tests)
  js/playerstats.js  per-player statistics (pure, also used by tests)
  js/front.js        front page rendering
  js/player.js       player page rendering
  js/chart.js        small SVG line chart with crosshair tooltip
  js/data.js         loads web/data/*.json
  js/dom.js          tiny DOM helper and HTML sanitizer for session summaries
  img/
  data/              published JSON (generated, but committed)
db/schema.sql        SQLite schema
tools/
  export-mdb.ps1     legacy Access .mdb  -> data/legacy.json
  migrate.mjs        data/legacy.json    -> data/kniksen.sqlite
  publish-data.mjs   data/kniksen.sqlite -> web/data/*.json
  serve.mjs          local dev server
test/
```

## Data

**SQLite** ([db/schema.sql](db/schema.sql)) is the database: one file, like Access was, but open and portable.
The website reads read-only JSON snapshots published from it, so the server only has to serve static files.

Until results entry moves to the new site, results are still entered in the old admin (`Slagninger.aspx`),
and the legacy `kniksen2.mdb` is the source of truth. To refresh after entering results:

1. Download `kniksen2.mdb` from the web host (FTP: `ftp.simply.com`).
2. Rebuild:
   ```powershell
   pwsh tools/export-mdb.ps1 -Mdb <path>\kniksen2.mdb -Out data/legacy.json
   npm run data
   ```
3. Upload `web/data/` to the host.

The migration keeps all IDs (players, sessions and series), so old links such as `Slager.aspx?id=11` can be redirected.
It drops sessions and series that were soft-deleted, marks series beyond each player's two best as `counted = 0`,
and adds a 0-series where a player played only one series.

`export-mdb.ps1` needs the Microsoft Access Database Engine (ACE OLE DB), which is installed with Office.
The Node scripts need Node 22.13 or later (built-in `node:sqlite`).

Player statistics count from a player's first session. For players who have left the club, they stop
at their last session. (The old page counted every session since 2006, including deleted ones.)

## Development

```powershell
npm start     # http://localhost:8080
npm test
```

## Roadmap

1. ✅ Front page with migrated data (this)
2. ✅ Player page (`slager.html?id=N`, replaces `Slager.aspx?id=N`) with statistics
3. Login
4. Entering scores (like today, or a new and better way)
