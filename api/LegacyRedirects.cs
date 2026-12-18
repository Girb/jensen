namespace Kniksen.Api;

/// <summary>
/// The old site's addresses (ASP.NET 4, until 2026) point to the new pages, so bookmarks, shared links and
/// search results keep working. Ids are the same in the new database. Permanent (301) redirects.
/// </summary>
public static class LegacyRedirects
{
    public static IApplicationBuilder UseLegacyRedirects(this IApplicationBuilder app) => app.Use(async (http, next) =>
    {
        if (Target(http.Request.Path, http.Request.Query) is { } url)
        {
            http.Response.Redirect(url, permanent: true);
            return;
        }
        await next();
    });

    public static string? Target(PathString path, IQueryCollection query)
    {
        int? Number(string key) => int.TryParse(query[key], out var n) && n > 0 ? n : null;
        return path.Value?.ToLowerInvariant() switch
        {
            "/default.aspx" => Number("y") is { } year ? $"/?y={year}" : "/",              // season table
            "/slager.aspx" => Number("id") is { } player ? $"/slager.html?id={player}" : "/",
            "/slagning.aspx" => Number("id") is { } session ? $"/slagning.html?id={session}" : "/registrer.html",
            "/slagninger.aspx" => "/registrer.html",                                     // the old admin list
            "/login.aspx" => "/logg-inn.html",
            _ => null,
        };
    }
}
