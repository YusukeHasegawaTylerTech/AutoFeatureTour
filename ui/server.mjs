#!/usr/bin/env node
// AutoFeatureTour UI: a local web app over the files and the CLI.
//   node ui/server.mjs [--port 4777] [--no-open] [--root <checkout>] [--home <data folder>] [--exit-with-ui] [--pipe <name>]
// --exit-with-ui (start.cmd / start.mjs): stop when the last UI page has been closed for a while and no job is running.
// While it runs, <root>/.sessions/ui.json says where (pid, port, url with the token; git-ignored), so start.mjs can reuse it.
// --root (or AFT_ROOT) picks the checkout whose CLI is used (default: this one); --home (or AFT_HOME) the folder whose
// platforms/, out/, auth/ and .env are used (default: that checkout). The desktop app (desktop/) sets --home.
// --pipe (the desktop app): listen on a named pipe instead of a port, write no ui.json, open nothing, and stop when the
// parent process goes away (it sends "shutdown" over IPC to stop the running jobs first).
// It never imports engine internals: it reads platforms/ and out/, writes definition files, and runs `aft … --json`
// as child processes. Bound to 127.0.0.1; every call needs the token printed in the URL (kept in a cookie).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const uiDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(uiDir, 'public');
const argv = process.argv.slice(2);
const opt = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const checkout = path.resolve(opt('--root') ?? process.env.AFT_ROOT ?? path.resolve(uiDir, '..'));   // the code
const root = path.resolve(opt('--home') ?? process.env.AFT_HOME ?? checkout);                         // the data
process.env.AFT_HOME = root;   // the engine modules this server imports (tts, reuse) and every command it runs
const port = Number(opt('--port') ?? 4777);
const pipe = opt('--pipe');
const cli = path.join(checkout, 'src', 'cli.mjs');
const outDir = path.join(root, 'out');
const platformsDir = path.join(root, 'platforms');
// AFT_UI_TOKEN fixes the token (for scripted use, e.g. recording a tour of the UI); default: random per start.
const token = process.env.AFT_UI_TOKEN || crypto.randomBytes(16).toString('hex');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.yml': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8', '.vtt': 'text/vtt', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.wav': 'audio/wav', '.zip': 'application/zip', '.svg': 'image/svg+xml' };

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const within = (base, p) => { const r = path.resolve(base, p); return r === base || r.startsWith(base + path.sep) ? r : null; };
// limit: the most characters to read (an image upload's base64); past it the request is refused with e.tooLarge.
const body = (req, limit = Infinity) => new Promise((ok, bad) => { let s = '', over = false;
  // Past the limit the rest is read and dropped, so the answer comes after the whole request (no reset connection).
  req.on('data', c => { if (over) return; s += c; if (s.length > limit) { over = true; s = ''; } });
  req.on('end', () => { if (over) return bad(Object.assign(new Error('the request is too large'), { tooLarge: true }));
  try { ok(s ? JSON.parse(s) : {}); } catch (e) { bad(e); } }); });
const writeAtomic = (f, text) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text); fs.renameSync(tmp, f);
};

/** name, name-2, name-3 … : the first that doesn't exist in dir (with ext). */
function freeName(dir, name, ext) {
  const base = String(name).replace(/[^\w.-]+/g, '-');
  for (let i = 1; ; i++) { const n = i === 1 ? base : `${base}-${i}`; if (!fs.existsSync(path.join(dir, n + ext))) return n; }
}

// ---- platforms ----
// Editable: every definition / support file under platforms/<p>/. Never dotfiles (.env), auth state or node_modules.
const EDITABLE = /\.(json|mjs|md|ps1|cs|html|css|txt)$/i;
function platformFile(rel) {
  const f = within(root, rel ?? '');
  if (!f || !f.startsWith(platformsDir + path.sep)) return null;
  const parts = path.relative(platformsDir, f).split(path.sep);
  if (parts.length < 2 || parts.some(p => p.startsWith('.') || p === 'node_modules') || !EDITABLE.test(f)) return null;
  return f;
}
function kindOf(rel) {
  const [a, b] = rel.split('/');
  if (b === undefined) return { 'platform.json': 'platform', 'environments.json': 'environments', 'login.json': 'login' }[a] ?? 'other';
  if (/\.tour\.(json|mjs)$/.test(b)) return 'tour';
  return { fragments: 'fragment', fixtures: 'fixture', mocks: 'mocks' }[a] ?? 'other';
}
function walkFiles(dir, base, rel = '') {
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith('.') || f === 'node_modules') continue;
    const p = path.join(dir, f), r = rel ? `${rel}/${f}` : f;
    if (isDir(p)) out.push(...walkFiles(p, base, r));
    else if (EDITABLE.test(f)) out.push({ path: `${base}/${r}`, rel: r, kind: kindOf(r), size: fs.statSync(p).size });
  }
  return out;
}
const envFile = dir => readJson(path.join(dir, 'environments.json')) ?? {};
const envNames = envs => Object.keys(envs).filter(k => !k.startsWith('$') && k !== 'default');
function listPlatforms() {
  if (!isDir(platformsDir)) return [];
  return fs.readdirSync(platformsDir).filter(n => !n.startsWith('.') && isDir(path.join(platformsDir, n))).map(name => {
    const dir = path.join(platformsDir, name), envs = envFile(dir);
    const tours = walkFiles(dir, `platforms/${name}`).filter(f => f.kind === 'tour').map(f => ({ file: f.rel.replace(/^tours\//, ''), path: f.path }));
    return { name, default: envs.default, environments: envNames(envs), tours };
  });
}
function dotEnvNames() {
  try { return fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/).map(l => /^\s*([A-Za-z_]\w*)\s*=/.exec(l)?.[1]).filter(Boolean); }
  catch { return []; }
}
function platformDetail(name) {
  const dir = within(platformsDir, name);
  if (!dir || path.dirname(dir) !== platformsDir || !isDir(dir)) return null;
  const files = walkFiles(dir, `platforms/${name}`);
  // {env:NAME} references in its JSON files, and whether each is set: names only, never values.
  const refs = new Set();
  for (const f of files.filter(f => f.path.endsWith('.json')))
    for (const m of fs.readFileSync(path.join(root, f.path), 'utf8').matchAll(/\{env:([A-Za-z_]\w*)\}/g)) refs.add(m[1]);
  const dot = new Set(dotEnvNames());
  const env = [...refs].sort().map(n => ({ name: n, source: n in process.env ? 'environment' : dot.has(n) ? '.env' : null }));
  const authDir = path.join(root, 'auth', name);
  // auth/<platform>/<env>/<role>.json; a <role>.json directly under auth/<platform>/ is the old layout, no longer read.
  const logins = !isDir(authDir) ? [] : fs.readdirSync(authDir).flatMap(e => {
    const p = path.join(authDir, e);
    if (!isDir(p)) return e.endsWith('.json') ? [{ env: null, role: e.replace(/\.json$/, ''), legacy: true, savedAt: fs.statSync(p).mtime }] : [];
    return fs.readdirSync(p).filter(f => f.endsWith('.json'))
      .map(f => ({ env: e, role: f.replace(/\.json$/, ''), savedAt: fs.statSync(path.join(p, f)).mtime }));
  });
  const envs = envFile(dir);
  // Per environment: shared (QA: data must carry {run.tag}) and whether it has "reset" hooks.
  const envInfo = Object.fromEntries(envNames(envs).map(e => [e, { baseUrl: envs[e]?.baseUrl ?? null, shared: !!envs[e]?.shared, reset: Array.isArray(envs[e]?.reset) && envs[e].reset.length > 0 }]));
  return { name, files, env, logins, default: envs.default, environments: envNames(envs), envInfo, baseUrl: envs[envs.default]?.baseUrl, cleanup: pendingCleanup(name) };
}

/**
 * The {data.<key>} values a tour's steps can use, and where each comes from: platform.json "data" < the environment's
 * "data" < the tour's fixtures (later wins, as the engine merges them). Values that are {env:NAME} references stay as
 * the reference, and keys that look like credentials are masked: the UI shows names, never secrets.
 */
const SECRET_KEY = /pass|secret|token|key|pwd|credential/i;
function tourData(rel) {
  const f = platformFile(rel);
  if (!f || !/\.tour\.json$/.test(f)) return null;
  const tour = readJson(f);
  const pname = path.relative(platformsDir, f).split(path.sep)[0], dir = path.join(platformsDir, pname);
  const envs = envFile(dir), env = tour?.env ?? envs.default;
  const out = {};
  const add = (data, source) => { for (const [k, v] of Object.entries(data ?? {})) {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    out[k] = { value: SECRET_KEY.test(k) && !/^\{env:\w+\}$/.test(s) ? '●●●' : s, source };
  } };
  add(readJson(path.join(dir, 'platform.json'))?.data, 'platform');
  if (env) add(envs[env]?.data, `environment ${env}`);
  for (const fx of tour?.fixtures ?? []) add(readJson(path.join(dir, 'fixtures', `${fx}.json`))?.data, `fixture ${fx}`);
  return { platform: pname, env: env ?? null, data: out };
}

// ---- slides: the tour editor's Slides panel (slides-editor.js) ----
/**
 * A tour the Slides panel may work on: a platform tour (platforms/<p>/…/*.tour.json) or a tour in a run folder
 * (out/**\/tour.json, out/**\/*.tour.json). { file, dir, platformDir } or null. A tour in out/ that names a platform
 * still gets that platform's dir (shared slides, its slides style).
 */
function slideTour(rel) {
  const pf = platformFile(rel);
  if (pf) return /\.tour\.json$/.test(pf) ? { file: pf, dir: path.dirname(pf), platformDir: path.join(platformsDir, path.relative(platformsDir, pf).split(path.sep)[0]) } : null;
  const f = within(root, String(rel ?? ''));
  if (!f || !f.startsWith(outDir + path.sep) || !/(^|[\\/.])tour\.json$/.test(f) || path.relative(outDir, f).split(path.sep).some(x => x.startsWith('.'))) return null;   // not out/.trash/

  return { file: f, dir: path.dirname(f), platformDir: null };
}
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg)$/i;
const MAX_IMAGE = 20 * 1024 * 1024;
/** A slides style ({ theme, accent, logo, font, footer }) with logo, and font when it is a file, absolute against dir. */
function absStyle(style, dir) {
  if (!style || typeof style !== 'object') return {};
  const s = { ...style };
  if (typeof s.logo === 'string' && s.logo) s.logo = path.resolve(dir, s.logo);
  if (typeof s.font === 'string' && /\.(woff2?|ttf|otf)$/i.test(s.font.trim())) s.font = path.resolve(dir, s.font.trim());
  return s;
}
// One preview at a time: previewSlide keeps one warm browser, and the gallery asks for ten thumbnails at once.
let previewQueue = Promise.resolve();
async function slidePreview({ path: rel, doc, scene }) {
  const t = slideTour(rel);
  if (!t) return { status: 403, body: { error: 'only platform tours (platforms/<name>/tours/*.tour.json) and tours under out/' } };
  const tour = doc && typeof doc === 'object' ? doc : readJson(t.file);
  if (!tour) return { status: 400, body: { error: 'no tour there (or it isn\'t JSON)' } };
  const i = Number(scene ?? 0), sc = Array.isArray(tour.scenes) ? tour.scenes[i] : null;
  if (!Number.isInteger(i) || !sc) return { status: 400, body: { error: `no scene ${i + 1} in the tour` } };
  if (!sc.slide) return { status: 400, body: { error: `scene ${i + 1} isn't a slide` } };
  const platformDir = t.platformDir ?? (typeof tour.platform === 'string' && isDir(path.join(platformsDir, tour.platform)) ? path.join(platformsDir, tour.platform) : null);
  const style = { ...absStyle(platformDir ? readJson(path.join(platformDir, 'platform.json'))?.slides : null, platformDir ?? t.dir), ...absStyle(tour.slides, t.dir) };
  const run = async () => {
    const { previewSlide } = await import('../src/slides.mjs');
    if (typeof previewSlide !== 'function') throw new Error('this version of the engine has no slide preview');
    const r = await previewSlide(structuredClone(sc), { tour: structuredClone(tour), dir: t.dir, platformDir, style, number: i + 1, total: tour.scenes.length });
    return { image: `data:image/png;base64,${Buffer.from(r.png).toString('base64')}`, warnings: r.warnings ?? [], narration: r.narration ?? '', title: r.title ?? sc.title ?? '' };
  };
  const job = previewQueue.then(run);
  previewQueue = job.catch(() => {});
  try { return { status: 200, body: await job }; } catch (e) { return { status: 400, body: { error: String(e?.message ?? e).split('\n')[0] } }; }
}
/** Saves an image for a slide under <tourDir>/images/, never over another file: { file: 'images/<name>' }. */
function saveSlideImage({ path: rel, name, data }) {
  const t = slideTour(rel);
  if (!t) return { status: 403, body: { error: 'only platform tours (platforms/<name>/tours/*.tour.json) and tours under out/' } };
  const base = path.basename(String(name ?? ''));
  const ext = IMAGE_EXT.exec(base)?.[1]?.toLowerCase();
  if (!ext) return { status: 400, body: { error: 'png, jpg, gif, webp or svg images only' } };
  if (typeof data !== 'string' || !data) return { status: 400, body: { error: 'data (base64) required' } };
  const b64 = data.replace(/^data:[^,]*,/, '');
  if (b64.length * 0.75 > MAX_IMAGE + 4) return { status: 400, body: { error: 'the image is over 20 MB' } };
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length) return { status: 400, body: { error: 'the image is empty' } };
  if (bytes.length > MAX_IMAGE) return { status: 400, body: { error: 'the image is over 20 MB' } };
  const dir = path.join(t.dir, 'images');
  fs.mkdirSync(dir, { recursive: true });
  const stem = base.slice(0, -(ext.length + 1)).replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '') || 'image';
  for (let k = 0; k < 1000; k++) {
    const n = freeName(dir, stem, `.${ext}`);
    try { fs.writeFileSync(path.join(dir, `${n}.${ext}`), bytes, { flag: 'wx' }); return { status: 200, body: { file: `images/${n}.${ext}` } }; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }   // another upload took the name meanwhile: the next one
  }
  return { status: 409, body: { error: 'no free file name' } };
}

// ---- trash: deleted items live under out/.trash/<stamp>/<path relative to the checkout>; restore moves them back ----
const trashDir = path.join(outDir, '.trash');
/**
 * Each trashed item: its stamp, where it came from, what kind it is, and whether its old place is free again. Every
 * delete has its own stamp, so a stamp holds one item; item.json (written by delete) names it. Older stamps without
 * it: out/<name>/<run> is a run; under platforms/, a single file is a file, anything else the platform.
 */
function listTrash() {
  if (!isDir(trashDir)) return [];
  const leaves = (d, rel = '') => fs.readdirSync(d).flatMap(e => { const p = path.join(d, e), r = rel ? `${rel}/${e}` : e; return isDir(p) ? leaves(p, r) : [r]; });
  const items = [];
  for (const stamp of fs.readdirSync(trashDir).sort().reverse()) {
    const base = path.join(trashDir, stamp);
    if (!isDir(base)) continue;
    let item = readJson(path.join(base, 'item.json'));
    if (!item?.path) {
      const files = leaves(base).filter(r => r !== 'item.json');
      if (!files.length) continue;
      const parts = files[0].split('/');
      item = parts[0] === 'out' ? { kind: 'run', path: parts.slice(0, 3).join('/') }
        : parts[0] === 'platforms' && files.length === 1 && parts.length > 2 ? { kind: 'file', path: files[0] }
        : parts[0] === 'platforms' ? { kind: 'platform', path: parts.slice(0, 2).join('/') } : null;
    }
    if (!item || !fs.existsSync(path.join(base, ...item.path.split('/')))) continue;
    items.push({ id: stamp, stamp, path: item.path, kind: item.kind, deletedAt: stampTime(stamp), exists: fs.existsSync(path.join(root, ...item.path.split('/'))) });
  }
  return items;
}
const stampTime = s => { const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/.exec(s); return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : null; };
function restoreTrash(id) {
  const item = listTrash().find(i => i.id === id);
  if (!item) return { code: 404, error: 'nothing in the trash by that name' };
  if (item.exists) return { code: 409, error: `${item.path} exists again; rename or delete that one first` };
  const base = path.join(trashDir, item.stamp), src = path.join(base, ...item.path.split('/')), dest = within(root, item.path);
  if (!dest || !(dest.startsWith(platformsDir + path.sep) || dest.startsWith(outDir + path.sep))) return { code: 403, error: 'outside platforms/ and out/' };
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(src, dest);
  fs.rmSync(base, { recursive: true, force: true });   // the stamp held only this item
  return { code: 200, restored: item.path };
}

// ---- test data left behind: runs whose ledger.json still has undo pending (src/ledger.mjs; read as files) ----
const OPEN_UNDO = new Set(['pending', 'done', 'undo-failed']);
function pendingCleanup(platform) {
  const runs = [];
  if (!isDir(outDir)) return { runs, items: 0 };
  for (const name of fs.readdirSync(outDir)) {
    const base = path.join(outDir, name);
    if (name.startsWith('.') || name === 'sessions' || !isDir(base)) continue;
    for (const id of fs.readdirSync(base)) {
      const l = readJson(path.join(base, id, 'ledger.json'));
      if (!l || (platform && l.platform !== platform)) continue;
      const items = (l.items ?? []).filter(i => i.undo && OPEN_UNDO.has(i.status)).map(i => ({ name: i.name, kind: i.kind, status: i.status, error: i.undoError ?? null }));
      if (items.length) runs.push({ id: `${name}/${id}`, env: l.env ?? null, tag: l.tag ?? null, startedAt: l.startedAt, items, stage: l.stage?.live ? 'live' : l.stage?.kept ? 'kept' : null });
    }
  }
  return { runs, items: runs.reduce((n, r) => n + r.items.length, 0) };
}

// ---- runs ----
const classOf = e => e ? (/^(SCRIPT|CRITERION|APP|LOGIN|TOOLING|UNREACHABLE|INTERRUPTED)/.exec(e)?.[1]?.toLowerCase() ?? 'error') : undefined;
/**
 * A run folder's video and captions file names: { video, captions, burned } (each only when there is one). Captions
 * burned into the picture are in captions.vtt ("burned": the player shows no caption track; the markers still use it).
 */
function videoFiles(dir) {
  const named = `${path.basename(path.dirname(dir))}-${path.basename(dir)}`;
  const pick = ext => [`tour_${named}.${ext}`, `${named}.${ext}`, `tour.${ext}`].find(f => fs.existsSync(path.join(dir, f)));
  const video = pick('mp4'), captions = pick('vtt') ?? (fs.existsSync(path.join(dir, 'captions.vtt')) ? 'captions.vtt' : undefined);
  const burned = captions === 'captions.vtt' && fs.existsSync(path.join(dir, 'captions.ass'));
  return { ...(video ? { video } : {}), ...(captions ? { captions } : {}), ...(burned ? { burned } : {}) };
}

function listRuns() {
  if (!isDir(outDir)) return [];
  const runs = [];
  for (const name of fs.readdirSync(outDir)) {
    const base = path.join(outDir, name);
    if (name === 'sessions' || name.startsWith('.') || !isDir(base)) continue;
    for (const id of fs.readdirSync(base)) {
      const info = readJson(path.join(base, id, 'run.json'));
      if (!info) continue;
      const run = { id: `${name}/${id}`, name, command: info.command, status: info.status, startedAt: info.startedAt,
        finishedAt: info.finishedAt, seconds: info.seconds, error: info.error, input: info.input, class: info.class ?? classOf(info.error),
        // The video and its captions: tour_<name>-<run id>.mp4 / .vtt (tour.mp4 / tour.vtt in runs made before).
        ...videoFiles(path.join(base, id)) };
      // A dry run (validate) finishes "done" even when steps failed: the verdict is in validation.json.
      const v = info.command === 'validate' && info.status === 'done' ? readJson(path.join(base, id, 'validation.json')) : null;
      if (v?.blocking > 0) {
        const bad = (v.report ?? []).filter(s => s.ok === false && !s.optional);
        const f = bad[0] ?? {};
        const cls = f.failure ?? (f.kind === 'check' ? 'criterion' : 'script');
        Object.assign(run, { status: 'failed', class: cls, failedSteps: v.blocking,
          error: `${cls.toUpperCase()} failure: ${f.scene} step ${f.step} ${JSON.stringify(f.spec ?? {})}: ${f.error ?? 'failed'}`
            + (f.suggestions?.length ? ` (did you mean "${f.suggestions[0]}"?)` : '') });
      }
      // The review's reading of the outcome (src/review.mjs): passed, passed-with-issues, needs-review, failed, failed-app-issue
      const rv = (v ?? (info.command === 'validate' ? readJson(path.join(base, id, 'validation.json')) : readJson(path.join(base, id, 'report.json'))))?.review;
      if (rv) Object.assign(run, { verdict: rv.verdict, verdictLabel: rv.label, openFindings: rv.open });
      runs.push(run);
    }
  }
  return runs.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
}
function runDetail(id) {
  const dir = within(outDir, id);
  if (!dir || !isDir(dir)) return null;
  const files = [];
  const walk = (d, rel = '') => { for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f), r = rel ? `${rel}/${f}` : f;
    if (isDir(p)) walk(p, r); else files.push({ path: r, size: fs.statSync(p).size });
  } };
  walk(dir);
  return { id, run: readJson(path.join(dir, 'run.json')), report: readJson(path.join(dir, 'report.json')),
    timings: readJson(path.join(dir, 'timings.json')), files, ...videoFiles(dir),
    // What the run created and what it set up: artifacts (fields already masked) and each ledger item's outcome
    // (never the undo steps themselves, which can hold values).
    artifacts: readJson(path.join(dir, 'artifacts.json'))?.artifacts ?? [],
    ledger: (l => (l ? { tag: l.tag ?? null, items: (l.items ?? []).map(({ id: n, name, kind, fixture, artifact, status, error, undoError, undo }) =>
      ({ id: n, name, kind, fixture: fixture ?? null, artifact: artifact ?? null, status, error: error ?? null, undoError: undoError ?? null, undo: undo ? (undo.steps ? 'steps' : 'hooks') : null })) } : null))(readJson(path.join(dir, 'ledger.json'))) };
}

// ---- jobs: CLI child processes, output streamed over SSE ----
const jobs = new Map();
const ALLOWED = new Set(['validate', 'render', 'run', 'doctor', 'generate', 'platform', 'login', 'session', 'snapshot', 'locate', 'try-step', 'export', 'import', 'suggest-fix', 'cleanup', 'reset', 'stage', 'converse', 'retell', 'audiences', 'make', 'heal']);
// import only reads files the UI saved itself (POST /api/upload-export), each in its own folder under out/.imports/
const importsDir = path.join(outDir, '.imports');
function startJob(args, { command = [cli, ...args, '--json'] } = {}) {
  const id = crypto.randomBytes(6).toString('hex');
  const job = { id, args, lines: [], done: false, result: null, listeners: new Set(), startedAt: new Date().toISOString() };
  jobs.set(id, job);
  const child = spawn(process.execPath, command, { windowsHide: true, cwd: root, env: { ...process.env, AFT_HOME: root, MSYS_NO_PATHCONV: '1', FORCE_COLOR: '0' } });
  job.child = child;
  const emit = (ev, data) => { for (const l of job.listeners) l(ev, data); };
  let stdout = '', partial = '';
  child.stdout.on('data', c => (stdout += c));
  child.stderr.on('data', c => {
    const parts = (partial + c).split(/\r?\n/); partial = parts.pop();
    for (const line of parts) { job.lines.push(line); emit('line', line); }
  });
  child.on('error', e => job.lines.push(String(e)));
  child.on('close', code => {
    if (partial) { job.lines.push(partial); emit('line', partial); }
    try { job.result = JSON.parse(stdout); } catch { job.result = { ok: code === 0, exitCode: code, raw: stdout.slice(-4000) }; }
    job.done = true; job.exitCode = code;
    emit('done', job.result);
  });
  return job;
}
/** Runs `aft <args> --json` and waits for its one JSON result (at most timeoutMs): { code, result }. Not a listed job. */
function runCli(args, { timeoutMs = 60000 } = {}) {
  return new Promise(ok => {
    const child = spawn(process.execPath, [cli, ...args, '--json'], { windowsHide: true, cwd: root, env: { ...process.env, AFT_HOME: root, MSYS_NO_PATHCONV: '1', FORCE_COLOR: '0' } });
    let stdout = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.stdout.on('data', c => (stdout += c));
    child.stderr.on('data', c => (stderr = (stderr + c).slice(-4000)));
    child.on('error', e => (stderr += String(e)));
    child.on('close', code => {
      clearTimeout(timer);
      let result;
      try { result = JSON.parse(stdout); }
      catch { result = { ok: false, exitCode: code, error: { message: timedOut ? `no answer in ${timeoutMs / 1000} s` : stderr.trim().split(/\r?\n/).pop() || `exited with code ${code}` } }; }
      ok({ code, result });
    });
  });
}

// ---- audiences (src/audiences.mjs): who a video is for, and which scenes of a tour have narration for each ----
const AUDIENCE_RE = /^[a-z][a-z0-9-]*$/;
/** { audiences, variants } for a platform tour (its platform's and its own audiences); the built-ins without a path. */
async function audiencesFor(rel) {
  const { audienceDefs, listAudiences } = await import('../src/audiences.mjs');
  if (!rel) return { audiences: listAudiences(audienceDefs({})), variants: {} };
  const f = platformFile(rel);
  if (!f || !/\.tour\.json$/.test(f)) return null;
  const tour = readJson(f);
  if (!tour) return { status: 404, error: 'no readable tour there' };
  const pname = path.relative(platformsDir, f).split(path.sep)[0];
  const platform = readJson(path.join(platformsDir, pname, 'platform.json'));
  // per audience: the scenes (numbered from 1) that have their own narration, and which of those are generated, not reviewed
  const variants = {};
  (tour.scenes ?? []).forEach((s, i) => {
    for (const [name, v] of Object.entries(s?.narrations ?? {})) {
      const e = (variants[name] ??= { scenes: [], generated: [] });
      e.scenes.push(i + 1);
      if (v && typeof v === 'object' && v.generated) e.generated.push(i + 1);
    }
  });
  return { audiences: listAudiences(audienceDefs({ platform: platform?.audiences, tour: tour.audiences })), variants };
}

/** Checks POST /api/voices/try's body: { args } for `aft voices --try …`, or { error }. */
function voiceTryArgs({ voice, audience, rate, speech, text } = {}) {
  const set = v => v != null && v !== '';
  if (set(voice) && (typeof voice !== 'string' || voice.length > 120 || /^-|[\r\n]/.test(voice))) return { error: 'voice: a name of at most 120 characters' };
  if (set(rate) && !/^-?\d+$/.test(String(rate)) || set(rate) && Math.abs(Number(rate)) > 10) return { error: 'rate: a whole number from -10 to 10' };
  if (set(speech) && !['sapi', 'piper', 'silent'].includes(speech)) return { error: 'speech: sapi, piper or silent' };
  if (set(audience) && (typeof audience !== 'string' || !AUDIENCE_RE.test(audience))) return { error: 'audience: lower-case letters, digits and - (starting with a letter)' };
  if (set(text) && (typeof text !== 'string' || text.length > 300)) return { error: 'text: at most 300 characters' };
  // "--x=value" forms, so a value that starts with "-" is never read as a flag
  return { args: ['voices', set(voice) ? `--try=${voice}` : '--try', ...(set(audience) && audience !== 'default' ? [`--audience=${audience}`] : []),
    ...(set(rate) ? [`--rate=${Number(rate)}`] : []), ...(set(speech) ? [`--speech=${speech}`] : []), ...(set(text) ? [`--say=${text}`] : []), '--no-play'] };
}

const jobView = j => ({ id: j.id, args: j.args, startedAt: j.startedAt, done: j.done, exitCode: j.exitCode, result: j.result });

// ---- stages (aft stage): .sessions/stage-*.json, the daemon's state; never its control token or port ----
const sessionsDir = path.join(root, '.sessions');
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const stageFiles = () => (isDir(sessionsDir) ? fs.readdirSync(sessionsDir).filter(f => /^stage-[\w-]+\.json$/.test(f)) : [])
  .map(f => readJson(path.join(sessionsDir, f))).filter(Boolean);
function listStages() {
  return stageFiles().map(s => {
    const st = s.stage ?? {};
    const alive = !!s.pid && pidAlive(s.pid);
    const runDir = st.runDir ?? s.outDir ?? null;
    const run = runDir ? readJson(path.join(runDir, 'run.json')) : null;
    const rel = runDir && within(outDir, runDir) ? path.relative(outDir, runDir).split(path.sep).join('/') : null;
    return { name: s.name, alive, state: alive ? st.state ?? s.status : 'dead', tour: st.tour ?? null, tourFile: st.tourFile ? path.relative(root, st.tourFile).split(path.sep).join('/') : null,
      platform: s.platform ?? st.platform ?? null, env: s.env ?? st.env ?? null, role: st.role ?? null, as: st.as ?? null, point: st.point ?? {}, reached: st.reached ?? null,
      run: rel, runStatus: run?.status ?? null, tag: st.tag ?? null, keep: !!st.keep, note: st.note ?? null, url: s.url ?? null, startedAt: st.startedAt ?? null,
      error: st.error ?? s.error ?? null, class: st.class ?? s.class ?? null, failing: st.failing ?? null, artifacts: st.artifacts ?? [], toUndo: st.toUndo ?? [], warnings: st.warnings ?? [],
      sourceRun: st.sourceRun && within(outDir, st.sourceRun) ? path.relative(outDir, st.sourceRun).split(path.sep).join('/') : null };
  });
}
/** Brings a live stage's browser window to the front (the token stays on this side). */
async function openStage(name) {
  const s = stageFiles().find(x => x.name === name);
  if (!s?.port || !s.token || !pidAlive(s.pid)) return { status: 404, body: { error: 'no such live stage' } };
  const r = await fetch(`http://127.0.0.1:${s.port}/`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aft-token': s.token }, body: JSON.stringify({ op: 'open' }) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

// ---- files ----
function serveFile(req, res, file) {
  let st; try { st = fs.statSync(file); } catch { return send(res, 404, { error: 'not found' }); }
  if (st.isDirectory()) return send(res, 404, { error: 'not found' });
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
  if (range && st.size) {
    const start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${st.size}` });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': st.size, 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

// ---- make (aft make): <run>/make.json, written by the command on every phase change ----
/** make.json plus where it is: runDir (absolute) and run (out/-relative, the run page's id). */
const makeView = (doc, d) => ({ ...doc, runDir: d, run: path.relative(outDir, d).split(path.sep).join('/') });
/** The newest make.json under out/<name>/<run>/ (by modification time), or null. */
function latestMake() {
  let best = null, bestT = -1;
  if (!isDir(outDir)) return null;
  for (const name of fs.readdirSync(outDir)) {
    if (name.startsWith('.')) continue;
    const base = path.join(outDir, name);
    if (!isDir(base)) continue;
    for (const run of fs.readdirSync(base)) {
      const f = path.join(base, run, 'make.json');
      try { const t = fs.statSync(f).mtimeMs; if (t > bestT) { best = f; bestT = t; } } catch { /* not a make run */ }
    }
  }
  return best;
}

// ---- routes ----
async function api(req, res, url) {
  const p = url.pathname, m = req.method, q = k => url.searchParams.get(k) ?? '';
  if (m === 'GET' && p === '/api/info') return send(res, 200, { root, checkout, desktop: !!pipe });
  // The installed narrators, for the voice pickers (aft voices): the default provider's, and Piper's (--speech piper).
  if (m === 'GET' && p === '/api/voices') {
    const { listVoices, piperVoices } = await import('../src/tts.mjs');
    return send(res, 200, { voices: await listVoices().catch(() => []), piper: piperVoices() });
  }
  // Who a video is for: the built-in audiences plus a tour's platform's and its own, and which scenes have narration for each.
  if (m === 'GET' && p === '/api/audiences') {
    let r;
    try { r = await audiencesFor(q('path')); } catch (e) { return send(res, 500, { error: e.message.split('\n')[0] }); }
    if (!r) return send(res, 403, { error: 'only platform tours (platforms/<name>/tours/*.tour.json)' });
    return r.error ? send(res, r.status, { error: r.error }) : send(res, 200, r);
  }
  // ▶ next to the voice picker: a short sample in that voice (aft voices --try … --no-play), answered as the wav itself.
  if (m === 'POST' && p === '/api/voices/try') {
    let b; try { b = await body(req); } catch { return send(res, 400, { error: 'not JSON' }); }
    const t = voiceTryArgs(b && typeof b === 'object' ? b : {});
    if (t.error) return send(res, 400, { error: t.error });
    const { result } = await runCli(t.args);
    const wav = typeof result?.data?.wav === 'string' ? path.resolve(root, result.data.wav) : null;
    if (!result?.ok || !wav || !/\.wav$/i.test(wav) || !fs.existsSync(wav))
      return send(res, result?.exitCode === 1 ? 400 : 500, { error: result?.error?.message ?? 'no sample was made' });
    const bytes = fs.readFileSync(wav);
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': bytes.length, 'cache-control': 'no-store' });
    return res.end(bytes);
  }
  // Each open UI page holds this stream; with --exit-with-ui the server stops after the last one has gone.
  if (m === 'GET' && p === '/api/alive') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': alive\n\n');
    pages.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { clearInterval(ping); pages.delete(res); lastPageGone = Date.now(); });
    return;
  }
  if (m === 'GET' && p === '/api/platforms') return send(res, 200, listPlatforms());
  if (m === 'GET' && p === '/api/platform') {
    const d = platformDetail(q('name'));
    return d ? send(res, 200, d) : send(res, 404, { error: 'no such platform' });
  }
  if (p === '/api/pfile') {
    const rel = q('path'), f = platformFile(rel);
    if (!f) return send(res, 403, { error: 'only definition files under platforms/<name>/ (not dotfiles, auth state or node_modules)' });
    if (m === 'GET') return fs.existsSync(f) ? send(res, 200, { path: rel, text: fs.readFileSync(f, 'utf8') }) : send(res, 404, { error: 'not found' });
    if (m === 'PUT') {
      const { text, create } = await body(req);
      if (typeof text !== 'string') return send(res, 400, { error: 'text required' });
      if (create && fs.existsSync(f)) return send(res, 409, { error: `${rel} already exists` });
      if (f.endsWith('.json')) { try { JSON.parse(text); } catch (e) { return send(res, 400, { error: `not JSON: ${e.message}` }); } }
      writeAtomic(f, text);
      return send(res, 200, { saved: rel });
    }
  }
  // ---- clone / delete. Delete never erases: it moves the item under out/.trash/<stamp>/ (same relative path).
  if (m === 'POST' && p === '/api/clone') {
    const { kind, path: rel, name } = await body(req);
    if (kind === 'platform') {
      const src = within(platformsDir, String(rel ?? ''));
      if (!src || path.dirname(src) !== platformsDir || !isDir(src)) return send(res, 404, { error: 'no such app' });
      const to = freeName(platformsDir, name ?? `${path.basename(src)}-copy`, '');
      fs.cpSync(src, path.join(platformsDir, to), { recursive: true, filter: f => !path.basename(f).startsWith('.') || f === src });
      for (const f of walkFiles(path.join(platformsDir, to), `platforms/${to}`).filter(f => f.kind === 'tour' && f.path.endsWith('.json'))) {
        const file = path.join(root, f.path), t = readJson(file);
        if (t?.platform === path.basename(src)) { t.platform = to; writeAtomic(file, JSON.stringify(t, null, 2) + '\n'); }
      }
      return send(res, 200, { name: to, path: `platforms/${to}` });
    }
    const src = platformFile(rel);
    if (!src || !fs.existsSync(src)) return send(res, 404, { error: 'no such file' });
    const ext = /\.tour\.json$/.test(src) ? '.tour.json' : path.extname(src);
    const base = path.basename(src).slice(0, -ext.length);
    const to = freeName(path.dirname(src), name ?? `${base}-copy`, ext);
    const dest = path.join(path.dirname(src), to + ext);
    let text = fs.readFileSync(src, 'utf8');
    if (ext === '.tour.json') { const t = JSON.parse(text); if (t.name) t.name = to; text = JSON.stringify(t, null, 2) + '\n'; }
    writeAtomic(dest, text);
    return send(res, 200, { path: path.relative(root, dest).replaceAll('\\', '/') });
  }
  if (m === 'POST' && p === '/api/delete') {
    const { kind, path: rel } = await body(req);
    const target = kind === 'platform' ? (() => { const d = within(platformsDir, String(rel ?? '')); return d && path.dirname(d) === platformsDir && isDir(d) ? d : null; })()
      : kind === 'run' ? (() => { const d = within(outDir, String(rel ?? '')); return d && path.dirname(path.dirname(d)) === outDir && fs.existsSync(path.join(d, 'run.json')) ? d : null; })()
      : platformFile(rel);
    if (!target || !fs.existsSync(target)) return send(res, 404, { error: 'nothing to delete there' });
    if ([...jobs.values()].some(j => !j.done)) return send(res, 409, { error: 'something is still running; try again when it finishes' });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(outDir, '.trash', stamp, path.relative(root, target));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(target, dest);
    const from = path.relative(root, target).replaceAll('\\', '/');
    fs.writeFileSync(path.join(outDir, '.trash', stamp, 'item.json'), JSON.stringify({ path: from, kind: kind === 'platform' || kind === 'run' ? kind : 'file' }) + '\n');
    return send(res, 200, { trashed: path.relative(root, dest).replaceAll('\\', '/') });
  }
  if (m === 'GET' && p === '/api/trash') return send(res, 200, listTrash());
  if (m === 'POST' && p === '/api/restore') {
    const { id } = await body(req);
    if ([...jobs.values()].some(j => !j.done)) return send(res, 409, { error: 'something is still running; try again when it finishes' });
    const r = restoreTrash(String(id ?? ''));
    return r.error ? send(res, r.code, { error: r.error }) : send(res, 200, { restored: r.restored });
  }
  if (m === 'GET' && p === '/api/reuse') {   // which browser scenes' footage MAKE VIDEO can reuse (aft run --reuse); src/reuse.mjs
    const f = platformFile(q('path'));
    if (!f || !/\.tour\.json$/.test(f)) return send(res, 403, { error: 'only platform tours (platforms/<name>/tours/*.tour.json)' });
    const force = String(q('force') ?? '').split(',').filter(x => /^\d+$/.test(x));
    const audience = q('audience');   // the plan for that audience's video (out/<name>-<audience>/)
    if (audience && !AUDIENCE_RE.test(audience)) return send(res, 400, { error: 'audience: lower-case letters, digits and -' });
    const { previewFor } = await import('../src/reuse.mjs');
    try { return send(res, 200, { preview: await previewFor({ file: f, toolRoot: root, outRoot: process.env.AFT_OUT_DIR ? path.resolve(process.env.AFT_OUT_DIR) : outDir, force,
      ...(audience && audience !== 'default' ? { audience } : {}) }) }); }
    catch (e) { return send(res, 200, { preview: null, error: e.message.split('\n')[0] }); }
  }
  // ---- the Slides panel: templates (src/slide-templates.mjs), one slide drawn (src/slides.mjs), images beside the tour
  if (m === 'GET' && p === '/api/slide-templates') {
    try { const { listTemplates } = await import('../src/slide-templates.mjs'); return send(res, 200, { templates: listTemplates() }); }
    catch (e) { return send(res, 501, { error: `slide templates aren't available: ${String(e.message).split('\n')[0]}`, templates: [] }); }
  }
  if (m === 'POST' && p === '/api/slide-preview') {
    let b; try { b = await body(req); } catch (e) { return send(res, 400, { error: `not JSON: ${e.message}` }); }
    const r = await slidePreview(b);
    return send(res, r.status, r.body);
  }
  if (m === 'POST' && p === '/api/slide-image') {
    let b;
    // base64 is 4/3 the size; a little more for the path and name
    try { b = await body(req, Math.ceil(MAX_IMAGE * 4 / 3) + 64 * 1024); }
    catch (e) { return send(res, 400, { error: e.tooLarge ? 'the image is over 20 MB' : `not JSON: ${e.message}` }); }
    const r = saveSlideImage(b);
    return send(res, r.status, r.body);
  }
  if (m === 'GET' && p === '/api/tour-asset') {   // an image beside a tour (the Slides panel's annotation canvas)
    const t = slideTour(q('path'));
    if (!t) return send(res, 403, { error: 'only platform tours (platforms/<name>/tours/*.tour.json) and tours under out/' });
    const f = within(t.dir, q('file'));
    if (!f || f === t.dir || !IMAGE_EXT.test(f)) return send(res, 403, { error: 'only images in the tour\'s folder' });
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");   // an SVG opened on its own runs no script
    return serveFile(req, res, f);
  }
  if (m === 'GET' && p === '/api/tour-data') {
    const d = tourData(q('path'));
    return d ? send(res, 200, d) : send(res, 403, { error: 'only platform tours (platforms/<name>/tours/*.tour.json)' });
  }
  if (m === 'GET' && p === '/api/schema') {   // a definition file's JSON Schema, for the forms (the same files the CLI checks)
    const type = q('type');
    if (!/^[a-z]+$/.test(type)) return send(res, 400, { error: 'type: tour, platform, environments, login, fragment, fixture, mocks' });
    const s = readJson(path.join(checkout, 'schemas', `${type}.schema.json`)), common = readJson(path.join(checkout, 'schemas', 'common.schema.json'));
    return s ? send(res, 200, { schema: s, common }) : send(res, 404, { error: `no schema "${type}"` });
  }
  if (m === 'PUT' && p === '/api/secret') {
    // Saves one credential the platform references as {env:NAME} into the checkout's .env (git-ignored).
    // Write-only: no endpoint ever returns a value.
    const { platform, name, value } = await body(req);
    const d = platformDetail(String(platform ?? ''));
    if (!d) return send(res, 404, { error: 'no such platform' });
    if (!d.env.some(e => e.name === name)) return send(res, 403, { error: `${platform} doesn't use {env:${name}}` });
    if (typeof value !== 'string' || !value || /[\r\n]/.test(value)) return send(res, 400, { error: 'one line of text, please' });
    const file = path.join(root, '.env');
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
    const quoted = /^\s|\s$|^["']/.test(value) ? `"${value}"` : value;
    const re = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
    const i = lines.findIndex(l => re.test(l));
    if (i >= 0) lines[i] = `${name}=${quoted}`;
    else { if (lines.length && lines.at(-1) === '') lines.pop(); lines.push(`${name}=${quoted}`, ''); }
    writeAtomic(file, lines.join('\n'));
    return send(res, 200, { saved: name });
  }
  if (m === 'GET' && p === '/api/conversation') {   // a conversation's state (generate --converse): out/**/conversation.json
    const f = within(root, path.join(q('run') ?? '', 'conversation.json'));
    if (!f || !f.startsWith(outDir + path.sep)) return send(res, 403, { error: 'only conversations under out/' });
    const c = readJson(f);
    return c ? send(res, 200, { ...c, runDir: path.dirname(f) }) : send(res, 404, { error: 'no conversation there' });
  }
  if (m === 'GET' && p === '/api/make') {   // a ticket-to-video run's progress and result (aft make): out/**/make.json
    const d = within(root, q('run'));
    if (!d || !d.startsWith(outDir + path.sep) || d.startsWith(path.join(outDir, '.trash') + path.sep)) return send(res, 403, { error: 'only run folders under out/' });
    const doc = readJson(path.join(d, 'make.json'));
    return doc ? send(res, 200, makeView(doc, d)) : send(res, 404, { error: 'no make.json there' });
  }
  if (m === 'GET' && p === '/api/make/latest') {   // the newest out/<name>/<run>/make.json
    const f = latestMake(), doc = f && readJson(f);
    return doc ? send(res, 200, makeView(doc, path.dirname(f))) : send(res, 404, { error: 'no make runs yet' });
  }
  if (p === '/api/tour') {   // generated tours in run folders (out/**/tour.json)
    const rel = q('path'), f = within(root, rel);
    if (!f || !f.startsWith(outDir + path.sep) || !/tour\.json$/.test(f)) return send(res, 403, { error: 'only tour.json files under out/' });
    if (m === 'GET') return fs.existsSync(f) ? send(res, 200, { path: rel, text: fs.readFileSync(f, 'utf8') }) : send(res, 404, { error: 'not found' });
    if (m === 'PUT') {
      const { text } = await body(req);
      try { JSON.parse(text); } catch (e) { return send(res, 400, { error: `not JSON: ${e.message}` }); }
      writeAtomic(f, text);
      return send(res, 200, { saved: rel });
    }
  }
  if (m === 'GET' && p === '/api/runs') return send(res, 200, listRuns());
  if (m === 'GET' && p === '/api/run') {
    const d = runDetail(q('id'));
    return d ? send(res, 200, d) : send(res, 404, { error: 'no such run' });
  }
  if (m === 'GET' && p.startsWith('/api/file/')) {   // /api/file/<name>/<run>/<path in run>
    const f = within(outDir, decodeURIComponent(p.slice('/api/file/'.length)));
    return f ? serveFile(req, res, f) : send(res, 403, { error: 'outside out/' });
  }
  if (m === 'POST' && p === '/api/upload-export') {
    // an .aft.json dropped on the page: checked to be an export, then saved under out/.imports/<stamp>-<id>/ (never overwrites)
    const { name, text } = await body(req);
    let doc; try { doc = JSON.parse(text); } catch { return send(res, 400, { error: "That file isn't an exported script (it isn't JSON)." }); }
    if (doc?.schema !== 'aft-export/1') return send(res, 400, { error: "That file isn't an exported script (made with EXPORT, a .aft.json file)." });
    const base = String(name ?? 'script.aft.json').replace(/[^\w.-]+/g, '-').replace(/^\.+/, '') || 'script.aft.json';
    const dir = path.join(importsDir, `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, base.endsWith('.json') ? base : `${base}.json`);
    fs.writeFileSync(file, text);
    return send(res, 200, { file: path.relative(root, file), tour: doc.tour?.name ?? null, source: doc.source ?? {} });
  }
  if (m === 'GET' && p === '/api/stages') return send(res, 200, listStages());
  if (m === 'POST' && p === '/api/stage-open') { const { name } = await body(req); const r = await openStage(String(name ?? '')); return send(res, r.status, r.body); }
  // the start page's banners: test data runs left behind (all apps), and one-click fixes for the machine
  if (m === 'GET' && p === '/api/cleanup-summary') {   // not a live stage's data (in use) or one kept on purpose
    const runs = pendingCleanup(null).runs.filter(r => !r.stage);
    return send(res, 200, { runs, items: runs.reduce((n, r) => n + r.items.length, 0) });
  }
  const sm = /^\/api\/setup\/(browser|ffmpeg)$/.exec(p);   // the start page's INSTALL IT buttons: aft setup <item>, as a job
  if (m === 'POST' && sm) return send(res, 200, jobView(startJob(['setup', sm[1]])));
  if (m === 'GET' && p === '/api/jobs') return send(res, 200, [...jobs.values()].map(jobView).reverse());
  if (m === 'POST' && p === '/api/jobs') {
    const { args } = await body(req);
    if (!Array.isArray(args) || !args.every(a => typeof a === 'string') || !ALLOWED.has(args[0]))
      return send(res, 400, { error: `allowed commands: ${[...ALLOWED].join(', ')}` });
    if (args[0] === 'import' && !path.resolve(root, args[1] ?? '').startsWith(importsDir + path.sep))
      return send(res, 400, { error: 'import takes a file uploaded through /api/upload-export' });
    return send(res, 200, jobView(startJob(args)));
  }
  const jm = /^\/api\/jobs\/([a-f0-9]+)(\/events|\/stop|\/enter)?$/.exec(p);
  if (jm) {
    const job = jobs.get(jm[1]);
    if (!job) return send(res, 404, { error: 'no such job' });
    // `aft login --manual` waits for Enter once the person has signed in in its browser window
    if (m === 'POST' && jm[2] === '/enter') { if (!job.done) job.child?.stdin?.write('\n'); return send(res, 200, { sent: !job.done }); }
    if (m === 'POST' && jm[2] === '/stop') { job.child?.kill('SIGINT'); return send(res, 200, { stopping: true }); }
    if (jm[2] === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      const write = (ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
      for (const l of job.lines) write('line', l);
      if (job.done) { write('done', job.result); return res.end(); }
      const l = (ev, data) => { write(ev, data); if (ev === 'done') res.end(); };
      job.listeners.add(l);
      req.on('close', () => job.listeners.delete(l));
      return;
    }
    return send(res, 200, { ...jobView(job), lines: job.lines });
  }
  send(res, 404, { error: 'unknown endpoint' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.searchParams.get('token') === token) {
    res.writeHead(302, { 'set-cookie': `aft_ui=${token}; HttpOnly; SameSite=Strict; Path=/`, location: '/' });
    return res.end();
  }
  const cookie = /(?:^|;\s*)aft_ui=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (cookie !== token) return send(res, 401, 'Open the URL printed by `node ui/server.mjs` (it carries the access token).', 'text/plain');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const f = within(publicDir, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    return f ? serveFile(req, res, f) : send(res, 404, { error: 'not found' });
  } catch (e) { if (!res.headersSent) send(res, 500, { error: e.message }); }
});

// ---- life: the state file, and --exit-with-ui ----
const pages = new Set();
let lastPageGone = Date.now();
const stateFile = path.join(root, '.sessions', 'ui.json');
const dropState = () => { try { if (JSON.parse(fs.readFileSync(stateFile, 'utf8')).pid === process.pid) fs.rmSync(stateFile); } catch { /* not ours, or gone */ } };
process.on('exit', dropState);
if (argv.includes('--exit-with-ui')) {
  // A reload or a navigation drops the stream for a moment: wait out a grace period; never while a job runs.
  const GRACE = Number(process.env.AFT_UI_GRACE_SECONDS ?? 20) * 1000;
  setInterval(() => {
    if (pages.size || [...jobs.values()].some(j => !j.done) || Date.now() - lastPageGone < GRACE) return;
    console.log('the last UI window was closed: stopping');
    process.exit(0);
  }, 2000).unref();
  // Nobody ever opened it: give the first window time to come up (lastPageGone starts at launch).
  lastPageGone = Date.now() + 40000;
}

const shutdown = () => { for (const j of jobs.values()) j.child?.kill('SIGINT'); process.exit(0); };
if (pipe) {
  // The desktop app: its window is the only client, through the pipe; nothing for start.mjs to reuse.
  const where = process.platform === 'win32' ? `\\\\.\\pipe\\${pipe}` : path.join(root, '.sessions', `${pipe}.sock`);
  if (process.platform !== 'win32') fs.rmSync(where, { force: true });
  process.on('message', m => { if (m === 'shutdown') shutdown(); });
  process.on('disconnect', shutdown);
  server.listen(where, () => { console.log(`AutoFeatureTour UI: pipe ${where}\n  data: ${root}\n  CLI: ${cli}`); process.send?.({ ready: where }); });
} else server.listen(port, '127.0.0.1', () => {
  const link = `http://127.0.0.1:${server.address().port}/?token=${token}`;
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ pid: process.pid, port: server.address().port, url: link, root, exitWithUi: argv.includes('--exit-with-ui'), startedAt: new Date().toISOString() }, null, 2));
  console.log(`AutoFeatureTour UI: ${link}\n  data: ${root}\n  CLI: ${cli}`);
  if (!argv.includes('--no-open') && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', link], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, shutdown);
