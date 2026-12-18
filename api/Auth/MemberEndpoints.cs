using System.Security.Claims;
using Kniksen.Api.Data;
using Microsoft.Extensions.Options;

namespace Kniksen.Api.Auth;

/// <summary>Member administration (admins only): who can sign in, invite links, revoking passkeys.</summary>
public static class MemberEndpoints
{
    public sealed record InviteRequest(string? Role);

    public static void MapMemberEndpoints(this WebApplication app)
    {
        var admin = app.MapGroup("/api/members").RequireAuthorization("admin");

        admin.MapGet("", (Db db) =>
        {
            using var c = db.Open();
            return c.Query("""
                SELECT p.id, p.first_name, p.last_name, p.nick, p.active, a.role,
                       (SELECT COUNT(*) FROM passkey k WHERE k.player_id = p.id),
                       (SELECT MAX(COALESCE(k.last_used_at, k.created_at)) FROM passkey k WHERE k.player_id = p.id),
                       (SELECT MAX(i.expires_at) FROM invite i WHERE i.player_id = p.id AND i.used_at IS NULL AND i.expires_at > $now)
                FROM player p LEFT JOIN account a ON a.player_id = p.id
                ORDER BY p.active DESC, p.last_name
                """,
                r => new
                {
                    playerId = r.GetInt32(0), firstName = r.GetString(1), lastName = r.GetString(2), nick = r.GetStringOrNull(3),
                    active = r.GetBoolean(4), role = r.GetStringOrNull(5), passkeys = r.GetInt32(6),
                    lastSignIn = r.GetStringOrNull(7), inviteExpires = r.GetStringOrNull(8),
                },
                ("$now", Db.Now()));
        });

        admin.MapPost("/{playerId:int}/invite", (int playerId, InviteRequest req, ClaimsPrincipal user,
                                                  MemberStore members, Invites invites, IOptions<KniksenOptions> options) =>
        {
            if (members.Find(playerId) is null) return Results.NotFound();
            var role = req.Role == "admin" ? "admin" : "member";
            var (token, expires) = invites.Create(playerId, role, int.Parse(user.FindFirstValue(ClaimTypes.NameIdentifier)!));
            return Results.Ok(new { url = InviteUrl(options.Value, token), expiresAt = expires });
        });

        // Lost phone: remove all passkeys and sign the member out everywhere.
        admin.MapDelete("/{playerId:int}/passkeys", (int playerId, ClaimsPrincipal user, Db db) =>
        {
            using var c = db.Open();
            using var tx = c.BeginTransaction();
            var removed = c.Execute("DELETE FROM passkey WHERE player_id = $id", ("$id", playerId));
            c.Execute("UPDATE account SET session_version = session_version + 1 WHERE player_id = $id", ("$id", playerId));
            c.Execute("DELETE FROM invite WHERE player_id = $id AND used_at IS NULL", ("$id", playerId));
            AuditLog.Write(c, AuditLog.Actor(user), "passkeys.revoke", playerId: playerId, detail: new { removed });
            tx.Commit();
            return Results.Ok(new { removed });
        });
    }

    public static string InviteUrl(KniksenOptions options, string token) =>
        $"{options.PublicUrl.TrimEnd('/')}/velkommen.html#{token}";
}
