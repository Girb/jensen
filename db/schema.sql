-- Kiegleklubben Kniksen: database schema (SQLite).
--
-- Glossary (Norwegian -> here):
--   slager   -> player    one club member
--   slagning -> session   one evening of play (every second week)
--   tier     -> series    a series of 10 throws; its score is the number of pins (0-90)
--
-- Rules encoded in the data:
--   * A session is 'draft' while results are being entered and 'final' once published.
--     Only final sessions count in the season table.
--   * A player may play any number of series in a session; when the session is
--     finalized, the two best are marked counted = 1. The rest stay counted = 0.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS player (
    id          INTEGER PRIMARY KEY,
    first_name  TEXT    NOT NULL,
    last_name   TEXT    NOT NULL,
    nick        TEXT,
    active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))   -- 0 = has left the club
);

CREATE TABLE IF NOT EXISTS session (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,   -- never reused: the audit log refers to deleted sessions too
    date        TEXT    NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    status      TEXT    NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'final')),
    summary     TEXT,   -- short HTML write-up shown on the front page
    version     INTEGER NOT NULL DEFAULT 0,   -- bumped on every change; phones poll it during live entry
    created_by  INTEGER REFERENCES player (id),
    updated_at  TEXT
);
CREATE INDEX IF NOT EXISTS session_date ON session (date);

CREATE TABLE IF NOT EXISTS series (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  INTEGER NOT NULL REFERENCES session (id) ON DELETE CASCADE,
    player_id   INTEGER NOT NULL REFERENCES player (id),
    score       INTEGER NOT NULL CHECK (score BETWEEN 0 AND 90),
    counted     INTEGER NOT NULL DEFAULT 0 CHECK (counted IN (0, 1)),
    entered_by  INTEGER REFERENCES player (id),   -- who typed it in (null for legacy data)
    entered_at  TEXT
);
CREATE INDEX IF NOT EXISTS series_session ON series (session_id, player_id);
CREATE INDEX IF NOT EXISTS series_player  ON series (player_id);

-- The series that count: the two best per player in each final session.
CREATE VIEW IF NOT EXISTS counted_series AS
SELECT s.id, s.session_id, s.player_id, s.score, ss.date
FROM series s
JOIN session ss ON ss.id = s.session_id
WHERE ss.status = 'final' AND s.counted = 1;

-- ---------------------------------------------------------------------------
-- Sign-in. Members sign in with passkeys (WebAuthn); there are no passwords.
-- These tables are only ever written by the API (api/), never by the migration.

-- A player who can sign in.
CREATE TABLE IF NOT EXISTS account (
    player_id       INTEGER PRIMARY KEY REFERENCES player (id),
    role            TEXT    NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
    session_version INTEGER NOT NULL DEFAULT 1,   -- bump to sign the member out everywhere
    created_at      TEXT    NOT NULL
);

-- Passkeys (one per device or password manager). Fields mirror ASP.NET Core's UserPasskeyInfo.
CREATE TABLE IF NOT EXISTS passkey (
    credential_id      BLOB    PRIMARY KEY,
    player_id          INTEGER NOT NULL REFERENCES account (player_id) ON DELETE CASCADE,
    public_key         BLOB    NOT NULL,
    sign_count         INTEGER NOT NULL,
    transports         TEXT,               -- JSON array, e.g. ["internal","hybrid"]
    is_user_verified   INTEGER NOT NULL,
    is_backup_eligible INTEGER NOT NULL,
    is_backed_up       INTEGER NOT NULL,
    attestation_object BLOB    NOT NULL,
    client_data_json   BLOB    NOT NULL,
    name               TEXT,
    created_at         TEXT    NOT NULL,
    last_used_at       TEXT
);
CREATE INDEX IF NOT EXISTS passkey_player ON passkey (player_id);

-- One-time invite links for creating a passkey. Only a SHA-256 hash of the token is stored.
CREATE TABLE IF NOT EXISTS invite (
    token_hash  BLOB    PRIMARY KEY,
    player_id   INTEGER NOT NULL REFERENCES player (id),
    role        TEXT    NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
    created_by  INTEGER REFERENCES player (id),
    created_at  TEXT    NOT NULL,
    expires_at  TEXT    NOT NULL,
    used_at     TEXT
);

-- Who did what, and when: every change made through the API (score entry, sign-in, member admin).
-- Append-only: the triggers below refuse updates and deletes. There is no foreign key on session_id,
-- so the history of a deleted session stays (its delete entry holds a copy of what was deleted).
CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY,
    at          TEXT    NOT NULL,      -- UTC, yyyy-MM-ddTHH:mm:ssZ
    actor_id    INTEGER,               -- the signed-in player; null for the command line
    action      TEXT    NOT NULL,      -- e.g. series.add, series.update, session.finalize, signin
    session_id  INTEGER,
    player_id   INTEGER,               -- the slager or member the action was about
    detail      TEXT                   -- JSON, e.g. {"seriesId":12,"from":50,"to":57}
);
CREATE INDEX IF NOT EXISTS audit_log_session ON audit_log (session_id, id);
CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
