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
  registrer.html     members: start a session (today or an earlier date), list open and recent ones
  slagning.html      members: score entry for one session (?id=N), live across several phones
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
  js/register.js     "Registrer" page
  js/entry.js        score entry page
  js/api.js          JSON calls to /api
  img/
  data/              published JSON (generated, but committed)
api/                 ASP.NET Core server: static files + /api (C#, .NET 10, one package: Microsoft.Data.Sqlite)
  Program.cs         setup; also the `invite` and `publish` commands
  Data/Db.cs         SQLite access (plain SQL)
  Auth/              passkey sign-in, invites, member admin
  Sessions/          score entry API, and the publisher that rewrites web/data/*.json
db/schema.sql        SQLite schema (shared by the migration tools and the API)
tools/
  export-mdb.ps1     legacy Access .mdb  -> data/legacy.json
  migrate.mjs        data/legacy.json    -> data/kniksen.sqlite
  publish-data.mjs   data/kniksen.sqlite -> web/data/*.json
  serve.mjs          static-only dev server (no API)
  e2e-passkeys.mjs   end-to-end passkey test with a headless browser's virtual authenticator
  e2e-entry.mjs      end-to-end score-entry test (two tabs as two phones)
  lib/browser.mjs    headless Edge/Chrome over the DevTools protocol, for the e2e tests
test/
```

## Data

**SQLite** ([db/schema.sql](db/schema.sql)) is the database: one file, like Access was, but open and portable.
The public pages read read-only JSON snapshots published from it (`web/data/`), so they are plain static files.
The API republishes them whenever a session is finished, reopened or deleted (`dotnet run --project api -- publish`
does it by hand). `tools/publish-data.mjs` writes the same files from Node.

Until the new site goes live, results are still entered in the old admin (`Slagninger.aspx`),
and the legacy `kniksen2.mdb` is the source of truth. To refresh after entering results:

1. Download `kniksen2.mdb` from the web host (FTP: `ftp.simply.com`).
2. Rebuild:
   ```powershell
   pwsh tools/export-mdb.ps1 -Mdb <path>\kniksen2.mdb -Out data/legacy.json
   npm run data
   ```
3. Upload `web/data/` to the host.

Sessions that are not in the old site (played after its last export, or drafts it never finished) are recorded in
[db/added-sessions.json](db/added-sessions.json); the migration applies them after the legacy data, so rebuilding keeps them.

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
  dotnet run --project api --no-build -- invite 11 --admin   # 11 = player id; prints the link. --no-build: works while the server runs
  ```
- Verification uses ASP.NET Core's built-in WebAuthn (`PasskeyHandler`). Sessions are a 180-day, HttpOnly,
  SameSite=Strict cookie. State-changing API calls from other origins are refused, and sign-in is rate limited.
- Passkeys are bound to the domain: ones created on `localhost` only work on `localhost`.

## Score entry

Any signed-in member can register results, live at the lane or afterwards from a photo of the scoreboard.

- **Registrer** (`registrer.html`, in the header when signed in) starts a session for today or an earlier date.
  If there is already an open session that day, it is opened instead, so two phones don't start two.
- **Registrering**: add the slagere who are playing, and type each series into the box on their row.
  Enter (or the ✓ shown while typing) saves and jumps to the next slager, so a round is typed straight through.
  Leaving the box also saves: iPhones have no Enter key on the number pad. Tap a series to correct
  or delete it. The two best series per slager are highlighted; extra series are dashed.
- Several phones can enter at the same time. Each polls the server every 3 seconds (an unchanged session
  answers `204`) and updates rows in place, so nothing being typed is lost. Polling pauses in background tabs.
- **Resultat** shows the day's ranking and the summary (referat, plain text; a blank line starts a new paragraph).
  **Tabell** shows the season table as it would be if the session were finished now, with movement, and under
  it "Hvis dette står seg": who passes whom in attendance and average, and what it does to the points
  ([web/js/explain.js](web/js/explain.js)).
- **Avslutt slagning** finishes the session: a slager with one series gets a 0 for the second, only the two best
  count, and the result is published to the front page. Members can delete an empty session; admins can delete
  any session and reopen a finished one for corrections.
- Sessions are versioned (`session.version`); every change returns the full session.

### Change log

Everything done through the site is logged with the member's name and the time, in the `audit_log` table:
starting, finishing, reopening and deleting sessions; every series added, corrected (old and new score) or deleted;
summary edits (before and after); sign-ins; invites; and revoked passkeys.

- Each entry is written in the same transaction as the change, so neither can be saved without the other.
- The table is append-only: database triggers refuse updates and deletes. Deleting a session keeps its history,
  and its delete entry holds a copy of the series and summary, so it can be restored by hand. Ids of sessions
  and series are never reused (`AUTOINCREMENT`), so old entries can't be confused with new rows.
- Members see it, which is the point: the session's history is under **Resultat**, the edit dialog says who last saved
  the series and that the change is logged, and `logg.html` (linked from Registrer) lists everything,
  optionally only corrections and deletions. Sign-ins are shown to admins only.
- `tools/migrate.mjs` carries the log over when the database is rebuilt from the legacy `.mdb`.

## Development

```powershell
dotnet run --project api   # the full site + API at http://localhost:5080 (needs the .NET 10 SDK)
npm start                  # static files only, at http://localhost:8080
npm test                   # table rules and player statistics

# end-to-end tests (API running; each needs a fresh admin invite). Use a player who is NOT you:
# the tests remove that player's passkeys when they finish.
node tools/e2e-passkeys.mjs (dotnet run --project api --no-build -- invite 17 --admin | Select-Object -Last 1)
node tools/e2e-entry.mjs    (dotnet run --project api --no-build -- invite 17 --admin | Select-Object -Last 1)
```

The entry test creates, finishes and deletes a session on 2026-12-16 (pass another date as a second argument),
which republishes `web/data`; afterwards only the timestamp in `web/data/index.json` differs (`git checkout web/data`).
Both tests revoke the test member's passkeys when done.

## Deployment

The site runs on simply.com (IIS, "Pro suite" plan) as a self-contained 32-bit .NET app (`win-x86`), in-process
with the ASP.NET Core Module. It went live on 2026-12-18. FTP (`ftp.simply.com`, TLS) has two folders:

| Site | FTP folder | Environment | Settings |
|---|---|---|---|
| https://kniksen.no | `public_html` | Production | [appsettings.Production.json](api/appsettings.Production.json) |
| https://new.kniksen.no (test, retired) | `new` | Staging | [appsettings.Staging.json](api/appsettings.Staging.json) |

**The two sites share one IIS worker process, and that process can run only one in-process .NET app.** While the
test site's app ran, kniksen.no answered "503 Application Shutting Down" until the test site was taken offline. So
new.kniksen.no now only holds a page that sends visitors to kniksen.no, and `deploy.ps1` refuses `-Target new`.
Test locally instead (see Development).

On the server:

- `wwwroot/` is the website (`web/`). The app serves nothing outside it.
- `App_Data/` holds `kniksen.sqlite`, the cookie keys (`keys/`) and startup error logs (`logs/`). IIS never serves App_Data.
- At every start the app rewrites `wwwroot/data/*.json` from its database, so a deploy never uploads `web/data`.
- simply.com renews the Let's Encrypt certificate by putting `<token>.txt` in `.well-known/acme-challenge/` in the
  site folder; the app serves those files (see Program.cs), so don't remove that folder or that code.
- `Kiegle6307.zip` (the club archive) lives in `wwwroot/` on the server only, so its old address still works.
  It is not in the repository; deploys leave it alone.
- HTTP redirects to HTTPS (with HSTS). The old addresses redirect permanently: `Default.aspx?y=` → `/?y=`,
  `Slager.aspx?id=` → `slager.html?id=`, `Slagning.aspx?id=` → `slagning.html?id=`, `Slagninger.aspx` → `registrer.html`,
  `Login.aspx` → `logg-inn.html`.
- Passkeys use the domain `kniksen.no` (also on www.kniksen.no). Ones made on `localhost` don't work there.

### Deploying

[tools/deploy.ps1](tools/deploy.ps1) builds, puts up a "back soon" page (`app_offline.htm`), uploads the files that
changed since the last deploy, takes the page down again and checks the site:

```powershell
pwsh tools/deploy.ps1 -Target live -DryRun   # build and show what would be uploaded
pwsh tools/deploy.ps1 -Target live           # deploy the app (the server keeps its own database)
```

The server's database is the only one with the latest results: never deploy with `-Database` again (it refuses to
replace the database on the server unless `-ReplaceDatabase` is also given). To back it up, download
`App_Data/kniksen.sqlite` over FTP. A full backup of the old site (ASP.NET 4 and `kniksen2.mdb`), taken before the
switch, is in `artifacts/backup-2026-12-18/` on the machine that deployed it (not in the repository).

The FTP password is read from the environment variable `KNIKSEN_FTP_PASSWORD` (user `kniksen.no`). To set it for
your Windows user, run this once in PowerShell, then restart VS Code (and any terminal) so it is picked up:

```powershell
[Environment]::SetEnvironmentVariable('KNIKSEN_FTP_PASSWORD', 'the password', 'User')
```

It is stored in your Windows user profile, not in the repository. Run the same command again after changing the
password at simply.com.

## Roadmap

1. ✅ Front page with migrated data
2. ✅ Player page (`slager.html?id=N`, replaces `Slager.aspx?id=N`) with statistics
3. ✅ Login with passkeys (`api/`)
4. ✅ Entering scores: live from several phones, or afterwards
5. ✅ Go live on simply.com (2026-12-18), with the old URLs (`Default.aspx`, `Slager.aspx?id=N`) redirected
