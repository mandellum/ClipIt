// =============================================================================
// ClipIt SPIKE panel (throwaway).
// Goal: find out which clipboard / file / import paths actually work in
// Premiere's UXP. Every test logs to the on-panel log so you can screenshot it.
// =============================================================================

const uxp = require("uxp");
const ppro = require("premierepro");
const lfs = uxp.storage.localFileSystem; // UXP file API (File/Folder objects)
const formats = uxp.storage.formats;      // formats.binary / formats.utf8

// ---------- Shared state between tests ----------
// The "current image" can come from test 1, 2 or 3. Tests 3-5 reuse it.
const state = {
  bytes: null,       // Uint8Array of the current image
  source: "",        // where it came from (for the log)
  savedPaths: [],    // files we wrote to disk, newest last
};

// ---------- Logging ----------
const logEl = document.getElementById("log");
const logLines = []; // plain-text copy for the "Copy log" button

// cls: "ok" (green), "fail" (red), "info" (grey), "head" (purple heading)
function log(msg, cls) {
  const line = String(msg);
  logLines.push(line);
  console.log("[ClipIt]", line);
  const div = document.createElement("div");
  div.className = cls || "info";
  div.textContent = line;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
}
const ok = (m) => log("PASS  " + m, "ok");
const fail = (m) => log("FAIL  " + m, "fail");
const head = (m) => log("== " + m + " ==", "head");

function setCurrent(bytes, source) {
  state.bytes = bytes;
  state.source = source;
  document.getElementById("state").textContent =
    "Current image: " + sniff(bytes) + ", " + bytes.length + " bytes, from " + source;
}

// ---------- Byte helpers (UXP has no TextDecoder and maybe no atob/btoa) ----------

// Guess an image format from its first bytes ("magic numbers").
function sniff(b) {
  if (!b || b.length < 12) return "unknown";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "gif";
  if (b[0] === 0x42 && b[1] === 0x4d) return "bmp";
  const ascii = (i, n) => String.fromCharCode.apply(null, b.slice(i, i + n));
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "webp";
  if (ascii(4, 4) === "ftyp") return ascii(8, 4).indexOf("avi") === 0 ? "avif" : "ftyp:" + ascii(8, 4);
  return "unknown";
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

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

function base64ToBytes(str) {
  str = str.replace(/[^A-Za-z0-9+/]/g, ""); // drop "=" padding and whitespace
  const out = new Uint8Array(Math.floor((str.length * 3) / 4));
  let buf = 0, bits = 0, j = 0;
  for (let i = 0; i < str.length; i++) {
    buf = (buf << 6) | B64.indexOf(str[i]);
    bits += 6;
    if (bits >= 8) { bits -= 8; out[j++] = (buf >> bits) & 255; }
  }
  return out.slice(0, j);
}

// "data:image/png;base64,AAAA" -> Uint8Array
function dataUrlToBytes(dataUrl) {
  return base64ToBytes(dataUrl.slice(dataUrl.indexOf(",") + 1));
}

// Minimal UTF-8 decoder (replacement for TextDecoder).
function utf8(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xe0) s += String.fromCharCode(((c & 31) << 6) | (bytes[++i] & 63));
    else if (c < 0xf0) s += String.fromCharCode(((c & 15) << 12) | ((bytes[++i] & 63) << 6) | (bytes[++i] & 63));
    else {
      const cp = ((c & 7) << 18) | ((bytes[++i] & 63) << 12) | ((bytes[++i] & 63) << 6) | (bytes[++i] & 63);
      s += String.fromCodePoint(cp);
    }
  }
  return s;
}

// Turn whatever getType() returns into bytes, trying several methods and logging which worked.
async function blobToBytes(blob) {
  if (blob && typeof blob.arrayBuffer === "function") {
    return { bytes: new Uint8Array(await blob.arrayBuffer()), how: "blob.arrayBuffer()" };
  }
  if (typeof FileReader !== "undefined") {
    const buf = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.readAsArrayBuffer(blob);
    });
    return { bytes: new Uint8Array(buf), how: "FileReader" };
  }
  if (typeof blob === "string") return { bytes: null, text: blob, how: "already a string" };
  throw new Error("no way to read blob (type " + typeof blob + ")");
}

// Pull the first <img src> and alt out of copied HTML (Chrome puts these on the clipboard).
function parseImgFromHtml(html) {
  const tag = (html.match(/<img[^>]*>/i) || [])[0];
  if (!tag) return null;
  const src = (tag.match(/src\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
  const alt = (tag.match(/alt\s*=\s*["']([^"']*)["']/i) || [])[1] || "";
  return { src: src.replace(/&amp;/g, "&"), alt: alt };
}

function handleHtml(html, where) {
  log(where + " text/html (" + html.length + " chars): " + html.slice(0, 600));
  const img = parseImgFromHtml(html);
  if (img) {
    ok(where + " found <img> src=" + img.src.slice(0, 200) + "  alt=\"" + img.alt + "\"");
    if (/^https?:/i.test(img.src)) document.getElementById("url").value = img.src;
  }
}

function errText(e) {
  return (e && (e.message || e.toString())) || String(e);
}

// =============================================================================
// ENV INFO
// =============================================================================
document.getElementById("btnEnv").addEventListener("click", async () => {
  head("Env info");
  try {
    log("uxp.versions: " + JSON.stringify(uxp.versions));
    log("host: " + JSON.stringify(uxp.host));
  } catch (e) { fail("versions: " + errText(e)); }
  log("navigator.clipboard: " + typeof navigator.clipboard +
      (navigator.clipboard ? " keys=" + Object.keys(Object.getPrototypeOf(navigator.clipboard) || {}).join(",") : ""));
  log("TextDecoder=" + typeof TextDecoder + " atob=" + typeof atob + " FileReader=" + typeof FileReader +
      " Blob=" + typeof Blob + " ImageBlob=" + typeof ImageBlob + " createImageBitmap=" + typeof createImageBitmap);
  try {
    const project = await ppro.Project.getActiveProject();
    if (project) ok("active project: " + project.name + "  path=" + project.path);
    else fail("no active project");
  } catch (e) { fail("getActiveProject: " + errText(e)); }
});

// =============================================================================
// TEST 1: navigator.clipboard.read()
// =============================================================================
document.getElementById("btnRead").addEventListener("click", async () => {
  head("Test 1: navigator.clipboard.read()");
  let items;
  try {
    items = await navigator.clipboard.read();
    ok("read() returned " + (items && items.length) + " item(s), type=" +
       Object.prototype.toString.call(items));
  } catch (e) {
    fail("read() threw: " + errText(e));
  }

  // UXP's read() may return a plain object instead of ClipboardItem[] - log it raw too.
  if (items && !Array.isArray(items) && typeof items.length !== "number") {
    try { log("raw result: " + JSON.stringify(items).slice(0, 800)); } catch (e) {}
  }

  for (let i = 0; items && i < items.length; i++) {
    const item = items[i];
    const types = item.types ? Array.from(item.types) : [];
    log("item[" + i + "] types: " + JSON.stringify(types));
    for (const t of types) {
      if (!(t.indexOf("image/") === 0 || t === "text/html" || t === "text/plain")) continue;
      try {
        const blob = await item.getType(t);
        log("  getType(" + t + ") -> " + Object.prototype.toString.call(blob) +
            " size=" + (blob && blob.size) + " blob.type=" + (blob && blob.type));
        const r = await blobToBytes(blob);
        if (t.indexOf("image/") === 0 && r.bytes) {
          ok("  image bytes via " + r.how + ": " + r.bytes.length + " bytes, sniffed=" + sniff(r.bytes));
          setCurrent(r.bytes, "clipboard.read " + t);
        } else {
          const text = r.text != null ? r.text : utf8(r.bytes);
          if (t === "text/html") handleHtml(text, "  [read]");
          else log("  text/plain: " + text.slice(0, 300));
        }
      } catch (e) {
        fail("  getType(" + t + ") threw: " + errText(e));
      }
    }
  }

  // Comparison: the documented text-only API.
  try {
    const txt = await navigator.clipboard.readText();
    log("readText() -> " + JSON.stringify(txt).slice(0, 300));
  } catch (e) {
    fail("readText() threw: " + errText(e));
  }
});

// =============================================================================
// TEST 2: paste events (webview + plain panel textarea)
// =============================================================================
const wv = document.getElementById("wv");

// Messages from webview.html arrive here.
window.addEventListener("message", (e) => {
  const m = e.data;
  if (!m || !m.kind) return;

  if (m.kind === "hello") {
    ok("webview loaded. uxpHost members: " + JSON.stringify(m.uxpHostKeys));
    log("webview UA: " + m.userAgent);
  }

  if (m.kind === "paste") {
    head("Test 2: webview paste event");
    if (m.error) fail("paste handler error: " + m.error);
    log("clipboardData.types: " + JSON.stringify(m.types));
    log("clipboardData.items: " + JSON.stringify(m.items));
    log("files: " + JSON.stringify(m.files.map((f) => ({ name: f.name, type: f.type, size: f.size }))));
    if (m.html) handleHtml(m.html, "[webview]");
    else log("no text/html");
    if (m.text) log("text/plain: " + m.text.slice(0, 300));
    if (m.uriList) log("text/uri-list: " + m.uriList.slice(0, 300));
    const img = m.files.find((f) => f.dataUrl);
    if (img) {
      const bytes = dataUrlToBytes(img.dataUrl);
      ok("got image file " + img.type + " -> " + bytes.length + " bytes, sniffed=" + sniff(bytes));
      setCurrent(bytes, "webview paste");
    } else {
      fail("no image file in paste");
    }
  }

  if (m.kind === "filePaths") {
    if (m.ok) ok("uxpHost.getClipboardFilePaths -> " + JSON.stringify(m.paths));
    else fail("uxpHost.getClipboardFilePaths: " + m.error);
  }

  if (m.kind === "wvRead") {
    head("webview navigator.clipboard.read()");
    if (!m.ok) { fail(m.error); return; }
    log("items: " + JSON.stringify(m.items.map((i) => i.types)));
    const withImg = m.items.find((i) => i.image);
    if (withImg) {
      const bytes = dataUrlToBytes(withImg.image.dataUrl);
      ok("webview read() image " + withImg.image.type + " " + bytes.length + " bytes");
      setCurrent(bytes, "webview clipboard.read");
    }
  }

  if (m.kind === "converted") onConverted(m);
});

// 2b: does the UXP panel itself get a usable paste event?
document.getElementById("panelPaste").addEventListener("paste", (e) => {
  head("Test 2b: panel textarea paste event");
  const cd = e.clipboardData;
  if (!cd) { fail("event.clipboardData is " + cd); return; }
  try {
    log("types: " + JSON.stringify(cd.types ? Array.from(cd.types) : cd.types));
    log("items: " + (cd.items ? cd.items.length : "none") + "  files: " + (cd.files ? cd.files.length : "none"));
    const html = cd.getData && cd.getData("text/html");
    if (html) handleHtml(html, "[panel]");
    else log("getData(text/html) empty");
  } catch (err) {
    fail("reading clipboardData: " + errText(err));
  }
});

// =============================================================================
// TEST 3: fetch() a URL, then write bytes to disk 4 different ways
// =============================================================================

// Folder where Premiere's project file lives (null if no project open).
async function getProjectDir() {
  try {
    const project = await ppro.Project.getActiveProject();
    if (!project || !project.path) return null;
    const p = project.path;
    return p.slice(0, Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")));
  } catch (e) {
    return null;
  }
}

async function writeTests(bytes, baseName) {
  const ext = sniff(bytes) === "unknown" ? "bin" : sniff(bytes);
  const dataFolder = await lfs.getDataFolder();
  log("plugin data folder: " + dataFolder.nativePath);

  // Write with UXP File.write, then read back to check the bytes survived.
  async function viaUxpFile(label, data, name) {
    try {
      const file = await dataFolder.createFile(name, { overwrite: true });
      await file.write(data, { format: formats.binary });
      const back = new Uint8Array(await file.read({ format: formats.binary }));
      if (back.length === bytes.length && back[0] === bytes[0] && back[back.length - 1] === bytes[bytes.length - 1]) {
        ok(label + " -> " + file.nativePath + " (" + back.length + " bytes, verified)");
        state.savedPaths.push(file.nativePath);
      } else {
        fail(label + " wrote " + back.length + " bytes, expected " + bytes.length + " (corrupt)");
      }
    } catch (e) {
      fail(label + ": " + errText(e));
    }
  }

  // A: ArrayBuffer (bytes.buffer may be bigger than the view, so slice it to size)
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  await viaUxpFile("A file.write(ArrayBuffer)", ab, baseName + "-A." + ext);
  // B: Uint8Array
  await viaUxpFile("B file.write(Uint8Array)", bytes, baseName + "-B." + ext);

  // C: Node-style fs module with a plugin-data: path
  const fs = require("fs");
  try {
    const p = "plugin-data:/" + baseName + "-C." + ext;
    await fs.writeFile(p, ab);
    const back = await fs.readFile(p);
    ok("C fs.writeFile(plugin-data:) -> " + (back.byteLength || back.length) + " bytes");
  } catch (e) {
    fail("C fs.writeFile(plugin-data:): " + errText(e));
  }

  // D: fs.writeFile next to the project file (the real Phase 2 location)
  const dir = await getProjectDir();
  if (!dir) {
    fail("D skipped: no project open (save a project first)");
    return;
  }
  const sep = dir.indexOf("\\") >= 0 ? "\\" : "/";
  const folder = dir + sep + "ClipIt";
  const target = folder + sep + baseName + "-D." + ext;
  try {
    try { await fs.mkdir(folder); } catch (e) { /* already exists is fine */ }
    await fs.writeFile(target, ab);
    const st = await fs.lstat(target);
    ok("D fs.writeFile(project folder) -> " + target + " (" + st.size + " bytes)");
    state.savedPaths.push(target);
  } catch (e) {
    fail("D fs.writeFile(" + target + "): " + errText(e));
  }
}

document.getElementById("btnFetch").addEventListener("click", async () => {
  head("Test 3: fetch + write");
  const url = document.getElementById("url").value.trim();
  try {
    const res = await fetch(url);
    log("HTTP " + res.status + " content-type=" + res.headers.get("content-type"));
    if (!res.ok) throw new Error("HTTP " + res.status);
    let bytes;
    if (typeof res.blob === "function") {
      const blob = await res.blob();
      log("res.blob() -> size=" + blob.size + " type=" + blob.type);
      bytes = (await blobToBytes(blob)).bytes;
    } else {
      bytes = new Uint8Array(await res.arrayBuffer());
      log("used res.arrayBuffer()");
    }
    ok("fetched " + bytes.length + " bytes, sniffed=" + sniff(bytes));
    setCurrent(bytes, "fetch");
  } catch (e) {
    fail("fetch: " + errText(e) + "  (still testing write with current image if any)");
  }
  if (!state.bytes) { fail("no image bytes to write"); return; }
  await writeTests(state.bytes, "clipit-spike-" + Date.now());
});

// =============================================================================
// TEST 4: decode WebP/AVIF, re-encode to PNG
// =============================================================================
document.getElementById("btnConvert").addEventListener("click", async () => {
  head("Test 4: convert to PNG (current: " + (state.bytes ? sniff(state.bytes) : "none") + ")");
  if (!state.bytes) { fail("get an image first (test 1, 2 or 3)"); return; }
  const mime = "image/" + (sniff(state.bytes) === "jpg" ? "jpeg" : sniff(state.bytes));
  const dataUrl = "data:" + mime + ";base64," + bytesToBase64(state.bytes);

  // 4a: can the UXP panel's own <canvas> do it? (UXP canvas is limited; check what exists)
  const c = document.createElement("canvas");
  const ctx = c.getContext && c.getContext("2d");
  log("panel canvas: getContext=" + !!ctx + " drawImage=" + typeof (ctx && ctx.drawImage) +
      " toDataURL=" + typeof c.toDataURL + " toBlob=" + typeof c.toBlob);

  // 4b: can a panel <img> decode it? (tells us if UXP understands the format at all)
  await new Promise((resolve) => {
    const img = document.createElement("img");
    const t = setTimeout(() => { log("panel <img>: no load/error event after 3s"); resolve(); }, 3000);
    img.onload = () => { clearTimeout(t); ok("panel <img> decoded " + mime + " " + img.naturalWidth + "x" + img.naturalHeight); resolve(); };
    img.onerror = () => { clearTimeout(t); fail("panel <img> could not decode " + mime); resolve(); };
    img.src = dataUrl;
  });

  // 4c: hand it to the webview's real browser engine; reply arrives in onConverted().
  log("sending " + dataUrl.length + " chars to webview for canvas conversion...");
  try { wv.postMessage({ kind: "convert", mime: mime, dataUrl: dataUrl }); }
  catch (e) { fail("wv.postMessage: " + errText(e)); }
});

async function onConverted(m) {
  if (!m.ok) { fail("webview convert: " + m.error); return; }
  const png = dataUrlToBytes(m.dataUrl);
  ok("webview canvas -> PNG " + m.width + "x" + m.height + ", " + png.length + " bytes, sniffed=" + sniff(png));
  setCurrent(png, "webview PNG conversion");
  await writeTests(png, "clipit-spike-png-" + Date.now());
}

// =============================================================================
// TEST 5: import into Premiere, verified by diffing the root bin
// =============================================================================
async function rootNames(root) {
  const items = await root.getItems();
  return items.map((it) => it.name);
}

document.getElementById("btnImport").addEventListener("click", async () => {
  head("Test 5: project.importFiles");
  const path = state.savedPaths[state.savedPaths.length - 1];
  if (!path) { fail("nothing saved yet (run test 3 or 4)"); return; }
  try {
    const project = await ppro.Project.getActiveProject();
    if (!project) { fail("no project open"); return; }
    const root = await project.getRootItem();
    const before = await rootNames(root);
    log("importing " + path + "  (root has " + before.length + " items)");

    const result = await project.importFiles([path], true, root, false);
    log("importFiles returned " + result + " (not trusted, checking bin...)");

    const after = await rootNames(root);
    const added = after.filter((n) => before.indexOf(n) < 0);
    if (after.length > before.length) ok("import worked, new item(s): " + JSON.stringify(added));
    else fail("root bin unchanged (" + after.length + " items) -> import failed");
  } catch (e) {
    fail("import: " + errText(e));
  }
});

// =============================================================================
// Log buttons
// =============================================================================
document.getElementById("btnClearLog").addEventListener("click", () => {
  logLines.length = 0;
  logEl.innerHTML = "";
});

// Note: this overwrites your clipboard with the log text.
document.getElementById("btnCopyLog").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(logLines.join("\n"));
    ok("log copied to clipboard (" + logLines.length + " lines)");
  } catch (e) {
    fail("copy log: " + errText(e));
  }
});

log("ClipIt spike ready. Copy an image in Chrome, then run the tests in order.", "head");
