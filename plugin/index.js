// =============================================================================
// ClipIt panel.
// Flow: paste.js (webview) sends an image -> we pick a name -> user clicks
// Import (or auto-import) -> save into <project folder>/ClipIt -> import into
// a "ClipIt" bin -> rename the Project panel item.
// =============================================================================

const ppro = require("premierepro");
const fs = require("fs"); // UXP's Node-style file API (needs localFileSystem: fullAccess)

const TAG = "[ClipIt]";
const BIN_NAME = "ClipIt";
const FOLDER_NAME = "ClipIt";
const MAX_NAME = 60;

// ---------- UI elements ----------
const zone = document.getElementById("zone");
const nameEl = document.getElementById("name");
const extEl = document.getElementById("ext");
const importBtn = document.getElementById("import");
const clearBtn = document.getElementById("clear");
const autoEl = document.getElementById("auto");
const toastEl = document.getElementById("toast");
const projectEl = document.getElementById("project");

// The image waiting to be imported (null when the zone is empty).
let current = null; // { bytes: Uint8Array, ext: "png"|"jpg", width, height }
let importing = false;

// ---------- Small helpers ----------

function log() {
  console.log.apply(console, [TAG].concat(Array.from(arguments)));
}

let toastTimer = null;
// kind: "ok" | "err" | "info". Success/info messages fade after a few seconds.
function toast(kind, text) {
  clearTimeout(toastTimer);
  toastEl.className = kind;
  toastEl.textContent = text;
  if (kind !== "err") toastTimer = setTimeout(() => { toastEl.className = ""; }, 4000);
}

function toWebview(msg) {
  try { zone.postMessage(msg); } catch (e) { log("postMessage to webview failed", e); }
}

function setCurrent(img) {
  current = img;
  const has = !!img;
  nameEl.disabled = !has;
  importBtn.disabled = !has || importing;
  clearBtn.disabled = !has;
  extEl.textContent = has ? "." + img.ext : "";
  if (!has) nameEl.value = "";
}

function pad(n) { return (n < 10 ? "0" : "") + n; }

// "ClipIt 2026-12-04 18-12"
function timestampName() {
  const d = new Date();
  return "ClipIt " + d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
         " " + pad(d.getHours()) + "-" + pad(d.getMinutes());
}

// UXP has no atob/TextDecoder guarantees, so decode base64 ourselves.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64ToBytes(str) {
  str = str.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((str.length * 3) / 4));
  let buf = 0, bits = 0, j = 0;
  for (let i = 0; i < str.length; i++) {
    buf = (buf << 6) | B64.indexOf(str[i]);
    bits += 6;
    if (bits >= 8) { bits -= 8; out[j++] = (buf >> bits) & 255; }
  }
  return out.slice(0, j);
}
function bytesToBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b || 0) >> 4)];
    out += b === undefined ? "=" : B64[((b & 15) << 2) | ((c || 0) >> 6)];
    out += c === undefined ? "=" : B64[c & 63];
  }
  return out;
}

// ---------- Naming ----------

// Make a string safe as a Windows/macOS filename and Premiere item name.
function sanitize(name) {
  let s = String(name || "")
    .replace(/[\\/:*?"<>|]/g, " ")   // characters Windows forbids
    .replace(/[\u0000-\u001f]/g, " ") // control characters
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > MAX_NAME) s = s.slice(0, MAX_NAME).trim();
  s = s.replace(/[. ]+$/, ""); // Windows dislikes trailing dots/spaces
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s += " image"; // reserved Windows names
  return s;
}

// Turn "https://site.com/media/Red_Barn-at-dusk.webp?x=1" into "Red Barn at dusk".
// Returns "" if the filename looks like a hash or a generic word.
function nameFromUrl(url) {
  try {
    const path = url.split(/[?#]/)[0];
    let last = decodeURIComponent(path.split("/").filter(Boolean).pop() || "");
    last = last.replace(/\.[a-z0-9]{2,5}$/i, "");      // drop extension
    const words = last.split(/[\s_\-.~+]+/).filter((w) => {
      if (!w) return false;
      if (/^\d+$/.test(w)) return w.length <= 4;          // keep short numbers like "2024"
      if (/^\d+(px|w|h|x)$/i.test(w)) return false;        // size tags like "640px"
      if (/\d/.test(w) && w.length >= 6) return false;    // hash-like chunk: "1d3c1a6b..."
      if (/^(mv2|v\d|w|h|q|img|image|photo|unnamed|download|default|original|large|thumb)$/i.test(w)) return false;
      return true;
    });
    const result = words.join(" ");
    return /[a-z]{3,}/i.test(result) ? result : "";
  } catch (e) {
    return "";
  }
}

// Priority: alt text -> original filename -> URL filename -> timestamp.
// (Page title is not available: Chrome doesn't put it on the clipboard.)
function suggestName(hints) {
  hints = hints || {};
  const candidates = [
    hints.alt,
    hints.fileName ? hints.fileName.replace(/\.[a-z0-9]{2,5}$/i, "") : "",
    hints.url ? nameFromUrl(hints.url) : "",
  ];
  for (const c of candidates) {
    const s = sanitize(c);
    if (s) return s;
  }
  return timestampName();
}

// Add -2, -3... until the name is free both on disk and in the bin.
async function uniqueName(base, ext, folder, binNames) {
  const diskNames = (await fs.readdir(folder)).map((n) => n.toLowerCase());
  const taken = (n) =>
    diskNames.indexOf((n + "." + ext).toLowerCase()) >= 0 ||
    binNames.some((b) => b.toLowerCase() === n.toLowerCase() || b.toLowerCase() === (n + "." + ext).toLowerCase());
  if (!taken(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = base + "-" + i;
    if (!taken(candidate)) return candidate;
  }
  return base + "-" + Date.now();
}

// ---------- Premiere helpers ----------

async function exists(path) {
  try { await fs.lstat(path); return true; } catch (e) { return false; }
}

// Folder that holds the .prproj file. Handles both \ and / separators.
function parentDir(p) {
  return p.slice(0, Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")));
}

// Find the "ClipIt" bin in the project root, creating it if needed.
async function getOrCreateBin(project, root) {
  const find = async () => {
    for (const item of await root.getItems()) {
      if (item.name === BIN_NAME) {
        const folder = ppro.FolderItem.cast(item);
        if (folder) return folder;
      }
    }
    return null;
  };
  let bin = await find();
  if (bin) return bin;

  // Every project change must go through lockedAccess + executeTransaction (this also makes it undoable).
  project.lockedAccess(() => {
    project.executeTransaction((compound) => {
      compound.addAction(root.createBinAction(BIN_NAME, false));
    }, "ClipIt: create bin");
  });
  bin = await find();
  if (!bin) throw new Error("Could not create the ClipIt bin.");
  return bin;
}

async function refreshProjectLabel() {
  try {
    const project = await ppro.Project.getActiveProject();
    projectEl.textContent = project ? project.name : "No project";
  } catch (e) {
    projectEl.textContent = "No project";
  }
}

// ---------- Import ----------

async function importCurrent() {
  if (!current || importing) return;
  importing = true;
  importBtn.disabled = true;
  toast("info", "Importing…");

  try {
    const project = await ppro.Project.getActiveProject();
    if (!project) throw new Error("No project open. Open or create a project first.");
    if (!project.path) throw new Error("Save your project first. ClipIt stores images next to the project file.");

    // 1. Make sure <project folder>/ClipIt exists.
    const dir = parentDir(project.path);
    const sep = dir.indexOf("\\") >= 0 ? "\\" : "/";
    const folder = dir + sep + FOLDER_NAME;
    if (!(await exists(folder))) await fs.mkdir(folder);

    // 2. Find/create the bin and pick a name nobody is using.
    const root = await project.getRootItem();
    const bin = await getOrCreateBin(project, root);
    const before = (await bin.getItems()).map((i) => i.name);
    const name = await uniqueName(sanitize(nameEl.value) || timestampName(), current.ext, folder, before);
    const filePath = folder + sep + name + "." + current.ext;

    // 3. Write the bytes. (Pass an exact-size ArrayBuffer, not the Uint8Array's shared buffer.)
    const b = current.bytes;
    await fs.writeFile(filePath, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    log("saved", filePath);

    // 4. Import. importFiles returns true even on failure, so check the bin afterwards.
    await project.importFiles([filePath], true, bin, false);
    const added = (await bin.getItems()).find((i) => before.indexOf(i.name) < 0);
    if (!added) throw new Error("Premiere didn't import the file. It was saved here: " + filePath);

    // 5. Rename the item so it shows without the file extension.
    if (added.name !== name) {
      project.lockedAccess(() => {
        project.executeTransaction((compound) => {
          compound.addAction(added.createSetNameAction(name));
        }, "ClipIt: rename");
      });
    }

    log("imported", name);
    toast("ok", "Imported “" + name + "” into the ClipIt bin.");
    setCurrent(null);
    toWebview({ kind: "reset" });
    toWebview({ kind: "focus" }); // ready for the next paste
  } catch (e) {
    log("import failed", e);
    toast("err", (e && e.message) || String(e));
  } finally {
    importing = false;
    importBtn.disabled = !current;
  }
}

// ---------- Download (clipboard only had a URL) ----------

async function fetchUrl(url, hints) {
  toast("info", "Downloading image…");
  try {
    const res = await fetch(url);
    const friendly = (msg) => Object.assign(new Error(msg), { friendly: true });
    if (!res.ok) throw friendly("Couldn't download the image (HTTP " + res.status + ").");
    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (type && type.indexOf("image/") !== 0) throw friendly("That link isn't an image (" + type.split(";")[0] + ").");
    const bytes = new Uint8Array(await res.arrayBuffer());
    const dataUrl = "data:" + (type.split(";")[0] || "image/png") + ";base64," + bytesToBase64(bytes);
    toWebview({ kind: "process", dataUrl: dataUrl, hints: hints }); // webview decodes/converts it
  } catch (e) {
    log("fetch failed", url, e);
    toWebview({ kind: "idle" });
    // Our own errors have a friendly message; network errors get a generic one.
    toast("err", e && e.friendly ? e.message : "Couldn't download the image. Try right-click > Copy image instead.");
  }
}

// ---------- Messages from the webview ----------

const ERRORS = {
  noImage: "No image on the clipboard. In your browser, right-click an image > Copy image, or copy an image file.",
  unsupported: "That format isn't supported",
  internal: "Something went wrong reading the clipboard",
};

window.addEventListener("message", (e) => {
  const m = e.data;
  if (!m || !m.kind) return;

  if (m.kind === "image") {
    const bytes = base64ToBytes(m.dataUrl.slice(m.dataUrl.indexOf(",") + 1));
    setCurrent({ bytes: bytes, ext: m.ext, width: m.width, height: m.height });
    nameEl.value = suggestName(m.hints);
    log("image ready", m.width + "x" + m.height, m.ext, bytes.length + " bytes", m.hints);
    if (autoEl.checked) importCurrent();
    else toast("info", "Ready. Check the name, then Import.");
  }

  if (m.kind === "fetchUrl") fetchUrl(m.url, m.hints);

  if (m.kind === "error") {
    const base = ERRORS[m.code] || "Error";
    toast("err", base + (m.detail && m.code !== "noImage" ? ": " + m.detail : ""));
    log("webview error", m.code, m.detail);
  }
});

// ---------- Buttons ----------

importBtn.addEventListener("click", importCurrent);
nameEl.addEventListener("keydown", (e) => { if (e.key === "Enter") importCurrent(); });

clearBtn.addEventListener("click", () => {
  setCurrent(null);
  toastEl.className = "";
  toWebview({ kind: "reset" });
  toWebview({ kind: "focus" });
});

// Remember the auto-import choice between sessions.
autoEl.checked = localStorage.getItem("clipit.auto") === "1";
autoEl.addEventListener("change", () => localStorage.setItem("clipit.auto", autoEl.checked ? "1" : "0"));

// Keep the project name in the header current (cheap, so a simple timer is fine).
refreshProjectLabel();
setInterval(refreshProjectLabel, 3000);
log("panel loaded");
