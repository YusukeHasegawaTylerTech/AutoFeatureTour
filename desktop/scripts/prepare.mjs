// Gathers what the installer carries beside the engine, into desktop/build/ (git-ignored).
// AFT_DESKTOP_BUNDLE=slim (default): only Playwright's video-capture ffmpeg and winldd (4 MB); the app's start page
//   offers INSTALL IT for Chromium and ffmpeg (aft setup), downloaded into the user's data folder on first use.
// AFT_DESKTOP_BUNDLE=full: everything below, for machines that can't download (about 3× the installer).
//   build/ms-playwright/  what the engine's Playwright version needs: Chromium (the app runs it headless too, with
//                         AFT_BROWSER_CHANNEL=chromium, so no headless shell), Playwright's ffmpeg (video capture) and
//                         winldd; copied from this machine's Playwright cache when it has the right revisions, else downloaded.
//                         AFT_DESKTOP_BROWSER=msedge: no Chromium; the app uses the Edge installed on each machine.
//   build/ffmpeg/         ffmpeg.exe + ffprobe.exe (and any DLLs and the licence beside them), from FFMPEG_DIR or PATH.
//                         An "essentials" build is half a "full" one and has all the engine uses (x264, libass, vpx).
//   build/bundle.json     what was bundled, read by main.mjs ({ browserChannel, bundle })
// Run from desktop/: `npm run prepare-bundle` (part of `npm run dist`). Needs the checkout's `npm ci` first.
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(desktop, '..');
const build = path.join(desktop, 'build');
const fail = msg => { console.error(`prepare: ${msg}`); process.exit(1); };

// ---- the engine's own dependencies ----
const pwCore = path.join(root, 'node_modules', 'playwright-core');
if (!fs.existsSync(pwCore)) fail(`no node_modules in ${root}: run \`npm ci\` there first`);

// ---- Playwright's browsers ----
const browsersDir = path.join(build, 'ms-playwright');
const { browsers } = JSON.parse(fs.readFileSync(path.join(pwCore, 'browsers.json'), 'utf8'));
const browser = process.env.AFT_DESKTOP_BROWSER || 'chromium';
if (!['chromium', 'msedge'].includes(browser)) fail(`AFT_DESKTOP_BROWSER: chromium (default) or msedge, not "${browser}"`);
const bundle = process.env.AFT_DESKTOP_BUNDLE || 'slim';
if (!['slim', 'full'].includes(bundle)) fail(`AFT_DESKTOP_BUNDLE: slim (default) or full, not "${bundle}"`);
const wanted = browsers.filter(b => [...(browser === 'chromium' && bundle === 'full' ? ['chromium'] : []), 'ffmpeg', 'winldd'].includes(b.name))
  .map(b => `${b.name.replaceAll('-', '_')}-${b.revision}`);
const cache = process.env.PLAYWRIGHT_BROWSERS_PATH
  || (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA ?? '', 'ms-playwright') : path.join(os.homedir(), '.cache', 'ms-playwright'));
fs.mkdirSync(browsersDir, { recursive: true });
for (const d of fs.readdirSync(browsersDir)) if (!wanted.includes(d)) fs.rmSync(path.join(browsersDir, d), { recursive: true, force: true });   // old revisions
let missing = false;
for (const d of wanted) {
  const to = path.join(browsersDir, d);
  if (fs.existsSync(to)) { console.log(`browsers: ${d} (already here)`); continue; }
  const from = path.join(cache, d);
  if (fs.existsSync(from)) { console.log(`browsers: ${d} (copied from ${cache})`); fs.cpSync(from, to, { recursive: true }); }
  else missing = true;
}
if (missing) {
  console.log('browsers: downloading what the cache lacks (npx playwright install chromium)');
  execFileSync(process.execPath, [path.join(root, 'node_modules', 'playwright', 'cli.js'), 'install', '--no-shell', ...(wanted.some(d => d.startsWith('chromium-')) ? ['chromium'] : []), 'ffmpeg', 'winldd'],
    { stdio: 'inherit', env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersDir } });
}

// ---- ffmpeg ----
const ffDir = path.join(build, 'ffmpeg');
if (bundle === 'slim') { fs.rmSync(ffDir, { recursive: true, force: true }); fs.mkdirSync(ffDir, { recursive: true }); }
else {
const where = t => { try { return fs.realpathSync(execSync(process.platform === 'win32' ? `where ${t}` : `command -v ${t}`, { encoding: 'utf8' }).split(/\r?\n/)[0].trim()); } catch { return null; } };
const exe = process.platform === 'win32' ? '.exe' : '';
const inDir = t => process.env.FFMPEG_DIR && fs.existsSync(path.join(process.env.FFMPEG_DIR, t + exe)) ? path.join(process.env.FFMPEG_DIR, t + exe) : null;
const ffmpeg = process.env.FFMPEG_DIR ? inDir('ffmpeg') : where('ffmpeg'), ffprobe = process.env.FFMPEG_DIR ? inDir('ffprobe') : where('ffprobe');
if (!ffmpeg || !ffprobe) fail(process.env.FFMPEG_DIR ? `no ffmpeg${exe} and ffprobe${exe} in FFMPEG_DIR (${process.env.FFMPEG_DIR})` : 'ffmpeg / ffprobe not on PATH: winget install Gyan.FFmpeg, then open a new terminal');
if (fs.statSync(ffmpeg).size > 150e6) console.warn(`ffmpeg: ${Math.round(fs.statSync(ffmpeg).size / 1e6)} MB a file (a "full" build): an "essentials" build is about a third of that; FFMPEG_DIR=<its bin folder> uses one`);
fs.rmSync(ffDir, { recursive: true, force: true });
fs.mkdirSync(ffDir, { recursive: true });
const bin = path.dirname(ffmpeg);
for (const f of fs.readdirSync(bin)) if (/^(ffmpeg|ffprobe)(\.exe)?$|\.dll$/i.test(f)) fs.copyFileSync(path.join(bin, f), path.join(ffDir, f));
if (path.dirname(ffprobe) !== bin) fs.copyFileSync(ffprobe, path.join(ffDir, path.basename(ffprobe)));
for (const lic of ['LICENSE', 'LICENSE.txt', 'COPYING.GPLv3', 'README.txt']) {
  const f = path.join(bin, '..', lic);
  if (fs.existsSync(f)) fs.copyFileSync(f, path.join(ffDir, lic));
}
console.log(`ffmpeg: ${fs.readdirSync(ffDir).join(', ')} (from ${bin})`);
}

fs.writeFileSync(path.join(build, 'bundle.json'), JSON.stringify({ browserChannel: browser, bundle }, null, 2) + '\n');
console.log(`bundle: ${bundle}; the app's browser is ${browser === 'msedge' ? "each machine's Microsoft Edge" : bundle === 'full' ? 'the bundled Chromium' : 'Chromium, downloaded on first use (INSTALL IT)'}`);

const size = d => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
console.log(`prepare: done; browsers ${Math.round(size(browsersDir) / 1e6)} MB, ffmpeg ${Math.round(size(ffDir) / 1e6)} MB`);
