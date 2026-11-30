using System.Reflection;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Net.Http.Headers;
using IllumiDl.Core;
using IllumiDl.Core.Catalog;
using IllumiDl.Core.Crypto;
using IllumiDl.Core.Naming;

namespace IllumiDl.Web;

public sealed record ViewerOptions(Workspace Workspace, string AssetRoot, int Port, bool Offline, bool Lan);

/// <summary> the local asset viewer: a JSON API over the asset map plus the files themselves, decrypted on the way out </summary>
public static class ViewerServer
{
    private const int MaxPage = 500;

    public static async Task RunAsync(ViewerOptions options, Action<string> log, CancellationToken cancellationToken)
    {
        var workspace = options.Workspace;
        var catalog = new AssetCatalog(workspace.LoadAssetMap());
        using var store = new AssetStore(workspace, options.AssetRoot, options.Offline, log);
        var names = new NameSource(workspace);
        var albums = AlbumIndex.Load(workspace.DataRoot, log);

        // Story scripts are named by the communication id the albums list, whichever json folder they sit in.
        var storyPaths = catalog.Under("json/")
            .Where(e => !e.Path.StartsWith("json/support_skills/", StringComparison.Ordinal))
            .GroupBy(e => Path.GetFileNameWithoutExtension(e.Path))
            .ToDictionary(g => g.Key, g => g.First().Path, StringComparer.Ordinal);

        string? CharacterName(string id) =>
            albums.Characters.GetValueOrDefault(id)?.DisplayName ?? names.Current.Characters.GetValueOrDefault(id)?.Name;

        object Card(CardInfo c)
        {
            var name = albums.Cards.GetValueOrDefault(c.Id);
            return new { c.Id, c.Kind, c.Rarity, c.CharacterId, name = name?.Name, costumeName = name?.CostumeName };
        }

        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls($"http://{(options.Lan ? "0.0.0.0" : "127.0.0.1")}:{options.Port}");
        builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase);

        var app = builder.Build();

        // Console logging is off to keep the terminal readable, so report failures here instead.
        app.Use(async (context, next) =>
        {
            try
            {
                await next(context);
            }
            catch (Exception ex) when (!context.RequestAborted.IsCancellationRequested)
            {
                log($"  error {context.Request.Path}: {ex.Message}");
                if (!context.Response.HasStarted)
                {
                    context.Response.StatusCode = StatusCodes.Status500InternalServerError;
                }
            }
        });

        var site = new ManifestEmbeddedFileProvider(Assembly.GetExecutingAssembly(), "wwwroot");
        app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = site });
        app.UseStaticFiles(new StaticFileOptions { FileProvider = site });

        object Describe(AssetEntry e) => new
        {
            path = e.Path,
            state = StateName(store.State(e)),
            title = e.Category == "sounds" ? albums.Voices.GetValueOrDefault(Path.GetFileNameWithoutExtension(e.Path)) : null,
        };

        app.MapGet("/api/summary", () => new
        {
            version = catalog.Version,
            files = catalog.Count,
            totalSize = catalog.TotalSize,
            categories = catalog.CategoryCounts,
            offline = store.Offline,
            cards = catalog.Cards.Count,
        });

        app.MapGet("/api/characters", () => catalog.CharacterIds.Select(id => new
        {
            id,
            label = names.Current.Characters.GetValueOrDefault(id)?.Label,
            name = CharacterName(id),
            unit = albums.Characters.GetValueOrDefault(id)?.Unit,
            unitId = albums.Characters.GetValueOrDefault(id)?.UnitId,
            birthDay = albums.Characters.GetValueOrDefault(id)?.BirthDay,
            produce = catalog.Cards.Count(c => c.CharacterId == id && c.Kind == "produce"),
            support = catalog.Cards.Count(c => c.CharacterId == id && c.Kind == "support"),
        }));

        app.MapGet("/api/characters/{id}", (string id) =>
        {
            if (!catalog.CharacterIds.Contains(id))
            {
                return Results.NotFound();
            }

            var images = catalog.Under("images/content/characters/")
                .Where(e => Path.GetFileNameWithoutExtension(e.Path) == id)
                .Select(Describe);
            var spine = SpineSets(catalog.Under("spine/characters/").Where(e => e.Path.Contains($"/{id}/", StringComparison.Ordinal)));
            var voices = catalog.Under($"sounds/voice/characters/{id}/").Select(e => new
            {
                path = e.Path,
                state = StateName(store.State(e)),
                title = albums.Voices.GetValueOrDefault(Path.GetFileNameWithoutExtension(e.Path)),
            });
            var stories = albums.Stories.Values
                .Where(s => s.CharacterId == id)
                .OrderBy(s => s.Order)
                .Select(s => new { s.Id, s.Title, s.Chapter, s.Category, path = storyPaths.GetValueOrDefault(s.Id) });

            return Results.Ok(new
            {
                id,
                label = names.Current.Characters.GetValueOrDefault(id)?.Label,
                name = CharacterName(id),
                profile = albums.Characters.GetValueOrDefault(id),
                cards = catalog.Cards.Where(c => c.CharacterId == id).Select(Card),
                images,
                spine,
                voices,
                stories,
            });
        });

        app.MapGet("/api/cards", () => catalog.Cards.Select(Card));

        // Titles the CDN lacks, for labelling story scripts, voice files and cards anywhere in the viewer.
        app.MapGet("/api/titles", () => new
        {
            stories = albums.Stories.Values.ToDictionary(s => s.Id, s => new { s.Title, s.Chapter, s.CharacterId }),
            voices = albums.Voices,
            cards = albums.Cards.ToDictionary(c => c.Key, c => c.Value.Name),
            hasAlbums = !albums.IsEmpty,
        });

        app.MapGet("/api/cards/{id}", (string id) =>
        {
            if (catalog.FindCard(id) is not { } card)
            {
                return Results.NotFound();
            }

            var related = catalog.Mentioning(id).ToList();
            var stories = related
                .Select(e => StoryOf(e.Path))
                .OfType<string>()
                .Distinct()
                .Where(path => catalog.Find(path) is not null)
                .Order(StringComparer.Ordinal);
            var cardName = albums.Cards.GetValueOrDefault(id);

            return Results.Ok(new
            {
                card = Card(card),
                comment = cardName?.Comment,
                character = new { id = card.CharacterId, label = names.Current.Characters.GetValueOrDefault(card.CharacterId)?.Label, name = CharacterName(card.CharacterId) },
                images = related.Where(e => e.Category == "images").Select(Describe),
                spine = SpineSets(related.Where(e => e.Category == "spine")),
                movies = related.Where(e => e.Category == "movies").Select(Describe),
                voices = related.Where(e => e.Category == "sounds").Select(Describe),
                stories,
            });
        });

        app.MapGet("/api/browse", (string? path, int? offset, int? limit) =>
        {
            var folder = (path ?? "").Trim('/');
            var (folders, files) = catalog.Children(folder);
            var skip = Math.Max(0, offset ?? 0);
            var take = Math.Clamp(limit ?? 200, 1, MaxPage);

            return new
            {
                path = folder,
                folders,
                totalFiles = files.Count,
                files = files.Skip(skip).Take(take).Select(Describe),
            };
        });

        app.MapGet("/api/search", (string? q, string? categories, int? offset, int? limit) =>
        {
            var terms = (q ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries);
            IReadOnlySet<string>? selected;
            try
            {
                selected = AssetFilter.ParseCategories(categories);
            }
            catch (InvalidOperationException ex)
            {
                return Results.BadRequest(ex.Message);
            }

            if (terms.Length == 0 && selected is null)
            {
                return Results.BadRequest("Give a search term or a category.");
            }

            var matches = catalog.Search(new AssetFilter(selected, terms)).ToList();
            var skip = Math.Max(0, offset ?? 0);
            var take = Math.Clamp(limit ?? 200, 1, MaxPage);
            return Results.Ok(new { total = matches.Count, files = matches.Skip(skip).Take(take).Select(Describe) });
        });

        var contentTypes = new FileExtensionContentTypeProvider();
        contentTypes.Mappings[".m4a"] = "audio/mp4";
        contentTypes.Mappings[".atlas"] = "text/plain; charset=utf-8";
        contentTypes.Mappings[".skel"] = "application/octet-stream";
        contentTypes.Mappings[".webp"] = "image/webp";

        app.MapGet("/files/{**path}", async (string path, HttpContext context, CancellationToken cancellationToken) =>
        {
            if (catalog.Find(path) is not { } entry)
            {
                return Results.NotFound();
            }

            var local = await store.ResolveAsync(entry, cancellationToken);
            if (local is null)
            {
                context.Response.Headers["X-Asset-State"] = StateName(store.State(entry));
                return Results.NotFound();
            }

            context.Response.Headers.CacheControl = "private, max-age=3600";

            if (AssetCrypto.IsEncrypted(path))
            {
                byte[] plain;
                try
                {
                    plain = AssetCrypto.Decrypt(await File.ReadAllBytesAsync(local, cancellationToken));
                }
                catch (InvalidDataException)
                {
                    return Results.Problem($"{path} could not be decrypted.", statusCode: 500);
                }
                catch (FileNotFoundException e) when (!ClientValues.IsConfigured)
                {
                    return Results.Problem(e.Message, statusCode: 503);
                }

                var type = path.EndsWith(".json", StringComparison.Ordinal) ? "application/json; charset=utf-8" : "text/plain; charset=utf-8";
                return Results.Bytes(plain, type);
            }

            if (!contentTypes.TryGetContentType(local, out var contentType))
            {
                contentType = "application/octet-stream";
            }

            var download = context.Request.Query.ContainsKey("download")
                ? Path.GetFileName(path)
                : null;
            return Results.File(Path.GetFullPath(local), contentType, download, enableRangeProcessing: true);
        });

        app.Lifetime.ApplicationStopping.Register(store.SaveIfDirty);

        await app.StartAsync(cancellationToken);
        log($"Asset map v{catalog.Version}: {catalog.Count} files, {catalog.Cards.Count} cards, {catalog.CharacterIds.Count} characters");
        log(store.Offline
            ? "Offline: only files already in the raw mirror are shown"
            : "Files not in the raw mirror are fetched from the CDN when first opened");
        log($"Viewer running at http://localhost:{options.Port}/  (Ctrl+C to stop)");

        _ = Task.Run(() => names.RebuildAsync(log), CancellationToken.None);

        try
        {
            await app.WaitForShutdownAsync(cancellationToken);
        }
        finally
        {
            await app.DisposeAsync();
        }
    }

    private static string StateName(AssetState state) => state switch
    {
        AssetState.Local => "local",
        AssetState.Missing => "missing",
        _ => "remote",
    };

    /// <summary> groups spine files by folder; a set is viewable once it has a skeleton and an atlas </summary>
    private static IEnumerable<object> SpineSets(IEnumerable<AssetEntry> entries) =>
        entries
            .GroupBy(e => e.Path[..e.Path.LastIndexOf('/')])
            .Select(g => new
            {
                folder = g.Key,
                kind = g.Key.Split('/')[^2],
                skeleton = g.Select(e => e.Path).FirstOrDefault(p => p.EndsWith(".json", StringComparison.Ordinal) || p.EndsWith(".skel", StringComparison.Ordinal)),
                atlas = g.Select(e => e.Path).FirstOrDefault(p => p.EndsWith(".atlas", StringComparison.Ordinal)),
                files = g.Select(e => e.Path),
            })
            .Where(s => s.skeleton is not null && s.atlas is not null);

    /// <summary> the story a voice line belongs to: sounds/voice/events/type/id/line.m4a is spoken in json/type/id.json </summary>
    private static string? StoryOf(string path)
    {
        if (path.StartsWith("json/", StringComparison.Ordinal) && path.EndsWith(".json", StringComparison.Ordinal))
        {
            return path;
        }

        const string prefix = "sounds/voice/events/";
        if (!path.StartsWith(prefix, StringComparison.Ordinal))
        {
            return null;
        }

        var parts = path[prefix.Length..].Split('/');
        return parts.Length == 3 ? $"json/{parts[0]}/{parts[1]}.json" : null;
    }

    /// <summary> names.json, refreshed in the background from whatever story scripts the mirror holds </summary>
    private sealed class NameSource(Workspace workspace)
    {
        private volatile NameIndex _current = NameIndex.Load(workspace.DataRoot);

        public NameIndex Current => _current;

        public Task RebuildAsync(Action<string> log)
        {
            try
            {
                var built = NameIndex.Build(workspace.RawRoot);
                if (built.Count > 0)
                {
                    var merged = _current.MergedWith(built);
                    merged.Save(workspace.DataRoot);
                    _current = merged;
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                log($"Could not read character names: {ex.Message}");
            }

            return Task.CompletedTask;
        }
    }
}
