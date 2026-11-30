using System.Collections.Concurrent;
using IllumiDl.Core;
using IllumiDl.Core.Catalog;
using IllumiDl.Core.Download;

namespace IllumiDl.Web;

public enum AssetState
{
    /// <summary> in the raw mirror </summary>
    Local,

    /// <summary> not mirrored yet; the viewer fetches it on first open unless offline </summary>
    Remote,

    /// <summary> the CDN did not serve it on the last try </summary>
    Missing,
}

/// <summary> the raw mirror, filled from the CDN on demand so files can be browsed before they are downloaded </summary>
public sealed class AssetStore : IDisposable
{
    private readonly Workspace _workspace;
    private readonly HashedPaths _hashedPaths;
    private readonly DownloadIndex _index;
    private readonly Downloader? _downloader;
    private readonly SemaphoreSlim _fetchSlots = new(8);
    private readonly ConcurrentDictionary<string, Lazy<Task<FetchOutcome>>> _inFlight = new(StringComparer.Ordinal);
    private readonly Timer _saveTimer;
    private int _dirty;

    public AssetStore(Workspace workspace, string assetRoot, bool offline, Action<string> log)
    {
        _workspace = workspace;
        _hashedPaths = HashedPaths.Load(workspace.DataRoot);
        _index = DownloadIndex.Load(workspace.RawRoot);
        _downloader = offline ? null : new Downloader(new DownloadOptions(assetRoot, workspace.RawRoot), _index, log);
        _saveTimer = new Timer(_ => SaveIfDirty(), null, Timeout.Infinite, Timeout.Infinite);
    }

    public bool Offline => _downloader is null;

    public AssetState State(AssetEntry entry)
    {
        if (LocalFile(entry.Path) is not null)
        {
            return AssetState.Local;
        }

        var hashed = _hashedPaths.Apply(entry).CdnPath is not null;
        return _index.TryGet(entry.Path, out var record) && record.Version == entry.Version && record.Missing && (!hashed || record.Hashed)
            ? AssetState.Missing
            : AssetState.Remote;
    }

    /// <summary> the mirrored file for a path, falling back to the .webp twin a <c>--webp</c> download left instead of the .png </summary>
    public string? LocalFile(string assetPath)
    {
        var path = _workspace.RawPath(assetPath);
        if (File.Exists(path))
        {
            return path;
        }

        if (Path.GetExtension(assetPath) == ".png")
        {
            var webp = Path.ChangeExtension(path, ".webp");
            if (File.Exists(webp))
            {
                return webp;
            }
        }

        return null;
    }

    /// <summary> the local file, fetching it first when online and it is absent or its version moved </summary>
    public async Task<string?> ResolveAsync(AssetEntry entry, CancellationToken cancellationToken)
    {
        if (_downloader is null)
        {
            return LocalFile(entry.Path);
        }

        // A .webp twin stands in for its .png, and the index only tracks the name it was downloaded under.
        var local = LocalFile(entry.Path);
        if (local is not null && (IsCurrent(entry) || !local.EndsWith(Path.GetExtension(entry.Path), StringComparison.Ordinal)))
        {
            return local;
        }

        var fetch = _inFlight.GetOrAdd(entry.Path, _ => new Lazy<Task<FetchOutcome>>(() => FetchAsync(entry)));
        try
        {
            await fetch.Value.WaitAsync(cancellationToken);
        }
        finally
        {
            if (fetch.Value.IsCompleted)
            {
                _inFlight.TryRemove(entry.Path, out _);
            }
        }

        return LocalFile(entry.Path);
    }

    private bool IsCurrent(AssetEntry entry) =>
        !_index.TryGet(entry.Path, out var record) || record.Version == entry.Version;

    // Not tied to the request token: a fetch another tab is waiting on should not die with this one.
    private async Task<FetchOutcome> FetchAsync(AssetEntry entry)
    {
        await _fetchSlots.WaitAsync();
        try
        {
            var outcome = await _downloader!.FetchOneAsync(_hashedPaths.Apply(entry), CancellationToken.None);
            if (outcome is FetchOutcome.Downloaded or FetchOutcome.Missing)
            {
                Interlocked.Exchange(ref _dirty, 1);
                _saveTimer.Change(TimeSpan.FromSeconds(15), Timeout.InfiniteTimeSpan);
            }

            return outcome;
        }
        finally
        {
            _fetchSlots.Release();
        }
    }

    public void SaveIfDirty()
    {
        if (Interlocked.Exchange(ref _dirty, 0) == 1)
        {
            _index.Save();
        }
    }

    public void Dispose()
    {
        _saveTimer.Dispose();
        SaveIfDirty();
    }
}
