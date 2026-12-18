# Kiegleklubben Kniksen

The new kniksen.no: season table and results for the club's *kiegling* (nine-pin bowling, *Kegelsport*).
The website is plain HTML, CSS and JavaScript (ES modules), with no frameworks and no npm dependencies.
A small ASP.NET Core app (`api/`) serves it and adds a JSON API for sign-in (and, later, score entry).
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
web/                 the website (static files)
  index.html         front page: season table / sessions (tabs)
  slager.html        player page (?id=N): key figures, chart, seasons, every session
  logg-inn.html      sign in with a passkey
  velkommen.html     invite link target: create a passkey (velkommen.html#<token>)
  medlemmer.html     admin: invite links, passkey status, revoke
  css/site.css
  js/standings.js    table rules (pure, also used by tests)
  js/playerstats.js  per-player statistics (pure, also used by tests)
  js/front.js        front page rendering
  js/player.js       player page rendering
  js/chart.js        small SVG line chart with crosshair tooltip
  js/data.js         loads web/data/*.json
  js/dom.js          tiny DOM helper and HTML sanitizer for session summaries
  js/auth.js         passkey sign-in client (WebAuthn)
  js/members.js      member administration page
  img/
  data/              published JSON (generated, but committed)
api/                 ASP.NET Core server: static files + /api (C#, .NET 10, one package: Microsoft.Data.Sqlite)
  Program.cs         setup; also the `invite` command
  Data/Db.cs         SQLite access (plain SQL)
  Auth/              passkey sign-in, invites, member admin
db/schema.sql        SQLite schema (shared by the migration tools and the API)
tools/
  export-mdb.ps1     legacy Access .mdb  -> data/legacy.json
  migrate.mjs        data/legacy.json    -> data/kniksen.sqlite
  publish-data.mjs   data/kniksen.sqlite -> web/data/*.json
  serve.mjs          static-only dev server (no API)
  e2e-passkeys.mjs   end-to-end passkey test with a headless browser's virtual authenticator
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

## Sign-in

Members sign in with **passkeys** (Face ID, fingerprint or phone PIN); there are no passwords.

- An admin creates a one-time **invite link** on `medlemmer.html` and sends it, for example by SMS.
  The member opens it on their phone and creates a passkey. Links work once and expire after 14 days.
  The token is in the URL fragment (`#…`), so it never reaches server logs. Only its hash is stored.
- To add another device, or after a lost phone, send a new link. "Fjern passkeys" removes them all and signs the member out everywhere.
- The first admin is created from the command line:
  ```powershell
  dotnet run --project api -- invite 11 --admin     # 11 = player id; prints the link
  ```
- Verification uses ASP.NET Core's built-in WebAuthn (`PasskeyHandler`). Sessions are a 180-day, HttpOnly,
  SameSite=Strict cookie. State-changing API calls from other origins are refused, and sign-in is rate limited.
- Passkeys are bound to the domain: ones created on `localhost` only work on `localhost`.

## Development

```powershell
dotnet run --project api   # the full site + API at http://localhost:5080 (needs the .NET 10 SDK)
npm start                  # static files only, at http://localhost:8080
npm test                   # table rules and player statistics

# passkey end-to-end test (API running):
node tools/e2e-passkeys.mjs (dotnet run --project api -- invite 11 --admin | Select-Object -Last 1)
```

## Deployment (planned)

Simply.com runs modern .NET only as a self-contained 32-bit build (`win-x86`, set for Release in the project).
Nothing says an ASP.NET Core app can share a site with the old ASP.NET 4 app, so the plan is a single
switch-over once score entry (step 4) is ready. The new app then replaces the old one; it serves `web/` from
`wwwroot` and the API. In production, set:

- `Kniksen:DataDirectory`: a folder **outside** `public_html`, for `kniksen.sqlite` and the cookie keys.
- `Kniksen:PublicUrl`: `https://kniksen.no`.

## Roadmap

1. ✅ Front page with migrated data
2. ✅ Player page (`slager.html?id=N`, replaces `Slager.aspx?id=N`) with statistics
3. ✅ Login with passkeys (`api/`)
4. Entering scores (like today, or a new and better way)
