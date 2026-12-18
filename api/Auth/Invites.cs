using System.Security.Cryptography;
using Kniksen.Api.Data;
using Microsoft.Data.Sqlite;

namespace Kniksen.Api.Auth;

public sealed record Invite(byte[] TokenHash, int PlayerId, string Role, string FirstName, string LastName);

/// <summary>
/// One-time invite links. A member opens the link on their phone and creates a passkey.
/// The token appears only in the link; the database keeps its SHA-256 hash.
/// </summary>
public sealed class Invites(Db db)
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromDays(14);

    public static byte[] Hash(string token) => SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(token));

    /// <summary>Creates a new invite (replacing any unused one for the same player) and returns the token.</summary>
    public (string Token, DateTimeOffset ExpiresAt) Create(int playerId, string role, int? createdBy)
    {
        var token = Base64Url(RandomNumberGenerator.GetBytes(32));
        var expires = DateTimeOffset.UtcNow.Add(Lifetime);
        using var c = db.Open();
        using var tx = c.BeginTransaction();
        c.Execute("DELETE FROM invite WHERE player_id = $player AND used_at IS NULL", ("$player", playerId));
        c.Execute("""
            INSERT INTO invite (token_hash, player_id, role, created_by, created_at, expires_at)
            VALUES ($hash, $player, $role, $by, $now, $expires)
            """,
            ("$hash", Hash(token)), ("$player", playerId), ("$role", role), ("$by", createdBy),
            ("$now", Db.Now()), ("$expires", expires.ToString("yyyy-MM-ddTHH:mm:ssZ")));
        AuditLog.Write(c, createdBy, "invite.create", playerId: playerId, detail: new { role });
        tx.Commit();
        return (token, expires);
    }

    /// <summary>Finds an unused, unexpired invite.</summary>
    public Invite? Find(string token)
    {
        if (string.IsNullOrEmpty(token) || token.Length > 100) return null;
        using var c = db.Open();
        return c.QuerySingle("""
            SELECT i.token_hash, i.player_id, i.role, p.first_name, p.last_name
            FROM invite i JOIN player p ON p.id = i.player_id
            WHERE i.token_hash = $hash AND i.used_at IS NULL AND i.expires_at > $now
            """,
            r => new Invite((byte[])r[0], r.GetInt32(1), r.GetString(2), r.GetString(3), r.GetString(4)),
            ("$hash", Hash(token)), ("$now", Db.Now()));
    }

    /// <summary>Marks the invite used and makes sure the player has an account. Returns false if it was already used.</summary>
    public bool Redeem(Invite invite, SqliteConnection c)
    {
        var used = c.Execute("UPDATE invite SET used_at = $now WHERE token_hash = $hash AND used_at IS NULL",
            ("$now", Db.Now()), ("$hash", invite.TokenHash));
        if (used == 0) return false;
        // An admin invite upgrades the role; a member invite never downgrades an existing admin.
        c.Execute("""
            INSERT INTO account (player_id, role, created_at) VALUES ($player, $role, $now)
            ON CONFLICT (player_id) DO UPDATE SET role = CASE WHEN excluded.role = 'admin' THEN 'admin' ELSE account.role END
            """,
            ("$player", invite.PlayerId), ("$role", invite.Role), ("$now", Db.Now()));
        return true;
    }

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
