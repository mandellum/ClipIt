# ClipIt

Premiere Pro UXP plugin: copy an image in your browser, paste it into ClipIt, get a properly named, Premiere-ready file in your Project panel.

**Status: Phase 1 spike.** `spike/` is a throwaway test panel that reports which clipboard, file-write, conversion and import paths actually work in Premiere's UXP. The real plugin (Phase 2) gets built from those results.

## Load the spike in UXP Developer Tool (UDT)

1. Premiere Pro 25.6+: open it, open or **save** a project (test 3D and 5 need a project on disk).
2. Premiere: Settings > Plugins > enable **Developer Mode**, then restart Premiere.
3. UDT: **Add Plugin** > pick `spike/manifest.json`.
4. On the ClipIt Spike row: **••• > Load**. The panel opens (also under Window > UXP Plugins > ClipIt Spike).
5. After editing code: **••• > Reload**. For console logs: **••• > Debug**.

## Run the tests

1. In Chrome: right-click an image > **Copy image**.
2. **Read clipboard** (test 1).
3. Click the purple WebView box, press **Ctrl/Cmd+V** (test 2). Also try the panel textarea (2b).
4. **Fetch + write** (test 3). If test 1/2 found an `<img src>`, its URL is filled in automatically.
5. **Convert current image to PNG** (test 4). Use a WebP or AVIF source to make it meaningful.
6. **Import last saved file** (test 5).
7. Screenshot the log, or click **Copy log** and paste the text.

Extra checks: copy an image *file* in Explorer/Finder and paste into the WebView (tests `getClipboardFilePaths`); click **read() in webview**.
