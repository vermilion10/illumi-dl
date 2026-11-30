// Plays a story script the way the game stages it: a 1136×640 scene with background, Spine characters driven
// track by track from the script, foreground and still layers, colour effects, the text frame, choices and audio.
import { createSpineContext, loadSkeletonData, spineSet } from "./spine.js";
import { el, fileUrl } from "./util.js";

const W = 1136;
const H = 640;

// charAnim1..5 drive tracks 0..4; the lip animation gets its own track so it can stop when the voice does.
const LIP_TRACK = 5;
const LOOP_DEFAULT = [true, true, false, false, false];

// Script categories that name a variant of a folder rather than a folder of their own.
const CATEGORY_FOLDER = { stand_fix: "stand", stand_costume_fix: "stand_costume", stand_costume_flex: "stand_costume" };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const easeOut = (t) => 1 - (1 - t) * (1 - t);

/** Mounts the player for one parsed script. Returns a dispose function. */
export function mountStoryPlayer(container, script, options = {}) {
  const player = new StoryPlayer(container, script, options);
  return () => player.dispose();
}

class StoryPlayer {
  constructor(container, script, options) {
    this.script = script;
    this.options = options;
    this.disposed = false;
    this.characters = new Map();
    this.models = new Map();
    this.tweens = [];
    this.effects = new Map();
    this.auto = localStorage.getItem("story-auto") === "true";
    this.volume = Number(localStorage.getItem("story-volume") ?? 0.8);
    this.labels = new Map(script.map((step, index) => [step.label, index]).filter(([label]) => label !== undefined));

    this.buildDom(container);
    this.context = createSpineContext(this.canvas);
    this.renderer = new spine.webgl.SceneRenderer(this.canvas, this.context, true);
    this.renderer.camera.position.x = W / 2;
    this.renderer.camera.position.y = H / 2;
    this.renderer.camera.setViewport(W, H);

    this.resizeObserver = new ResizeObserver(() => this.fitStage());
    this.resizeObserver.observe(this.frameEl);
    this.fitStage();

    this.last = performance.now();
    this.frame = requestAnimationFrame((time) => this.render(time));
    this.start().catch((error) => this.showStatus(`Could not play this story: ${error.message}`));
  }

  // ---------- DOM ----------

  buildDom(container) {
    const layer = (cls, tag = "div") => el(tag, { class: `layer ${cls}` });
    this.bgEls = [layer("bg", "img"), layer("bg", "img")];
    this.middleFgEl = layer("middle-fg", "img");
    this.canvas = el("canvas", { class: "layer chars" });
    this.fgEl = layer("fg", "img");
    this.stillEl = layer("still", "img");
    this.movieEl = el("video", { class: "layer movie", playsinline: true });
    this.effectLayer = layer("effects");
    this.speakerEl = el("div", { class: "speaker" });
    this.textEl = el("div", { class: "text" });
    this.textFrameImg = el("img", { class: "frame-image", alt: "" });
    this.textBox = el("div", { class: "textbox", hidden: true }, this.textFrameImg, this.speakerEl, this.textEl);
    this.choicesEl = el("div", { class: "choices", hidden: true });
    this.statusEl = el("div", { class: "status" }, "Loading scene");

    for (const node of [...this.bgEls, this.middleFgEl, this.fgEl, this.stillEl, this.movieEl]) node.style.opacity = "0";

    this.scene = el("div", { class: "scene-root" },
      ...this.bgEls, this.middleFgEl, this.canvas, this.fgEl, this.stillEl, this.movieEl,
      this.effectLayer, this.textBox, this.choicesEl, this.statusEl);

    this.frameEl = el("div", {
      class: "story-frame",
      tabindex: "0",
      "aria-label": "Story scene. Click or press Space to advance.",
      onclick: () => this.advance(),
      onkeydown: (event) => {
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          this.advance();
        }
      },
    }, this.scene);

    this.autoButton = el("button", {
      class: "button",
      type: "button",
      "aria-pressed": String(this.auto),
      onclick: () => {
        this.auto = !this.auto;
        localStorage.setItem("story-auto", String(this.auto));
        this.autoButton.setAttribute("aria-pressed", String(this.auto));
        if (this.auto) this.advance();
      },
    }, "Auto");

    const volume = el("input", {
      type: "range",
      min: 0,
      max: 1,
      step: 0.05,
      value: this.volume,
      "aria-label": "Volume",
      oninput: () => {
        this.volume = Number(volume.value);
        localStorage.setItem("story-volume", String(this.volume));
        for (const audio of [this.voice, this.bgm]) if (audio) audio.volume = this.volume;
      },
    });

    this.progressEl = el("span", { class: "muted" });

    this.controls = el("div", { class: "story-controls" },
      el("button", { class: "button primary", type: "button", onclick: () => this.advance() }, "Next"),
      this.autoButton,
      el("button", { class: "button", type: "button", onclick: () => this.restart() }, "Restart"),
      el("label", { class: "volume" }, "Volume", volume),
      el("span", { class: "spacer" }),
      this.progressEl);

    container.append(this.frameEl, this.controls);
  }

  fitStage() {
    const scale = this.frameEl.clientWidth / W;
    this.scene.style.transform = `scale(${scale})`;

    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(W * scale * ratio);
    const height = Math.round(H * scale * ratio);
    if (width > 0 && (this.canvas.width !== width || this.canvas.height !== height)) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  showStatus(text) {
    this.statusEl.textContent = text;
    this.statusEl.hidden = !text;
  }

  // ---------- loading ----------

  /** Every model the script asks for, so the scene does not stall mid-story. */
  async preload() {
    const wanted = new Map();
    for (const step of this.script) {
      if (step.charId && step.charType) {
        const folder = modelFolder(step);
        wanted.set(folder, step);
      }
    }

    let done = 0;
    const total = wanted.size;
    this.showStatus(total ? `Loading ${total} character models` : "");
    await Promise.all([...wanted.entries()].map(async ([folder, step]) => {
      await this.model(folder, step);
      done++;
      if (!this.disposed) this.showStatus(`Loading character models ${done}/${total}`);
    }));

    for (const step of this.script) {
      if (step.bg && step.bg !== "fade_out") new Image().src = fileUrl(`images/event/bg/${step.bg}.jpg`);
    }
  }

  /** SkeletonData for a model folder, falling back to the plain stand model when a variant is missing. */
  model(folder, step) {
    if (!this.models.has(folder)) {
      const fallback = `spine/${step.charType}/stand/${step.charId}`;
      const load = loadSkeletonData(this.context, spineSet(folder))
        .catch(() => (folder === fallback ? null : loadSkeletonData(this.context, spineSet(fallback))))
        .catch(() => null);
      this.models.set(folder, load);
    }

    return this.models.get(folder);
  }

  // ---------- playback ----------

  async start() {
    await this.preload();
    if (this.disposed) return;
    this.showStatus("");
    this.frameEl.focus({ preventScroll: true });
    await this.play(0);
  }

  async play(from) {
    const run = (this.run = {});
    let index = from;

    while (index < this.script.length && !this.disposed && this.run === run) {
      const step = this.script[index];
      this.progressEl.textContent = `${index + 1} / ${this.script.length}`;

      if (step.select) {
        const next = await this.choose(index);
        if (this.run !== run) return;
        index = this.labels.get(next.nextLabel) ?? index + next.count;
        continue;
      }

      await this.exec(step, run);
      if (this.run !== run) return;
      index = step.nextLabel && this.labels.has(step.nextLabel) ? this.labels.get(step.nextLabel) : index + 1;
    }

    if (this.run === run && !this.disposed) {
      this.textBox.hidden = true;
      this.showStatus("End of story");
      this.progressEl.textContent = `${this.script.length} / ${this.script.length}`;
    }
  }

  restart() {
    this.run = null;
    this.stopAudio(true);
    this.characters.clear();
    this.tweens = [];
    for (const node of [...this.bgEls, this.middleFgEl, this.fgEl, this.stillEl, this.movieEl]) {
      node.style.opacity = "0";
      node.removeAttribute("src");
    }
    this.effectLayer.replaceChildren();
    this.effects.clear();
    this.textBox.hidden = true;
    this.choicesEl.hidden = true;
    this.showStatus("");
    this.resolveAdvance?.();
    queueMicrotask(() => this.play(0));
  }

  async exec(step, run) {
    if (step.bgm) this.playBgm(step.bgm, step.bgmFadeTime);
    if (step.se) this.playSe(step.se);
    if (step.bg === "fade_out") {
      for (const node of this.bgEls) this.fade(node, 0, step.bgEffectTime ?? 500);
    } else if (step.bg) {
      this.showImage(this.nextBg(), `images/event/bg/${step.bg}.jpg`, step.bgEffect, step.bgEffectTime);
    }
    if (step.middleFg) this.showImage(this.middleFgEl, layerImage("fg", step.middleFg), step.middleFgEffect, step.middleFgEffectTime);
    if (step.fg) this.showImage(this.fgEl, layerImage("fg", step.fg), step.fgEffect, step.fgEffectTime);
    if (step.still || step.stillId || step.stillCtrl) this.updateStill(step);
    if (step.effectLabel) this.applyEffect(step);
    if (step.charLabel) await this.updateCharacter(step);

    if (step.movie) {
      await this.playMovie(step.movie, run);
      return;
    }

    if (step.text && step.textFrame !== "off") {
      await this.say(step, run);
      return;
    }

    if (step.textFrame === "off") this.textBox.hidden = true;

    if (step.waitType === "effect") {
      await this.waitFor(this.tweensEnd() - performance.now(), run);
    } else if (step.waitType === "time" && step.waitTime) {
      await this.waitFor(step.waitTime, run);
    }
  }

  /** Waits, cut short by a click; auto mode does not skip time the script asked for. */
  waitFor(ms, run) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      this.resolveAdvance = done;
      function done() {
        clearTimeout(timer);
        resolve();
      }
    }).then(() => { if (this.run === run) this.resolveAdvance = null; });
  }

  advance() {
    if (this.resolveAdvance) {
      const resolve = this.resolveAdvance;
      this.resolveAdvance = null;
      resolve();
    }
  }

  async say(step, run) {
    const frame = step.textFrame ?? "001";
    this.textFrameImg.src = fileUrl(`images/event/text_frame/${frame}.png`);
    this.textBox.hidden = false;
    this.textBox.dataset.frame = frame;
    this.speakerEl.textContent = step.speaker && step.speaker !== "off" ? step.speaker : "";
    this.textEl.textContent = step.text.replace(/\r\n/g, "\n");

    const character = step.charLabel ? this.characters.get(step.charLabel) : null;
    const lip = step.charLipAnim && character ? step.charLipAnim : null;
    const voiceDone = step.voice ? this.playVoice(`sounds/voice/events/${step.voice}.m4a`) : null;

    if (lip) {
      setAnimation(character, LIP_TRACK, lip, true);
      const stopLip = () => character.state.setEmptyAnimation(LIP_TRACK, 0.1);
      if (voiceDone) voiceDone.then(stopLip);
      else setTimeout(stopLip, step.lipAnimDuration ?? Math.min(4000, 400 + step.text.length * 70));
    }

    const clicked = new Promise((resolve) => { this.resolveAdvance = resolve; });
    if (this.auto) {
      const reading = sleep(Math.max(1500, step.text.length * 90));
      await Promise.race([clicked, Promise.all([voiceDone ?? reading, sleep(600)])]);
    } else {
      await clicked;
    }

    if (this.run === run && !step.voiceKeep) this.stopVoice();
  }

  async choose(index) {
    const choices = [];
    for (let i = index; i < this.script.length && this.script[i].select; i++) choices.push(this.script[i]);

    this.textBox.hidden = true;
    this.choicesEl.hidden = false;
    return new Promise((resolve) => {
      this.choicesEl.replaceChildren(...choices.map((choice, n) => el("button", {
        class: "choice",
        type: "button",
        style: `background-image: url(${fileUrl(`images/event/select_frame/00${(n % 5) + 1}.png`)})`,
        onclick: (event) => {
          event.stopPropagation();
          this.choicesEl.hidden = true;
          resolve({ nextLabel: choice.nextLabel, count: choices.length });
        },
      }, el("span", {}, choice.select.replace(/\r\n/g, "\n")))));
    });
  }

  // ---------- layers ----------

  nextBg() {
    // Two background layers crossfade: the new image fades in over the current one.
    this.bgFront = this.bgFront === 0 ? 1 : 0;
    const front = this.bgEls[this.bgFront];
    const back = this.bgEls[1 - this.bgFront];
    back.style.zIndex = "0";
    front.style.zIndex = "1";
    this.bgBack = back;
    return front;
  }

  showImage(node, path, effect, time) {
    const duration = effect && effect !== "switch" ? (time ?? 500) : 0;
    if (!path) {
      this.fade(node, 0, duration);
      return;
    }

    node.style.transition = "none";
    node.style.opacity = "0";
    node.src = fileUrl(path);
    const back = node.classList.contains("bg") ? this.bgBack : null;
    requestAnimationFrame(() => {
      this.fade(node, 1, duration);
      if (back) setTimeout(() => { back.style.opacity = "0"; }, duration);
    });
  }

  fade(node, opacity, duration) {
    node.style.transition = duration ? `opacity ${duration}ms ease` : "none";
    node.style.opacity = String(opacity);
  }

  updateStill(step) {
    if (step.stillCtrl === "off" || step.stillCtrl === "fade_out" || step.still === "off") {
      this.fade(this.stillEl, 0, step.stillCtrl === "fade_out" ? 500 : 0);
      return;
    }

    const path = step.still
      ? `images/event/still/${step.still}.jpg`
      : step.stillId && step.stillType ? `images/content/${step.stillType}/card/${step.stillId}.jpg` : null;
    if (path) this.showImage(this.stillEl, path, "fade", 400);
  }

  applyEffect(step) {
    let node = this.effects.get(step.effectLabel);
    if (!node && step.effectTarget) {
      const target = step.effectTarget;
      node = el("div", { class: "effect" });
      node.style.background = `#${String(target.color ?? "000").replace(/^#/, "")}`;
      node.style.opacity = "0";
      this.effectLayer.append(node);
      this.effects.set(step.effectLabel, node);
    }

    if (!node || !step.effectValue) return;
    const value = step.effectValue;
    const time = value.time ?? 0;
    const current = Number(node.style.opacity || 0);
    const target = value.alpha ?? 1;
    const [from, to] = value.type === "from" ? [target, 1] : [current, target];
    node.style.transition = "none";
    node.style.opacity = String(from);
    requestAnimationFrame(() => this.fade(node, to, time));
    this.tweens.push({ end: performance.now() + time, update: () => true });
  }

  // ---------- characters ----------

  async updateCharacter(step) {
    let character = this.characters.get(step.charLabel);

    if (step.charId && step.charType) {
      const folder = modelFolder(step);
      if (!character || character.folder !== folder) {
        const data = await this.model(folder, step);
        if (!data) return;
        const previous = character;
        character = createCharacter(data, folder);
        if (previous) Object.assign(character, { x: previous.x, y: previous.y, order: previous.order, alpha: previous.alpha });
        this.characters.set(step.charLabel, character);
      }
    }

    if (!character) return;

    if (step.charPosition) {
      character.x = step.charPosition.x ?? character.x;
      character.y = step.charPosition.y ?? character.y;
      character.order = step.charPosition.order ?? character.order;
    }

    for (let n = 1; n <= 5; n++) {
      const name = step[`charAnim${n}`];
      if (name) setAnimation(character, n - 1, name, step[`charAnim${n}Loop`] ?? LOOP_DEFAULT[n - 1]);
    }

    if (step.charEffect && typeof step.charEffect === "object") this.characterEffect(character, step.charEffect);
  }

  /** "from" starts at the given values and returns to the current ones; "to" moves there. x and y are offsets. */
  characterEffect(character, effect) {
    const time = effect.time ?? 0;
    const current = { dx: character.dx, dy: character.dy, alpha: character.alpha, scale: character.scale };
    const given = {
      dx: effect.x !== undefined ? character.dx + effect.x : current.dx,
      dy: effect.y !== undefined ? character.dy + effect.y : current.dy,
      alpha: effect.alpha ?? current.alpha,
      scale: effect.scale ?? current.scale,
    };

    const [from, to] = effect.type === "from" ? [given, { ...current, alpha: effect.alpha !== undefined ? 1 : current.alpha }] : [current, given];
    if (time <= 0) {
      Object.assign(character, to);
      return;
    }

    Object.assign(character, from);
    const start = performance.now();
    this.tweens.push({
      end: start + time,
      update: (now) => {
        const t = easeOut(Math.min(1, (now - start) / time));
        for (const key of Object.keys(to)) character[key] = from[key] + (to[key] - from[key]) * t;
        return t < 1;
      },
    });
  }

  tweensEnd() {
    return this.tweens.reduce((end, tween) => Math.max(end, tween.end), performance.now());
  }

  // ---------- audio ----------

  playVoice(path) {
    this.stopVoice();
    const voice = new Audio(fileUrl(path));
    voice.volume = this.volume;
    this.voice = voice;
    return new Promise((resolve) => {
      voice.onended = resolve;
      voice.onerror = resolve;
      voice.play().catch(resolve);
    });
  }

  stopVoice() {
    if (this.voice) {
      this.voice.pause();
      this.voice.onended?.();
      this.voice = null;
    }
  }

  playBgm(name, fadeTime) {
    if (name === "fade_out" || name === "off") {
      const bgm = this.bgm;
      this.bgm = null;
      if (bgm) fadeAudio(bgm, fadeTime ?? 1000);
      return;
    }

    if (this.bgmName === name && this.bgm) return;
    if (this.bgm) fadeAudio(this.bgm, 500);
    this.bgmName = name;
    const bgm = new Audio(fileUrl(`sounds/bgm/${name}.m4a`));
    bgm.loop = true;
    bgm.volume = this.volume * 0.6;
    bgm.play().catch(() => {});
    this.bgm = bgm;
  }

  playSe(name) {
    if (name === "off") return;
    const se = new Audio(fileUrl(`sounds/se/event/${name}.m4a`));
    se.volume = this.volume;
    se.play().catch(() => {});
  }

  async playMovie(id, run) {
    this.textBox.hidden = true;
    this.movieEl.src = fileUrl(`movies/idols/card/${id}.mp4`);
    this.movieEl.volume = this.volume;
    this.movieEl.style.opacity = "1";
    const ended = new Promise((resolve) => {
      this.movieEl.onended = resolve;
      this.movieEl.onerror = resolve;
    });
    this.movieEl.play().catch(() => {});
    await Promise.race([ended, new Promise((resolve) => { this.resolveAdvance = resolve; })]);
    if (this.run !== run) return;
    this.movieEl.pause();
    this.movieEl.style.opacity = "0";
  }

  stopAudio(all) {
    this.stopVoice();
    if (all && this.bgm) {
      this.bgm.pause();
      this.bgm = null;
      this.bgmName = null;
    }
  }

  // ---------- rendering ----------

  render(time) {
    if (this.disposed) return;
    const delta = Math.min(0.1, (time - this.last) / 1000);
    this.last = time;

    this.tweens = this.tweens.filter((tween) => tween.update(time) && tween.end > time);

    const gl = this.context.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // Order 0 is the centre position and is drawn last, in front of the sides.
    const ordered = [...this.characters.values()].sort((a, b) => b.order - a.order);
    this.renderer.begin();
    for (const character of ordered) {
      character.state.update(delta);
      if (character.alpha <= 0.001) continue;
      const skeleton = character.skeleton;
      character.state.apply(skeleton);
      skeleton.x = character.x + character.dx;
      skeleton.y = H - character.y - character.dy;
      skeleton.scaleX = skeleton.scaleY = character.scale;
      skeleton.color.a = character.alpha;
      skeleton.updateWorldTransform();
      this.renderer.drawSkeleton(skeleton, true);
    }
    this.renderer.end();

    this.frame = requestAnimationFrame((next) => this.render(next));
  }

  dispose() {
    this.disposed = true;
    this.run = null;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.stopAudio(true);
    this.movieEl.pause();
    this.context.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function modelFolder(step) {
  const category = step.charCategory && step.charCategory !== "off" ? step.charCategory : "stand";
  return `spine/${step.charType}/${CATEGORY_FOLDER[category] ?? category}/${step.charId}`;
}

function layerImage(kind, name) {
  return name === "off" || name === "fade_out" ? null : `images/event/${kind}/${name}.png`;
}

function createCharacter(data, folder) {
  const skeleton = new spine.Skeleton(data);
  skeleton.setToSetupPose();
  const stateData = new spine.AnimationStateData(data);
  stateData.defaultMix = 0.15;
  return { folder, skeleton, state: new spine.AnimationState(stateData), x: W / 2, y: H, dx: 0, dy: 0, order: 0, alpha: 1, scale: 1 };
}

function setAnimation(character, track, name, loop) {
  if (name === "off") {
    character.state.setEmptyAnimation(track, 0.15);
    return;
  }

  if (character.skeleton.data.findAnimation(name)) character.state.setAnimation(track, name, loop);
}

function fadeAudio(audio, ms) {
  const start = audio.volume;
  const began = performance.now();
  const step = () => {
    const t = Math.min(1, (performance.now() - began) / ms);
    audio.volume = start * (1 - t);
    if (t < 1) requestAnimationFrame(step);
    else audio.pause();
  };
  step();
}
