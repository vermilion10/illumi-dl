import { mountSpine } from "./spine.js";
import { mountStoryPlayer } from "./story-player.js";
import { businessCardPage } from "./business-card.js";
import {
  api, basename, dirname, el, extension, fileUrl, formatBytes, isAudio, isImage, isText, isVideo, number,
} from "./util.js";

const view = document.getElementById("view");
const player = document.getElementById("player");
const PAGE = 200;

let cleanup = [];
let summary = null;
let characterCache = null;

// ---------- routing ----------

const routes = [
  [/^$/, home],
  [/^character\/(\d+)$/, characterPage],
  [/^card\/(\d+)$/, cardPage],
  [/^browse\/?(.*)$/, browsePage],
  [/^search$/, searchPage],
  [/^story\/(.+)$/, storyPage],
  [/^business-card$/, () => businessCardPage(view, fill)],
  [/^pcard$/, () => { location.replace("#/business-card"); }],
];

async function route() {
  for (const dispose of cleanup) dispose();
  cleanup = [];
  stopAudio();

  const [hash, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const params = new URLSearchParams(query);
  const path = decodeURIComponent(hash);

  const section = /^(browse\/json|story\/)/.test(path) ? "stories"
    : path === "business-card" ? "business-card"
    : path.startsWith("browse") ? "browse"
      : path === "" || /^(character|card)/.test(path) ? "home" : "";
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === section) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }

  document.getElementById("search-input").value = path === "search" ? params.get("q") ?? "" : "";

  for (const [pattern, render] of routes) {
    const match = path.match(pattern);
    if (!match) continue;
    fill(view, el("p", { class: "muted" }, "Loading"));
    try {
      await render(match, params);
    } catch (error) {
      fill(view, el("h1", {}, "Something went wrong"), el("p", { class: "notice" }, error.message));
    }
    window.scrollTo(0, 0);
    return;
  }

  fill(view, el("h1", {}, "Not found"), el("p", {}, el("a", { href: "#/" }, "Back to the idol list")));
}

window.addEventListener("hashchange", route);

document.getElementById("search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const q = document.getElementById("search-input").value.trim();
  if (q) location.hash = "#/search?q=" + encodeURIComponent(q);
});

document.getElementById("theme-toggle").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("theme", next);
});

// ---------- shared pieces ----------

/** replaceChildren that skips null and false, so optional sections can be written inline */
function fill(node, ...children) {
  node.replaceChildren(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
}

// A name read from only a few scripts can be a masked speaker such as "？？？"; the label is safer then.
const characterName = (c) =>
  (c?.name && !/^[?？\s]+$/.test(c.name) ? c.name : null) ?? c?.label ?? `Character ${c?.id}`;

async function characters() {
  characterCache ??= await api("/api/characters");
  return characterCache;
}

let titleCache = null;

/** Card, story and voice titles from the saved character albums; empty until `albums` has run. */
async function titles() {
  titleCache ??= await api("/api/titles").catch(() => ({ stories: {}, voices: {}, cards: {}, hasAlbums: false }));
  return titleCache;
}

const storyId = (path) => basename(path).replace(/\.json$/, "");

/** 【Title】Name → Title */
const cardTitle = (name) => name?.match(/【(.+?)】/)?.[1] ?? null;

/** An <img> that marks its tile when the file cannot be served, and tries fallbacks in order first. */
function image(paths, attributes = {}) {
  const queue = [...paths];
  const node = el("img", { loading: "lazy", decoding: "async", alt: attributes.alt ?? "", ...attributes });
  node.addEventListener("error", () => {
    if (queue.length) node.src = fileUrl(queue.shift());
    else node.closest(".tile, [data-host]")?.classList.add("broken");
  });
  node.src = fileUrl(queue.shift());
  return node;
}

function fileTile(file, label = basename(file.path), sub = null) {
  const thumb = isImage(file.path) && file.state !== "missing"
    ? image([file.path])
    : el("span", { class: "type" }, file.state === "missing" ? "" : extension(file.path) || "file");

  return el("button", {
    class: `tile state-${file.state}`,
    type: "button",
    title: file.path,
    onclick: () => openPreview(file.path),
  }, el("div", { class: "thumb" }, thumb), el("div", { class: "label" }, label, sub ? el("small", {}, sub) : null));
}

function cardTile(card) {
  const group = card.kind === "support" ? "support_idols" : "idols";
  const short = cardTitle(card.name);
  return el("a", { class: "tile", href: `#/card/${card.id}`, title: card.name ? `${card.name} (${card.id})` : card.id },
    el("div", { class: "thumb" }, image([`images/content/${group}/icon/${card.id}.png`])),
    el("span", { class: "rarity" }, card.rarity),
    el("div", { class: short ? "label" : "label mono" }, short ?? card.id));
}

/** A list of voice files sharing one audio element; clicking a playing row stops it. */
function voiceList(files, labelOf = (f) => f.title ?? basename(f.path)) {
  return el("div", { class: "voices" }, files.map((file) => el("button", {
    class: "voice",
    type: "button",
    title: file.path,
    onclick: (event) => toggleAudio(file.path, event.currentTarget),
  }, el("span", { class: "glyph", "aria-hidden": "true" }, "▶"), el("span", { class: "file" }, labelOf(file)))));
}

let playingRow = null;

function toggleAudio(path, row, onEnded = null) {
  if (playingRow === row && !player.paused) {
    stopAudio();
    return;
  }

  stopAudio();
  playingRow = row;
  row?.classList.add("playing");
  row?.classList.remove("failed");
  player.src = fileUrl(path);
  player.onended = () => { stopAudio(); onEnded?.(); };
  player.onerror = () => { row?.classList.add("failed"); stopAudio(); onEnded?.(); };
  player.play().catch(() => {});
}

function stopAudio() {
  player.pause();
  player.onended = null;
  player.onerror = null;
  playingRow?.classList.remove("playing");
  playingRow = null;
}

function section(title, count, ...content) {
  return [el("h2", {}, title, count === null ? null : el("span", { class: "count" }, number(count))), ...content];
}

function spineSection(sets) {
  if (!sets.length) return [];
  return section("Spine", null, spinePanel(sets));
}

/** Groups image files by their folder name, e.g. card, icon, stand, so the kinds read as labels. */
function imageTiles(files) {
  return el("div", { class: "tiles" }, files.map((file) => fileTile(file, dirname(file.path).split("/").pop(), basename(file.path))));
}

/**
 * shadcn-style tabs. Each panel renders on first open and is kept, so a Spine model is not reloaded when
 * switching back to it. Empty tabs are left out.
 */
function tabs(items) {
  const visible = items.filter((item) => item.count === null || item.count > 0);
  if (!visible.length) return null;

  const panels = new Map();
  const host = el("div");
  const list = el("div", { class: "tabs-list", role: "tablist" });

  const open = (item, trigger) => {
    for (const other of list.children) other.setAttribute("aria-selected", "false");
    trigger.setAttribute("aria-selected", "true");
    if (!panels.has(item)) {
      const panel = el("div", { role: "tabpanel" });
      fill(panel, item.render());
      panels.set(item, panel);
      host.append(panel);
    }

    for (const [key, panel] of panels) panel.hidden = key !== item;
  };

  for (const item of visible) {
    const trigger = el("button", {
      class: "tabs-trigger",
      type: "button",
      role: "tab",
      "aria-selected": "false",
      onclick: () => open(item, trigger),
    }, item.label, item.count === null ? null : el("span", { class: "count" }, number(item.count)));
    list.append(trigger);
  }

  queueMicrotask(() => open(visible[0], list.children[0]));
  return el("div", {}, list, host);
}

function spinePanel(sets) {
  const holder = el("div");
  queueMicrotask(() => cleanup.push(mountSpine(holder, sets)));
  return holder;
}

function moviesPanel(movies) {
  return el("div", { class: "movies" }, movies.map((m) => el("figure", {},
    el("video", { src: fileUrl(m.path), controls: true, preload: "none", playsinline: true }),
    el("figcaption", {}, dirname(m.path).split("/").pop()))));
}

function card(title, description, ...content) {
  return el("section", { class: "card" },
    el("div", { class: "card-header" },
      el("h3", { class: "card-title" }, title),
      description ? el("p", { class: "card-description" }, description) : null),
    el("div", { class: "card-content" }, content));
}

function facts(rows) {
  return el("dl", { class: "facts" }, rows.filter(Boolean).flatMap(([term, value]) => [el("dt", {}, term), el("dd", {}, value)]));
}

const portrait = (id) => [`images/content/characters/icon_phone/${id}.png`, `images/content/characters/icon_circle/${id}.png`];

// ---------- pages ----------

async function home(_, params) {
  summary ??= await api("/api/summary");
  const list = await characters();
  const named = list.filter((c) => c.name || c.label).length >= list.length / 2;
  const hasUnits = list.some((c) => c.unit);

  // Units in the order the game numbers them, then characters without an album (collaborations).
  const units = [...new Map(list.filter((c) => c.unit).sort((a, b) => Number(a.unitId) - Number(b.unitId))
    .map((c) => [c.unit, c.unit])).keys()];
  const current = params.get("unit");
  const shown = current ? list.filter((c) => (current === "other" ? !c.unit : c.unit === current)) : list;
  const others = list.some((c) => !c.unit);

  const unitLink = (value, label) => el("a", {
    class: "tabs-trigger",
    href: value ? `#/?unit=${encodeURIComponent(value)}` : "#/",
    "aria-selected": String((current ?? "") === (value ?? "")),
  }, label);

  fill(view,
    el("h1", {}, "Idols"),
    el("p", { class: "lede" },
      `Asset map v${summary.version}: ${number(summary.files)} files, ${formatBytes(summary.totalSize)} as listed, ${number(summary.cards)} cards. `,
      summary.offline
        ? "Offline: only files in the raw mirror open."
        : "Files not in the raw mirror are fetched from the CDN when you open them."),
    named ? null : el("p", { class: "notice" },
      "Names, units and birthdays come from the character albums. Run ",
      el("code", {}, "illumi-dl albums"),
      " and restart the viewer to see them."),
    hasUnits ? el("nav", { class: "tabs-list", "aria-label": "Units" },
      unitLink(null, "All"), units.map((u) => unitLink(u, u)), others ? unitLink("other", "Other") : null) : null,
    el("div", { class: "idols" }, shown.map((c) => el("a", { class: "card idol", href: `#/character/${c.id}` },
      image(portrait(c.id), { alt: "" }),
      el("div", {},
        el("div", { class: "name" }, characterName(c)),
        el("div", { class: "meta" }, c.birthDay ?? `${c.produce} produce · ${c.support} support`))))),
  );
}

async function characterPage([, id]) {
  const data = await api(`/api/characters/${id}`);
  const produce = data.cards.filter((c) => c.kind === "produce");
  const support = data.cards.filter((c) => c.kind === "support");
  const p = data.profile;

  // Stories grouped under the album's chapter names, in album order.
  const chapters = new Map();
  for (const story of data.stories) {
    const key = story.chapter ?? "Other";
    if (!chapters.has(key)) chapters.set(key, []);
    chapters.get(key).push(story);
  }

  const storiesPanel = () => el("div", { class: "chapters" }, [...chapters].map(([chapter, stories]) => el("section", { class: "chapter" },
    el("h3", { class: "chapter-title" }, chapter, el("span", { class: "count" }, number(stories.length))),
    el("div", { class: "story-list" }, stories.map((s) => s.path
      ? el("a", { class: "story-link", href: `#/story/${s.path}` }, el("span", {}, s.title), el("span", { class: "mono muted" }, s.id))
      : el("span", { class: "story-link unavailable", title: "No script for this story in the asset map" },
        el("span", {}, s.title), el("span", { class: "mono muted" }, s.id)))))));

  fill(view,
    el("div", { class: "breadcrumbs" }, el("a", { href: "#/" }, "Idols"), " / ", characterName(data)),
    el("div", { class: "two-col" },
      el("div", {},
        el("h1", {}, characterName(data)),
        p?.nameKana ? el("p", { class: "lede" }, p.nameKana) : el("p", { class: "lede" }),
        tabs([
          { label: "Produce", count: produce.length, render: () => el("div", { class: "tiles cards" }, produce.map(cardTile)) },
          { label: "Support", count: support.length, render: () => el("div", { class: "tiles cards" }, support.map(cardTile)) },
          { label: "Stories", count: data.stories.length, render: storiesPanel },
          { label: "Spine", count: data.spine.length, render: () => spinePanel(data.spine) },
          { label: "Voices", count: data.voices.length, render: () => voiceList(data.voices) },
          { label: "Images", count: data.images.length, render: () => imageTiles(data.images) },
        ])),
      el("div", { class: "stack" },
        el("section", { class: "card profile" },
          el("div", { class: "portrait" }, image([`images/content/characters/official/${id}.png`, ...portrait(id)], { alt: characterName(data) })),
          el("div", { class: "card-content" }, facts([
            ["Name", p?.name ?? characterName(data)],
            p?.nameKana ? ["Kana", p.nameKana] : null,
            p?.unit ? ["Unit", p.unit] : null,
            p?.age ? ["Age", p.age] : null,
            p?.birthDay ? ["Birthday", p.birthDay] : null,
            p?.starSign ? ["Star sign", p.starSign] : null,
            p?.bloodType ? ["Blood type", p.bloodType] : null,
            p?.height ? ["Height", p.height] : null,
            p?.weight ? ["Weight", p.weight] : null,
            p?.threeSizes ? ["Three sizes", p.threeSizes] : null,
            p?.place ? ["Hometown", p.place] : null,
            p?.handedness ? ["Handedness", p.handedness] : null,
            p?.hobby ? ["Hobby", p.hobby] : null,
            p?.specialty ? ["Specialty", p.specialty] : null,
            p?.characterVoice ? ["CV", p.characterVoice] : null,
            ["ID", el("span", { class: "mono" }, id)],
          ]))),
        el("section", { class: "card" },
          el("div", { class: "card-content" }, image([`images/content/characters/sign/${id}.png`], { class: "signature", alt: "Signature" }))))),
  );
}

async function cardPage([, id]) {
  const [data, names] = await Promise.all([api(`/api/cards/${id}`), titles()]);
  const { card: info, character } = data;
  const group = info.kind === "support" ? "support_idols" : "idols";
  const has = (kind) => data.images.some((f) => f.path.startsWith(`images/content/${group}/${kind}/${id}.`));
  const path = (kind, ext) => `images/content/${group}/${kind}/${id}.${ext}`;
  const fullName = info.name ?? characterName(character);

  // The card and fes illustrations side by side, as fan galleries show them; support cards have only the first.
  const arts = [
    ["Card art", path("card", "jpg")],
    has("fes_card") ? ["Fes art", path("fes_card", "jpg")] : null,
  ].filter(Boolean);

  const artFigure = ([caption, file]) => el("figure", {},
    el("button", {
      type: "button",
      "data-host": "",
      onclick: (event) => { if (!event.currentTarget.classList.contains("broken")) openPreview(file); },
    }, image([file], { alt: caption, loading: "eager" })),
    el("figcaption", {}, caption));

  const faces = [
    ["card_s", "png", "Card"],
    ["fes_card_s", "png", "Fes"],
    ["costume_stand", "png", "Costume"],
    ["concert_card", "png", "Concert"],
  ].filter(([kind]) => has(kind));

  // The game's own title plate; the text name from the album stays as the heading for search and copy.
  const plate = image([path("name", "png")], { class: "card-title-plate", alt: fullName, loading: "eager" });
  plate.addEventListener("error", () => plate.remove());

  const total = data.images.length + data.movies.length + data.voices.length + data.spine.length;
  const storyLabel = (p) => names.stories[storyId(p)]?.title ?? p.replace(/^json\//, "").replace(/\.json$/, "");

  fill(view,
    el("div", { class: "breadcrumbs" },
      el("a", { href: "#/" }, "Idols"), " / ",
      el("a", { href: `#/character/${character.id}` }, characterName(character)), " / ", cardTitle(info.name) ?? id),
    el("div", { class: "two-col" },
      el("div", { class: "stack" },
        plate,
        el("h1", {}, fullName),
        el("div", { class: "badges" },
          el("span", { class: "badge solid" }, info.rarity),
          el("span", { class: "badge" }, info.kind === "support" ? "Support" : "Produce"),
          el("span", { class: "badge mono" }, id)),
        el("section", { class: "card" }, el("div", { class: "card-content" }, el("div", { class: "art-pair" }, arts.map(artFigure)))),
        tabs([
          { label: "Spine", count: data.spine.length, render: () => spinePanel(data.spine) },
          { label: "Movies", count: data.movies.length, render: () => moviesPanel(data.movies) },
          { label: "Voices", count: data.voices.length, render: () => voiceList(data.voices, (f) => f.title ?? f.path.replace(/^sounds\/voice\//, "")) },
          {
            label: "Stories",
            count: data.stories.length,
            render: () => el("div", { class: "story-list" }, data.stories.map((p) =>
              el("a", { class: "story-link", href: `#/story/${p}` }, el("span", {}, storyLabel(p)), el("span", { class: "mono muted" }, storyId(p))))),
          },
          { label: "All images", count: data.images.length, render: () => imageTiles(data.images) },
        ])),
      el("div", { class: "stack" },
        card("Details", null, facts([
          ["Idol", el("a", { class: "character-link", href: `#/character/${character.id}` },
            image(portrait(character.id), { alt: "" }), characterName(character))],
          info.name ? ["Card", fullName] : null,
          info.costumeName ? ["Costume", info.costumeName] : null,
          ["Card ID", el("span", { class: "mono" }, id)],
          ["Type", info.kind === "support" ? "Support idol" : "Produce idol"],
          ["Rarity", info.rarity],
          ["Files", number(total)],
        ])),
        faces.length ? card("Card faces", "Smaller cuts the game uses in lists and lives.",
          el("div", { class: "mini-art" }, faces.map(([kind, ext, label]) => el("div", {},
            el("button", { type: "button", "data-host": "", onclick: () => openPreview(path(kind, ext)) }, image([path(kind, ext)], { alt: label })),
            el("div", { class: "caption" }, label))))) : null)),
  );
}

async function browsePage([, rawPath], params) {
  const path = rawPath.replace(/\/$/, "");
  const offset = Number(params.get("offset") ?? 0);
  const data = await api(`/api/browse?path=${encodeURIComponent(path)}&offset=${offset}&limit=${PAGE}`);
  const parts = path ? path.split("/") : [];

  const crumbs = [el("a", { href: "#/browse/" }, "assets")];
  parts.forEach((part, index) => {
    crumbs.push(" / ");
    crumbs.push(index === parts.length - 1 ? part : el("a", { href: `#/browse/${parts.slice(0, index + 1).join("/")}` }, part));
  });

  const spineSet = spineSetIn(path, data.files);
  // Story scripts read better as a titled list than as tiles of ids.
  const names = path.startsWith("json") ? await titles() : null;
  const isStories = names && data.files.length > 0 && data.files.every((f) => f.path.endsWith(".json"));
  const files = isStories
    ? el("div", { class: "story-list" }, data.files.map((f) => {
      const story = names.stories[storyId(f.path)];
      return el("a", { class: "story-link", href: `#/story/${f.path}` },
        el("span", {}, story?.title ?? storyId(f.path)),
        el("span", { class: "mono muted" }, story?.chapter ? `${story.chapter} · ${storyId(f.path)}` : storyId(f.path)));
    }))
    : el("div", { class: "tiles" }, data.files.map((f) => fileTile(f)));
  const audio = data.files.filter((f) => isAudio(f.path));
  const showVoices = audio.length > 0 && audio.length === data.files.length;

  fill(view, 
    el("h1", {}, parts.at(-1) ?? "All assets"),
    el("div", { class: "breadcrumbs" }, crumbs),
    data.folders.length ? el("div", { class: "folders" }, data.folders.map((f) =>
      el("a", { class: "folder", href: `#/browse/${path ? path + "/" : ""}${f.name}` }, el("span", {}, f.name), el("span", {}, number(f.files))))) : null,
    ...(spineSet ? spineSection([spineSet]) : []),
    data.totalFiles ? el("h2", {}, "Files", el("span", { class: "count" }, number(data.totalFiles))) : null,
    showVoices ? voiceList(data.files) : data.totalFiles ? files : null,
    pager(data.totalFiles, offset, (next) => `#/browse/${path}?offset=${next}`),
  );
}

function spineSetIn(folder, files) {
  if (!folder.startsWith("spine/")) return null;
  const skeleton = files.find((f) => /\.(json|skel)$/.test(f.path))?.path;
  const atlas = files.find((f) => f.path.endsWith(".atlas"))?.path;
  return skeleton && atlas ? { kind: folder.split("/").at(-2), folder, skeleton, atlas } : null;
}

function pager(total, offset, href) {
  if (total <= PAGE) return null;
  const end = Math.min(total, offset + PAGE);
  return el("div", { class: "more" },
    el("span", { class: "muted" }, `${number(offset + 1)}–${number(end)} of ${number(total)} `),
    offset > 0 ? el("a", { class: "button", href: href(Math.max(0, offset - PAGE)) }, "Previous") : null, " ",
    end < total ? el("a", { class: "button", href: href(end) }, "Next") : null);
}

async function searchPage(_, params) {
  const q = params.get("q") ?? "";
  const offset = Number(params.get("offset") ?? 0);
  const data = await api(`/api/search?q=${encodeURIComponent(q)}&offset=${offset}&limit=${PAGE}`);
  const media = data.files.every((f) => isAudio(f.path));

  fill(view, 
    el("h1", {}, `Search: ${q}`),
    el("p", { class: "lede" }, data.total
      ? `${number(data.total)} paths contain every term.`
      : "No paths contain every term. Terms are matched as substrings, so try fewer or shorter ones."),
    data.total && media ? voiceList(data.files, (f) => f.path) : null,
    data.total && !media ? el("div", { class: "tiles" }, data.files.map((f) => fileTile(f, basename(f.path), dirname(f.path)))) : null,
    pager(data.total, offset, (next) => `#/search?q=${encodeURIComponent(q)}&offset=${next}`),
  );
}

async function storyPage([, path]) {
  const response = await fetch(fileUrl(path));
  if (!response.ok) throw new Error(`${path} is not available (${response.status}).`);
  const script = await response.json();
  const [names, people] = await Promise.all([titles(), characters()]);
  const story = names.stories[storyId(path)];
  const speakerOf = people.find((c) => c.id === story?.characterId);
  if (!Array.isArray(script)) throw new Error(`${path} is not a story script.`);

  const lines = [];
  const body = [];
  let lastBg = null;

  for (const step of script) {
    if (step.bg && step.bg !== lastBg && step.bg !== "fade_out") {
      lastBg = step.bg;
      body.push(el("figure", { class: "scene" },
        image([`images/event/bg/${step.bg}.jpg`], { alt: `Background ${step.bg}` }),
        el("figcaption", {}, `bg ${step.bg}${step.bgm && step.bgm !== "fade_out" ? ` · bgm ${step.bgm}` : ""}`)));
    }

    if (step.text) {
      const voice = step.voice ? `sounds/voice/events/${step.voice}.m4a` : null;
      const row = el("div", { class: "line" },
        el("div", { class: "speaker" }, step.speaker && step.speaker !== "off" ? step.speaker : ""),
        el("div", { class: "text" }, step.text.replace(/\r\n/g, "\n")),
        voice ? el("button", { class: "play", type: "button", "aria-label": "Play line", onclick: () => toggleAudio(voice, row) }, "▶") : el("span"));
      lines.push({ row, voice });
      body.push(row);
    }

    if (step.select) body.push(el("div", { class: "choice" }, "› " + step.select.replace(/\r\n/g, " ")));
  }

  // Reading mode: play each voiced line in turn and keep it on screen.
  let reading = false;
  const readButton = el("button", { class: "button", type: "button", onclick: () => (reading ? stopReading() : readFrom(0)) }, "Play voices");

  function readFrom(index) {
    const next = lines.findIndex((line, i) => i >= index && line.voice);
    if (next < 0) return stopReading();
    reading = true;
    readButton.textContent = "Stop";
    for (const line of lines) line.row.classList.remove("current");
    const line = lines[next];
    line.row.classList.add("current");
    line.row.scrollIntoView({ block: "center", behavior: "smooth" });
    toggleAudio(line.voice, line.row, () => { if (reading) readFrom(next + 1); });
  }

  function stopReading() {
    reading = false;
    readButton.textContent = "Play voices";
    for (const line of lines) line.row.classList.remove("current");
    stopAudio();
  }

  cleanup.push(() => { reading = false; });

  const staged = script.some((step) => step.charLabel || step.bg);

  fill(view,
    el("div", { class: "breadcrumbs" }, el("a", { href: `#/browse/${dirname(path)}` }, dirname(path)), " / ", basename(path)),
    el("div", { class: "story-page" },
      el("h1", {}, story?.title ?? storyId(path)),
      el("p", { class: "lede" },
        speakerOf ? [el("a", { href: `#/character/${speakerOf.id}` }, characterName(speakerOf)), " · "] : null,
        story?.chapter ? `${story.chapter} · ` : null,
        el("span", { class: "mono" }, storyId(path)), ` · ${lines.length} lines · `,
        el("a", { href: fileUrl(path) + "?download" }, "Save JSON")),
      tabs([
        {
          label: "Player",
          count: staged ? null : 0,
          render: () => {
            const holder = el("div");
            queueMicrotask(() => cleanup.push(mountStoryPlayer(holder, script)));
            return holder;
          },
        },
        {
          label: "Transcript",
          count: null,
          render: () => el("div", { class: "story" },
            el("div", { class: "story-toolbar" }, lines.some((l) => l.voice) ? readButton : null),
            lines.length ? body : el("p", { class: "notice" }, "This script has no dialogue lines.")),
        },
      ])),
  );
}

// ---------- preview dialog ----------

const dialog = document.getElementById("preview");
const previewBody = document.getElementById("preview-body");
let previewCleanup = null;

document.getElementById("preview-close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
dialog.addEventListener("close", () => {
  previewCleanup?.();
  previewCleanup = null;
  fill(previewBody, );
});

async function openPreview(path) {
  document.getElementById("preview-path").textContent = path;
  document.getElementById("preview-download").href = fileUrl(path) + "?download";
  fill(previewBody, el("p", { class: "muted" }, "Loading"));
  dialog.showModal();

  const notServed = () => el("p", { class: "notice" },
    "The CDN does not serve this file without its card hash, or it is not in the mirror while offline.");

  if (isImage(path)) {
    const img = el("img", { src: fileUrl(path), alt: basename(path) });
    img.addEventListener("error", () => fill(previewBody, notServed()));
    fill(previewBody, img);
  } else if (isAudio(path)) {
    const audio = el("audio", { src: fileUrl(path), controls: true, autoplay: true });
    audio.addEventListener("error", () => fill(previewBody, notServed()));
    fill(previewBody, audio);
    stopAudio();
  } else if (isVideo(path)) {
    const video = el("video", { src: fileUrl(path), controls: true, autoplay: true, playsinline: true });
    video.addEventListener("error", () => fill(previewBody, notServed()));
    fill(previewBody, video);
  } else if (isText(path)) {
    const response = await fetch(fileUrl(path));
    if (!response.ok) return fill(previewBody, notServed());
    let text = await response.text();
    if (extension(path) === "json") {
      try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* shown as served */ }
    }

    const isStory = path.startsWith("json/") && text.trimStart().startsWith("[");
    fill(previewBody, 
      isStory ? el("p", {}, el("a", { class: "button", href: `#/story/${path}`, onclick: () => dialog.close() }, "Read as story")) : null,
      el("pre", {}, text.length > 400_000 ? text.slice(0, 400_000) + "\n…" : text));
  } else {
    fill(previewBody, el("p", { class: "muted" }, "No preview for this file type. Use Save to keep it."));
  }
}

route();
