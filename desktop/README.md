# AutoFeatureTour desktop

The same UI as `aft ui`, as a Windows app: an icon to double-click, its own window and taskbar entry, and no Node.js,
ffmpeg or command line to install first. The old browser UI (`aft ui`, `start.cmd`) is unchanged and still works.

```
cd desktop
npm install                 # Electron and electron-builder (dev only)
npm start                   # run it from the checkout: engine and data are this checkout, as for `aft ui`
npm run dist                # dist/AutoFeatureTour-Setup-<version>.exe, a per-user installer (no admin)
npm run dist:dir            # dist/win-unpacked/, the same app without the installer (quicker to try)
```

`npm run dist` needs the checkout's own `npm ci` first (the engine's `node_modules` go into the app).

## How it works

- `main.mjs` starts `ui/server.mjs` as a child process on Electron's own Node (`ELECTRON_RUN_AS_NODE`), listening on a
  **named pipe**, not a port, and shows `ui/public/` in a window through an `aft://` protocol that forwards each request
  to the pipe with the access token. Nothing else on the machine can reach the UI. Every `aft` command the UI runs
  uses Electron's executable as Node too.
- **Data** (platforms, runs and videos, saved logins, `.env`) lives in `%LOCALAPPDATA%\AutoFeatureTour`
  (`AFT_HOME` overrides it; File › Open data folder). The engine reads `AFT_HOME` for everything that isn't code
  (`src/home.mjs`). From a checkout (`npm start`) the data is the checkout, as before.
- **First run:** the app opens **Setup** (☰ › Setup), which lists what the computer has and lacks. INSTALL IT /
  INSTALL EVERYTHING run `aft setup browser|ffmpeg`. A failed download says why (a company certificate, a busy site, no
  connection, a proxy) and what to do.
- Closing the window while a job is running asks first, and stops the jobs before quitting. One instance per user:
  a second double-click focuses the window.

## What the installer carries

| build | installer | first run downloads |
|---|---|---|
| `slim` (default) | ~120 MB: Electron, the engine, Playwright's video-capture ffmpeg | Chromium (~150 MB, from Playwright's CDN) and ffmpeg (~120–200 MB: gyan.dev's essentials build, else BtbN's GitHub build; SHA-256 checked), into the data folder |
| `AFT_DESKTOP_BUNDLE=full npm run dist` | ~430 MB with a "full" ffmpeg; less with `FFMPEG_DIR=<an essentials build's bin>` | nothing: for machines that can't download |
| `AFT_DESKTOP_BROWSER=msedge` (either) | no Chromium | nothing for the browser: each machine's Microsoft Edge records (its version varies by machine) |

Every dependency is public: Chromium from Playwright, ffmpeg from gyan.dev or GitHub (GPL builds). A slim installer
redistributes no ffmpeg: each user downloads it. `AFT_FFMPEG_URL` points `aft setup ffmpeg` at a company mirror.

Downloads and the engine's own requests trust the Windows certificate store as well as Node's, so networks that inspect
TLS with a company root certificate work. Electron's Node doesn't do that by itself.

## Not done yet

- **Code signing:** unsigned, so SmartScreen warns on the first install. Set `CSC_LINK` / `CSC_KEY_PASSWORD` (or
  `win.signtoolOptions`) to a code-signing certificate.
- **Updates:** no auto-update. electron-builder's `publish` + `electron-updater` can add it (a file share or an
  internal server).
- **Icon:** `scripts/make-icon.mjs` draws a placeholder `build/icon.png`. Replace it with a designed one.
- Platform files created from templates keep `"$schema": "../../schemas/…"`, which doesn't resolve outside a checkout
  (editor hints only; the engine validates regardless).
