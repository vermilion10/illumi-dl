// Business card (名刺) maker: composes the in-game producer business card from the game's own parts on a canvas.
import { api, el, fileUrl, number } from "./util.js";

// Positions are measured on an 800×450 export of the game's card and drawn at the card art's native 1136 width.
// The game lays the card out in 800×450 space with its UI sprites at their native pixel size.
const CARD_W = 800;
const CARD_H = 450;
const FALLBACK = `"Hiragino Maru Gothic ProN", "Yu Gothic UI", "Meiryo", system-ui, sans-serif`;
// The game's own fonts, each split in two glyph subsets: Humming for the producer name, UD Kakugo for the rest.
const HUMMING = `"Humming 1", "Humming 2", ${FALLBACK}`;
const KAKUGO = `"Kakugo 1", "Kakugo 2", ${FALLBACK}`;
const FONT_FILES = [
  ["Humming 1", "fonts/primula-HummingStd-E-1.woff2"],
  ["Humming 2", "fonts/primula-HummingStd-E-2.woff2"],
  ["Kakugo 1", "fonts/primula-UDKakugo_SmallPr6-B-1.woff2"],
  ["Kakugo 2", "fonts/primula-UDKakugo_SmallPr6-B-2.woff2"],
];
const INK = "#4d4852";
const PLATE = "#615466";

let fontsReady;

/** Loads the game fonts once; a missing file just leaves the fallback fonts in place. */
function loadFonts() {
  fontsReady ??= Promise.all(FONT_FILES.map(async ([family, path]) => {
    try {
      const face = new FontFace(family, `url(${fileUrl(path)})`);
      document.fonts.add(await face.load());
    } catch {
      // Not mirrored and offline: the fallback stack takes over.
    }
  }));
  return fontsReady;
}

const RANKS = ["F", "E", "D", "C", "B", "A", "S", "SS", "S+", "S++"];

// The items the game's card edit screen switches on and off, in its order.
const SECTIONS = [
  ["name", "Producer name"],
  ["title", "Title"],
  ["comment", "Introduction"],
  ["unitRank", "Fes unit rank"],
  ["fans", "Fan count"],
  ["grade", "Highest grade"],
  ["trophies", "Grade fes trophies"],
  ["stage", "283 stage results"],
];

const DEFAULTS = {
  cardId: "1040200110",
  art: "card",
  name: "Producer",
  comment: "P",
  titleId: "",
  fesGrade: 4,
  rank: "S+",
  stars: 1,
  trophyYear: "2026",
  trophies: [0, 0, 0],
  stage: [0, 0, 0],
  fanLabel: "",
  fans: 0,
  show: Object.fromEntries(SECTIONS.map(([key]) => [key, true])),
  backdrop: false,
};

const images = new Map();
const sheets = new Map();

function loadImage(path) {
  if (!images.has(path)) {
    images.set(path, new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = fileUrl(path);
    }));
  }

  return images.get(path);
}

/** A TexturePacker sheet: the decrypted frame table beside its image. */
function loadSheet(base) {
  if (!sheets.has(base)) {
    sheets.set(base, Promise.all([api(fileUrl(`${base}.json`)), loadImage(`${base}.png`)])
      .then(([json, image]) => (image ? { frames: json.frames, image } : null))
      .catch(() => null));
  }

  return sheets.get(base);
}

/** Size of a frame as the game lays it out, before trimming. */
function frameSize(sheet, name) {
  const entry = sheet?.frames?.[name];
  return entry ? (entry.sourceSize ?? { w: entry.frame.w, h: entry.frame.h }) : null;
}

/** Draws a frame scaled to `width`, top-left at (x, y), undoing TexturePacker's rotation and trim. */
function drawFrame(ctx, sheet, name, x, y, width) {
  const entry = sheet?.frames?.[name];
  const size = frameSize(sheet, name);
  if (!entry || !size) return 0;
  const scale = width / size.w;
  const { frame, rotated, spriteSourceSize: offset = { x: 0, y: 0 } } = entry;

  ctx.save();
  ctx.translate(x + offset.x * scale, y + offset.y * scale);
  ctx.scale(scale, scale);
  if (rotated) {
    // Rotated frames are stored 90° clockwise.
    ctx.translate(0, frame.w);
    ctx.rotate(-Math.PI / 2);
  }
  ctx.drawImage(sheet.image, frame.x, frame.y, frame.w, frame.h, 0, 0, frame.w, frame.h);
  ctx.restore();
  return size.h * scale;
}

/** Every position on the card, in 800×450 card space, measured against a game export. */
const LAYOUT = {
  wash: { top: 295, full: 368, opacity: 0.9 },
  copyright: { x: 4, y: 6, w: 355 },
  title: { x: 16, y: 331, w: 200, h: 44 },
  name: { x: 22, y: 403, size: 30 },
  comment: { x: 23, y: 433.5, size: 15.5 },
  grade: { x: 368, y: 377, w: 56, h: 62 },
  rank: { x: 424, y: 339, w: 98 },
  stars: { x: 438.5, y: 402, w: 70 },
  records: { x: 526, w: 263, bottom: 399, step: 70.5, plate: 21, plateText: 15 },
  counts: { offset: 46.5, center: 31, gap: 82.5, icon: 20, textX: 10, textY: -1.5, text: 17 },
  fans: { iconX: 13, iconY: 24, icon: 22, textY: 34, right: 2, text: 16 },
};

// Where the filled stars sit on deck_rank_stars_base.png (70×32): three slots in an arc, the middle one lower.
const STAR_SLOTS = [[1.5, 2], [24, 8], [46.5, 2]];

function plate(ctx, x, y, w, h, text, size) {
  ctx.save();
  ctx.fillStyle = PLATE;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `${size}px ${KAKUGO}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  // The game centres the ink, not the advance width, so 【 and 】 with their wide side bearings stay centred.
  const ink = ctx.measureText(text);
  const max = w - 20;
  const squeeze = Math.min(1, max / (ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight));
  ctx.translate(x + w / 2 + 1, y + h / 2 + 1);
  ctx.scale(squeeze, 1);
  ctx.fillText(text, -(ink.actualBoundingBoxRight - ink.actualBoundingBoxLeft) / 2, 0);
  ctx.restore();
}

/** The record blocks that are switched on, stacked up from the bottom. */
function recordBlocks(state, L) {
  const show = state.show;
  const blocks = [show.trophies && "trophies", show.stage && "stage", show.fans && "fans"].filter(Boolean);
  // Rounded per block, so the plates land on whole pixels as in the game (399, 328, 258).
  return blocks.map((block, index) => ({ block, y: L.records.bottom - Math.round((blocks.length - 1 - index) * L.records.step) }));
}

async function render(canvas, state) {
  const show = state.show;
  const L = LAYOUT;
  const group = state.cardId.startsWith("2") ? "support_idols" : "idols";
  const artKind = state.art === "fes" && group === "idols" ? "fes_card" : "card";

  const [art, title, grade, profile, ranks, icons, fanSheet] = await Promise.all([
    loadImage(`images/content/${group}/${artKind}/${state.cardId}.jpg`),
    show.title && state.titleId ? loadImage(`images/content/titles/label/${state.titleId}.png`) : null,
    show.grade ? loadImage(`images/content/fes_match_grades/icon/${String(state.fesGrade).padStart(3, "0")}.png`) : null,
    loadSheet("images/ui/profile/parts"),
    loadSheet("images/ui/common/parts_fes_deck_rank"),
    loadSheet("images/ui/common/parts_icons"),
    loadSheet("images/ui/character_fan_ranking/parts"),
    loadFonts(),
  ]);

  const ctx = canvas.getContext("2d");
  // 1136×640 exactly, the card art's own size; 800×450 is 16:9 to within a pixel.
  canvas.width = 1136;
  canvas.height = 640;
  ctx.setTransform(1136 / CARD_W, 0, 0, 640 / CARD_H, 0, 0);

  ctx.fillStyle = "#e4e4e7";
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  if (art) ctx.drawImage(art, 0, 0, CARD_W, CARD_H);

  // The white wash along the bottom that the text sits on.
  // Measured from a game export against the raw card art: opacity eases in from `top` to its full value at
  // `full`, then stays flat to the bottom, across the whole width.
  const wash = ctx.createLinearGradient(0, L.wash.top, 0, L.wash.full);
  for (const [t, share] of [[0, 0], [0.14, 0.09], [0.34, 0.31], [0.55, 0.57], [0.75, 0.81], [0.96, 0.98], [1, 1]]) {
    wash.addColorStop(t, `rgba(255,255,255,${share * L.wash.opacity})`);
  }
  // One fill: the gradient holds its last stop past `full`. Two rects would meet mid-pixel at 1136 wide and
  // leave a faint seam where both edges are anti-aliased.
  ctx.fillStyle = wash;
  ctx.fillRect(0, L.wash.top, CARD_W, CARD_H - L.wash.top);

  drawFrame(ctx, profile, "card_copyright.png", L.copyright.x, L.copyright.y, L.copyright.w);

  // Left: title badge, producer name, introduction.
  if (title) ctx.drawImage(title, L.title.x, L.title.y, L.title.w, L.title.h);
  ctx.fillStyle = INK;
  ctx.textBaseline = "alphabetic";
  if (show.name) {
    ctx.font = `${L.name.size}px ${HUMMING}`;
    ctx.fillText(state.name, L.name.x, L.name.y, 320);
  }
  if (show.comment) {
    ctx.font = `${L.comment.size}px ${KAKUGO}`;
    ctx.fillText(state.comment, L.comment.x, L.comment.y, 320);
  }

  // Centre: highest fes grade medal and the unit rank emblem with its stars.
  if (grade) ctx.drawImage(grade, L.grade.x, L.grade.y, L.grade.w, L.grade.h);
  if (show.unitRank) {
    drawFrame(ctx, ranks, `fes_deck_rank_icon_${state.rank.toLowerCase()}.png`, L.rank.x, L.rank.y, L.rank.w);
    const base = frameSize(ranks, "deck_rank_stars_base.png");
    const star = frameSize(ranks, "deck_rank_star.png");
    if (base) {
      drawFrame(ctx, ranks, "deck_rank_stars_base.png", L.stars.x, L.stars.y, L.stars.w);
      const scale = L.stars.w / base.w;
      // Filled stars cover the empty slots from the left.
      for (let i = 0; i < Math.min(3, state.stars) && star; i++) {
        const [sx, sy] = STAR_SLOTS[i];
        drawFrame(ctx, ranks, "deck_rank_star.png", L.stars.x + sx * scale, L.stars.y + sy * scale, star.w * scale);
      }
    }
  }

  // Right: record blocks stack up from the bottom, so hiding one lets the rest drop, as the game does.
  const blocks = recordBlocks(state, L);
  const { x: px, w: pw } = L.records;

  if (state.backdrop && blocks.length) {
    const top = blocks[0].y - 8;
    const veil = ctx.createLinearGradient(px - 24, 0, px + 12, 0);
    veil.addColorStop(0, "rgba(255,255,255,0)");
    veil.addColorStop(1, "rgba(255,255,255,0.55)");
    ctx.fillStyle = veil;
    ctx.fillRect(px - 24, top, CARD_W - px + 24, CARD_H - top);
  }

  for (const { block, y } of blocks) {
    if (block === "trophies") {
      plate(ctx, px, y, pw, L.records.plate, `【${state.trophyYear}】グレフェストロフィー`, L.records.plateText);
      counts(ctx, L, y, state.trophies, ["trophy_gold.png", "trophy_silver.png", "trophy_bronze.png"].map((name) => [icons, name]));
    } else if (block === "stage") {
      plate(ctx, px, y, pw, L.records.plate, "283ステージ実績", L.records.plateText);
      counts(ctx, L, y, state.stage, ["poker_gold_achievement.png", "poker_silver_achievement.png", "poker_bronze_achievement.png"].map((name) => [profile, name]));
    } else {
      plate(ctx, px, y, pw, L.records.plate, state.fanLabel || "累計ファン数", L.records.plateText);
      drawFrame(ctx, fanSheet, "fan_icon.png", px + L.fans.iconX, y + L.fans.iconY, L.fans.icon);
      ctx.fillStyle = INK;
      ctx.font = `${L.fans.text}px ${KAKUGO}`;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(`${number(Number(state.fans) || 0)}人`, px + pw - L.fans.right, y + L.fans.textY);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
    }
  }
}

/**
 * Gold, silver and bronze icon × count pairs. Each icon is centred in its slot and the text starts a fixed
 * distance after that centre, so cups and crowns of different widths line their counts up, as in the game.
 */
function counts(ctx, L, plateY, values, icons) {
  const centerY = plateY + L.counts.offset;
  const iconSize = L.counts.icon;
  values.forEach((value, i) => {
    const centerX = L.records.x + L.counts.center + i * L.counts.gap;
    const [sheet, name] = icons[i];
    const size = frameSize(sheet, name);
    const fit = iconSize / Math.max(size?.w ?? 1, size?.h ?? 1);
    const width = size ? size.w * fit : iconSize;
    const height = size ? size.h * fit : iconSize;
    drawFrame(ctx, sheet, name, centerX - width / 2, centerY - height / 2, width);
    ctx.fillStyle = INK;
    ctx.font = `${L.counts.text}px ${KAKUGO}`;
    ctx.textBaseline = "middle";
    ctx.fillText(`×${number(Number(value) || 0)}`, centerX + L.counts.textX, centerY + L.counts.textY);
    ctx.textBaseline = "alphabetic";
  });
}

// ---------- page ----------

export async function businessCardPage(view, fill) {
  const saved = JSON.parse(localStorage.getItem("business-card") ?? localStorage.getItem("pcard") ?? "null");
  const state = { ...DEFAULTS, ...saved, show: { ...DEFAULTS.show, ...saved?.show } };
  delete state.layout;
  const [characters, cards] = await Promise.all([api("/api/characters"), api("/api/cards")]);
  const nameOf = (id) => characters.find((c) => c.id === id)?.name ?? id;
  const defaultFanLabel = (id) => `【${nameOf(id)}】累計ファン数`;
  if (!state.fanLabel) state.fanLabel = defaultFanLabel(state.cardId.substring(3, 6));

  const canvas = el("canvas", { class: "pcard-canvas", "aria-label": "Business card preview" });
  let pending = 0;
  const redraw = () => {
    localStorage.setItem("business-card", JSON.stringify(state));
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => render(canvas, state));
  };

  const field = (label, control, hint) => el("label", { class: "field" },
    el("span", { class: "field-label" }, label), control, hint ? el("span", { class: "field-hint" }, hint) : null);

  const input = (key, attributes = {}) => el("input", {
    value: state[key],
    ...attributes,
    oninput: (event) => {
      state[key] = attributes.type === "number" ? Number(event.target.value) : event.target.value;
      redraw();
    },
  });

  const select = (key, options) => el("select", {
    onchange: (event) => {
      state[key] = typeof state[key] === "number" ? Number(event.target.value) : event.target.value;
      redraw();
    },
  }, options.map(([value, label]) => el("option", { value, selected: String(value) === String(state[key]) }, label)));

  const triple = (key, labels) => el("div", { class: "triple" }, labels.map((label, i) => el("input", {
    type: "number",
    min: 0,
    value: state[key][i],
    "aria-label": label,
    title: label,
    oninput: (event) => {
      state[key] = state[key].map((v, n) => (n === i ? Number(event.target.value) : v));
      redraw();
    },
  })));

  // shadcn-style switch for each section the game lets you hide.
  const toggle = (checked, onchange) => {
    const button = el("button", {
      class: "switch",
      type: "button",
      role: "switch",
      "aria-checked": String(checked),
      onclick: () => {
        const next = button.getAttribute("aria-checked") !== "true";
        button.setAttribute("aria-checked", String(next));
        onchange(next);
      },
    }, el("span", { class: "switch-thumb" }));
    return button;
  };

  const visibility = el("div", { class: "toggles" }, SECTIONS.map(([key, label]) => el("div", { class: "toggle-row" },
    el("span", {}, label),
    toggle(state.show[key], (on) => {
      state.show[key] = on;
      redraw();
    }))));

  const backdropRow = el("div", { class: "toggle-row" },
    el("span", {}, "Records backdrop", el("span", { class: "field-hint" }, " Not in the game. Helps on bright art.")),
    toggle(state.backdrop, (on) => {
      state.backdrop = on;
      redraw();
    }));

  // Card picker: idol, then one of their cards, picked by its icon since the names are Japanese.
  const currentCharacter = () => state.cardId.substring(3, 6);
  const fanLabel = input("fanLabel");
  const cardGrid = el("div", { class: "card-picker", role: "group", "aria-label": "Cards" });
  const cardCaption = el("span", { class: "field-hint" });
  const describe = (c) => `${c.name ?? c.id} · ${c.rarity}${c.kind === "support" ? " support" : ""}`;
  const showCaption = () => {
    const card = cards.find((c) => c.id === state.cardId);
    cardCaption.textContent = card ? describe(card) : state.cardId;
  };
  const cardOption = (c) => {
    const group = c.kind === "support" ? "support_idols" : "idols";
    const icon = el("img", { src: fileUrl(`images/content/${group}/icon/${c.id}.png`), alt: "", loading: "lazy", decoding: "async" });
    const button = el("button", {
      class: "card-option",
      type: "button",
      title: describe(c),
      "aria-label": describe(c),
      "aria-pressed": String(c.id === state.cardId),
      "data-id": c.id,
      onclick: () => {
        state.cardId = c.id;
        for (const b of cardGrid.querySelectorAll(".card-option")) b.setAttribute("aria-pressed", String(b.dataset.id === c.id));
        showCaption();
        redraw();
      },
    }, icon, el("span", { class: "card-option-rarity" }, c.rarity));
    icon.addEventListener("error", () => button.classList.add("broken"));
    return button;
  };
  const fillCards = () => {
    const own = cards.filter((c) => c.characterId === currentCharacter());
    const sections = [["produce", "Produce"], ["support", "Support"]]
      .map(([kind, label]) => [label, own.filter((c) => (c.kind === "support") === (kind === "support"))])
      .filter(([, list]) => list.length);
    cardGrid.replaceChildren(...sections.flatMap(([label, list]) => [
      el("span", { class: "card-picker-heading" }, label),
      ...list.map(cardOption),
    ]));
    showCaption();
    // Bring the chosen card into view without scrolling the page.
    const chosen = cardGrid.querySelector('[aria-pressed="true"]');
    if (chosen) requestAnimationFrame(() => { cardGrid.scrollTop = chosen.offsetTop - 40; });
  };
  const characterSelect = el("select", {
    onchange: (event) => {
      const id = event.target.value;
      const first = cards.find((c) => c.characterId === id && c.kind === "produce") ?? cards.find((c) => c.characterId === id);
      if (first) state.cardId = first.id;
      state.fanLabel = defaultFanLabel(id);
      fanLabel.value = state.fanLabel;
      fillCards();
      redraw();
    },
  }, characters.map((c) => el("option", { value: c.id, selected: c.id === currentCharacter() }, c.name ?? c.id)));
  fillCards();

  // Title browser: the badge images, filterable by id since the CDN has no title names.
  const titleInput = input("titleId", { placeholder: "e.g. 400100508", inputmode: "numeric" });
  const titleGrid = el("div", { class: "title-grid" });
  const titleFilter = el("input", { placeholder: "Filter by id, e.g. 4001", "aria-label": "Filter titles by id" });
  const titlePager = el("span", { class: "muted" });
  let titleOffset = 0;
  const prevTitles = el("button", { class: "button", type: "button", onclick: () => { titleOffset = Math.max(0, titleOffset - 60); loadTitles(); } }, "Previous");
  const nextTitles = el("button", { class: "button", type: "button", onclick: () => { titleOffset += 60; loadTitles(); } }, "Next");
  async function loadTitles() {
    const q = `titles/label/${titleFilter.value.trim()}`;
    const data = await api(`/api/search?q=${encodeURIComponent(q)}&offset=${titleOffset}&limit=60`);
    titleGrid.replaceChildren(...data.files.map((f) => {
      const id = f.path.split("/").pop().replace(/\.png$/, "");
      return el("button", {
        class: "title-option",
        type: "button",
        title: id,
        "aria-pressed": String(id === state.titleId),
        onclick: () => {
          state.titleId = id;
          titleInput.value = id;
          for (const b of titleGrid.children) b.setAttribute("aria-pressed", String(b.title === id));
          redraw();
        },
      }, el("img", { src: fileUrl(f.path), alt: id, loading: "lazy" }));
    }));
    titlePager.textContent = data.total ? `${number(titleOffset + 1)}–${number(Math.min(data.total, titleOffset + 60))} of ${number(data.total)}` : "No titles match";
    prevTitles.disabled = titleOffset === 0;
    nextTitles.disabled = titleOffset + 60 >= data.total;
  }
  titleFilter.addEventListener("input", () => { titleOffset = 0; loadTitles(); });
  const titleBrowser = el("details", { class: "title-browser", ontoggle: (event) => { if (event.target.open && !titleGrid.children.length) loadTitles(); } },
    el("summary", {}, "Browse titles"), titleFilter, titleGrid, el("div", { class: "more" }, prevTitles, nextTitles, titlePager));

  const save = el("button", {
    class: "button primary",
    type: "button",
    onclick: () => canvas.toBlob((blob) => {
      const link = el("a", { href: URL.createObjectURL(blob), download: `business_card_${state.cardId}.png` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, "image/png"),
  }, "Save PNG");

  const reset = el("button", {
    class: "button",
    type: "button",
    onclick: () => {
      localStorage.removeItem("business-card");
      localStorage.removeItem("pcard");
      location.reload();
    },
  }, "Reset");

  fill(view,
    el("h1", {}, "Business card"),
    el("p", { class: "lede" }, "The producer business card (名刺), built from the game's own card art, title badges, grade medals and rank emblems."),
    el("div", { class: "pcard-layout" },
      el("div", { class: "stack" },
        el("section", { class: "card pcard-preview" }, canvas),
        el("div", { class: "badges" }, save, reset),
        el("section", { class: "card" },
          el("div", { class: "card-header" },
            el("h3", { class: "card-title" }, "Display"),
            el("p", { class: "card-description" }, "What the card shows, as in the game's card edit screen.")),
          el("div", { class: "card-content" }, visibility, el("hr", { class: "separator compact" }), backdropRow))),
      el("section", { class: "card" }, el("div", { class: "card-content form" },
        el("h3", { class: "card-title" }, "Card"),
        field("Idol", characterSelect),
        el("div", { class: "field" }, el("span", { class: "field-label" }, "Card"), cardGrid, cardCaption),
        field("Art", select("art", [["card", "Card art"], ["fes", "Fes art"]])),
        el("h3", { class: "card-title" }, "Producer"),
        field("Name", input("name", { maxlength: 20 })),
        field("Introduction", input("comment", { maxlength: 30 })),
        field("Title", titleInput, "Badge id from images/content/titles/label"),
        titleBrowser,
        el("h3", { class: "card-title" }, "Grades"),
        field("Highest fes grade", select("fesGrade", [1, 2, 3, 4, 5, 6, 7].map((n) => [n, `Lv.${n}`]))),
        field("Fes unit rank", select("rank", RANKS.map((r) => [r, r]))),
        field("Stars", select("stars", [0, 1, 2, 3].map((n) => [n, String(n)]))),
        el("h3", { class: "card-title" }, "Records"),
        field("Trophy season", select("trophyYear", [["2026", "2026"], ["2025", "2025"], ["2024", "2024"]])),
        field("Trophies", triple("trophies", ["Gold", "Silver", "Bronze"]), "Gold, silver, bronze"),
        field("283 stage results", triple("stage", ["Gold", "Silver", "Bronze"]), "Gold, silver, bronze"),
        field("Fan label", fanLabel),
        field("Fans", input("fans", { type: "number", min: 0 }))))),
  );

  redraw();
}
