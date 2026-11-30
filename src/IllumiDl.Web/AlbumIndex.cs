using System.Text.Json.Nodes;
using IllumiDl.Core.Api;

namespace IllumiDl.Web;

public sealed record CharacterProfile(
    string Id,
    string? Name,
    string? DisplayName,
    string? NameKana,
    string? FirstName,
    string? Unit,
    string? UnitId,
    string? BirthDay,
    string? Age,
    string? BloodType,
    string? Height,
    string? Weight,
    string? ThreeSizes,
    string? StarSign,
    string? Place,
    string? Hobby,
    string? Specialty,
    string? Handedness,
    string? CharacterVoice);

public sealed record CardName(string Name, int? Rarity, string? CostumeName, string? Comment);

public sealed record StoryTitle(string Id, string Title, string? Chapter, string Category, string CharacterId, int Order);

/// <summary>
/// names from the raw character albums <c>albums</c> keeps in <c>data/albums</c>: the profile, card titles, story titles and voice titles. The CDN has none of these as text.
/// </summary>
public sealed class AlbumIndex
{
    private AlbumIndex() { }

    public static AlbumIndex Empty { get; } = new();

    public IReadOnlyDictionary<string, CharacterProfile> Characters { get; private init; } = new Dictionary<string, CharacterProfile>();

    public IReadOnlyDictionary<string, CardName> Cards { get; private init; } = new Dictionary<string, CardName>();

    public IReadOnlyDictionary<string, StoryTitle> Stories { get; private init; } = new Dictionary<string, StoryTitle>();

    /// <summary> voice file stem, e.g. <c>mypage_020_01</c>, to its title </summary>
    public IReadOnlyDictionary<string, string> Voices { get; private init; } = new Dictionary<string, string>();

    public bool IsEmpty => Characters.Count == 0;

    public static AlbumIndex Load(string dataRoot, Action<string> log)
    {
        var folder = Path.Combine(dataRoot, AlbumCrawler.AlbumDirectory);
        if (!Directory.Exists(folder))
        {
            return Empty;
        }

        var characters = new Dictionary<string, CharacterProfile>(StringComparer.Ordinal);
        var cards = new Dictionary<string, CardName>(StringComparer.Ordinal);
        var stories = new Dictionary<string, StoryTitle>(StringComparer.Ordinal);
        var voices = new Dictionary<string, string>(StringComparer.Ordinal);

        foreach (var file in Directory.EnumerateFiles(folder, "*.json"))
        {
            JsonNode? album;
            try
            {
                album = JsonNode.Parse(File.ReadAllText(file));
            }
            catch (Exception ex) when (ex is System.Text.Json.JsonException or IOException)
            {
                log($"Skipping album {Path.GetFileName(file)}: {ex.Message}");
                continue;
            }

            if (album is null || Text(album, "id") is not { } rawId)
            {
                continue;
            }

            // The API numbers characters 1..n; the CDN pads them to three digits.
            var id = rawId.PadLeft(3, '0');

            foreach (var list in new[] { "produceIdols", "supportIdols" })
            {
                foreach (var card in Items(album[list]))
                {
                    if (Text(card, "id") is { } cardId && Text(card, "name") is { } name)
                    {
                        cards[cardId] = new CardName(
                            name,
                            card["rarity"] is JsonValue r && r.TryGetValue<int>(out var rarity) ? rarity : null,
                            Text(card, "costumeName"),
                            Text(card, "comment"));
                    }
                }
            }

            var chapters = Items(album["albumCommunicationTitles"])
                .Where(t => Text(t, "albumType") is not null && Text(t, "title") is not null)
                .GroupBy(t => Text(t, "albumType")!)
                .ToDictionary(g => g.Key, g => Text(g.First(), "title")!, StringComparer.Ordinal);

            foreach (var story in Items(album["communications"]))
            {
                if (Text(story, "communicationId") is { } storyId && Text(story, "title") is { } title)
                {
                    var albumType = Text(story, "albumType");
                    stories[storyId] = new StoryTitle(
                        storyId,
                        title,
                        albumType is null ? null : chapters.GetValueOrDefault(albumType),
                        Text(story, "communicationCategory") ?? "",
                        id,
                        stories.Count);
                }
            }

            foreach (var voice in Items(album["voices"]))
            {
                if (Text(voice, "voice") is { } stem && Text(voice, "title") is { } title)
                {
                    voices[stem] = title;
                }
            }

            var unit = album["unit"];
            var bust = Text(album, "bust");
            characters[id] = new CharacterProfile(
                id,
                Text(album, "name"),
                DisplayName(album),
                Text(album, "nameKana")?.Replace('　', ' '),
                Text(album, "firstName"),
                unit is null ? null : Text(unit, "name"),
                unit is null ? null : Text(unit, "id"),
                Text(album, "birthDay"),
                Text(album, "age"),
                Text(album, "bloodType") is { } blood ? blood + "型" : null,
                Text(album, "height") is { } height ? height + "cm" : null,
                Text(album, "weight") is { } weight ? weight + "kg" : null,
                bust is null ? null : $"{bust}/{Text(album, "waist")}/{Text(album, "hip")}",
                Text(album, "starSign"),
                Text(album, "place"),
                Text(album, "hobby"),
                Text(album, "specialty"),
                Text(album, "arm") is { } arm ? arm + "利き" : null,
                Text(album, "characterVoice"));
        }

        return new AlbumIndex { Characters = characters, Cards = cards, Stories = stories, Voices = voices };
    }

    /// <summary> the spaced form cards use, "Family Given", taken from after the 【title】 of the character's card names </summary>
    private static string? DisplayName(JsonNode album)
    {
        var fromCard = Items(album["produceIdols"])
            .Select(c => Text(c, "name"))
            .OfType<string>()
            .Select(n => n[(n.LastIndexOf('】') + 1)..].Trim())
            .FirstOrDefault(n => n.Length > 0);

        return fromCard ?? Text(album, "name");
    }

    private static IEnumerable<JsonNode> Items(JsonNode? node) =>
        node is JsonArray array ? array.OfType<JsonNode>() : [];

    private static string? Text(JsonNode node, string property) =>
        node[property] is JsonValue value && value.ToString() is { Length: > 0 } text ? text : null;
}
