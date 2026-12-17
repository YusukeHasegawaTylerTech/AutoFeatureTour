// AutoFeatureTour desktop: the same UI as `aft ui`, in a window of its own, with nothing to install first.
//
// The window shows ui/public/ through the aft:// protocol. Each request goes to ui/server.mjs, which runs as a child
// process (Electron's own Node, ELECTRON_RUN_AS_NODE) listening on a named pipe, not a port: nothing else on the
// machine can reach it, and the access token never leaves this process. The server runs `aft … --json` as it does
// for `aft ui`, with Electron's executable as Node, so the engine needs no Node install.
//
// Packaged (electron-builder, see package.json): the engine (src/, ui/, schemas/, node_modules/) is in
// resources/engine. A slim build (the default, scripts/prepare.mjs) downloads Chromium and ffmpeg on first use: the start
// page's INSTALL IT buttons run `aft setup`, into the data folder; a full build carries them in resources/. The data
// (platforms/, out/, auth/, .env) is in %LOCALAPPDATA%\AutoFeatureTour, since the install folder isn't the place for it.
// From a checkout (`npm start` here): the engine and the data are the checkout, as for `aft ui`. AFT_HOME picks
// another data folder either way.
import { app, BrowserWindow, dialog, Menu, protocol, shell } from 'electron';
import { fork } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const packaged = app.isPackaged;
const engine = packaged ? path.join(process.resourcesPath, 'engine') : path.resolve(here, '..');
const home = path.resolve(process.env.AFT_HOME
  || (packaged ? path.join(process.env.LOCALAPPDATA ?? app.getPath('appData'), 'AutoFeatureTour') : engine));
const icon = path.join(here, 'build', 'icon.png');
const ORIGIN = 'aft://app';

protocol.registerSchemesAsPrivileged([{ scheme: 'aft',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

if (!app.requestSingleInstanceLock()) app.exit(0);   // one window per machine user: a second double-click focuses it
app.setAppUserModelId('com.autofeaturetour.desktop');

// ---- the UI server ----
const token = crypto.randomBytes(16).toString('hex');
let server = null, socket = null, quitting = false;
const logFile = path.join(home, 'out', 'desktop-server.log');

function startServer() {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = fs.openSync(logFile, 'a');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', AFT_HOME: home, AFT_UI_TOKEN: token };
  if (packaged) {
    // the bundled Chromium, headless included (no headless shell is shipped), or each machine's Edge (scripts/prepare.mjs)
    let bundle = {}; try { bundle = JSON.parse(fs.readFileSync(path.join(here, 'build', 'bundle.json'), 'utf8')); } catch { /* an older build */ }
    env.AFT_BROWSER_CHANNEL ||= bundle.browserChannel ?? 'chromium';
    const shipped = path.join(process.resourcesPath, 'ms-playwright');
    if (bundle.bundle === 'slim') {
      // the browser is downloaded into the data folder (INSTALL IT: aft setup browser), so an update of the app keeps
      // it; the small parts that came with the app (Playwright's ffmpeg, winldd) are copied in beside it
      env.PLAYWRIGHT_BROWSERS_PATH = path.join(home, 'ms-playwright');
      for (const d of fs.existsSync(shipped) ? fs.readdirSync(shipped) : []) {
        const to = path.join(env.PLAYWRIGHT_BROWSERS_PATH, d);
        if (!fs.existsSync(to)) fs.cpSync(path.join(shipped, d), to, { recursive: true });
      }
    } else env.PLAYWRIGHT_BROWSERS_PATH = shipped;
    // a bundled ffmpeg (full bundle) first; else the one aft setup puts in <data>/tools/ffmpeg (the CLI adds it)
    env.PATH = `${path.join(process.resourcesPath, 'ffmpeg')}${path.delimiter}${env.PATH ?? ''}`;
  }
  const name = `aft-ui-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  server = fork(path.join(engine, 'ui', 'server.mjs'), ['--pipe', name, '--root', engine, '--home', home],
    { cwd: home, env, execPath: process.execPath, stdio: ['ignore', log, log, 'ipc'], windowsHide: true });
  return new Promise((ok, bad) => {
    server.on('message', m => { if (m?.ready) { socket = m.ready; ok(); } });
    server.on('exit', code => {
      if (!socket) return bad(new Error(`the UI server stopped (code ${code}) before it was ready; see ${logFile}`));
      if (quitting) return;
      dialog.showErrorBox('AutoFeatureTour stopped', `Its engine stopped unexpectedly (code ${code}).\n\nThe log: ${logFile}`);
      app.exit(1);
    });
  });
}

/** One request to the UI server over the pipe; the token goes in as the cookie the server expects. */
function forward(method, pathAndQuery, headers = {}, bodyBuf = null) {
  return new Promise((ok, bad) => {
    const req = http.request({ socketPath: socket, method, path: pathAndQuery,
      headers: { ...headers, host: 'app', cookie: `aft_ui=${token}`, ...(bodyBuf ? { 'content-length': bodyBuf.length } : {}) } }, ok);
    req.on('error', bad);
    req.end(bodyBuf ?? undefined);
  });
}

async function handle(request) {
  const url = new URL(request.url);
  const headers = {};
  for (const [k, v] of request.headers) if (!/^(host|cookie|origin|referer|content-length)$/i.test(k)) headers[k] = v;
  const bodyBuf = request.body ? Buffer.from(await request.arrayBuffer()) : null;
  let res;
  try { res = await forward(request.method, url.pathname + url.search, headers, bodyBuf); }
  catch (e) { return new Response(`AutoFeatureTour's engine isn't answering: ${e.message}`, { status: 502 }); }
  const out = new Headers();
  for (const [k, v] of Object.entries(res.headers)) if (k !== 'set-cookie' && v !== undefined) out.set(k, Array.isArray(v) ? v.join(', ') : v);
  if ([204, 304].includes(res.statusCode)) { res.resume(); return new Response(null, { status: res.statusCode, headers: out }); }
  return new Response(Readable.toWeb(res), { status: res.statusCode, headers: out });
}

async function runningJobs() {
  try {
    const res = await forward('GET', '/api/jobs');
    let s = ''; for await (const c of res) s += c;
    return JSON.parse(s).filter(j => !j.done);
  } catch { return []; }
}

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  quitting = true;
  const gone = new Promise(ok => server.once('exit', ok));
  try { server.send('shutdown'); } catch { /* already gone */ }
  await Promise.race([gone, new Promise(ok => setTimeout(ok, 5000))]);
  if (server.exitCode === null) server.kill();
}

// ---- the window ----
let win = null;

function isOurs(u) { return u.startsWith(`${ORIGIN}/`) || u === ORIGIN; }

function createWindow() {
  win = new BrowserWindow({ width: 1400, height: 900, minWidth: 900, minHeight: 600, title: 'AutoFeatureTour',
    icon: fs.existsSync(icon) ? icon : undefined, show: false, backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
  win.once('ready-to-show', () => win.show());
  // Links to the app under test, Jira, docs…: the user's own browser. aft:// pages (a report, a file) open in a window here.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isOurs(url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 1100, height: 800, icon: fs.existsSync(icon) ? icon : undefined } };
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!isOurs(url)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  win.on('close', async e => {
    if (quitting) return;
    e.preventDefault();
    const jobs = await runningJobs();
    if (jobs.length) {
      const names = jobs.slice(0, 5).map(j => `• aft ${(j.args ?? []).slice(0, 2).join(' ')}`).join('\n');
      const { response } = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Keep working', 'Stop them and quit'],
        defaultId: 0, cancelId: 0, title: 'AutoFeatureTour', message: `${jobs.length === 1 ? 'A job is' : `${jobs.length} jobs are`} still running`,
        detail: `${names}\n\nQuitting stops ${jobs.length === 1 ? 'it' : 'them'}; a recording in progress is lost.` });
      if (response === 0) return;
    }
    quitting = true;
    await stopServer();
    app.quit();
  });
  win.loadURL(`${ORIGIN}/`);
}

function menu() {
  const open = p => () => { fs.mkdirSync(p, { recursive: true }); shell.openPath(p); };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'Open data folder', click: open(home) },
      { label: 'Open videos and runs', click: open(path.join(home, 'out')) },
      { label: 'Open engine log', click: () => shell.openPath(logFile) },
      { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Help', submenu: [{ label: 'About AutoFeatureTour', click: () => dialog.showMessageBox(win, { type: 'info', title: 'AutoFeatureTour',
      message: `AutoFeatureTour ${app.getVersion()}`, detail: `Data: ${home}\nEngine: ${engine}\nElectron ${process.versions.electron} · Node ${process.versions.node}` }) }] }]));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { if (!quitting) { quitting = true; stopServer(); } });

app.whenReady().then(async () => {
  try { await startServer(); } catch (e) { dialog.showErrorBox('AutoFeatureTour could not start', e.message); return app.exit(1); }
  protocol.handle('aft', handle);
  menu();
  createWindow();
});
