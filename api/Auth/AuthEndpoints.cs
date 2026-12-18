using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using Kniksen.Api.Data;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;

namespace Kniksen.Api.Auth;

/// <summary>
/// Passkey sign-in. Each WebAuthn ceremony is two calls: get options (the browser shows its passkey
/// prompt with them), then post the browser's response. The server keeps no state between the two:
/// the ceremony state travels to the browser and back, encrypted and valid for five minutes.
/// </summary>
public static class AuthEndpoints
{
    public sealed record CeremonyRequest(string State, JsonElement Credential);

    public static void MapAuthEndpoints(this WebApplication app)
    {
        var api = app.MapGroup("/api");
        // Rate limited: the passkey ceremonies and invite lookups (guessing), not "who am I", which every page asks.

        // Who am I? 200 with the member, or 204 when signed out.
        api.MapGet("/session", (ClaimsPrincipal user) =>
            user.Identity?.IsAuthenticated == true ? Results.Ok(SessionInfo(user)) : Results.NoContent());

        api.MapPost("/session/options", async (HttpContext http, IPasskeyHandler<Member> passkeys, IDataProtectionProvider dp) =>
        {
            var result = await passkeys.MakeRequestOptionsAsync(null, http);
            return Options(result.RequestOptionsJson, Protect(dp, new CeremonyState("login", result.AssertionState ?? "", null)));
        }).RequireRateLimiting("auth");

        api.MapPost("/session", async (CeremonyRequest req, HttpContext http, IPasskeyHandler<Member> passkeys,
                                        IDataProtectionProvider dp, Db db, ILogger<Program> log) =>
        {
            var state = Unprotect(dp, req.State, "login");
            if (state is null) return Problem("Innloggingen tok for lang tid. Prøv igjen.");

            var result = await passkeys.PerformAssertionAsync(new PasskeyAssertionContext
            {
                HttpContext = http, CredentialJson = req.Credential.GetRawText(), AssertionState = state.HandlerState,
            });
            if (!result.Succeeded || result.User.Role is null)
            {
                log.LogWarning("Passkey sign-in failed: {Reason}", result.Failure?.Message ?? "no account");
                return Problem("Fant ingen gyldig passkey for kniksen.no.");
            }

            using (var c = db.Open())
            {
                MemberStore.SavePasskey(c, result.User.PlayerId, result.Passkey);   // sign count, last used
                AuditLog.Write(c, result.User.PlayerId, "signin");
            }
            await SignIn(http, result.User);
            return Results.Ok(SessionInfo(http.User));
        }).RequireRateLimiting("auth");

        api.MapDelete("/session", async (HttpContext http) =>
        {
            await http.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.NoContent();
        });

        // --- Invites: create a passkey from a one-time link -----------------------------------

        api.MapGet("/invites/{token}", (string token, Invites invites) =>
            invites.Find(token) is { } i ? Results.Ok(new { i.FirstName, i.LastName }) : Results.NotFound())
            .RequireRateLimiting("auth");

        api.MapPost("/invites/{token}/options", async (string token, HttpContext http, Invites invites,
                                                       IPasskeyHandler<Member> passkeys, IDataProtectionProvider dp) =>
        {
            if (invites.Find(token) is not { } invite) return Results.NotFound();
            var result = await passkeys.MakeCreationOptionsAsync(new PasskeyUserEntity
            {
                Id = invite.PlayerId.ToString(),
                Name = $"{invite.FirstName} {invite.LastName}",
                DisplayName = $"{invite.FirstName} {invite.LastName}",
            }, http);
            var state = new CeremonyState("register", result.AttestationState ?? "", Convert.ToBase64String(invite.TokenHash));
            return Options(result.CreationOptionsJson, Protect(dp, state));
        }).RequireRateLimiting("auth");

        api.MapPost("/invites/{token}/passkey", async (string token, CeremonyRequest req, HttpContext http, Invites invites,
                                                       IPasskeyHandler<Member> passkeys, MemberStore members,
                                                       IDataProtectionProvider dp, Db db, ILogger<Program> log) =>
        {
            var state = Unprotect(dp, req.State, "register");
            if (invites.Find(token) is not { } invite) return Results.NotFound();
            if (state is null || state.InviteHash != Convert.ToBase64String(invite.TokenHash))
                return Problem("Registreringen tok for lang tid. Prøv igjen.");

            var result = await passkeys.PerformAttestationAsync(new PasskeyAttestationContext
            {
                HttpContext = http, CredentialJson = req.Credential.GetRawText(), AttestationState = state.HandlerState,
            });
            if (!result.Succeeded || result.UserEntity.Id != invite.PlayerId.ToString())
            {
                log.LogWarning("Passkey registration failed: {Reason}", result.Failure?.Message);
                return Problem("Klarte ikke å lagre passkeyen. Prøv igjen.");
            }

            using (var c = db.Open())
            using (var tx = c.BeginTransaction())
            {
                if (!invites.Redeem(invite, c)) return Results.NotFound();
                MemberStore.SavePasskey(c, invite.PlayerId, result.Passkey);
                AuditLog.Write(c, invite.PlayerId, "invite.redeem", playerId: invite.PlayerId, detail: new { role = invite.Role });
                tx.Commit();
            }
            await SignIn(http, members.Find(invite.PlayerId)!);
            return Results.Ok(SessionInfo(http.User));
        }).RequireRateLimiting("auth");
    }

    // --- Cookie session -----------------------------------------------------------------------

    public const string SessionVersionClaim = "kniksen:sv";

    private static async Task SignIn(HttpContext http, Member member)
    {
        var identity = new ClaimsIdentity([
            new Claim(ClaimTypes.NameIdentifier, member.PlayerId.ToString()),
            new Claim(ClaimTypes.Name, member.FullName),
            new Claim(ClaimTypes.GivenName, member.FirstName),
            new Claim(ClaimTypes.Role, member.Role!),
            new Claim(SessionVersionClaim, member.SessionVersion.ToString()),
        ], CookieAuthenticationDefaults.AuthenticationScheme);
        var principal = new ClaimsPrincipal(identity);
        await http.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, principal, new AuthenticationProperties { IsPersistent = true });
        http.User = principal;
    }

    /// <summary>Rejects cookies of members whose account was removed, re-roled or signed out everywhere.</summary>
    public static Task ValidateSession(CookieValidatePrincipalContext context)
    {
        var members = context.HttpContext.RequestServices.GetRequiredService<MemberStore>();
        var p = context.Principal;
        var valid = int.TryParse(p?.FindFirstValue(ClaimTypes.NameIdentifier), out var id)
            && members.Find(id) is { Role: not null } m
            && m.Role == p!.FindFirstValue(ClaimTypes.Role)
            && m.SessionVersion.ToString() == p.FindFirstValue(SessionVersionClaim);
        if (!valid) context.RejectPrincipal();
        return Task.CompletedTask;
    }

    private static object SessionInfo(ClaimsPrincipal user) => new
    {
        playerId = int.Parse(user.FindFirstValue(ClaimTypes.NameIdentifier)!),
        name = user.FindFirstValue(ClaimTypes.Name),
        firstName = user.FindFirstValue(ClaimTypes.GivenName),
        role = user.FindFirstValue(ClaimTypes.Role),
    };

    // --- Ceremony state, encrypted round-trip through the browser ------------------------------

    private sealed record CeremonyState(string Kind, string HandlerState, string? InviteHash);

    private static ITimeLimitedDataProtector Protector(IDataProtectionProvider dp) =>
        dp.CreateProtector("Kniksen.Passkey.Ceremony.v1").ToTimeLimitedDataProtector();

    private static string Protect(IDataProtectionProvider dp, CeremonyState state) =>
        Protector(dp).Protect(JsonSerializer.Serialize(state), TimeSpan.FromMinutes(5));

    private static CeremonyState? Unprotect(IDataProtectionProvider dp, string protectedState, string kind)
    {
        try
        {
            var state = JsonSerializer.Deserialize<CeremonyState>(Protector(dp).Unprotect(protectedState));
            return state?.Kind == kind ? state : null;
        }
        catch (Exception e) when (e is System.Security.Cryptography.CryptographicException or JsonException)
        {
            return null;
        }
    }

    private static IResult Options(string optionsJson, string state) =>
        Results.Ok(new { options = JsonNode.Parse(optionsJson), state });

    private static IResult Problem(string message) =>
        Results.Problem(detail: message, statusCode: StatusCodes.Status400BadRequest);
}
