using System.Text.Encodings.Web;
using System.Text.Json;
using Kniksen.Api.Data;
using Microsoft.Extensions.Options;

namespace Kniksen.Api.Sessions;

/// <summary>
/// Writes the read-only JSON files the public pages load (data/index.json, players.json,
/// seasons/&lt;year&gt;.json). Same output as tools/publish-data.mjs: only final sessions and
/// counted series. Called whenever a final session changes.
/// </summary>
public sealed class Publisher(Db db, IWebHostEnvironment env, IOptions<KniksenOptions> options, ILogger<Publisher> log)
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,   // keep æøå and HTML as is, like JSON.stringify
    };
    private static readonly Lock Gate = new();

    public string Directory => options.Value.PublishDirectory is { Length: > 0 } dir
        ? Path.GetFullPath(dir, env.ContentRootPath)
        : Path.Combine(env.WebRootPath, "data");

    public void Publish()
    {
        lock (Gate)
        {
            using var c = db.Open();
            var players = c.Query("SELECT id, first_name, last_name, nick, active FROM player ORDER BY id",
                r => new { id = r.GetInt32(0), firstName = r.GetString(1), lastName = r.GetString(2), nick = r.GetStringOrNull(3), active = r.GetBoolean(4) });
            var sessions = c.Query("SELECT id, date, summary FROM session WHERE status = 'final' ORDER BY date, id",
                r => (Id: r.GetInt32(0), Date: r.GetString(1), Summary: r.GetStringOrNull(2)));
            var series = c.Query("SELECT session_id, player_id, score FROM counted_series ORDER BY session_id, player_id, score DESC",
                r => (SessionId: r.GetInt32(0), PlayerId: r.GetInt32(1), Score: r.GetInt32(2)));

            var results = series.GroupBy(s => s.SessionId).ToDictionary(
                g => g.Key,
                g => g.GroupBy(s => s.PlayerId)
                      .Select(p => new { playerId = p.Key, scores = p.Select(s => s.Score).ToArray() })
                      .OrderByDescending(p => p.scores.Sum()).ThenBy(p => p.playerId)
                      .ToArray());

            var seasons = sessions.GroupBy(s => int.Parse(s.Date[..4])).ToDictionary(
                g => g.Key,
                g => g.Select(s => new { id = s.Id, date = s.Date, summary = s.Summary, results = results.GetValueOrDefault(s.Id) ?? [] }).ToArray());

            var dir = Directory;
            var seasonDir = Path.Combine(dir, "seasons");
            System.IO.Directory.CreateDirectory(seasonDir);

            Write(Path.Combine(dir, "players.json"), players);
            foreach (var (year, list) in seasons) Write(Path.Combine(seasonDir, $"{year}.json"), new { year, sessions = list });
            foreach (var stale in System.IO.Directory.GetFiles(seasonDir, "*.json")
                         .Where(f => !int.TryParse(Path.GetFileNameWithoutExtension(f), out var y) || !seasons.ContainsKey(y)))
                File.Delete(stale);

            var last = sessions.LastOrDefault();
            Write(Path.Combine(dir, "index.json"), new
            {
                generatedAt = DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ"),
                years = seasons.Keys.OrderDescending().ToArray(),
                latest = sessions.Count == 0 ? null : new { year = int.Parse(last.Date[..4]), sessionId = last.Id },
            });
            log.LogInformation("Published {Sessions} sessions in {Seasons} seasons to {Dir}", sessions.Count, seasons.Count, dir);
        }
    }

    // Write to a temporary file and move it into place, so readers never see a half-written file.
    private static void Write(string path, object data)
    {
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(data, Json));
        File.Move(tmp, path, overwrite: true);
    }
}
