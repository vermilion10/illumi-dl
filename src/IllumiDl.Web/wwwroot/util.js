/** Builds an element. Attributes starting with "on" become listeners; checked, selected and value are set as properties. */
export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2), value);
    } else if (key === "checked" || key === "selected" || key === "value") {
      node[key] = value;
    } else {
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }

  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    else node.append(child instanceof Node ? child : String(child));
  }
}

export const fileUrl = (path) => "/files/" + path.split("/").map(encodeURIComponent).join("/");

export async function api(path) {
  const response = await fetch(path);
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(detail || `${response.status} ${response.statusText}`);
  }

  return response.json();
}

export const basename = (path) => path.slice(path.lastIndexOf("/") + 1);

export const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

export const extension = (path) => {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

export const isImage = (path) => ["png", "jpg", "jpeg", "webp", "gif"].includes(extension(path));
export const isAudio = (path) => ["m4a", "mp3", "ogg", "wav"].includes(extension(path));
export const isVideo = (path) => extension(path) === "mp4";
export const isText = (path) => ["json", "atlas", "txt"].includes(extension(path));

export function formatBytes(bytes) {
  if (bytes >= 2 ** 30) return (bytes / 2 ** 30).toFixed(2) + " GiB";
  if (bytes >= 2 ** 20) return (bytes / 2 ** 20).toFixed(1) + " MiB";
  return Math.round(bytes / 2 ** 10) + " KiB";
}

export const number = (value) => value.toLocaleString("en-US");
