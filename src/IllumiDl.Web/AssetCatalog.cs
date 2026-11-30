using System.Text.RegularExpressions;
using IllumiDl.Core.Catalog;
using IllumiDl.Core.Naming;

namespace IllumiDl.Web;

public sealed record CardInfo(string Id, string Kind, string Rarity, string CharacterId);

public sealed record FolderChild(string Name, int Files);

/// <summary> lookups over the asset map: by path, by folder prefix, and the card and character ids found in it </summary>
public sealed partial class AssetCatalog
{
    private readonly AssetEntry[] _entries;
    private readonly Dictionary<string, AssetEntry> _byPath;

    public AssetCatalog(AssetMap map)
    {
        Version = map.Version;
        TotalSize = map.TotalSize;
        _entries = [.. map.Entries];
        _byPath = _entries.ToDictionary(e => e.Path, StringComparer.Ordinal);

        var cards = new Dictionary<string, CardInfo>(StringComparer.Ordinal);
        var characters = new SortedSet<string>(StringComparer.Ordinal);

        foreach (var entry in _entries)
        {
            if (CardImage().Match(entry.Path) is { Success: true } card)
            {
                var id = card.Groups["id"].Value;
                if (!cards.ContainsKey(id))
                {
                    var kind = card.Groups["group"].Value == "support_idols" ? "support" : "produce";
                    cards[id] = new CardInfo(id, kind, Rarity(id.Substring(1, 2)), NameIndex.CharacterIdOfCard(id));
                }
            }
            else if (CharacterIcon().Match(entry.Path) is { Success: true } character)
            {
                characters.Add(character.Groups["id"].Value);
            }
        }

        Cards = cards.Values.OrderBy(c => c.Id, StringComparer.Ordinal).ToList();
        CharacterIds = [.. characters];
        CategoryCounts = _entries.GroupBy(e => e.Category).ToDictionary(g => g.Key, g => g.Count());
    }

    public int Version { get; }

    public long TotalSize { get; }

    public int Count => _entries.Length;

    public IReadOnlyList<CardInfo> Cards { get; }

    public IReadOnlyList<string> CharacterIds { get; }

    public IReadOnlyDictionary<string, int> CategoryCounts { get; }

    public AssetEntry? Find(string path) => _byPath.GetValueOrDefault(path);

    public CardInfo? FindCard(string id) => Cards.FirstOrDefault(c => c.Id == id);

    /// <summary> entries under a folder, found by binary search since the map is sorted ordinally </summary>
    public IEnumerable<AssetEntry> Under(string prefix)
    {
        var low = 0;
        var high = _entries.Length;
        while (low < high)
        {
            var mid = (low + high) / 2;
            if (string.CompareOrdinal(_entries[mid].Path, prefix) < 0)
            {
                low = mid + 1;
            }
            else
            {
                high = mid;
            }
        }

        for (var i = low; i < _entries.Length && _entries[i].Path.StartsWith(prefix, StringComparison.Ordinal); i++)
        {
            yield return _entries[i];
        }
    }

    /// <summary> one level of the folder tree: the subfolders with their file counts, and the files directly inside </summary>
    public (List<FolderChild> Folders, List<AssetEntry> Files) Children(string folder)
    {
        var prefix = folder.Length == 0 ? "" : folder.TrimEnd('/') + "/";
        var folders = new List<FolderChild>();
        var files = new List<AssetEntry>();
        string? current = null;
        var count = 0;

        foreach (var entry in Under(prefix))
        {
            var rest = entry.Path.AsSpan(prefix.Length);
            var slash = rest.IndexOf('/');
            if (slash < 0)
            {
                files.Add(entry);
                continue;
            }

            var name = rest[..slash].ToString();
            if (name != current)
            {
                if (current is not null)
                {
                    folders.Add(new FolderChild(current, count));
                }

                current = name;
                count = 0;
            }

            count++;
        }

        if (current is not null)
        {
            folders.Add(new FolderChild(current, count));
        }

        return (folders, files);
    }

    public IEnumerable<AssetEntry> Search(AssetFilter filter) => _entries.Where(filter.Matches);

    /// <summary> every file named after the id or kept in a folder named after it </summary>
    public IEnumerable<AssetEntry> Mentioning(string id) =>
        _entries.Where(e => e.Path.Contains(id, StringComparison.Ordinal) && IdBoundary(e.Path, id));

    // Keeps 1040010010 from matching 11040010010 or 10400100101 inside a longer number.
    private static bool IdBoundary(string path, string id)
    {
        for (var index = path.IndexOf(id, StringComparison.Ordinal); index >= 0; index = path.IndexOf(id, index + 1, StringComparison.Ordinal))
        {
            var before = index == 0 ? '/' : path[index - 1];
            var after = index + id.Length >= path.Length ? '/' : path[index + id.Length];
            if (!char.IsDigit(before) && !char.IsDigit(after))
            {
                return true;
            }
        }

        return false;
    }

    // Card ids are type, rarity, character, sequence: 1 04 001 0010.
    private static string Rarity(string code) => code switch
    {
        "01" => "N",
        "02" => "R",
        "03" => "SR",
        "04" => "SSR",
        "05" => "UR",
        _ => code,
    };

    [GeneratedRegex(@"^images/content/(?<group>idols|support_idols)/icon/(?<id>[12]\d{9})\.png$")]
    private static partial Regex CardImage();

    [GeneratedRegex(@"^images/content/characters/icon_circle/(?<id>\d{3})\.png$")]
    private static partial Regex CharacterIcon();
}
