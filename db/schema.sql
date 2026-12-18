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
    id          INTEGER PRIMARY KEY,
    date        TEXT    NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    status      TEXT    NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'final')),
    summary     TEXT    -- short HTML write-up shown on the front page
);
CREATE INDEX IF NOT EXISTS session_date ON session (date);

CREATE TABLE IF NOT EXISTS series (
    id          INTEGER PRIMARY KEY,
    session_id  INTEGER NOT NULL REFERENCES session (id) ON DELETE CASCADE,
    player_id   INTEGER NOT NULL REFERENCES player (id),
    score       INTEGER NOT NULL CHECK (score BETWEEN 0 AND 90),
    counted     INTEGER NOT NULL DEFAULT 0 CHECK (counted IN (0, 1))
);
CREATE INDEX IF NOT EXISTS series_session ON series (session_id, player_id);
CREATE INDEX IF NOT EXISTS series_player  ON series (player_id);

-- The series that count: the two best per player in each final session.
CREATE VIEW IF NOT EXISTS counted_series AS
SELECT s.id, s.session_id, s.player_id, s.score, ss.date
FROM series s
JOIN session ss ON ss.id = s.session_id
WHERE ss.status = 'final' AND s.counted = 1;
