# ClipIt

Premiere Pro UXP plugin (25.6+). Copy an image in your browser (or an image file in Explorer/Finder), paste it into ClipIt, and it lands in your Project panel as a properly named, Premiere-ready file.

- `plugin/`: the real plugin.
- `spike/`: the Phase 1 test panel that proved which APIs work (kept for reference).

## Load in UXP Developer Tool (UDT)

1. Premiere: Settings > Plugins > enable **Developer Mode**, restart Premiere.
2. UDT: **Add Plugin** > pick `plugin/manifest.json`.
3. **••• > Load**. Open it from Window > UXP Plugins > ClipIt if it doesn't appear.
4. After code changes: **••• > Reload**. Console (`[ClipIt]` logs): **••• > Debug**.

## Use it

1. Open a **saved** project.
2. Copy an image: Chrome right-click > **Copy image**, or Ctrl+C on an image file in Explorer. You can also drag an image onto the zone.
3. Click the drop zone, press **Ctrl/Cmd+V**.
4. Check the name, press **Import** (or Enter). Turn on **Auto-import** to skip this step.

Result: the file is saved to `<project folder>/ClipIt/` and imported into a **ClipIt** bin.

## How it works (and why)

The spike showed `navigator.clipboard.read()` in a UXP panel only returns text. Only a `<webview>` (a real browser engine) receives image data on paste, and only its canvas can convert images. So:

- `paste.html` / `paste.js` (webview): catches paste/drop, reads the image, converts WebP/AVIF/GIF/etc. to PNG, shows the preview.
- `index.js` (panel): names, saves, imports, renames. Downloads the image if the clipboard only held a URL.

**Formats:** PNG and JPG are saved unchanged. Everything else becomes PNG. A PNG over 5 MB with no transparency (a photo) is saved as JPG (92% quality). Animated GIFs keep only the first frame.

**Naming:** image alt text > original filename (Explorer copies) > cleaned URL filename > `ClipIt YYYY-MM-DD HH-mm`. Windows-illegal characters are stripped, names are capped at 60 characters, duplicates get `-2`, `-3`.

## Known limits

- No one-click "Paste" button: UXP can't read images from the clipboard outside the webview, so you must click the zone and press Ctrl+V.
- Page title can't be used for naming: Chrome doesn't put it on the clipboard.
- The project must be saved (ClipIt needs a folder to save into).
- Drag-and-drop and URL-only pastes are implemented but weren't covered by the spike.
