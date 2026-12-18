using System.Security.Claims;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;

namespace Kniksen.Api.Data;

/// <summary>
/// The audit log: who did what, and when. Written in the same transaction as the change it describes,
/// so a change and its log entry are saved together or not at all. Append-only (see db/schema.sql).
/// Members can read it on the site, which is the point: everyone can see who changed what.
/// </summary>
public static class AuditLog
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    // Not shown to ordinary members: sign-ins are noise, and say little about what anyone did.
    private static readonly string[] AdminOnly = ["signin"];
    // What "only changes" shows: corrections, deletions and reopening (the same list is in web/js/auditlog.js).
    private static readonly string[] Changes = ["series.update", "series.delete", "summary.update", "session.reopen", "session.delete", "passkeys.revoke"];

    public static void Write(SqliteConnection c, int? actorId, string action, int? sessionId = null, int? playerId = null, object? detail = null) =>
        c.Execute("""
            INSERT INTO audit_log (at, actor_id, action, session_id, player_id, detail)
            VALUES ($at, $actor, $action, $session, $player, $detail)
            """,
            ("$at", Db.Now()), ("$actor", actorId), ("$action", action), ("$session", sessionId), ("$player", playerId),
            ("$detail", detail is null ? null : JsonSerializer.Serialize(detail, Json)));

    public static int? Actor(ClaimsPrincipal user) =>
        int.TryParse(user.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : null;

    public static void MapAuditEndpoints(this WebApplication app)
    {
        // GET /api/log                 the latest entries, newest first (100 at a time; ?before=<id> for more)
        // GET /api/log?session=<id>    one session's history
        // &changes=true                only corrections, deletions and other changes (no additions)
        app.MapGet("/api/log", (int? session, int? before, bool? changes, ClaimsPrincipal user, Db db) =>
        {
            const int pageSize = 100;
            var hidden = user.IsInRole("admin") ? [] : AdminOnly;
            var shown = changes == true ? Changes : null;
            var parameters = new List<(string, object?)> { ("$session", session), ("$before", before) };
            string List(string prefix, string[] values)
            {
                parameters.AddRange(values.Select((v, i) => ($"${prefix}{i}", (object?)v)));
                return string.Join(", ", values.Select((_, i) => $"${prefix}{i}").DefaultIfEmpty("''"));
            }

            using var c = db.Open();
            var entries = c.Query($"""
                SELECT a.id, a.at, a.actor_id, a.action, a.session_id, s.date, a.player_id, a.detail
                FROM audit_log a LEFT JOIN session s ON s.id = a.session_id
                WHERE ($session IS NULL OR a.session_id = $session)
                  AND ($before IS NULL OR a.id < $before)
                  AND a.action NOT IN ({List("h", hidden)})
                  {(shown is null ? "" : $"AND a.action IN ({List("c", shown)})")}
                ORDER BY a.id DESC
                LIMIT {pageSize + 1}
                """,
                r => new
                {
                    id = r.GetInt32(0), at = r.GetString(1), actorId = r.IsDBNull(2) ? (int?)null : r.GetInt32(2),
                    action = r.GetString(3), sessionId = r.IsDBNull(4) ? (int?)null : r.GetInt32(4),
                    sessionDate = r.GetStringOrNull(5), playerId = r.IsDBNull(6) ? (int?)null : r.GetInt32(6),
                    detail = r.IsDBNull(7) ? null : JsonNode.Parse(r.GetString(7)),
                },
                [.. parameters]);
            return Results.Ok(new { entries = entries.Take(pageSize), more = entries.Count > pageSize });
        }).RequireAuthorization("member");
    }
}
