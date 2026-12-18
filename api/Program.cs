// Kiegleklubben Kniksen: the server. It serves the static site (web/) and a small JSON API under /api:
// passkey sign-in (Auth/) and score entry (Sessions/). Finishing a session republishes web/data/*.json.
//
//   dotnet run                                     -> http://localhost:5080
//   dotnet run -- invite <player id> [--admin]     -> prints a one-time invite link (bootstrap the first admin)
//   dotnet run -- publish                          -> rewrites the public JSON in web/data from the database

using System.Threading.RateLimiting;
using Kniksen.Api;
using Kniksen.Api.Auth;
using Kniksen.Api.Data;
using Kniksen.Api.Sessions;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Options;

var builder = WebApplication.CreateBuilder(args);

// In development the site is served straight from ../web; a published build has it in wwwroot.
var devWebRoot = Path.GetFullPath(Path.Combine(builder.Environment.ContentRootPath, "..", "web"));
if (!Directory.Exists(Path.Combine(builder.Environment.ContentRootPath, "wwwroot")) && Directory.Exists(devWebRoot))
{
    builder.Environment.WebRootPath = devWebRoot;
    builder.Environment.WebRootFileProvider = new PhysicalFileProvider(devWebRoot);
}

builder.Services.Configure<KniksenOptions>(builder.Configuration.GetSection("Kniksen"));
builder.Services.AddSingleton<Db>();
builder.Services.AddScoped<MemberStore>();
builder.Services.AddScoped<Invites>();
builder.Services.AddSingleton<Publisher>();

// Passkeys: ASP.NET Core Identity's built-in WebAuthn implementation over our own member store.
builder.Services.AddIdentityCore<Member>().AddUserStore<MemberStore>();
builder.Services.AddScoped<IPasskeyHandler<Member>, PasskeyHandler<Member>>();
builder.Services.Configure<IdentityPasskeyOptions>(o =>
{
    o.ServerDomain = builder.Configuration["Kniksen:PasskeyDomain"];   // null: the request's host
    o.ResidentKeyRequirement = "required";        // discoverable: sign in without typing a name
    o.UserVerificationRequirement = "required";   // Face ID / fingerprint / PIN on every sign-in
});

// Cookie-encryption keys must survive restarts and app-pool recycles, or everyone is signed out.
var dataDirectory = Path.GetFullPath(builder.Configuration["Kniksen:DataDirectory"] ?? "../data", builder.Environment.ContentRootPath);
builder.Services.AddDataProtection()
    .SetApplicationName("kniksen")
    .PersistKeysToFileSystem(new DirectoryInfo(Path.Combine(dataDirectory, "keys")));

builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(o =>
    {
        o.Cookie.Name = "kniksen";
        o.Cookie.HttpOnly = true;
        o.Cookie.SameSite = SameSiteMode.Strict;
        o.Cookie.SecurePolicy = builder.Environment.IsDevelopment() ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
        o.ExpireTimeSpan = TimeSpan.FromDays(180);
        o.SlidingExpiration = true;
        o.Events.OnValidatePrincipal = AuthEndpoints.ValidateSession;
        // An API: answer 401/403 instead of redirecting to a login page.
        o.Events.OnRedirectToLogin = c => { c.Response.StatusCode = StatusCodes.Status401Unauthorized; return Task.CompletedTask; };
        o.Events.OnRedirectToAccessDenied = c => { c.Response.StatusCode = StatusCodes.Status403Forbidden; return Task.CompletedTask; };
    });
builder.Services.AddAuthorizationBuilder()
    .AddPolicy("admin", p => p.RequireRole("admin"))
    .AddPolicy("member", p => p.RequireRole("member", "admin"));

builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.AddPolicy("auth", http => RateLimitPartition.GetFixedWindowLimiter(
        http.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromMinutes(1) }));
});
builder.Services.AddProblemDetails();
if (!builder.Environment.IsDevelopment())
{
    builder.Services.AddHsts(o => o.MaxAge = TimeSpan.FromDays(365));
    builder.Services.AddHttpsRedirection(o => { o.HttpsPort = 443; o.RedirectStatusCode = StatusCodes.Status301MovedPermanently; });
}

var app = builder.Build();
app.Services.GetRequiredService<Db>().EnsureSchema();

if (args is ["invite", var who, ..])
{
    return CreateInviteFromCommandLine(app, who, args.Contains("--admin"));
}
if (args is ["publish", ..])
{
    app.Services.GetRequiredService<Publisher>().Publish();
    Console.WriteLine($"Published to {app.Services.GetRequiredService<Publisher>().Directory}");
    return 0;
}

// On the server, rewrite the public JSON from the database at every start, so it always matches
// (deploying never has to upload web/data, and can't overwrite newer results with older ones).
// An empty database means a missing or misplaced database file: then keep the files as they are.
if (!app.Environment.IsDevelopment())
{
    using var c = app.Services.GetRequiredService<Db>().Open();
    if (c.QuerySingle("SELECT COUNT(*) FROM session", r => r.GetInt64(0)) > 0)
        app.Services.GetRequiredService<Publisher>().Publish();
    else
        app.Logger.LogWarning("The database at {Path} has no sessions; the public data was not rewritten.", app.Services.GetRequiredService<Db>().FilePath);
}

app.UseExceptionHandler();
app.UseStatusCodePages();

// Certificate renewal: the host (simply.com) proves it controls the domain by putting a file in
// .well-known/acme-challenge in the site folder for Let's Encrypt to fetch. Its IIS redirects
// http://…/acme-challenge/<token> to https://…/acme-challenge/<token>.txt, and all requests go to
// this app, so serve those files here (both names), before the redirect to https.
var acmeDirectory = Path.Combine(app.Environment.ContentRootPath, ".well-known", "acme-challenge");
app.Use(async (http, next) =>
{
    if (http.Request.Path.StartsWithSegments("/.well-known/acme-challenge", out var rest)
        && rest.Value is ['/', .. var file]
        && (file.EndsWith(".txt", StringComparison.Ordinal) ? file[..^4] : file) is { Length: > 0 } token
        && token.All(ch => char.IsAsciiLetterOrDigit(ch) || ch is '-' or '_')
        && File.Exists(Path.Combine(acmeDirectory, file)))
    {
        http.Response.ContentType = "text/plain";
        await http.Response.SendFileAsync(Path.Combine(acmeDirectory, file));
        return;
    }
    await next();
});

if (!app.Environment.IsDevelopment())
{
    app.UseHsts();
    app.UseHttpsRedirection();
}
app.UseLegacyRedirects();

// Cross-site request protection: besides the SameSite=Strict cookie, refuse state-changing API
// calls whose Origin header names another site.
app.Use(async (http, next) =>
{
    if (http.Request.Path.StartsWithSegments("/api") && !HttpMethods.IsGet(http.Request.Method) && !HttpMethods.IsHead(http.Request.Method)
        && http.Request.Headers.Origin is [var origin] && origin != $"{http.Request.Scheme}://{http.Request.Host}")
    {
        http.Response.StatusCode = StatusCodes.Status403Forbidden;
        return;
    }
    await next();
});

app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    // index.json changes whenever results are published: always revalidate it.
    OnPrepareResponse = ctx =>
    {
        if (ctx.File.Name == "index.json") ctx.Context.Response.Headers.CacheControl = "no-cache";
    },
});
app.UseRateLimiter();
app.UseAuthentication();
app.UseAuthorization();

app.MapAuthEndpoints();
app.MapMemberEndpoints();
app.MapSessionEndpoints();
app.MapAuditEndpoints();
app.MapFallback("/api/{**path}", () => Results.NotFound());

app.Run();
return 0;

static int CreateInviteFromCommandLine(WebApplication app, string who, bool admin)
{
    using var scope = app.Services.CreateScope();
    var members = scope.ServiceProvider.GetRequiredService<MemberStore>();
    if (!int.TryParse(who, out var playerId) || members.Find(playerId) is not { } member)
    {
        Console.Error.WriteLine($"No player with id '{who}'.");
        return 1;
    }
    var (token, expires) = scope.ServiceProvider.GetRequiredService<Invites>().Create(playerId, admin ? "admin" : "member", null);
    var options = scope.ServiceProvider.GetRequiredService<IOptions<KniksenOptions>>().Value;
    Console.WriteLine($"Invite for {member.FullName} ({(admin ? "admin" : "member")}), valid until {expires:yyyy-MM-dd HH:mm} UTC:");
    Console.WriteLine(MemberEndpoints.InviteUrl(options, token));
    return 0;
}

public partial class Program;
