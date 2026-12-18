using System.Text.Json;
using Kniksen.Api.Data;
using Microsoft.AspNetCore.Identity;

namespace Kniksen.Api.Auth;

/// <summary>A player, and their sign-in account if they have one (Role is null until then).</summary>
public sealed record Member(int PlayerId, string FirstName, string LastName, string? Nick, string? Role, int SessionVersion)
{
    public string FullName => $"{FirstName} {LastName}";
}

/// <summary>
/// Connects ASP.NET Core's built-in passkey (WebAuthn) support to our SQLite tables.
/// Only what passkeys need is implemented: there are no passwords, emails or user names to manage.
/// </summary>
public sealed class MemberStore(Db db) : IUserPasskeyStore<Member>
{
    private const string MemberSql = """
        SELECT p.id, p.first_name, p.last_name, p.nick, a.role, COALESCE(a.session_version, 0)
        FROM player p LEFT JOIN account a ON a.player_id = p.id
        """;

    private static Member ReadMember(Microsoft.Data.Sqlite.SqliteDataReader r) =>
        new(r.GetInt32(0), r.GetString(1), r.GetString(2), r.GetStringOrNull(3), r.GetStringOrNull(4), r.GetInt32(5));

    public Member? Find(int playerId)
    {
        using var c = db.Open();
        return c.QuerySingle($"{MemberSql} WHERE p.id = $id", ReadMember, ("$id", playerId));
    }

    // --- IUserStore ---------------------------------------------------------------------------

    public Task<Member?> FindByIdAsync(string userId, CancellationToken ct) =>
        Task.FromResult(int.TryParse(userId, out var id) ? Find(id) : null);

    public Task<Member?> FindByNameAsync(string normalizedUserName, CancellationToken ct) => Task.FromResult<Member?>(null);
    public Task<string> GetUserIdAsync(Member user, CancellationToken ct) => Task.FromResult(user.PlayerId.ToString());
    public Task<string?> GetUserNameAsync(Member user, CancellationToken ct) => Task.FromResult<string?>(user.FullName);
    public Task<string?> GetNormalizedUserNameAsync(Member user, CancellationToken ct) => Task.FromResult<string?>(user.FullName.ToUpperInvariant());
    public Task SetUserNameAsync(Member user, string? userName, CancellationToken ct) => Task.CompletedTask;
    public Task SetNormalizedUserNameAsync(Member user, string? normalizedName, CancellationToken ct) => Task.CompletedTask;

    // Accounts are created when an invite is redeemed (see Invites), not through UserManager.
    public Task<IdentityResult> CreateAsync(Member user, CancellationToken ct) => throw new NotSupportedException();
    public Task<IdentityResult> UpdateAsync(Member user, CancellationToken ct) => Task.FromResult(IdentityResult.Success);
    public Task<IdentityResult> DeleteAsync(Member user, CancellationToken ct) => throw new NotSupportedException();

    // --- IUserPasskeyStore --------------------------------------------------------------------

    /// <summary>Inserts a new passkey or records a sign-in with an existing one (on the given connection/transaction).</summary>
    public static void SavePasskey(Microsoft.Data.Sqlite.SqliteConnection c, int playerId, UserPasskeyInfo p)
    {
        c.Execute("""
            INSERT INTO passkey (credential_id, player_id, public_key, sign_count, transports, is_user_verified,
                                 is_backup_eligible, is_backed_up, attestation_object, client_data_json, name, created_at)
            VALUES ($id, $player, $key, $count, $transports, $uv, $be, $bs, $att, $cdj, $name, $created)
            ON CONFLICT (credential_id) DO UPDATE SET
                sign_count = excluded.sign_count, is_user_verified = excluded.is_user_verified,
                is_backed_up = excluded.is_backed_up, name = excluded.name, last_used_at = $now
            WHERE passkey.player_id = excluded.player_id
            """,
            ("$id", p.CredentialId), ("$player", playerId), ("$key", p.PublicKey), ("$count", (long)p.SignCount),
            ("$transports", p.Transports is null ? null : JsonSerializer.Serialize(p.Transports)),
            ("$uv", p.IsUserVerified), ("$be", p.IsBackupEligible), ("$bs", p.IsBackedUp),
            ("$att", p.AttestationObject), ("$cdj", p.ClientDataJson), ("$name", p.Name),
            ("$created", p.CreatedAt.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ssZ")), ("$now", Db.Now()));
    }

    public Task AddOrUpdatePasskeyAsync(Member user, UserPasskeyInfo p, CancellationToken ct)
    {
        using var c = db.Open();
        SavePasskey(c, user.PlayerId, p);
        return Task.CompletedTask;
    }

    public Task<IList<UserPasskeyInfo>> GetPasskeysAsync(Member user, CancellationToken ct)
    {
        using var c = db.Open();
        IList<UserPasskeyInfo> list = c.Query($"{PasskeySql} WHERE player_id = $player", ReadPasskey, ("$player", user.PlayerId));
        return Task.FromResult(list);
    }

    public Task<Member?> FindByPasskeyIdAsync(byte[] credentialId, CancellationToken ct)
    {
        using var c = db.Open();
        return Task.FromResult(c.QuerySingle(
            $"{MemberSql} JOIN passkey k ON k.player_id = p.id WHERE k.credential_id = $id", ReadMember, ("$id", credentialId)));
    }

    public Task<UserPasskeyInfo?> FindPasskeyAsync(Member user, byte[] credentialId, CancellationToken ct)
    {
        using var c = db.Open();
        return Task.FromResult(c.QuerySingle(
            $"{PasskeySql} WHERE player_id = $player AND credential_id = $id", ReadPasskey, ("$player", user.PlayerId), ("$id", credentialId)));
    }

    public Task RemovePasskeyAsync(Member user, byte[] credentialId, CancellationToken ct)
    {
        using var c = db.Open();
        c.Execute("DELETE FROM passkey WHERE player_id = $player AND credential_id = $id", ("$player", user.PlayerId), ("$id", credentialId));
        return Task.CompletedTask;
    }

    private const string PasskeySql = """
        SELECT credential_id, public_key, created_at, sign_count, transports, is_user_verified,
               is_backup_eligible, is_backed_up, attestation_object, client_data_json, name
        FROM passkey
        """;

    private static UserPasskeyInfo ReadPasskey(Microsoft.Data.Sqlite.SqliteDataReader r)
    {
        var transports = r.GetStringOrNull(4);
        return new UserPasskeyInfo(
            (byte[])r[0], (byte[])r[1], DateTimeOffset.Parse(r.GetString(2)), (uint)r.GetInt64(3),
            transports is null ? null : JsonSerializer.Deserialize<string[]>(transports),
            r.GetBoolean(5), r.GetBoolean(6), r.GetBoolean(7), (byte[])r[8], (byte[])r[9])
        { Name = r.GetStringOrNull(10) };
    }

    public void Dispose() { }
}
