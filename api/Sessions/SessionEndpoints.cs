using System.Globalization;
using System.Net;
using System.Security.Claims;
using System.Text.RegularExpressions;
using Kniksen.Api.Data;
using Microsoft.Data.Sqlite;

namespace Kniksen.Api.Sessions;

/// <summary>
/// Score entry. Any signed-in member can start a session, enter and correct series, write the summary
/// and finish it; several phones can do this at once (each polls GET /api/sessions/{id}?since=version).
/// Admins can also reopen or delete sessions. Every change bumps session.version.
/// </summary>
public static partial class SessionEndpoints
{
    public sealed record CreateSessionRequest(string Date);
    public sealed record SeriesRequest(int PlayerId, int Score);
    public sealed record ScoreRequest(int Score);
    public sealed record SummaryRequest(string? Text);

    public const int MaxScore = 90;   // 10 throws x 9 pins

    public static void MapSessionEndpoints(this WebApplication app)
    {
        var api = app.MapGroup("/api/sessions").RequireAuthorization("member");

        // Open drafts, and the most recent final sessions.
        api.MapGet("", (Db db) =>
        {
            using var c = db.Open();
            var list = c.Query("""
                SELECT s.id, s.date, s.status, s.updated_at,
                       (SELECT COUNT(DISTINCT player_id) FROM series WHERE session_id = s.id),
                       (SELECT COUNT(*) FROM series WHERE session_id = s.id)
                FROM session s
                WHERE s.status = 'draft' OR s.id IN (SELECT id FROM session WHERE status = 'final' ORDER BY date DESC, id DESC LIMIT 6)
                ORDER BY s.status = 'draft' DESC, s.date DESC, s.id DESC
                """,
                r => new { id = r.GetInt32(0), date = r.GetString(1), status = r.GetString(2), updatedAt = r.GetStringOrNull(3), players = r.GetInt32(4), series = r.GetInt32(5) });
            return Results.Ok(list);
        });

        // Start a session (or open the existing draft for that date, so two phones don't create two).
        api.MapPost("", (CreateSessionRequest req, ClaimsPrincipal user, Db db) =>
        {
            if (!DateOnly.TryParseExact(req.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
                || date.Year < 2006 || date > DateOnly.FromDateTime(DateTime.UtcNow).AddDays(1))
                return Problem("Ugyldig dato.");
            using var c = db.Open();
            using var tx = c.BeginTransaction();
            var existing = c.QuerySingle("SELECT id FROM session WHERE date = $date AND status = 'draft' ORDER BY id LIMIT 1",
                r => (int?)r.GetInt32(0), ("$date", req.Date));
            if (existing is { } id) return Results.Ok(Load(c, id));
            c.Execute("INSERT INTO session (date, status, created_by, updated_at) VALUES ($date, 'draft', $by, $now)",
                ("$date", req.Date), ("$by", PlayerId(user)), ("$now", Db.Now()));
            var newId = (int)c.QuerySingle("SELECT last_insert_rowid()", r => r.GetInt64(0));
            AuditLog.Write(c, AuditLog.Actor(user), "session.create", newId, detail: new { date = req.Date });
            tx.Commit();
            return Results.Created($"/api/sessions/{newId}", Load(c, newId));
        });

        // Current state. With ?since=<version>: 204 if nothing changed (cheap polling).
        api.MapGet("/{id:int}", (int id, int? since, Db db) =>
        {
            using var c = db.Open();
            var version = c.QuerySingle("SELECT version FROM session WHERE id = $id", r => (int?)r.GetInt32(0), ("$id", id));
            if (version is null) return Results.NotFound();
            return since == version ? Results.NoContent() : Results.Ok(Load(c, id));
        });

        api.MapPost("/{id:int}/series", (int id, SeriesRequest req, ClaimsPrincipal user, Db db) =>
            Mutate(db, id, c =>
            {
                if (ValidateScore(req.Score) is { } bad) return bad;
                if (c.QuerySingle("SELECT 1 FROM player WHERE id = $p", r => true, ("$p", req.PlayerId)) is not true)
                    return Problem("Ukjent slager.");
                c.Execute("INSERT INTO series (session_id, player_id, score, entered_by, entered_at) VALUES ($s, $p, $score, $by, $now)",
                    ("$s", id), ("$p", req.PlayerId), ("$score", req.Score), ("$by", PlayerId(user)), ("$now", Db.Now()));
                var seriesId = c.QuerySingle("SELECT last_insert_rowid()", r => r.GetInt64(0));
                AuditLog.Write(c, PlayerId(user), "series.add", id, req.PlayerId, new { seriesId, score = req.Score });
                return null;
            }));

        api.MapPut("/{id:int}/series/{seriesId:int}", (int id, int seriesId, ScoreRequest req, ClaimsPrincipal user, Db db) =>
            Mutate(db, id, c =>
            {
                if (ValidateScore(req.Score) is { } bad) return bad;
                if (FindSeries(c, id, seriesId) is not { } old) return Results.NotFound();
                c.Execute("UPDATE series SET score = $score, entered_by = $by, entered_at = $now WHERE id = $sid",
                    ("$score", req.Score), ("$by", PlayerId(user)), ("$now", Db.Now()), ("$sid", seriesId));
                AuditLog.Write(c, PlayerId(user), "series.update", id, old.PlayerId, new { seriesId, from = old.Score, to = req.Score });
                return null;
            }));

        api.MapDelete("/{id:int}/series/{seriesId:int}", (int id, int seriesId, ClaimsPrincipal user, Db db) =>
            Mutate(db, id, c =>
            {
                if (FindSeries(c, id, seriesId) is not { } old) return Results.NotFound();
                c.Execute("DELETE FROM series WHERE id = $sid", ("$sid", seriesId));
                AuditLog.Write(c, PlayerId(user), "series.delete", id, old.PlayerId, new { seriesId, score = old.Score });
                return null;
            }));

        api.MapPut("/{id:int}/summary", (int id, SummaryRequest req, ClaimsPrincipal user, Db db) =>
            Mutate(db, id, c =>
            {
                if (req.Text?.Length > 5000) return Problem("Referatet er for langt.");
                var before = c.QuerySingle("SELECT summary FROM session WHERE id = $id", r => r.GetStringOrNull(0), ("$id", id));
                var after = TextToHtml(req.Text);
                if (after == before) return null;
                c.Execute("UPDATE session SET summary = $html WHERE id = $id", ("$html", after), ("$id", id));
                AuditLog.Write(c, PlayerId(user), "summary.update", id, detail: new { from = HtmlToText(before), to = HtmlToText(after) });
                return null;
            }));

        // Finish: the two best series per player count; a missing second series counts as 0. Then publish.
        api.MapPost("/{id:int}/finalize", (int id, ClaimsPrincipal user, Db db, Publisher publisher) =>
        {
            var result = Mutate(db, id, c =>
            {
                var perPlayer = c.Query("SELECT player_id, COUNT(*) FROM series WHERE session_id = $id GROUP BY player_id",
                    r => (Player: r.GetInt32(0), Count: r.GetInt32(1)), ("$id", id));
                if (perPlayer.Count == 0) return Problem("Slagningen har ingen resultater.");
                var singles = perPlayer.Where(p => p.Count == 1).Select(p => p.Player).ToList();
                foreach (var player in singles)
                    c.Execute("INSERT INTO series (session_id, player_id, score, entered_by, entered_at) VALUES ($id, $p, 0, $by, $now)",
                        ("$id", id), ("$p", player), ("$by", PlayerId(user)), ("$now", Db.Now()));
                c.Execute("UPDATE series SET counted = 0 WHERE session_id = $id", ("$id", id));
                c.Execute("""
                    UPDATE series SET counted = 1 WHERE id IN (
                        SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY player_id ORDER BY score DESC, id) AS rn
                                        FROM series WHERE session_id = $id)
                        WHERE rn <= 2)
                    """, ("$id", id));
                c.Execute("UPDATE session SET status = 'final' WHERE id = $id", ("$id", id));
                AuditLog.Write(c, PlayerId(user), "session.finalize", id, detail: new { players = perPlayer.Count, zeroAdded = singles });
                return null;
            });
            if (result is IStatusCodeHttpResult { StatusCode: 200 }) publisher.Publish();
            return result;
        });

        // Admin: reopen a final session for corrections (it disappears from the public pages meanwhile).
        api.MapPost("/{id:int}/reopen", (int id, ClaimsPrincipal user, Db db, Publisher publisher) =>
        {
            var result = Mutate(db, id, c =>
            {
                c.Execute("UPDATE session SET status = 'draft' WHERE id = $id", ("$id", id));
                AuditLog.Write(c, PlayerId(user), "session.reopen", id);
                return null;
            }, requireDraft: false);
            if (result is IStatusCodeHttpResult { StatusCode: 200 }) publisher.Publish();
            return result;
        }).RequireAuthorization("admin");

        // Delete: any member may delete an empty draft; anything else needs an admin.
        api.MapDelete("/{id:int}", (int id, ClaimsPrincipal user, Db db, Publisher publisher) =>
        {
            using var c = db.Open();
            using var tx = c.BeginTransaction();
            var s = c.QuerySingle("SELECT status, (SELECT COUNT(*) FROM series WHERE session_id = $id) FROM session WHERE id = $id",
                r => (Status: r.GetString(0), Series: r.GetInt32(1)), ("$id", id));
            if (s.Status is null) return Results.NotFound();
            if ((s.Status != "draft" || s.Series > 0) && !user.IsInRole("admin")) return Results.Forbid();
            // The log keeps a copy of what is deleted, so a mistake (or mischief) can be put right.
            var snapshot = c.QuerySingle("SELECT date, status, summary FROM session WHERE id = $id",
                r => new { date = r.GetString(0), status = r.GetString(1), summary = r.GetStringOrNull(2) }, ("$id", id))!;
            var series = c.Query("SELECT player_id, score, counted FROM series WHERE session_id = $id ORDER BY id",
                r => new { playerId = r.GetInt32(0), score = r.GetInt32(1), counted = r.GetBoolean(2) }, ("$id", id));
            AuditLog.Write(c, PlayerId(user), "session.delete", id, detail: new { snapshot.date, snapshot.status, snapshot.summary, series });
            c.Execute("DELETE FROM session WHERE id = $id", ("$id", id));   // series cascade
            tx.Commit();
            if (s.Status == "final") publisher.Publish();
            return Results.NoContent();
        });
    }

    /// <summary>Runs a change in one transaction, bumps the version, and returns the new state.</summary>
    private static IResult Mutate(Db db, int id, Func<SqliteConnection, IResult?> change, bool requireDraft = true)
    {
        using var c = db.Open();
        using var tx = c.BeginTransaction();
        var status = c.QuerySingle("SELECT status FROM session WHERE id = $id", r => r.GetString(0), ("$id", id));
        if (status is null) return Results.NotFound();
        if (requireDraft && status != "draft")
            return Results.Problem(detail: "Slagningen er avsluttet. En administrator kan gjenåpne den.", statusCode: StatusCodes.Status409Conflict);
        if (change(c) is { } error) return error;
        c.Execute("UPDATE session SET version = version + 1, updated_at = $now WHERE id = $id", ("$now", Db.Now()), ("$id", id));
        tx.Commit();
        return Results.Ok(Load(c, id));
    }

    private static object Load(SqliteConnection c, int id)
    {
        var s = c.QuerySingle("SELECT id, date, status, summary, version, updated_at FROM session WHERE id = $id",
            r => (Id: r.GetInt32(0), Date: r.GetString(1), Status: r.GetString(2), Summary: r.GetStringOrNull(3), Version: r.GetInt32(4), UpdatedAt: r.GetStringOrNull(5)),
            ("$id", id));
        var series = c.Query("SELECT id, player_id, score, counted, entered_by, entered_at FROM series WHERE session_id = $id ORDER BY id",
            r => new { id = r.GetInt32(0), playerId = r.GetInt32(1), score = r.GetInt32(2), counted = r.GetBoolean(3), enteredBy = r.IsDBNull(4) ? (int?)null : r.GetInt32(4), enteredAt = r.GetStringOrNull(5) },
            ("$id", id));
        return new
        {
            id = s.Id, date = s.Date, status = s.Status, version = s.Version, updatedAt = s.UpdatedAt,
            summary = s.Summary, summaryText = HtmlToText(s.Summary), series,
        };
    }

    private static (int PlayerId, int Score)? FindSeries(SqliteConnection c, int sessionId, int seriesId) =>
        c.QuerySingle("SELECT player_id, score FROM series WHERE id = $sid AND session_id = $s",
            r => ((int, int)?)(r.GetInt32(0), r.GetInt32(1)), ("$sid", seriesId), ("$s", sessionId));

    private static IResult? ValidateScore(int score) =>
        score is < 0 or > MaxScore ? Problem($"En tier er mellom 0 og {MaxScore}.") : null;

    private static int PlayerId(ClaimsPrincipal user) => int.Parse(user.FindFirstValue(ClaimTypes.NameIdentifier)!);

    private static IResult Problem(string message) => Results.Problem(detail: message, statusCode: StatusCodes.Status400BadRequest);

    // The summary is stored as simple HTML (as on the old site) and edited as plain text:
    // blank lines separate paragraphs, single line breaks are kept.
    public static string? TextToHtml(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        var paragraphs = BlankLines().Split(text.Replace("\r\n", "\n").Trim())
            .Select(p => "<p>" + Escape(p.Trim()).Replace("\n", "<br>") + "</p>");
        return string.Join("\n", paragraphs);
    }

    // Only the characters that matter in HTML text, so æøå stay readable in the database and the JSON.
    private static string Escape(string text) =>
        text.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;");

    public static string HtmlToText(string? html)
    {
        if (string.IsNullOrEmpty(html)) return "";
        var text = ParagraphBreak().Replace(html, "\n\n");
        text = LineBreak().Replace(text, "\n");
        text = Tags().Replace(text, "");
        return WebUtility.HtmlDecode(text).Trim();
    }

    [GeneratedRegex(@"\n\s*\n")] private static partial Regex BlankLines();
    [GeneratedRegex(@"</p>\s*<p[^>]*>|</(?:li|tr|h\d|table|ol|ul)>", RegexOptions.IgnoreCase)] private static partial Regex ParagraphBreak();
    [GeneratedRegex(@"<br\s*/?>|</td>", RegexOptions.IgnoreCase)] private static partial Regex LineBreak();
    [GeneratedRegex(@"<[^>]+>")] private static partial Regex Tags();
}
