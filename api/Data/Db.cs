using System.Reflection;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Options;

namespace Kniksen.Api.Data;

public sealed class KniksenOptions
{
    /// <summary>Folder for the SQLite database and the cookie-encryption keys. Keep it outside the public web root.</summary>
    public string DataDirectory { get; set; } = "../data";

    /// <summary>The site's public address, used in invite links (e.g. https://kniksen.no).</summary>
    public string PublicUrl { get; set; } = "http://localhost:5080";

    /// <summary>Where the public JSON (index.json, players.json, seasons/) is written. Default: &lt;web root&gt;/data.</summary>
    public string? PublishDirectory { get; set; }

    /// <summary>
    /// The passkey "relying party" domain. Null: the request's host. Set to kniksen.no in production so that
    /// passkeys work on both kniksen.no and www.kniksen.no (and moved with the account from the old test site).
    /// </summary>
    public string? PasskeyDomain { get; set; }
}

/// <summary>Opens connections to the SQLite database. Plain SQL, no ORM.</summary>
public sealed class Db
{
    private readonly string _connectionString;

    public Db(IOptions<KniksenOptions> options, IHostEnvironment env)
    {
        DataDirectory = Path.GetFullPath(options.Value.DataDirectory, env.ContentRootPath);
        Directory.CreateDirectory(DataDirectory);
        FilePath = Path.Combine(DataDirectory, "kniksen.sqlite");
        _connectionString = new SqliteConnectionStringBuilder { DataSource = FilePath, ForeignKeys = true, Pooling = true }.ToString();
    }

    public string DataDirectory { get; }
    public string FilePath { get; }

    public SqliteConnection Open()
    {
        var connection = new SqliteConnection(_connectionString);
        connection.Open();
        connection.Execute("PRAGMA busy_timeout = 5000");
        return connection;
    }

    /// <summary>Creates any missing tables (every statement in schema.sql is IF NOT EXISTS).</summary>
    public void EnsureSchema()
    {
        using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("schema.sql")
            ?? throw new InvalidOperationException("schema.sql is not embedded");
        using var reader = new StreamReader(stream);
        using var connection = Open();
        connection.Execute("PRAGMA journal_mode = WAL");
        connection.Execute(reader.ReadToEnd());
    }

    public static string Now() => DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ");
}

public static class SqliteExtensions
{
    public static SqliteCommand Command(this SqliteConnection connection, string sql, params (string Name, object? Value)[] parameters)
    {
        var command = connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in parameters) command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return command;
    }

    public static int Execute(this SqliteConnection connection, string sql, params (string, object?)[] parameters)
    {
        using var command = connection.Command(sql, parameters);
        return command.ExecuteNonQuery();
    }

    public static List<T> Query<T>(this SqliteConnection connection, string sql, Func<SqliteDataReader, T> map, params (string, object?)[] parameters)
    {
        using var command = connection.Command(sql, parameters);
        using var reader = command.ExecuteReader();
        var rows = new List<T>();
        while (reader.Read()) rows.Add(map(reader));
        return rows;
    }

    public static T? QuerySingle<T>(this SqliteConnection connection, string sql, Func<SqliteDataReader, T> map, params (string, object?)[] parameters)
        => connection.Query(sql, map, parameters).FirstOrDefault();

    public static string? GetStringOrNull(this SqliteDataReader reader, int ordinal) => reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);
}
