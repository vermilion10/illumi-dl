# illumi-dl

Asset downloader and extractor for a certain browser game. Fan-made, not
affiliated with the game's developers or publishers. Use for research and personal
archival in accordance with the game's terms of service.

It reads the browser client's own asset map, mirrors files from the game CDN,
decrypts the text assets, and sorts everything into per-character, per-card and
per-story folders. No login, game install or third-party data is needed.

## Setup

illumi-dl doesn't include the game's addresses, the platform's cookie name or the
text-asset key, and the repository contains no game assets. Before the first run,
copy `client.example.json` to `%APPDATA%\illumi-dl\client.json` (or next to the
executable) and fill in `siteRoot`, `platformRoot`, `sessionCookie` and `assetKey`.
Without it, every command that needs one of these reports that the file is missing.

## Requirements

- .NET 8 SDK or newer. The tool runs on a newer .NET runtime when 8.0 is not
  installed.

The CDN had no region lock when this was written; requests from a US host worked.

## Usage

```sh
dotnet build IllumiDl.slnx

illumi-dl refresh
illumi-dl list [filters...] [--categories ...] [--stats] [--depth n]
illumi-dl albums [--characters 1,14] [--refresh] [--delay ms]
illumi-dl download [filters...] [--categories ...] [--webp] [--concurrency n] [--dry-run] [--retry-missing]
illumi-dl names
illumi-dl extract [filters...] [--categories ...] [--overwrite] [--concurrency n]
illumi-dl serve [--port n] [--offline] [--lan] [--open]
```

Run `refresh` first and after game updates. It only fetches the asset map chunks
whose version changed.

Filters are case-insensitive substrings; a path must contain all of them.
Categories are the top-level folders: `images`, `sounds`, `spine`, `json`,
`movies`, `ae`, `particles`, `fonts`.

Every command accepts `--data <dir>` (default `data`), `--output <dir>` (default
`output`) and `--asset-root <url>`.

A typical run:

```sh
illumi-dl refresh
illumi-dl download --categories json      # story scripts, needed for names
illumi-dl download 1040010010             # one card: images, spine, movies, voice
illumi-dl extract
```

### download

Files land in `output/raw/` under their logical paths. JSON and atlas files stay
encrypted there; `extract` decrypts them. Re-runs skip files whose version has not
changed, and files the CDN does not serve are recorded so they are not retried
until `--retry-missing`.

`--webp` fetches the `.webp` twin of every `.png`. The default is PNG. Spine
atlases still name `data.png` as their page, so keep PNG if you load the
skeletons in a Spine runtime.

Asset map v442 lists 386,102 files, 35.19 GiB as reported by the manifest:

| Category | Files |
|---|---|
| sounds | 273,121 |
| images | 76,921 |
| spine | 17,163 |
| json | 10,804 |
| movies | 3,352 |
| ae | 2,524 |
| particles | 2,213 |
| fonts | 4 |

All 10,804 JSON files come to 21 MiB and took about 4 minutes at
`--concurrency 16` in one test run.

Some listed files cannot be downloaded without a game session. The client adds a
per-card hash from the logged-in API to those filenames (`<hash>_<id>.jpg`), and
the hash cannot be derived from the id. Without hashes they are reported as missing.
Card art is hit hardest; a HEAD check of every card image in asset map v442 found:

| Folder | Reachable without hashes |
|---|---|
| `images/content/idols/card` | 68 of 546 |
| `images/content/support_idols/card` | 76 of 915 |

Spine models, card voices and story voices were reachable in every sample tried.
Run `albums` first to record the hashes; `download` then fetches these files from
their hashed path. See [albums](#albums).

### albums

Logs in with a platform account and reads every character album, which lists each
card with its hash whether the account owns it or not. It needs the account's
session cookie (`sessionCookie` in `client.json`) in the `ILLUMI_SESSION` environment variable:

1. Open the game in a browser, logged in, past the opening.
2. In DevTools, open a `<platformRoot>/sessions/ping` request and copy the
   session cookie value from its `cookie` request header.
3. Set `ILLUMI_SESSION` to that value and run `illumi-dl albums`.

```sh
illumi-dl albums --characters 1   # one character first
illumi-dl albums                  # the rest; recorded characters are skipped
illumi-dl download
```

The session value is only read from the environment. The tool never prints or
stores it, nor the game token and session ids it gets while logged in. Logging
out of the platform in the browser invalidates it.

Results go to `data/card-hashes.json`, grouped by character: card, costume,
evolution skin and whisper voice ids mapped to their hashes. Each raw album is also
kept as `data/albums/<id>.json`. Albums carry the text the CDN lacks: card names,
the character profile, story titles and voice titles, which `serve` shows in place
of ids. They also record which cards and stories the account has unlocked. Both are
saved after each character, so an interrupted run resumes where it stopped;
`--refresh` reads recorded characters again. Requests go out one at a time, with
`--delay` milliseconds (default 1000) between albums.

The album list in the game leaves out one non-idol character (091) and the
collaboration idols (801 to 804), although their albums can still be read. `albums`
also requests every character in `data/names.json`, and `--characters` accepts ids
the list does not show.

The request codec is the game's own `request_hash` module. `albums` downloads it
from the game site on first use, caches it under `data/client/`, and runs it with
[Jint](https://github.com/sebastienros/jint).

One crawl of a dummy account (asset map v442) recorded 1,440 of the 1,461 card ids
in the file list. The other 21 belong to characters without an album page (the
`8xx` collaboration characters and Hazuki). 36 of the 42 whisper voice files have a
hash; the `...000.m4a` file of each whisper set is not referenced by any album.

### names

Character folders are named from the game's own story scripts: each line carries
`charId`, a romanized `charLabel`, and the `speaker` name. `names` prints the
table and caches it in `data/names.json`; `extract` rebuilds it whenever scripts
are mirrored. Without scripts, folders use bare ids.

Card ids encode the character: `1 04 001 0010` is type (1 produce, 2 support),
rarity, character id and sequence.

### extract

Offline. Reads `output/raw/`, decrypts JSON and atlas files, and copies the rest.

### serve

Starts a local web viewer at `http://localhost:5180/` over the asset map and the
raw mirror. It needs only `refresh` to have run: a file that is not in the mirror
is fetched from the CDN the first time it is opened and saved to `output/raw/`, so
`download` later skips it.

- **Idols**: every character by unit, with their profile, produce and support
  cards, stories grouped by chapter, character images, Spine models and voice lines.
- **Card pages**: the card's name and title plate, its card and fes art side by
  side, every Spine model for the card (stand, costume, chibi), card movies, voices
  and the stories its voice lines belong to.
- **Spine viewer**: animation, skin and speed selection, pan and zoom, background
  choice, and a PNG export of the current frame. The game's skeletons are Spine
  3.6, which the viewer renders with the official Spine 3.6 WebGL runtime.
- **Story player**: plays a story script as the game stages it: backgrounds,
  foregrounds and stills, Spine characters animated from the script, the text frame,
  choices that follow their branches, and the background music, sound effects and
  voices, with an auto mode. A transcript view lists the dialogue with a play button
  for each voiced line.
- **Business card**: builds the producer business card (名刺) from the game's card
  art, title badges, fes grade medals, rank emblems and record icons. Each section
  can be shown or hidden as on the game's card edit screen. Text uses the game's own
  fonts (Humming and UD Kakugo, fetched from the CDN like any other asset), and the
  layout matches the game's export pixel for pixel at 800×450. The result exports as
  a 1136×640 PNG.
- **Browse and search**: the full folder tree and substring search over every
  path, with previews for images, audio, video, and decrypted JSON and atlas text.

Card art that needs a card hash shows as "needs hash" until `albums` has recorded
it. `--offline` serves only what is already mirrored and never contacts the CDN,
so it runs without the CDN address; story scripts and other encrypted text still
need the asset key from `client.json`.
`--lan` listens on every network interface so other devices can open the viewer;
there is no authentication, so use it only on a trusted network.

Names, units, birthdays, card names and story titles come from the albums that
`albums` saves. Without them the viewer falls back to names read from the story
scripts, and shows ids elsewhere. Titles of a card's own story events and of title
badges are not in the albums, so those still show as ids.

The Spine runtime in `src/IllumiDl.Web/wwwroot/vendor/` is distributed under
the [Spine Runtimes License](https://esotericsoftware.com/spine-runtimes-license).

## Output

```text
output/
├── raw/                                  # CDN mirror under logical paths
├── idols/
│   └── 001_mano/
│       └── 1040010010/                   # card.jpg, icon.png, card.mp4, ...
│           ├── spine/<kind>/             # data.json, data.atlas, data.png
│           └── voice/                    # gasha.m4a, awake_step_*.m4a, ...
├── support_idols/
│   └── 001_mano/2030010010/              # card.jpg, card_s.png, ...
├── characters/
│   └── 001_mano/                         # icons, sign, spine/, voice/
├── scenarios/
│   └── <type>/<id>/                      # script.json, script.txt, voice/
└── other/                                # everything without a rule, decrypted
```

Awake cards reuse their base card id, so their files share its folder with an
`awake_` prefix.

`script.txt` is a readable transcript: one `speaker: line` per entry, choices
marked with `>`, and the matching `voice/<id>.m4a` file when the line is voiced.

## How the CDN works

Assets live at `<siteRoot>/assets/`. The client's
`resource_hash` WebAssembly module handles filenames and text decryption, and
this tool reimplements both in C#.

Filenames:

```text
sha256(stem[0] + stem[^1] + "/assets/" + path)       # hex, lowercase
```

`stem` is the filename without extension. `.m4a`, `.mp4` and `.mp3` keep their
extension after the hash; everything else is the bare hash. The version from the
asset map goes in `?v=`.

Text assets (`.json`, `.atlas`) are XORed with a 54-byte key embedded in the
module and then gzipped with the trailer cut off. Images, audio, video and fonts
are served as-is.

The asset map manifest is at `asset-map-` + the hash of `asset-map.json`,
fetched without `?v=`. In v442 it names 129 chunks (`asset-map-chunk-N.json`),
each an encrypted `path -> version` object of about 3,000 entries.

A path the CDN does not have returns the game's HTML page with status 200, not a
404, so the tool checks the content type.
