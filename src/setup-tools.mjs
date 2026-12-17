// `aft setup [browser|ffmpeg]`: fetch what the engine needs from where it is published, for machines (and the slim
// desktop app) that don't have it. Nothing is installed system-wide: the browser goes where Playwright keeps it
// (PLAYWRIGHT_BROWSERS_PATH, else its cache) and ffmpeg into <data>/tools/ffmpeg/, which the CLI puts first on PATH.
//   browser  Playwright's Chromium (npx playwright install chromium): playwright.dev's CDN. With AFT_BROWSER_CHANNEL
//            =chromium, without the headless shell; with msedge, only Playwright's video-capture ffmpeg (4 MB).
//   ffmpeg   ffmpeg.exe + ffprobe.exe, Windows builds with libx264, libass and vpx (everything the engine uses), GPL:
//            gyan.dev's "release essentials", else BtbN's GitHub build; each checked against its published SHA-256.
//            AFT_FFMPEG_URL: a zip of your own (a company mirror; <url>.sha256 is checked if it exists).
// Downloads trust the Windows certificate store as well as Node's own (networks that inspect TLS use a company root
// certificate only Windows knows). A failure says what went wrong in plain words, with a fix: error.data =
// { item, problem: certificate | busy | offline | blocked | proxy | checksum | other, hint, detail }.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { browserChannel, browserExecutable } from './browser.mjs';
import { codeRoot, homeRoot } from './home.mjs';
import { which } from './util.mjs';

export const ffmpegHome = () => path.join(homeRoot, 'tools', 'ffmpeg');
const exe = process.platform === 'win32' ? '.exe' : '';
const FFMPEG_SOURCES = [
  { name: 'gyan.dev', url: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip', sums: u => `${u}.sha256` },
  { name: 'GitHub (BtbN)', url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
    sums: () => 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256' },
];

/** An ffmpeg that `aft setup ffmpeg` installed goes first on PATH, for this process and every one it starts. */
export function useInstalledTools() {
  const dir = ffmpegHome();
  if (fs.existsSync(path.join(dir, `ffmpeg${exe}`)) && !(process.env.PATH ?? '').split(path.delimiter).includes(dir))
    process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ''}`;
}

/** Trust the system's certificates too (Node 22.19+ / 24.5+), as browsers do; older Nodes keep their own list. */
export function trustSystemCertificates() {
  if (typeof tls.getCACertificates !== 'function' || typeof tls.setDefaultCACertificates !== 'function') return;
  try { tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])]); }
  catch { /* no system store here */ }
}
const systemCaFlag = () => (process.allowedNodeEnvironmentFlags?.has('--use-system-ca') ? '--use-system-ca' : null);

// ---- what went wrong, in plain words ----
const CERT = /SELF_SIGNED_CERT|UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_VERIFY_LEAF|CERT_HAS_EXPIRED|ERR_TLS_CERT|self[- ]signed certificate|unable to verify the first certificate/i;
const OFFLINE = /ENOTFOUND|EAI_AGAIN|getaddrinfo/i;
const BLOCKED = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|EHOSTUNREACH|ENETUNREACH|socket hang up/i;
const HINTS = {
  certificate: 'This network inspects secure connections with its own certificate, and the download doesn\'t trust it. Ask IT for the company\'s root certificate (a .pem file) and set NODE_EXTRA_CA_CERTS to it, or install the tool by hand.',
  busy: 'The download site is busy or down for a moment. Try again in a few minutes.',
  offline: 'This computer can\'t look up the download site: it looks offline. Check the internet connection, then try again.',
  blocked: 'The download site didn\'t answer: a firewall or proxy may be blocking it. If your company uses a proxy, set HTTPS_PROXY, or ask IT to allow the site.',
  proxy: 'A proxy asked for a sign-in (HTTP 407). Set HTTPS_PROXY with the proxy\'s address, or ask IT.',
  checksum: 'The downloaded file isn\'t the one the site published (it may have been cut short or changed on the way). Nothing was installed. Try again.',
  other: 'See the log for details.',
};
const classify = text => CERT.test(text) ? 'certificate' : OFFLINE.test(text) ? 'offline' : BLOCKED.test(text) ? 'blocked'
  : /\b407\b/.test(text) ? 'proxy' : /\b(429|50[0-9])\b/.test(text) ? 'busy' : 'other';
const failure = (item, what, problem, detail) => Object.assign(new Error(`${what}: ${HINTS[problem]}${problem === 'other' ? ` (${detail})` : ''}`),
  { data: { item, problem, hint: HINTS[problem], detail } });
const errText = e => [e.message, e.cause?.code, e.cause?.message].filter(Boolean).join(' ');

/** Runs a command, its output to stderr (never stdout: --json); keeps the last lines to say why it failed. */
const child = (cmd, args, opts = {}) => new Promise((ok, bad) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...opts });
  let tail = '';
  const keep = c => { process.stderr.write(c); tail = (tail + c).slice(-4000); };
  p.stdout.on('data', keep); p.stderr.on('data', keep);
  p.on('error', bad);
  p.on('close', code => code === 0 ? ok() : bad(Object.assign(new Error(`${path.basename(cmd)} exited with code ${code}`), { tail })));
});

const playwrightCli = () => {
  const cli = path.join(codeRoot, 'node_modules', 'playwright', 'cli.js');
  if (!fs.existsSync(cli)) throw failure('browser', 'Playwright isn\'t part of this install', 'other', `no ${cli}; reinstall, or npm ci`);
  return cli;
};
async function playwrightInstall(args) {
  const flag = systemCaFlag();
  const env = { ...process.env, ...(flag ? { NODE_OPTIONS: [process.env.NODE_OPTIONS, flag].filter(Boolean).join(' ') } : {}) };
  try { await child(process.execPath, [playwrightCli(), 'install', ...args], { env }); }
  catch (e) { if (e.data) throw e; throw failure('browser', 'The browser download failed', classify(`${e.tail ?? ''} ${e.message}`), (e.tail ?? e.message).trim().split(/\r?\n/).slice(-3).join(' · ')); }
}

export async function setupBrowser({ log = () => {} } = {}) {
  const channel = browserChannel();
  if (channel && channel !== 'chromium') {
    const b = await browserExecutable();
    if (!b.path) throw failure('browser', `${b.name} isn't installed on this computer`, 'other', 'install it, or unset AFT_BROWSER_CHANNEL');
    log(`browser: ${b.name} is used (${b.path}); only Playwright's ffmpeg (video capture, 4 MB) is fetched if missing`);
    await playwrightInstall(['ffmpeg']);
    return { item: 'browser', status: 'present', path: b.path };
  }
  const before = await browserExecutable();
  log(`browser: downloading Playwright's Chromium${channel === 'chromium' ? ' (no headless shell)' : ''}${process.env.PLAYWRIGHT_BROWSERS_PATH ? ` into ${process.env.PLAYWRIGHT_BROWSERS_PATH}` : ''}`);
  await playwrightInstall([...(channel === 'chromium' ? ['--no-shell'] : []), 'chromium']);
  const after = await browserExecutable();
  if (!after.path) throw failure('browser', 'Playwright finished, but its Chromium still isn\'t there', 'other', after.tried ?? 'no path');
  return { item: 'browser', status: before.path ? 'present' : 'installed', path: after.path };
}

async function download(url, file, log) {
  let res;
  try { res = await fetch(url, { redirect: 'follow' }); }
  catch (e) { throw failure('ffmpeg', `Can't download ffmpeg from ${new URL(url).host}`, classify(errText(e)), errText(e)); }
  if (!res.ok || !res.body) throw failure('ffmpeg', `Can't download ffmpeg from ${new URL(url).host}`, classify(`HTTP ${res.status}`), `GET ${url}: HTTP ${res.status} ${res.statusText}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(file);
  const hash = crypto.createHash('sha256');
  let got = 0, shown = -1;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk); got += chunk.length;
      if (!out.write(chunk)) await new Promise(ok => out.once('drain', ok));
      const pct = total ? Math.floor((got / total) * 10) * 10 : -1;
      if (pct > shown) { shown = pct; log(`ffmpeg: ${Math.round(got / 1e6)} MB${total ? ` of ${Math.round(total / 1e6)} MB (${pct}%)` : ''}`); }
    }
  } catch (e) { out.destroy(); throw failure('ffmpeg', 'The ffmpeg download stopped partway', classify(errText(e)), errText(e)); }
  await new Promise((ok, bad) => out.end(err => (err ? bad(err) : ok())));
  return hash.digest('hex');
}

/** The SHA-256 a source publishes for its zip (null: it publishes none). */
async function publishedSum(source, url) {
  const text = await fetch(source.sums(url)).then(r => (r.ok ? r.text() : null)).catch(() => null);
  if (!text) return null;
  const name = path.basename(new URL(url).pathname);
  const line = text.split(/\r?\n/).find(l => l.includes(name)) ?? text;   // a checksums file lists every asset
  return line.match(/\b[a-f0-9]{64}\b/i)?.[0]?.toLowerCase() ?? null;
}

const findFile = (dir, name) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return p;
    if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; }
  }
  return null;
};

async function installFfmpegFrom(source, dir, log) {
  const url = source.url;
  const work = path.join(homeRoot, 'tools', `.ffmpeg-${process.pid}`);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  try {
    log(`ffmpeg: downloading from ${source.name}: ${url}`);
    const zip = path.join(work, 'ffmpeg.zip');
    const sum = await download(url, zip, log);
    const expected = await publishedSum(source, url);
    if (expected && expected !== sum) throw failure('ffmpeg', 'The ffmpeg download didn\'t check out', 'checksum', `SHA-256 ${sum}, published ${expected}`);
    log(expected ? 'ffmpeg: SHA-256 matches the published one' : `ffmpeg: ${source.name} publishes no SHA-256 (downloaded: ${sum})`);
    log('ffmpeg: unpacking');
    const unpacked = path.join(work, 'x');
    fs.mkdirSync(unpacked);
    const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');   // Windows' own bsdtar reads zips
    if (process.platform === 'win32' && fs.existsSync(tar)) await child(tar, ['-xf', zip, '-C', unpacked]);
    else if (process.platform === 'win32') await child('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${unpacked}'`]);
    else await child('unzip', ['-q', zip, '-d', unpacked]);
    const ff = findFile(unpacked, `ffmpeg${exe}`), fp = findFile(unpacked, `ffprobe${exe}`);
    if (!ff || !fp) throw failure('ffmpeg', `The zip from ${source.name} has no ffmpeg${exe} / ffprobe${exe}`, 'other', url);
    const staged = path.join(work, 'ffmpeg');
    fs.mkdirSync(staged);
    for (const f of fs.readdirSync(path.dirname(ff))) if (/^(ffmpeg|ffprobe)(\.exe)?$|\.dll$/i.test(f)) fs.copyFileSync(path.join(path.dirname(ff), f), path.join(staged, f));
    const licence = findFile(unpacked, 'LICENSE') ?? findFile(unpacked, 'LICENSE.txt');
    if (licence) fs.copyFileSync(licence, path.join(staged, 'LICENSE'));
    fs.writeFileSync(path.join(staged, 'source.json'), JSON.stringify({ source: source.name, url, sha256: sum, verified: !!expected, installedAt: new Date().toISOString() }, null, 2) + '\n');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(staged, dir);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

export async function setupFfmpeg({ log = () => {}, force = false } = {}) {
  const dir = ffmpegHome();
  if (!force && which('ffmpeg') && which('ffprobe')) { log(`ffmpeg: already here (${which('ffmpeg')})`); return { item: 'ffmpeg', status: 'present', path: which('ffmpeg') }; }
  if (process.platform !== 'win32' && !process.env.AFT_FFMPEG_URL)
    throw failure('ffmpeg', 'ffmpeg isn\'t installed', 'other', 'install it with the system\'s package manager (apt install ffmpeg / brew install ffmpeg)');
  const sources = process.env.AFT_FFMPEG_URL ? [{ name: 'AFT_FFMPEG_URL', url: process.env.AFT_FFMPEG_URL, sums: u => `${u}.sha256` }] : FFMPEG_SOURCES;
  for (const s of sources) {
    try { await installFfmpegFrom(s, dir, log); break; }
    catch (e) {
      // a network that blocks or doesn't trust one site usually does the same to the next; a busy or broken site may not
      if (!e.data || ['certificate', 'offline', 'proxy'].includes(e.data.problem) || s === sources.at(-1)) throw e;
      log(`ffmpeg: ${s.name} failed (${e.data.detail}); trying ${sources[sources.indexOf(s) + 1].name}`);
    }
  }
  useInstalledTools();
  log(`ffmpeg: installed in ${dir}`);
  return { item: 'ffmpeg', status: 'installed', path: path.join(dir, `ffmpeg${exe}`) };
}

/** aft setup [browser|ffmpeg]: no item means both; what is already there is left alone (--force: ffmpeg again). */
export async function setup(items, opts = {}) {
  const want = items.length ? items : ['browser', 'ffmpeg'];
  const bad = want.filter(i => !['browser', 'ffmpeg'].includes(i));
  if (bad.length) throw Object.assign(new Error(`aft setup [browser|ffmpeg]: unknown "${bad.join('", "')}"`), { usage: true });
  const done = [];
  for (const i of want) done.push(i === 'browser' ? await setupBrowser(opts) : await setupFfmpeg(opts));
  return { items: done };
}
