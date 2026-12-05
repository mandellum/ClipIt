// =============================================================================
// ClipIt paste zone (runs inside the <webview>).
//
// Job: catch a paste or drop, get the image, convert it if needed, show a
// preview, and send the final image to the panel (index.js) as a data URL.
// Messages to the panel:   window.uxpHost.postMessage({...})
// Messages from the panel: window "message" event
// =============================================================================

// Re-encode PNGs bigger than this as JPG, but only if the image has no transparency.
const BIG_PNG_BYTES = 5 * 1024 * 1024;
const JPG_QUALITY = 0.92;

// Formats Premiere imports as-is. Anything else gets converted to PNG.
const KEEP_AS_IS = { "image/png": "png", "image/jpeg": "jpg" };

const zone = document.getElementById("zone");
const emptyEl = document.getElementById("empty");
const preview = document.getElementById("preview");
const caption = document.getElementById("caption");
let busy = false;

const isMac = /Mac/i.test(navigator.platform);
document.getElementById("hint").textContent = "Click here, then " + (isMac ? "Cmd" : "Ctrl") + "+V";

function send(msg) {
  try { window.uxpHost.postMessage(msg); }
  catch (e) { console.log("[ClipIt webview] postMessage failed", e); }
}

function sendError(code, detail) {
  setBusy(false);
  send({ kind: "error", code: code, detail: detail || "" });
}

function setBusy(on) {
  busy = on;
  zone.classList.toggle("busy", on);
}

// ---------- Reading clipboard / drop data ----------

function readAsDataUrl(blob) {
  return new Promise(function (resolve, reject) {
    const r = new FileReader();
    r.onload = function () { resolve(r.result); };
    r.onerror = function () { reject(r.error); };
    r.readAsDataURL(blob);
  });
}

// Pull src and alt from the first <img> in copied HTML (Chrome adds this on "Copy image").
function parseImg(html) {
  if (!html) return { src: "", alt: "" };
  const doc = new DOMParser().parseFromString(html, "text/html");
  const img = doc.querySelector("img");
  return img ? { src: img.getAttribute("src") || "", alt: (img.getAttribute("alt") || "").trim() } : { src: "", alt: "" };
}

// Chrome names clipboard images "image.png", which tells us nothing.
function isGenericName(name) {
  return /^(image|blob|unknown|download)\.(png|jpe?g|gif|webp|bmp)$/i.test(name || "");
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|tiff?|svg|heic)$/i;

function findHttpUrl(text) {
  const lines = (text || "").split(/\r?\n/).map(function (s) { return s.trim(); });
  return lines.find(function (s) { return /^https?:\/\/\S+$/i.test(s); }) || "";
}

// Shared by paste and drop. dt is a DataTransfer (clipboardData or dataTransfer).
async function handleTransfer(dt) {
  if (busy) return;
  setBusy(true);
  try {
    const files = Array.from(dt.files || []);
    const html = dt.getData("text/html") || "";
    const text = dt.getData("text/plain") || "";
    const uriList = dt.getData("text/uri-list") || "";
    const img = parseImg(html);

    const imageFile =
      files.find(function (f) { return f.type.indexOf("image/") === 0; }) ||
      files.find(function (f) { return IMAGE_EXT.test(f.name); });

    // Case 1: actual image bytes (Chrome "Copy image", or a file copied in Explorer/Finder).
    if (imageFile) {
      const hints = {
        alt: img.alt,
        url: /^https?:/i.test(img.src) ? img.src : "",
        fileName: isGenericName(imageFile.name) ? "" : imageFile.name,
      };
      await processImage(await readAsDataUrl(imageFile), hints);
      return;
    }

    // Case 2: a file that is not an image.
    if (files.length) {
      sendError("unsupported", files[0].name || files[0].type);
      return;
    }

    // Case 3: an inline data: image inside HTML.
    if (/^data:image\//i.test(img.src)) {
      await processImage(img.src, { alt: img.alt, url: "", fileName: "" });
      return;
    }

    // Case 4: only a URL (copied link, or HTML without bytes). The panel downloads it.
    const url = (/^https?:/i.test(img.src) ? img.src : "") || findHttpUrl(uriList) || findHttpUrl(text);
    if (url) {
      send({ kind: "fetchUrl", url: url, hints: { alt: img.alt, url: url, fileName: "" } });
      return; // stays busy until the panel sends "process" or "reset"
    }

    sendError("noImage");
  } catch (e) {
    sendError("internal", String(e));
  }
}

// ---------- Decoding + conversion ----------

function loadImage(dataUrl) {
  return new Promise(function (resolve, reject) {
    const im = new Image();
    im.onload = function () { resolve(im); };
    im.onerror = function () { reject(new Error("decode failed")); };
    im.src = dataUrl;
  });
}

function mimeOf(dataUrl) {
  const m = /^data:([^;,]+)/i.exec(dataUrl);
  return m ? m[1].toLowerCase() : "";
}

// Rough byte size of a base64 data URL.
function bytesOf(dataUrl) {
  return Math.floor(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4);
}

// True if any sampled pixel is see-through. Samples ~250k pixels max so it stays fast.
function hasTransparency(ctx, w, h) {
  const data = ctx.getImageData(0, 0, w, h).data;
  const step = Math.max(1, Math.floor((w * h) / 250000));
  for (let i = 3; i < data.length; i += 4 * step) {
    if (data[i] < 255) return true;
  }
  return false;
}

// Decide the output format, convert if needed, show the preview, send to the panel.
async function processImage(dataUrl, hints) {
  setBusy(true);
  const srcMime = mimeOf(dataUrl);
  let im;
  try {
    im = await loadImage(dataUrl);
  } catch (e) {
    sendError("unsupported", srcMime || "unknown format");
    return;
  }
  const w = im.naturalWidth, h = im.naturalHeight;
  if (!w || !h) { sendError("unsupported", srcMime + " (no size)"); return; }

  let out = dataUrl;
  let ext = KEEP_AS_IS[srcMime];
  let note = ext ? "" : "converted from " + (srcMime.split("/")[1] || "?").toUpperCase();

  const needsConvert = !ext;
  const maybeTooBig = srcMime === "image/png" && bytesOf(dataUrl) > BIG_PNG_BYTES;

  if (needsConvert || maybeTooBig) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.drawImage(im, 0, 0);
    if (needsConvert) {
      out = c.toDataURL("image/png");
      ext = "png";
    }
    // A huge PNG with no transparency is almost always a photo: JPG is much smaller.
    if (bytesOf(out) > BIG_PNG_BYTES && !hasTransparency(ctx, w, h)) {
      out = c.toDataURL("image/jpeg", JPG_QUALITY);
      ext = "jpg";
      note = "large photo, saved as JPG";
    }
  }

  // Show the preview.
  emptyEl.classList.add("hidden");
  preview.src = out;
  preview.classList.remove("hidden");
  caption.textContent = w + " × " + h + " · " + ext.toUpperCase() + (note ? " · " + note : "");
  caption.classList.remove("hidden");

  setBusy(false);
  send({ kind: "image", dataUrl: out, ext: ext, width: w, height: h, hints: hints });
}

function reset() {
  setBusy(false);
  preview.removeAttribute("src");
  preview.classList.add("hidden");
  caption.classList.add("hidden");
  emptyEl.classList.remove("hidden");
}

// ---------- Events ----------

zone.addEventListener("paste", function (e) {
  e.preventDefault(); // never insert the pasted content into the zone itself
  handleTransfer(e.clipboardData);
});

// Block typing/editing in the contenteditable zone (it exists only to receive paste).
zone.addEventListener("beforeinput", function (e) { e.preventDefault(); });
zone.addEventListener("keydown", function (e) {
  const paste = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v";
  if (!paste) e.preventDefault();
});

// Drag and drop (from a browser or Explorer/Finder).
zone.addEventListener("dragover", function (e) { e.preventDefault(); zone.classList.add("drag"); });
zone.addEventListener("dragleave", function () { zone.classList.remove("drag"); });
zone.addEventListener("drop", function (e) {
  e.preventDefault();
  zone.classList.remove("drag");
  handleTransfer(e.dataTransfer);
});

zone.addEventListener("click", function () { zone.focus(); });

// Messages from the panel.
window.addEventListener("message", function (e) {
  const m = e.data;
  if (!m || !m.kind) return;
  if (m.kind === "process") processImage(m.dataUrl, m.hints);
  if (m.kind === "reset") reset();
  if (m.kind === "idle") setBusy(false); // panel gave up (e.g. download failed)
  if (m.kind === "focus") zone.focus();
});

zone.focus();
send({ kind: "ready" });
