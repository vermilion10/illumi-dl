// A small player over the Spine 3.6 WebGL runtime (global `spine`), which matches the game's 3.6.53 skeletons.
import { el, fileUrl } from "./util.js";

const BACKGROUNDS = [
  ["checker", "Checker"],
  ["dark", "Dark"],
  ["light", "Light"],
  ["green", "Green screen"],
];

// Full-body stand models first, then the chibi cb ones.
const ORDER = ["stand", "stand_costume", "stand_gasha", "cb", "cb_costume"];
const rank = (kind) => (ORDER.includes(kind) ? ORDER.indexOf(kind) : ORDER.length);

/** Mounts a viewer for one or more spine sets: [{ kind, folder, skeleton, atlas }]. Returns a dispose function. */
export function mountSpine(container, unsorted) {
  const sets = [...unsorted].sort((a, b) => rank(a.kind) - rank(b.kind) || a.kind.localeCompare(b.kind));
  let player = null;
  const stage = el("div", { class: "spine-stage bg-" + (localStorage.getItem("spine-bg") ?? "checker") });
  const status = el("div", { class: "status" }, "Loading model");
  const controls = el("div", { class: "spine-controls" });

  const tabs = el("div", { class: "spine-tabs", role: "tablist" },
    sets.map((set, index) => el("button", {
      class: "button",
      type: "button",
      role: "tab",
      "aria-pressed": index === 0 ? "true" : "false",
      onclick: (event) => {
        for (const tab of tabs.children) tab.setAttribute("aria-pressed", "false");
        event.currentTarget.setAttribute("aria-pressed", "true");
        show(set);
      },
    }, set.kind)));

  const root = el("div", { class: "spine" }, sets.length > 1 ? tabs : null, stage, controls);
  container.append(root);

  function show(set) {
    player?.dispose();
    stage.replaceChildren(status);
    status.textContent = "Loading model";
    controls.replaceChildren();
    player = new SpinePlayer(stage, set, status, controls);
  }

  show(sets[0]);
  return () => player?.dispose();
}

/**
 * A WebGL context set up for Spine. The canvas is composited as premultiplied alpha, so textures are uploaded
 * premultiplied and drawn that way (drawSkeleton(..., true)). Drawn straight, stacked translucent layers such as
 * face shading leave holes in the canvas alpha that let the page show through, and mesh edges show as seams.
 */
export function createSpineContext(canvas) {
  const context = new spine.webgl.ManagedWebGLRenderingContext(canvas, { alpha: true, preserveDrawingBuffer: true });
  context.gl.pixelStorei(context.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  return context;
}

/** Loads a spine set ({ folder, skeleton, atlas }) into SkeletonData on the given context. */
export async function loadSkeletonData(context, set) {
  const [skeletonText, atlasText] = await Promise.all([fetchText(set.skeleton), fetchText(set.atlas)]);

  // Atlas pages are the lines naming an image; region lines never carry an extension.
  const pages = atlasText.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^[^:]+\.(png|jpg|webp)$/i.test(line));
  const textures = {};
  await Promise.all(pages.map(async (page) => {
    const image = await loadImage(fileUrl(`${set.folder}/${page}`));
    textures[page] = new spine.webgl.GLTexture(context, image);
  }));

  const atlas = new spine.TextureAtlas(atlasText, (name) => textures[name]);
  const json = new spine.SkeletonJson(new spine.AtlasAttachmentLoader(atlas));
  return json.readSkeletonData(skeletonText);
}

/** A spine set whose files follow the game's data.json / data.atlas naming. */
export const spineSet = (folder) => ({ folder, kind: folder.split("/").at(-2), skeleton: `${folder}/data.json`, atlas: `${folder}/data.atlas` });

class SpinePlayer {
  constructor(stage, set, status, controls) {
    this.stage = stage;
    this.set = set;
    this.status = status;
    this.controls = controls;
    this.disposed = false;
    this.paused = false;
    this.speed = 1;

    this.canvas = el("canvas");
    stage.prepend(this.canvas);
    this.context = createSpineContext(this.canvas);
    this.renderer = new spine.webgl.SceneRenderer(this.canvas, this.context, true);

    this.load().catch((error) => {
      if (!this.disposed) this.status.textContent = "Could not load this model: " + error.message;
    });
  }

  async load() {
    const data = await loadSkeletonData(this.context, this.set);
    if (this.disposed) return;

    this.data = data;
    this.skeleton = new spine.Skeleton(this.data);
    this.state = new spine.AnimationState(new spine.AnimationStateData(this.data));

    const animations = this.data.animations.map((a) => a.name);
    const preferred = ["wait", "idle", "loop", "normal"].find((name) => animations.includes(name)) ?? animations[0];
    if (preferred) this.state.setAnimation(0, preferred, true);

    const skins = this.data.skins.map((s) => s.name);
    if (skins.includes("normal")) this.skeleton.setSkinByName("normal");

    this.state.apply(this.skeleton);
    this.skeleton.updateWorldTransform();
    this.fit();
    this.buildControls(animations, skins, preferred);
    this.bindPointer();

    this.status.textContent = "";
    this.last = performance.now();
    this.frame = requestAnimationFrame((time) => this.render(time));
  }

  fit() {
    const offset = new spine.Vector2();
    const size = new spine.Vector2();
    this.skeleton.getBounds(offset, size, []);
    this.bounds = { x: offset.x, y: offset.y, width: size.x || 1, height: size.y || 1 };
    this.resize();
    const camera = this.renderer.camera;
    camera.position.x = this.bounds.x + this.bounds.width / 2;
    camera.position.y = this.bounds.y + this.bounds.height / 2;
    camera.zoom = Math.max(this.bounds.width / this.canvas.width, this.bounds.height / this.canvas.height) * 1.08;
  }

  resize() {
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(this.stage.clientWidth * ratio));
    const height = Math.max(1, Math.round(this.stage.clientHeight * ratio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    this.context.gl.viewport(0, 0, width, height);
    this.renderer.camera.setViewport(width, height);
  }

  render(time) {
    if (this.disposed) return;
    const delta = Math.min(0.1, (time - this.last) / 1000);
    this.last = time;

    if (!this.paused) {
      this.state.update(delta * this.speed);
    }

    this.state.apply(this.skeleton);
    this.skeleton.updateWorldTransform();

    this.resize();
    const gl = this.context.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.renderer.begin();
    this.renderer.drawSkeleton(this.skeleton, true);
    this.renderer.end();

    this.frame = requestAnimationFrame((next) => this.render(next));
  }

  buildControls(animations, skins, current) {
    const animation = el("select", {
      "aria-label": "Animation",
      onchange: () => this.state.setAnimation(0, animation.value, true),
    }, animations.map((name) => el("option", { value: name, selected: name === current }, name)));

    const skin = el("select", {
      "aria-label": "Skin",
      onchange: () => {
        this.skeleton.setSkinByName(skin.value);
        this.skeleton.setSlotsToSetupPose();
      },
    }, skins.map((name) => el("option", { value: name, selected: name === (this.skeleton.skin?.name ?? "default") }, name)));

    const speed = el("select", {
      "aria-label": "Speed",
      onchange: () => { this.speed = Number(speed.value); },
    }, [0.25, 0.5, 1, 1.5, 2].map((value) => el("option", { value, selected: value === 1 }, `${value}×`)));

    const pause = el("button", {
      class: "button",
      type: "button",
      onclick: () => {
        this.paused = !this.paused;
        pause.textContent = this.paused ? "Play" : "Pause";
      },
    }, "Pause");

    const background = el("select", {
      "aria-label": "Background",
      onchange: () => {
        localStorage.setItem("spine-bg", background.value);
        this.stage.className = "spine-stage bg-" + background.value;
      },
    }, BACKGROUNDS.map(([value, label]) => el("option", {
      value,
      selected: this.stage.classList.contains("bg-" + value),
    }, label)));

    const reset = el("button", { class: "button", type: "button", onclick: () => this.fit() }, "Reset view");
    const save = el("button", { class: "button", type: "button", onclick: () => this.saveFrame() }, "Save frame");

    this.controls.replaceChildren(...[
      el("label", {}, "Animation", animation),
      skins.length > 1 ? el("label", {}, "Skin", skin) : null,
      el("label", {}, "Speed", speed),
      pause,
      el("span", { class: "spacer" }),
      el("label", {}, "Background", background),
      reset,
      save,
    ].filter(Boolean));
  }

  bindPointer() {
    let drag = null;
    const ratio = () => window.devicePixelRatio || 1;

    this.onDown = (event) => {
      drag = { x: event.clientX, y: event.clientY };
      this.stage.setPointerCapture(event.pointerId);
    };
    this.onMove = (event) => {
      if (!drag) return;
      const camera = this.renderer.camera;
      camera.position.x -= (event.clientX - drag.x) * ratio() * camera.zoom;
      camera.position.y += (event.clientY - drag.y) * ratio() * camera.zoom;
      drag = { x: event.clientX, y: event.clientY };
    };
    this.onUp = () => { drag = null; };
    this.onWheel = (event) => {
      event.preventDefault();
      this.renderer.camera.zoom *= event.deltaY > 0 ? 1.1 : 1 / 1.1;
    };

    this.stage.addEventListener("pointerdown", this.onDown);
    this.stage.addEventListener("pointermove", this.onMove);
    this.stage.addEventListener("pointerup", this.onUp);
    this.stage.addEventListener("pointercancel", this.onUp);
    this.stage.addEventListener("wheel", this.onWheel, { passive: false });
  }

  saveFrame() {
    const name = this.set.folder.split("/").slice(-2).join("_") + ".png";
    this.canvas.toBlob((blob) => {
      const link = el("a", { href: URL.createObjectURL(blob), download: name });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, "image/png");
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.stage.removeEventListener("pointerdown", this.onDown);
    this.stage.removeEventListener("pointermove", this.onMove);
    this.stage.removeEventListener("pointerup", this.onUp);
    this.stage.removeEventListener("pointercancel", this.onUp);
    this.stage.removeEventListener("wheel", this.onWheel);
    // Browsers cap live WebGL contexts at around 16, so release this one now rather than at GC.
    this.context.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.remove();
  }
}

async function fetchText(path) {
  const response = await fetch(fileUrl(path));
  if (!response.ok) throw new Error(`${path} is not available (${response.status})`);
  return response.text();
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`texture ${url} is not available`));
    image.src = url;
  });
}
