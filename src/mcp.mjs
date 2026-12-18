// AutoFeatureTour as an MCP server (Model Context Protocol): the CLI's commands as tools an agent calls directly.
//
//   aft mcp                                            stdio (one client: Claude Code, Desktop, VS Code, Cursor …)
//   aft mcp --http [--host 0.0.0.0] [--port 4778] [--public-url <url>] [--tls-cert f --tls-key f] [--allow-code]
//                                                      Streamable HTTP for a team on a trusted network (src/mcp-http.mjs)
//   aft mcp token add <user> | list | revoke <user>    the HTTP server's bearer tokens (.mcp-server/tokens.json, hashed)
//
// Every tool call that does work runs `aft <command> … --json` as a child process, the way the web UI does: a crash or
// a kill in one run never takes the server down, and leases, run folders, redaction and exit classes are the CLI's.
// Long commands (run, validate, render, generate, batch, stage) are jobs: a call waits up to `wait` seconds, then
// returns the job id and its run folder; `aft_job` waits for it again or stops it. The job keeps running when the
// client goes away.
//
// Policy (stdio: the person's own machine; http: a team server):
//   paths      http: every path is inside the checkout, never .env, auth/, .sessions/, .locks/, .mcp-server/, .git/
//   writes     tours (platforms/<p>/tours/, out/scratch/; aft_retell too), platform notes and story files; http without --allow-code:
//              no .mjs, no platform definition files, and a tour may not carry hooks, launch commands or code steps
//   production an environment named prod / production / live is refused by every tool that drives the app
//   sessions   http: named after the user (<user>-<platform>-<env>-<role>), so two people never share a page
//   audit      http: .mcp-server/audit.jsonl, one line per call (user, tool, redacted arguments, outcome); run.json
//              carries "requestedBy"
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findVideo } from './util.mjs';

export const toolRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const PRODUCTION = /^(prod|production|live)(\b|[-_])/i;
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(toolRoot, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();
const SECRET_KEY = /pass|secret|token|key|pwd|credential|cookie|authorization/i;
const MAX_TEXT = 120000;

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
export const safeUser = u => String(u ?? '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'user';

/** A tool error the agent can act on (bad arguments, refused by policy): isError content, not a protocol error. */
export class ToolError extends Error {}

// ---- policy -------------------------------------------------------------------------------------------------------

const DENY_DIRS = ['auth', '.sessions', '.locks', '.mcp-server', '.git', 'node_modules', 'models'];

export function makePolicy({ root = toolRoot, transport = 'stdio', allowCode, confine } = {}) {
  const remote = transport === 'http';
  return { root: path.resolve(root), remote, allowCode: allowCode ?? !remote, confine: confine ?? remote };
}

/** A path argument resolved against the checkout; refused if policy says it's out of bounds. */
export function resolvePath(policy, p, { what = 'path' } = {}) {
  if (typeof p !== 'string' || !p.trim()) throw new ToolError(`give a ${what}`);
  const abs = path.resolve(policy.root, p.trim());
  const rel = path.relative(policy.root, abs);
  const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  if (policy.confine && !inside) throw new ToolError(`${what} must be inside the AutoFeatureTour checkout on the server (${p})`);
  if (inside) {
    const parts = rel.split(path.sep);
    if (DENY_DIRS.includes(parts[0]) || parts.some(s => /^\.env(\.|$)/i.test(s)))
      throw new ToolError(`${what} ${p} is private to the server (credentials, saved logins, control files)`);
  }
  return abs;
}
const relOf = (policy, abs) => { const r = path.relative(policy.root, abs); return !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : abs; };

/** Where a tool may write: tours, scratch decks, platform notes, story files; with allowCode, platform files too. */
export function writable(policy, abs) {
  const rel = path.relative(policy.root, abs).split(path.sep);
  const ext = path.extname(abs).toLowerCase();
  if (rel[0] === '..' || path.isAbsolute(path.relative(policy.root, abs))) return policy.confine ? 'outside the checkout' : null;
  if (rel.some(s => s.startsWith('.'))) return 'a dotfile or a hidden folder';
  const code = ['.mjs', '.js', '.cjs', '.ps1', '.cmd', '.bat', '.sh', '.py', '.cs'].includes(ext);
  const noCode = 'code (this server runs without --allow-code)';
  if (rel[0] === 'platforms' && rel.length >= 3) {
    if (['tours', 'notes', 'slides'].includes(rel[2]) && !code) return null;
    if (policy.allowCode) return null;
    return code ? noCode : `platform settings (platforms/${rel[1]}/${rel.slice(2).join('/')}): a platform's files are edited on the server, or with --allow-code`;
  }
  if ((rel[0] === 'out' && rel[1] === 'scratch') || (rel[0] === 'examples' && rel[1] === 'stories')) return code && !policy.allowCode ? noCode : null;
  return 'not a tour, deck, story or notes folder (platforms/<p>/tours|notes|slides/, out/scratch/, examples/stories/)';
}

/** Without --allow-code a tour sent by a client may not run commands on the server: no hooks, launch or code steps. */
export function codeInTour(tour) {
  const found = [];
  if (tour && typeof tour === 'object') {
    for (const k of ['hooks', 'launch', 'environments']) if (tour[k] !== undefined) found.push(`"${k}"`);
    const walk = (v, where) => {
      if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${where}[${i}]`));
      if (!v || typeof v !== 'object') return;
      if (typeof v.code === 'string') found.push(`a code step at ${where}`);
      for (const [k, x] of Object.entries(v)) if (k !== 'narration') walk(x, `${where}.${k}`);
    };
    walk(tour.scenes, 'scenes');
  }
  return found;
}

/** The environment a tool would drive: the target, else the tour's, else its platform's default. */
export function environmentOf(policy, { tour, platform, target } = {}) {
  if (target) return String(target);
  let plat = platform;
  if (tour && /\.json$/i.test(tour)) {
    const t = readJson(tour);
    if (t?.env) return t.env;
    plat = plat ?? t?.platform;
  }
  if (plat) return readJson(path.join(policy.root, 'platforms', plat, 'environments.json'))?.default ?? null;
  return null;
}
function refuseProduction(policy, opts) {
  const env = environmentOf(policy, opts);
  if (env && PRODUCTION.test(env)) throw new ToolError(`"${env}" looks like a production environment: aft runs real actions (synthetic or test data only), so it is refused here`);
  return env;
}

/** Arguments for the audit log: secret-looking keys and secret steps' text replaced. */
export function redact(v, key = '') {
  if (SECRET_KEY.test(key) && v != null && typeof v !== 'object') return '***';
  if (Array.isArray(v)) return v.map(x => redact(x));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = v.secret === true && k === 'text' ? '***' : redact(x, k);
    return out;
  }
  return typeof v === 'string' && v.length > 2000 ? `${v.slice(0, 2000)}… (${v.length} chars)` : v;
}

// ---- jobs: CLI child processes -------------------------------------------------------------------------------------

/** One `aft … --json` child process. lines: its log (stderr), last 500; result: the aft-cli/1 document. */
export class Jobs {
  constructor({ policy, cli = process.env.AFT_MCP_CLI ?? path.join(policy.root, 'src', 'cli.mjs'), keep = 200 } = {}) {
    this.policy = policy; this.cli = cli; this.keep = keep; this.map = new Map();
  }
  start(argv, { user, tool, env: extraEnv = {} } = {}) {
    const id = `j-${crypto.randomBytes(4).toString('hex')}`;
    const job = { id, tool, argv, user, startedAt: new Date().toISOString(), lines: [], lineCount: 0, runDir: null, done: false, result: null,
      exitCode: null, listeners: new Set() };
    this.map.set(id, job);
    this.prune();
    const env = { ...process.env, MSYS_NO_PATHCONV: '1', FORCE_COLOR: '0', NO_COLOR: '1', ...(user ? { AFT_MCP_USER: user } : {}), ...extraEnv };
    delete env.AFT_MCP_TOKEN;   // the server's own credential never reaches a run (or its hooks)
    const child = spawn(process.execPath, [this.cli, ...argv, '--json'], { cwd: this.policy.root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    job.child = child;
    let stdout = '', partial = '';
    const line = l => {
      job.lines.push(l); job.lineCount++;
      if (job.lines.length > 500) job.lines.shift();
      const m = /run folder: (.+)$/.exec(l);
      if (m && !job.runDir) job.runDir = m[1].trim();
      for (const f of job.listeners) f('line', l);
    };
    child.stdout.on('data', c => { stdout += c; });
    child.stderr.on('data', c => { const parts = (partial + c).split(/\r?\n/); partial = parts.pop(); parts.forEach(line); });
    job.promise = new Promise(resolve => {
      child.on('error', e => line(`could not start aft: ${e.message}`));
      child.on('close', (code, signal) => {
        if (partial) line(partial);
        try { job.result = JSON.parse(stdout); } catch {
          job.result = { schema: 'aft-cli/1', ok: false, exitCode: code ?? 130, class: signal || job.cancelled ? 'interrupted' : 'error',
            error: { message: job.cancelled ? 'stopped' : `aft exited with ${code ?? signal} and no JSON result`, details: job.lines.slice(-8) } };
        }
        job.runDir = job.result.runDir ?? job.runDir;
        job.exitCode = code ?? job.result.exitCode; job.done = true; job.finishedAt = new Date().toISOString();
        for (const f of job.listeners) f('done', job.result);
        job.listeners.clear();
        resolve(job);
      });
    });
    return job;
  }
  get(id) { return this.map.get(id) ?? null; }
  list() { return [...this.map.values()].reverse(); }
  /** Waits for the job up to seconds; progress(n, message) on each log line. Resolves with the job either way. */
  wait(job, seconds, progress) {
    if (job.done) return Promise.resolve(job);
    return new Promise(resolve => {
      let last = 0;
      const f = (ev, l) => {
        if (ev === 'done') { clearTimeout(timer); return resolve(job); }
        const now = Date.now();
        if (progress && now - last > 1000) { last = now; progress(job.lineCount, l); }
      };
      const timer = setTimeout(() => { job.listeners.delete(f); resolve(job); }, Math.max(0, seconds) * 1000);
      job.listeners.add(f);
    });
  }
  cancel(job) {
    if (job.done) return false;
    job.cancelled = true;
    job.child?.kill('SIGINT');
    // Windows has no SIGINT for a child: kill() ends it; a run's ledger.json keeps what it set up for `aft cleanup`.
    setTimeout(() => { if (!job.done) job.child?.kill('SIGKILL'); }, 15000).unref();
    return true;
  }
  prune() {
    const done = [...this.map.values()].filter(j => j.done);
    for (const j of done.slice(0, Math.max(0, done.length - this.keep))) this.map.delete(j.id);
  }
  stopAll() { for (const j of this.map.values()) if (!j.done) j.child?.kill('SIGINT'); }
}

// ---- results --------------------------------------------------------------------------------------------------------

const text = s => ({ type: 'text', text: s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n… (cut at ${MAX_TEXT} characters; aft_read the file for the rest)` : s });
const jsonText = v => text(JSON.stringify(v, null, 2));
function image(file) {
  try {
    const buf = fs.readFileSync(file);
    if (buf.length > 4 * 1024 * 1024) return null;
    return { type: 'image', data: buf.toString('base64'), mimeType: /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png' };
  } catch { return null; }
}

/** The files of a run folder worth opening, each with a path (and a link on an HTTP server). */
function runFiles(ctx, runDir) {
  const out = {};
  const add = (key, f) => { if (f && isFile(f)) out[key] = ctx.fileRef(f); };
  add('video', findVideo(runDir, 'mp4'));
  add('captions', findVideo(runDir, 'vtt') ?? path.join(runDir, 'captions.vtt'));
  for (const [k, f] of [['report', 'report.md'], ['reportJson', 'report.json'], ['validation', 'validation.md'], ['tour', 'tour.json'],
    ['script', 'script.md'], ['failureScreenshot', 'screens/failure.png'], ['triagePrompt', 'triage/PROMPT.md'], ['aria', 'triage/page/aria.yml'],
    ['triageZip', 'triage.zip'], ['slides', 'slides/index.html'], ['findings', 'findings/findings.md'], ['export', null]]) if (f) add(k, path.join(runDir, f));
  try { const exp = fs.readdirSync(runDir).find(f => f.endsWith('.aft.json')); if (exp) add('export', path.join(runDir, exp)); } catch { /* none */ }
  return out;
}

/** What a run folder says about itself: status, verdict, the failing step and first cause, criteria, files. */
export function runSummary(ctx, runDir) {
  const run = readJson(path.join(runDir, 'run.json'));
  const rep = readJson(path.join(runDir, 'report.json'));
  const md = (() => { try { return fs.readFileSync(path.join(runDir, 'report.md'), 'utf8').split(/\r?\n/).slice(0, 14).join('\n'); } catch { return null; } })();
  const val = readJson(path.join(runDir, 'validation.json'));
  return {
    runDir: relOf(ctx.policy, runDir), command: run?.command ?? null, status: run?.status ?? null, class: run?.class ?? rep?.class ?? null,
    exitCode: run?.exitCode ?? rep?.exitCode ?? null, startedAt: run?.startedAt ?? null, finishedAt: run?.finishedAt ?? null,
    requestedBy: run?.requestedBy ?? null, error: run?.error ?? null,
    verdict: rep?.review?.verdict ?? val?.review?.verdict ?? null,
    ...(rep ? { failing: rep.failing ? { scene: rep.failing.scene, step: rep.failing.step, action: rep.failing.action, error: rep.failing.error,
      url: rep.failing.url, suggestions: rep.failing.suggestions } : null, firstCause: rep.firstCause ?? null,
    criteria: rep.criteria ?? [], warnings: (rep.warnings ?? []).slice(0, 15), findings: (rep.review?.findings ?? []).slice(0, 15).map(f => ({ id: f.id, kind: f.kind, text: f.text ?? f.message, decided: f.decision ?? null })) } : {}),
    ...(md ? { reportHead: md } : {}),
    files: runFiles(ctx, runDir) };
}

/** A finished or running job as a tool result. */
function jobResult(ctx, job, { extra } = {}) {
  if (!job.done) {
    return { content: [jsonText({ job: job.id, status: 'running', tool: job.tool, runDir: job.runDir ? relOf(ctx.policy, job.runDir) : null,
      startedAt: job.startedAt, log: job.lines.slice(-12), next: `aft_job { "job": "${job.id}", "wait": 120 } waits for it (or "cancel": true stops it)` })] };
  }
  const r = job.result ?? {};
  const doc = { job: job.id, ok: !!r.ok, exitCode: r.exitCode ?? job.exitCode, class: r.class ?? null,
    ...(job.runDir ? { runDir: relOf(ctx.policy, job.runDir) } : {}), ...(r.error ? { error: r.error } : {}), data: r.data ?? null };
  const content = [];
  if (job.runDir && isDir(job.runDir) && (r.data?.video || !r.ok || ['run', 'render', 'validate', 'generate', 'export', 'stage', 'make'].includes(job.argv[0]))) {
    doc.files = runFiles(ctx, job.runDir);
    if (!r.ok && fs.existsSync(path.join(job.runDir, 'report.json'))) {
      const s = runSummary(ctx, job.runDir);
      Object.assign(doc, { verdict: s.verdict, failing: s.failing, firstCause: s.firstCause, criteria: s.criteria });
      if (r.class && !['error', 'busy', 'interrupted'].includes(r.class))
        doc.next = r.class === 'script' ? 'SCRIPT: fix the step (failing.suggestions, aft_read files.aria for the names on the page) and run again'
          : 'CRITERION / APP / UNREACHABLE / LOGIN: if the step itself is right, report the blocker (failing step, first cause, screenshot); don\'t weaken the check';
    }
  }
  if (!r.ok && job.lines.length && !r.data) doc.log = job.lines.slice(-15);
  if (extra) Object.assign(doc, extra(doc, r));
  content.push(jsonText(doc));
  if (!r.ok && job.runDir) { const img = image(path.join(job.runDir, 'screens', 'failure.png')); if (img) content.push(img); }
  return { content, isError: !r.ok };
}

// ---- tools ------------------------------------------------------------------------------------------------------------

const S = {
  str: (description, extra = {}) => ({ type: 'string', description, ...extra }),
  int: (description, extra = {}) => ({ type: 'integer', description, ...extra }),
  bool: description => ({ type: 'boolean', description }),
  any: description => ({ description }),
};
const appProps = {
  platform: S.str('The platform (app) name, platforms/<name>/; aft_list kind=platforms lists them'),
  target: S.str('An environment of the platform (environments.json); default: the tour\'s, else the platform\'s default'),
  role: S.str('A login role (login.json); default: the tour\'s, else the platform\'s default'),
  baseUrl: S.str('A one-off URL instead of the environment\'s'),
};
const probeProps = {
  session: S.str('A running session (aft_session start) or stage (stage-<tour>-<env>); default: the session you started last, else a one-shot browser'),
  ...appProps,
  url: S.str('A path (or URL) to open first, under the environment\'s baseUrl, e.g. "#/" or "/orders/1"'),
};
const waitProp = S.int('Seconds to wait for it to finish before returning the job id (default 45, at most 600); aft_job waits again', { minimum: 0, maximum: 600 });
const tourProp = S.str('The tour file: platforms/<p>/tours/<name>.tour.json, a run folder\'s tour.json, or out/scratch/<deck>/<deck>.tour.json');

const flag = (argv, name, v) => {
  if (v === undefined || v === null || v === false || v === '') return argv;
  if (v === true) argv.push(`--${name}`); else argv.push(`--${name}`, String(v));
  return argv;
};
/** bookends: true → --bookends, false → --no-bookends, unset → nothing (the tour's or platform's setting). */
const bookendsFlag = (argv, v) => { if (v === true) argv.push('--bookends'); else if (v === false) argv.push('--no-bookends'); return argv; };
const appFlags = (argv, a) => { flag(argv, 'platform', a.platform); flag(argv, 'target', a.target); flag(argv, 'role', a.role); flag(argv, 'base-url', a.baseUrl); return argv; };
/** audience: 'sales', 'sales,engineering' or a list → the --audience value. */
export const audienceArg = v => (Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean).join(',') : (typeof v === 'string' ? v.trim() : undefined)) || undefined;
/** voiceFor: 'customer=Guy,narrator=Jenny' or { customer: 'Guy' } → the --voice-for value. */
export const voiceForArg = v => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.entries(v).filter(([, x]) => x != null && x !== '').map(([k, x]) => `${k}=${x}`).join(',')
  : (typeof v === 'string' ? v.trim() : undefined)) || undefined;
/** scenes: '2,3' or [2, 3] → the --scenes value. */
const scenesArg = v => (Array.isArray(v) ? v.join(',') : (v == null ? undefined : String(v))) || undefined;
const speakerFlags = (argv, a) => { flag(argv, 'audience', audienceArg(a.audience)); flag(argv, 'voice-for', voiceForArg(a.voiceFor)); return argv; };
const audienceProp = S.any('Who the video is for: an audience name ("sales") or several ("sales,engineering", or a list), one video each; aft_list kind=audiences lists them');
const voiceForProp = S.any('Voices for named roles that scenes use as "voice": "@role": { "customer": "Guy" } or "narrator=Jenny,customer=Guy"');
/** aft_make's story: a Jira key or an issue URL is passed as is; anything else is the story's text. */
export const storyRef = s => /^[A-Z][A-Z0-9]+-\d+$/.test(s) || (/^https?:\/\/\S+$/.test(s) && /\/browse\/[A-Z][A-Z0-9]+-\d+|[?&]selectedIssue=[A-Z][A-Z0-9]+-\d+/.test(s));
const clampWait = (w, d) => Math.min(600, Math.max(0, Number.isFinite(Number(w)) ? Number(w) : d));

/** Runs a CLI command as a job and answers with its result, or its id once `wait` runs out. */
async function cliTool(ctx, argv, { tool, wait = 45, extra, env } = {}) {
  const job = ctx.jobs.start(argv, { user: ctx.user, tool, ...(env ? { env } : {}) });
  ctx.job = job;
  await ctx.jobs.wait(job, clampWait(wait, 45), ctx.progress);
  return jobResult(ctx, job, { extra });
}

/** HTTP: one person's sessions are named after them; stdio: the CLI's names, so terminal sessions are shared. */
function sessionFor(ctx, a, { starting = false } = {}) {
  if (a.session) return a.session;
  if (!ctx.policy.remote) return undefined;
  if (starting) return safeUser([ctx.user, a.platform ?? (a.baseUrl ? 'url' : 'app'), a.target ?? 'default', a.role ?? 'anon'].join('-')).slice(0, 80);
  return ctx.state.lastSession.get(ctx.user) ?? undefined;
}

function tourArg(ctx, a, { what = 'tour' } = {}) {
  const abs = resolvePath(ctx.policy, a.tour, { what });
  if (!fs.existsSync(abs)) throw new ToolError(`no such ${what}: ${a.tour}`);
  return abs;
}

function listTours(ctx, { platform } = {}) {
  const roots = [];
  const plats = path.join(ctx.policy.root, 'platforms');
  for (const p of isDir(plats) ? fs.readdirSync(plats) : []) if (!platform || p === platform) roots.push(path.join(plats, p, 'tours'));
  if (!platform) roots.push(path.join(ctx.policy.root, 'out', 'scratch'), path.join(ctx.policy.root, 'examples'));
  const found = [];
  const walk = (d, depth) => {
    if (depth > 3 || !isDir(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'source') walk(f, depth + 1);
      else if (/\.tour\.(json|mjs)$/.test(e.name) && !/\.locators\.json$/.test(e.name)) {   // never <tour>.locators.json (healing fingerprints)
        const t = e.name.endsWith('.json') ? readJson(f) : null;
        found.push({ path: relOf(ctx.policy, f), name: t?.name ?? e.name.replace(/\.tour\.(json|mjs)$/, ''), platform: t?.platform ?? null,
          story: t?.story?.id ?? null, scenes: t?.scenes?.length ?? null, style: t?.style ?? null, modified: fs.statSync(f).mtime.toISOString() });
      }
    }
  };
  roots.forEach(r => walk(r, 0));
  return found;
}

function listRuns(ctx, { name, limit = 20 } = {}) {
  const out = path.join(ctx.policy.root, 'out');
  const names = name ? [name] : (isDir(out) ? fs.readdirSync(out).filter(n => !n.startsWith('.') && !['scratch', 'sessions', 'batch'].includes(n)) : []);
  const runs = [];
  for (const n of names) {
    const d = path.join(out, n);
    for (const r of isDir(d) ? fs.readdirSync(d) : []) {
      const run = readJson(path.join(d, r, 'run.json'));
      if (run) runs.push({ runDir: relOf(ctx.policy, path.join(d, r)), name: n, command: run.command, status: run.status, class: run.class ?? null,
        input: run.input?.[0] ?? null, startedAt: run.startedAt, requestedBy: run.requestedBy ?? null });
    }
  }
  return runs.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, Math.max(1, Math.min(200, limit)));
}

/** The comment block at the top of src/cli.mjs: the CLI's usage. */
function cliUsage(root) {
  const lines = fs.readFileSync(path.join(root, 'src', 'cli.mjs'), 'utf8').split(/\r?\n/).slice(1);
  return lines.slice(0, lines.findIndex(l => !l.startsWith('//'))).map(l => l.replace(/^\/\/ ?/, '')).join('\n');
}

/** AGENTS.md split at its ## / ### headings. */
function guideSections(root) {
  let md = '';
  try { md = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'); } catch { return []; }
  const parts = [];
  let fenced = false;   // headings inside a code example (a markdown deck in the guide) aren't sections
  for (const line of md.split(/\r?\n/)) {
    if (fenced ? /^\s*`{3,}\s*$/.test(line) : /^\s*`{3,}[^`]*$/.test(line)) fenced = !fenced;   // not ```` ```steps ```` in a sentence
    const h = !fenced && /^(#{2,3}) (.+)$/.exec(line);
    if (h) parts.push({ heading: h[2].trim(), level: h[1].length, lines: [line] });
    else if (parts.length) parts.at(-1).lines.push(line);
  }
  return parts;
}

export const INSTRUCTIONS = `AutoFeatureTour (aft) makes narrated feature-tour videos of web apps, and checks them like tests.
Writing or fixing a tour: aft_session start → aft_snapshot (the ARIA tree has the names steps can target) → aft_locate / aft_try_step until the steps work → aft_write the tour → aft_validate (a dry run of every step) → aft_run (the video). Long commands return a job id after "wait" seconds: aft_job waits again.
On failure read the result's failing / firstCause / files (aft_read, aft_report). SCRIPT (exit 2): the step is wrong, fix it. CRITERION / APP / UNREACHABLE / LOGIN: if the step is right, report the blocker; never weaken a check to match what the app shows.
Audiences: aft_run / aft_render { audience: "sales,engineering" } make one video each, with the variants aft_retell wrote into the tour (review them; aft_list kind=audiences lists who a video can be for); voiceFor names voices for "@role" scene voices.
Formats: aft_schema (tour, platform, fragment, fixture …); the guide: aft_help { "section": "Steps" }. Synthetic or test data only: tools refuse production environments, and validate / run / try-step perform real actions.`;

/** The tool table: name → { description, inputSchema, annotations, run(args, ctx) }. */
export function tools() {
  const T = {};
  const def = (name, description, properties, run, { required = [], readOnly = false, destructive = false, idempotent = false, openWorld = false } = {}) => {
    T[name] = { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
      annotations: { readOnlyHint: readOnly, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: openWorld }, run };
  };

  def('aft_help', 'The guide (AGENTS.md) by section, or the CLI usage. No section: the list of sections and the workflow.', {
    section: S.str('A section heading (or part of one), e.g. "Steps", "Known issues", "Captions", "When a run fails"'),
    cli: S.bool('The CLI usage text (src/cli.mjs) instead'),
  }, async (a, ctx) => {
    if (a.cli) return { content: [text(cliUsage(ctx.policy.root))] };
    const parts = guideSections(ctx.policy.root);
    if (!a.section) return { content: [text(`${INSTRUCTIONS}\n\nSections (aft_help { "section": "…" }):\n${parts.map(p => `${p.level === 3 ? '    ' : '  '}${p.heading}`).join('\n')}`)] };
    const q = a.section.toLowerCase();
    const i = parts.findIndex(p => p.heading.toLowerCase() === q) >= 0 ? parts.findIndex(p => p.heading.toLowerCase() === q) : parts.findIndex(p => p.heading.toLowerCase().includes(q));
    if (i < 0) throw new ToolError(`no section "${a.section}" (sections: ${parts.map(p => p.heading).join(', ')})`);
    const body = [parts[i]];
    for (let j = i + 1; j < parts.length && parts[j].level > parts[i].level; j++) body.push(parts[j]);
    return { content: [text(body.map(p => p.lines.join('\n')).join('\n'))] };
  }, { readOnly: true, idempotent: true });

  def('aft_doctor', 'Checks the server machine (Node, ffmpeg, Playwright, voices, claude CLI) and, with platform, that platform\'s requirements.', {
    platform: appProps.platform,
  }, (a, ctx) => cliTool(ctx, flag(['doctor'], 'platform', a.platform), { tool: 'aft_doctor', wait: 120 }), { readOnly: true, idempotent: true });

  def('aft_list', 'Lists what is on the server: tours, runs (newest first), platforms, sessions, stages, jobs (this server\'s), leases (what aft processes hold and wait for).', {
    kind: S.str('What to list', { enum: ['tours', 'runs', 'platforms', 'sessions', 'stages', 'jobs', 'leases', 'audiences'] }),
    platform: S.str('tours: only this platform\'s; audiences: with this platform\'s own'),
    name: S.str('runs: only runs of this name (out/<name>/: the story id and tour name, e.g. "TODO-202-clear-completed")'),
    limit: S.int('runs, jobs: at most this many (default 20)', { minimum: 1, maximum: 200 }),
  }, async (a, ctx) => {
    if (a.kind === 'tours') return { content: [jsonText({ tours: listTours(ctx, a) })] };
    if (a.kind === 'runs') return { content: [jsonText({ runs: listRuns(ctx, a) })] };
    if (a.kind === 'jobs') return { content: [jsonText({ jobs: ctx.jobs.list().slice(0, a.limit ?? 20).map(j => ({ job: j.id, tool: j.tool, user: j.user, startedAt: j.startedAt,
      status: j.done ? (j.result?.ok ? 'passed' : `failed (${j.result?.class})`) : 'running', runDir: j.runDir ? relOf(ctx.policy, j.runDir) : null })) })] };
    if (a.kind === 'audiences') return cliTool(ctx, flag(['audiences'], 'platform', a.platform), { tool: 'aft_list', wait: 60 });
    const argv = { platforms: ['platform', 'list'], sessions: ['session', 'status'], stages: ['stage', 'list'], leases: ['leases'] }[a.kind];
    return cliTool(ctx, argv, { tool: 'aft_list', wait: 60 });
  }, { required: ['kind'], readOnly: true, idempotent: true });

  def('aft_schema', 'The JSON Schema of a definition file (with the shared step and locator definitions). No type: the list of types.', {
    type: S.str('tour, platform, environments, login, fragment, fixture, mocks …'),
  }, (a, ctx) => cliTool(ctx, a.type ? ['schema', a.type] : ['schema'], { tool: 'aft_schema', wait: 60 }), { readOnly: true, idempotent: true });

  def('aft_read', 'Reads a file on the server: a tour, a platform file, or anything in a run folder (report.md, validation.md, triage/page/aria.yml, script.json …). Images (screens/*.png) come back as images; videos as a link.', {
    path: S.str('Relative to the checkout, e.g. "out/TODO-202-clear-completed/20261104-125141-5xma/report.md"'),
    offset: S.int('First line (1-based)', { minimum: 1 }),
    limit: S.int('At most this many lines', { minimum: 1 }),
  }, async (a, ctx) => {
    const abs = resolvePath(ctx.policy, a.path);
    if (isDir(abs)) {
      const entries = fs.readdirSync(abs, { withFileTypes: true }).filter(e => !/^\.env/i.test(e.name)).map(e => e.isDirectory() ? `${e.name}/` : e.name);
      return { content: [jsonText({ folder: relOf(ctx.policy, abs), entries })] };
    }
    if (!isFile(abs)) throw new ToolError(`no such file: ${a.path}`);
    const ext = path.extname(abs).toLowerCase();
    if (['.png', '.jpg', '.jpeg'].includes(ext)) { const img = image(abs); if (img) return { content: [img, text(relOf(ctx.policy, abs))] }; }
    if (['.mp4', '.webm', '.wav', '.zip', '.pdf', '.gif'].includes(ext) || fs.statSync(abs).size > 5 * 1024 * 1024)
      return { content: [jsonText({ file: ctx.fileRef(abs), bytes: fs.statSync(abs).size, note: 'binary or large: open the link (HTTP server) or the path' })] };
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    const from = (a.offset ?? 1) - 1, to = a.limit ? from + a.limit : lines.length;
    const slice = lines.slice(from, to).join('\n');
    return { content: [text(from || to < lines.length ? `${slice}\n… (lines ${from + 1}–${Math.min(to, lines.length)} of ${lines.length})` : slice)] };
  }, { required: ['path'], readOnly: true, idempotent: true });

  def('aft_write', 'Writes a tour, a deck, a story or platform notes on the server (whole file). A tour or definition file is checked against its schema right away. Where: platforms/<p>/tours|notes|slides/, out/scratch/<deck>/, examples/stories/; other platform files only on a server started with --allow-code.', {
    path: S.str('Relative to the checkout, e.g. "platforms/todomvc/tours/TODO-202.tour.json"'),
    content: S.any('The file: text, or a JSON object (written as formatted JSON)'),
  }, async (a, ctx) => {
    const abs = resolvePath(ctx.policy, a.path);
    const why = writable(ctx.policy, abs);
    if (why) throw new ToolError(`can't write ${a.path}: ${why}`);
    let body = typeof a.content === 'string' ? a.content : JSON.stringify(a.content, null, 2) + '\n';
    if (a.content === undefined) throw new ToolError('give the content');
    let parsed = null;
    if (/\.json$/i.test(abs)) {
      try { parsed = typeof a.content === 'string' ? JSON.parse(a.content) : a.content; } catch (e) { throw new ToolError(`${a.path} isn't valid JSON: ${e.message}`); }
      if (!ctx.policy.allowCode && /\.tour\.json$/i.test(abs)) {
        const code = codeInTour(parsed);
        if (code.length) throw new ToolError(`this server runs without --allow-code: a tour sent to it may not run commands (${code.join(', ')}); put them in the platform's fixtures or fragments on the server`);
      }
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const existed = fs.existsSync(abs);
    const tmp = `${abs}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, body); fs.renameSync(tmp, abs);
    const res = { written: relOf(ctx.policy, abs), bytes: Buffer.byteLength(body), replaced: existed };
    const schemaFile = parsed && (/\.tour\.json$/i.test(abs) || /(platform|environments|login)\.json$/i.test(abs) || /[\\/](fragments|fixtures|mocks)[\\/][^\\/]+\.json$/i.test(abs));
    if (!schemaFile) return { content: [jsonText(res)] };
    const job = ctx.jobs.start(['validate', abs, '--schema-only'], { user: ctx.user, tool: 'aft_write' });
    await ctx.jobs.wait(job, 60);
    res.schema = job.result?.ok ? 'ok' : { ok: false, error: job.result?.error ?? 'not checked' };
    return { content: [jsonText(res)], isError: !job.result?.ok };
  }, { required: ['path', 'content'] });

  def('aft_session', 'A warm, signed-in browser on an app that snapshot, locate and try_step use (start: launches or attaches to the app, signs in; status; stop: only what it started).', {
    action: S.str('start, status or stop', { enum: ['start', 'status', 'stop'] }),
    ...appProps,
    session: S.str('status / stop: that session; start: a name of your own'),
    headed: S.bool('start: a visible browser window (on the server\'s screen)'),
  }, async (a, ctx) => {
    if (a.action === 'status') return cliTool(ctx, flag(['session', 'status'], 'session', a.session), { tool: 'aft_session', wait: 60 });
    if (a.action === 'stop') {
      const name = a.session ?? sessionFor(ctx, a);
      if (!name && ctx.policy.remote) throw new ToolError('which session? aft_list kind=sessions');
      if (ctx.policy.remote && name && !name.startsWith(`${safeUser(ctx.user)}-`)) throw new ToolError(`${name} isn't one of your sessions (yours start with "${safeUser(ctx.user)}-"); a stage ends with aft_stage end`);
      const argv = flag(['session', 'stop'], 'session', name); if (!name) appFlags(argv, a);
      const r = await cliTool(ctx, argv, { tool: 'aft_session', wait: 120 });
      if (ctx.state.lastSession.get(ctx.user) === name) ctx.state.lastSession.delete(ctx.user);
      return r;
    }
    if (!a.platform && !a.baseUrl) throw new ToolError('start needs platform (or baseUrl)');
    refuseProduction(ctx.policy, a);
    const name = sessionFor(ctx, a, { starting: true });
    const argv = appFlags(flag(['session', 'start'], 'session', name), a);
    flag(argv, 'headed', a.headed);
    return cliTool(ctx, argv, { tool: 'aft_session', wait: 300, extra: (doc, r) => {
      if (r.ok && r.data?.name) ctx.state.lastSession.set(ctx.user, r.data.name);
      return {};
    } });
  }, { required: ['action'], openWorld: true });

  const probe = (cmd, a, ctx, positional) => {
    refuseProduction(ctx.policy, a);
    const argv = [cmd, ...(positional !== undefined ? [positional] : [])];
    const session = sessionFor(ctx, a);
    flag(argv, 'session', session);
    if (!session) appFlags(argv, a);
    flag(argv, 'url', a.url);
    return argv;
  };

  def('aft_snapshot', 'The page now: URL, title, the ARIA tree (the names steps can target) and visible text; with screenshot, the picture too.', {
    ...probeProps, screenshot: S.bool('Also a screenshot'),
  }, async (a, ctx) => {
    const argv = flag(probe('snapshot', a, ctx), 'screenshot', a.screenshot);
    const r = await cliTool(ctx, argv, { tool: 'aft_snapshot', wait: 300 });
    const shot = ctx.job?.result?.data?.screenshot;
    if (shot) { const img = image(shot); if (img) r.content.push(img); }
    return r;
  }, { readOnly: true, openWorld: true });

  def('aft_locate', 'How a step target resolves on the page now, without acting: the strategy, every match, whether it\'s ambiguous, and the closest names if nothing matches.', {
    target: S.any('A target as in a step: a string ("Save", "What needs to be done?") or a locator object ({ "role": "button", "name": "Edit", "within": { "role": "row", "hasText": "Beta" } })'),
    ...probeProps,
  }, (a, ctx) => {
    if (a.target === undefined || a.target === '') throw new ToolError('give a target');
    return cliTool(ctx, probe('locate', a, ctx, typeof a.target === 'string' ? a.target : JSON.stringify(a.target)), { tool: 'aft_locate', wait: 300 });
  }, { required: ['target'], readOnly: true, openWorld: true });

  def('aft_try_step', 'Performs steps live on the session\'s page (fragments and code steps too) and returns each step\'s result, network/console errors and the ARIA tree after. Real actions: they change the app\'s data like a run does.', {
    steps: S.any('One step or a list, as in a tour: { "click": "Save" }, [{ "fill": "Name", "text": "Ann" }, { "verify": { "text": "Ann" } }]'),
    ...probeProps,
  }, (a, ctx) => {
    if (!a.steps || typeof a.steps !== 'object') throw new ToolError('steps is a step object or a list of them');
    if (!ctx.policy.allowCode && codeInTour({ scenes: [{ steps: [a.steps].flat() }] }).length) throw new ToolError('this server runs without --allow-code: no code steps from a client (use a platform fragment)');
    return cliTool(ctx, probe('try-step', a, ctx, JSON.stringify(a.steps)), { tool: 'aft_try_step', wait: 600 });
  }, { required: ['steps'], destructive: true, openWorld: true });

  def('aft_validate', 'A dry run of a tour in a fresh browser: every step performed, no video; validation.md lists each failing step with the closest names on the page. Or, with schemaOnly, just checks a definition file against its schema.', {
    tour: S.str('A tour file, or any definition file with schemaOnly'), ...appProps,
    schemaOnly: S.bool('Only the schema check (any definition file)'),
    audience: audienceProp,
    reset: S.bool('Run the environment\'s reset hooks first (local environments only)'),
    freshLogin: S.bool('Sign in again even if a saved login works'),
    bookends: S.bool('true: add title, criteria, results and closing slides from the story (--bookends); false: none (--no-bookends); unset: the tour\'s or platform\'s setting'),
    wait: waitProp,
  }, (a, ctx) => {
    const file = tourArg(ctx, a);
    if (!a.schemaOnly) refuseProduction(ctx.policy, { ...a, tour: file });
    const argv = appFlags(['validate', file], a);
    flag(argv, 'schema-only', a.schemaOnly); flag(argv, 'reset', a.reset); flag(argv, 'fresh-login', a.freshLogin); flag(argv, 'audience', audienceArg(a.audience));
    if (!a.schemaOnly) bookendsFlag(argv, a.bookends);
    return cliTool(ctx, argv, { tool: 'aft_validate', wait: a.wait ?? (a.schemaOnly ? 60 : 45) });
  }, { required: ['tour'], openWorld: true });

  def('aft_run', 'Records a tour: the video (mp4, captions), report.json / report.md, and on failure a triage bundle and no video. audience: one video per audience (its narration variants, voice, scenes and look; run folders out/<name>-<audience>/). Long: returns a job id after wait seconds (aft_job).', {
    tour: tourProp, ...appProps,
    audience: audienceProp, voiceFor: voiceForProp,
    speech: S.str('sapi (Windows voices), piper, or silent (captions carry the narration)', { enum: ['sapi', 'piper', 'silent'] }),
    voice: S.str('A narrator (aft voices lists them; short names work)'), rate: S.int('Speaking rate -10..10', { minimum: -10, maximum: 10 }),
    captions: S.str('file (default), soft, burn or off', { enum: ['file', 'soft', 'burn', 'off'] }),
    captionStyle: S.str('A caption preset', { enum: ['classic', 'bold', 'outline', 'box'] }),
    highlight: S.str('Highlight the spoken word (burned captions)', { enum: ['word', 'karaoke', 'box', 'off'] }),
    timeline: S.any('true, "top" or "bottom": the machine-time bar; false: none'),
    noTrim: S.bool('Keep long waits in the video'),
    reuse: S.any('true: footage of unchanged browser scenes from the last run; or a run folder to take it from'),
    recordAgain: S.str('With reuse: scenes to record anyway, e.g. "3,5"'),
    fromStage: S.any('true or a stage name: record from a live aft_stage of this tour'), fromScene: S.int('With fromStage: the first scene to record', { minimum: 1 }),
    fromStep: S.int('Steps before this run fast and unpaced', { minimum: 1 }), untilStep: S.int('Stop after this step (no video)', { minimum: 1 }),
    reset: S.bool('Run the environment\'s reset hooks first'), freshLogin: S.bool('Sign in again'), allowDraft: S.bool('Record a script with unresolved scenes'),
    bookends: S.bool('true: add title, criteria, results and closing slides from the story (--bookends); false: none (--no-bookends); unset: the tour\'s or platform\'s setting'),
    size: S.str('The final file: small (720p, for chat and email), balanced (default, 1080p) or archive (1080p, highest quality)', { enum: ['small', 'balanced', 'archive'] }),
    codec: S.str('h264 (default) or av1 (smaller; needs libsvtav1 on the server, else h264)', { enum: ['h264', 'av1'] }),
    legacyRender: S.bool('The old clip-per-scene pipeline instead of one encode'),
    keepIntermediates: S.bool('Keep the scene audio, raw recording and segments after a video is made'),
    trace: S.str('The Playwright trace: on-failure (default: trace-failed.zip only when it fails), always (trace.zip), off', { enum: ['on-failure', 'always', 'off'] }),
    wait: waitProp,
  }, (a, ctx) => {
    const file = tourArg(ctx, a);
    refuseProduction(ctx.policy, { ...a, tour: file });
    const argv = speakerFlags(appFlags(['run', file], a), a);
    for (const [k, f] of [['speech', 'speech'], ['voice', 'voice'], ['rate', 'rate'], ['captions', 'captions'], ['captionStyle', 'caption-style'], ['highlight', 'highlight'],
      ['noTrim', 'no-trim'], ['recordAgain', 'record-again'], ['fromScene', 'from-scene'], ['fromStep', 'from-step'], ['untilStep', 'until-step'],
      ['reset', 'reset'], ['freshLogin', 'fresh-login'], ['allowDraft', 'allow-draft'],
      ['size', 'size'], ['codec', 'codec'], ['legacyRender', 'legacy-render'], ['keepIntermediates', 'keep-intermediates'], ['trace', 'trace']]) flag(argv, f, a[k]);
    if (a.timeline === false) argv.push('--no-timeline'); else flag(argv, 'timeline', a.timeline);
    if (a.reuse) flag(argv, 'reuse', a.reuse === true ? true : resolvePath(ctx.policy, String(a.reuse), { what: 'run folder' }));
    if (a.fromStage) flag(argv, 'from-stage', a.fromStage);
    bookendsFlag(argv, a.bookends);
    return cliTool(ctx, argv, { tool: 'aft_run', wait: a.wait });
  }, { required: ['tour'], openWorld: true });

  def('aft_make', 'Ticket → video with nobody at the keyboard: reads the story (a Jira key or URL, or the story text you already have), finds or makes its platform, explores the live app with rules answering the questions, repairs failing steps (never weakening a check), and records the video in a run folder of its own. Blocked (a check that fails, an app error, steps it could not fix): a slides video of what failed, and the blocker\'s class as the result. make.json in its run folder has the phase as it goes. publish posts a comment on the issue (verdict, criteria, the video or a link): only when asked.', {
    story: S.str('A Jira key ("RMS-6795"), an issue URL, or the story text itself (id and title, description, "Acceptance criteria:" list)'),
    app: S.str('The app\'s URL, when no platform has it yet (a platform is made from it)'),
    platform: appProps.platform, target: appProps.target, role: appProps.role,
    publish: S.bool('Post the result on the Jira issue (a comment with the verdict and criteria; the video attached, or its signed link). Never posts without it'),
    rounds: S.int('Repair rounds (default 4)', { minimum: 1, maximum: 10 }), maxTurns: S.int('Agent turns while exploring (default 6)', { minimum: 1, maximum: 20 }),
    look: S.str('Passed to aft run as --look'), audience: S.str('Passed to aft run as --audience'), size: S.str('Passed to aft run as --size'),
    speech: S.str('sapi, piper or silent', { enum: ['sapi', 'piper', 'silent'] }), voice: S.str('A narrator'),
    wait: waitProp,
  }, (a, ctx) => {
    const story = typeof a.story === 'string' ? a.story.trim() : '';
    if (!story) throw new ToolError('give story: a Jira key, an issue URL, or the story text');
    refuseProduction(ctx.policy, { platform: a.platform, target: a.target });
    const argv = ['make'];
    if (storyRef(story)) argv.push(story);
    else if (story.length <= 16000) argv.push('--text', story);
    else {   // too long for a command line (Windows: 32K): a file the CLI reads like any story file
      const dir = path.join(ctx.policy.root, 'out', '.mcp', 'stories');
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${safeUser(ctx.user)}-${crypto.randomBytes(3).toString('hex')}.md`);
      fs.writeFileSync(f, story);
      argv.push(f);
    }
    flag(argv, 'app', a.app); flag(argv, 'platform', a.platform); flag(argv, 'target', a.target); flag(argv, 'role', a.role); flag(argv, 'publish', a.publish === true);
    for (const [k, f] of [['rounds', 'rounds'], ['maxTurns', 'max-turns'], ['look', 'look'], ['audience', 'audience'], ['size', 'size'], ['speech', 'speech'], ['voice', 'voice']]) flag(argv, f, a[k]);
    if (ctx.policy.remote) argv.push('--headless');
    // On the HTTP server a published comment links the video: the child signs it the way this server signs links.
    const probe = ctx.fileRef(path.join(ctx.policy.root, 'out', 'x'));
    const env = probe?.url ? { AFT_MCP_PUBLIC_URL: probe.url.slice(0, probe.url.indexOf('/files/')), AFT_MCP_ROOT: ctx.policy.root } : undefined;
    return cliTool(ctx, argv, { tool: 'aft_make', wait: a.wait, env,
      extra: doc => (doc.data?.recordRun && isDir(doc.data.recordRun) ? { recordFiles: runFiles(ctx, doc.data.recordRun) } : {}) });
  }, { required: ['story'], openWorld: true });

  def('aft_heal', 'The targets a run healed (a label changed; the stored fingerprint or the closest same-role name found it), each with its place in the tour. apply writes them into the tour (never into a fragment: it says which one to edit).', {
    run: S.str('A run or validate folder'), apply: S.bool('Write the healed targets into the tour'),
  }, (a, ctx) => {
    if (a.apply && ctx.policy.remote && !ctx.policy.allowCode) throw new ToolError('apply writes the tour on the server, refused here (no --allow-code): read the plan, then aft_write the tour');
    return cliTool(ctx, flag(['heal', resolvePath(ctx.policy, a.run, { what: 'run folder' })], 'apply', a.apply), { tool: 'aft_heal', wait: 60 });
  }, { required: ['run'] });

  def('aft_render', 'Narration over slides, clips or title cards, no browser: a preview of a tour, or the video of a deck of slides. slidesOnly: just the slide pictures (slides/index.html), in seconds.', {
    tour: tourProp, slidesOnly: S.bool('Only draw the slides'),
    speech: S.str('sapi, piper or silent', { enum: ['sapi', 'piper', 'silent'] }), voice: S.str('A narrator'), rate: S.int('-10..10', { minimum: -10, maximum: 10 }),
    bookends: S.bool('true: add title, criteria, results and closing slides from the story (--bookends); false: none (--no-bookends); unset: the tour\'s or platform\'s setting'),
    audience: audienceProp, voiceFor: voiceForProp,
    wait: waitProp,
  }, (a, ctx) => {
    const argv = speakerFlags(['render', tourArg(ctx, a)], a);
    flag(argv, 'slides-only', a.slidesOnly); flag(argv, 'speech', a.speech); flag(argv, 'voice', a.voice); flag(argv, 'rate', a.rate); bookendsFlag(argv, a.bookends);
    return cliTool(ctx, argv, { tool: 'aft_render', wait: a.wait ?? (a.slidesOnly ? 120 : 45) });
  }, { required: ['tour'] });

  def('aft_generate', 'A tour from a user story (one scene per acceptance criterion), or an explainer deck from a markdown document. With llm "claude", the server\'s Claude writes it from the platform\'s discovery and notes; without, a draft per criterion to fill in. Writes into a new run folder: read its tour.json, fix it, aft_write it into the platform\'s tours.', {
    story: S.str('The story text: id and title, description, "Acceptance criteria:" list'),
    storyFile: S.str('Or a story file on the server (examples/stories/…)'),
    from: S.str('Or a markdown document on the server: an explainer deck (slides)'),
    platform: appProps.platform, target: appProps.target, role: appProps.role,
    llm: S.str('claude: let Claude write the script', { enum: ['claude'] }),
    style: S.str('A hint', { enum: ['verification', 'demo', 'training'] }), prompt: S.str('Extra instructions for the planner'),
    audience: S.any('With llm claude: also write narration variants for these audiences ("sales,engineering" or a list), for review'),
    wait: waitProp,
  }, async (a, ctx) => {
    const argv = ['generate'];
    if (a.story) {
      const dir = path.join(ctx.policy.root, 'out', '.mcp', 'stories');
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${safeUser(ctx.user)}-${crypto.randomBytes(3).toString('hex')}.md`);
      fs.writeFileSync(f, a.story);
      argv.push('--story', f);
    } else if (a.storyFile) argv.push('--story', resolvePath(ctx.policy, a.storyFile, { what: 'story file' }));
    else if (a.from) argv.push('--from', resolvePath(ctx.policy, a.from, { what: 'document' }));
    else throw new ToolError('give story, storyFile or from');
    if (a.platform) refuseProduction(ctx.policy, a);
    flag(argv, 'platform', a.platform); flag(argv, 'target', a.target); flag(argv, 'role', a.role);
    flag(argv, 'llm', a.llm); flag(argv, 'style', a.style); flag(argv, 'prompt', a.prompt); flag(argv, 'audience', audienceArg(a.audience));
    return cliTool(ctx, argv, { tool: 'aft_generate', wait: a.wait });
  }, { openWorld: true });

  def('aft_retell', 'Writes narration variants of a tour for audiences (the server\'s Claude), into the tour file: scenes[].narrations.<audience>, marked "generated" until reviewed. Steps, checks and criteria never change. accept: generated variants become reviewed (no LLM).', {
    tour: S.str('The tour file to write: platforms/<p>/tours/<name>.tour.json or out/scratch/<deck>/<deck>.tour.json'),
    audience: S.any('One audience or several ("sales,engineering", or a list)'),
    scenes: S.any('Only these scenes: "2,3" or [2, 3]'),
    force: S.bool('Also rewrite variants a person reviewed'),
    accept: S.bool('Mark the generated variants reviewed instead of writing new ones (no LLM)'),
    model: S.str('The Claude model'),
    wait: waitProp,
  }, (a, ctx) => {
    const file = tourArg(ctx, a);
    const audience = audienceArg(a.audience);
    if (!audience) throw new ToolError('give audience (aft_list kind=audiences lists them)');
    if (!/\.json$/i.test(file)) throw new ToolError('retell writes a .tour.json file');
    if (ctx.policy.remote) {
      const why = writable(ctx.policy, file);
      if (why) throw new ToolError(`can't write ${a.tour}: ${why}`);
    }
    const argv = ['retell', file, '--audience', audience, ...(a.accept ? ['--accept'] : ['--llm', 'claude'])];
    flag(argv, 'scenes', scenesArg(a.scenes)); flag(argv, 'force', a.force);
    if (!a.accept) flag(argv, 'model', a.model);
    return cliTool(ctx, argv, { tool: 'aft_retell', wait: a.wait ?? (a.accept ? 60 : 300) });
  }, { required: ['tour', 'audience'], openWorld: true });

  def('aft_batch', 'Several tours in order (or up to parallel at once), each through a normal run or validate in its own folder; out/batch/<run>/batch.md sums them up.', {
    tours: { type: 'array', items: { type: 'string' }, description: 'Tour files, folders or globs' },
    target: appProps.target, reset: S.bool('One reset before the first tour'), validateOnly: S.bool('Validate instead of run'),
    stopOnFail: S.bool('Skip the rest after a failure'), parallel: S.int('Up to this many at once', { minimum: 1, maximum: 8 }),
    speech: S.str('sapi, piper or silent', { enum: ['sapi', 'piper', 'silent'] }), wait: waitProp,
  }, (a, ctx) => {
    if (!a.tours?.length) throw new ToolError('give tours');
    const files = a.tours.map(t => resolvePath(ctx.policy, t, { what: 'tour' }));
    for (const f of files) if (fs.existsSync(f) && isFile(f)) refuseProduction(ctx.policy, { tour: f, target: a.target });
    if (a.target) refuseProduction(ctx.policy, a);
    const argv = ['batch', ...files];
    flag(argv, 'target', a.target); flag(argv, 'reset', a.reset); flag(argv, 'validate-only', a.validateOnly); flag(argv, 'stop-on-fail', a.stopOnFail);
    flag(argv, 'parallel', a.parallel); flag(argv, 'speech', a.speech);
    return cliTool(ctx, argv, { tool: 'aft_batch', wait: a.wait });
  }, { required: ['tours'], openWorld: true });

  def('aft_stage', 'Do / redo until here: runs a tour unrecorded up to a point and leaves the app live there (data in place, browser open), for try_step / snapshot on it (session "stage-<tour>-<env>") or aft_run fromStage. list: the live stages; end: undo its data and close it.', {
    action: S.str('start, list or end', { enum: ['start', 'list', 'end'] }),
    tour: S.str('start: a tour file or a run folder'), name: S.str('end: the stage\'s name'),
    target: appProps.target, as: S.str('Hand off signed in as this role'),
    untilScene: S.int('Scenes 1..N', { minimum: 1 }), step: S.int('With untilScene: up to this step of scene N', { minimum: 1 }),
    untilStep: S.int('Steps counted across the tour', { minimum: 1 }), setupOnly: S.bool('Fixtures only, no scene'),
    keep: S.bool('end: keep the data (aft_cleanup later); start: keep it when the stage ends'),
    redo: S.bool('End the current stage of this tour first'), force: S.bool('With redo: stage even if undoing the old one failed'),
    headed: S.bool('A visible browser on the server\'s screen (default on stdio; an HTTP server stages headless)'),
    wait: waitProp,
  }, (a, ctx) => {
    if (a.action === 'list') return cliTool(ctx, ['stage', 'list'], { tool: 'aft_stage', wait: 60 });
    if (a.action === 'end') {
      if (!a.name) throw new ToolError('end needs the stage\'s name (aft_stage list)');
      return cliTool(ctx, flag(['stage', 'end', a.name], 'keep', a.keep), { tool: 'aft_stage', wait: a.wait ?? 300 });
    }
    const file = tourArg(ctx, a, { what: 'tour or run folder' });
    refuseProduction(ctx.policy, { ...a, tour: file });
    const argv = ['stage', file];
    for (const [k, f] of [['target', 'target'], ['as', 'as'], ['untilScene', 'until-scene'], ['step', 'step'], ['untilStep', 'until-step'], ['setupOnly', 'setup-only'],
      ['keep', 'keep'], ['redo', 'redo'], ['force', 'force']]) flag(argv, f, a[k]);
    if (a.headed === false || (a.headed === undefined && ctx.policy.remote)) argv.push('--headless');
    return cliTool(ctx, argv, { tool: 'aft_stage', wait: a.wait ?? 300 });
  }, { required: ['action'], openWorld: true });

  def('aft_report', 'What a run folder says: status, verdict, the failing step and first cause, criteria, warnings, review findings, the head of report.md, and its files (video, report, triage). With screenshot, the failure picture.', {
    run: S.str('A run folder (out/<name>/<run id>), or a tour file: its latest successful run'),
    screenshot: S.bool('Include screens/failure.png (or the last scene still) as an image'),
  }, async (a, ctx) => {
    let dir = resolvePath(ctx.policy, a.run, { what: 'run folder' });
    if (isFile(dir)) {
      const t = readJson(dir);
      const name = [t?.story?.id, t?.name].filter(Boolean).join('-').replace(/[^A-Za-z0-9_-]+/g, '-');
      const latest = readJson(path.join(ctx.policy.root, 'out', name, 'latest.json'));
      const runs = listRuns(ctx, { name, limit: 1 });
      dir = latest?.dir ?? latest?.runDir ?? (runs[0] ? path.join(ctx.policy.root, runs[0].runDir) : null);
      if (!dir) throw new ToolError(`no runs of ${a.run} yet`);
    }
    if (!isDir(dir)) throw new ToolError(`no such run folder: ${a.run}`);
    const content = [jsonText(runSummary(ctx, dir))];
    if (a.screenshot) {
      const shots = path.join(dir, 'screens');
      const f = fs.existsSync(path.join(shots, 'failure.png')) ? path.join(shots, 'failure.png')
        : (isDir(shots) ? fs.readdirSync(shots).filter(x => /\.png$/.test(x)).sort().map(x => path.join(shots, x)).at(-1) : null);
      const img = f && image(f); if (img) content.push(img);
    }
    return { content };
  }, { required: ['run'], readOnly: true, idempotent: true });

  def('aft_job', 'A long command started by another tool: wait for it (up to wait seconds), read its log, or cancel it (a run\'s data setup is undone by aft_cleanup if the kill cut it short).', {
    job: S.str('The job id (j-…)'), wait: waitProp, cancel: S.bool('Stop it'),
    log: S.int('Also the last N log lines', { minimum: 1, maximum: 500 }),
  }, async (a, ctx) => {
    const job = ctx.jobs.get(a.job);
    if (!job) throw new ToolError(`no job ${a.job} on this server (aft_list kind=jobs; jobs are forgotten when the server restarts, their run folders stay: aft_report)`);
    if (a.cancel) { const was = ctx.jobs.cancel(job); await ctx.jobs.wait(job, 20); if (!was && job.done) return jobResult(ctx, job); }
    else await ctx.jobs.wait(job, clampWait(a.wait, 45), ctx.progress);
    const r = jobResult(ctx, job);
    if (a.log) r.content.push(text(job.lines.slice(-a.log).join('\n')));
    return r;
  }, { required: ['job'] });

  def('aft_cleanup', 'Finishes the undo of runs that left test data behind (a crash, a kill, a failed teardown). No run, all, platform or tag: only lists what is pending.', {
    run: S.str('A run folder'), platform: appProps.platform, target: appProps.target, tag: S.str('Run tag prefix, e.g. aft-1105'),
    olderThan: S.str('e.g. 2d, 6h'), all: S.bool('Every pending run'), dryRun: S.bool('Say what would be undone'),
  }, (a, ctx) => {
    const argv = ['cleanup'];
    if (a.run) argv.push(resolvePath(ctx.policy, a.run, { what: 'run folder' }));
    if (a.platform || a.target) refuseProduction(ctx.policy, a);
    for (const [k, f] of [['platform', 'platform'], ['target', 'target'], ['tag', 'tag'], ['olderThan', 'older-than'], ['all', 'all'], ['dryRun', 'dry-run']]) flag(argv, f, a[k]);
    return cliTool(ctx, argv, { tool: 'aft_cleanup', wait: 300 });
  }, { destructive: true, openWorld: true });

  def('aft_reset', 'Runs a local environment\'s "reset" hooks (restores a known state; refused on a shared environment).', {
    platform: appProps.platform, target: appProps.target,
  }, (a, ctx) => {
    refuseProduction(ctx.policy, a);
    return cliTool(ctx, flag(flag(['reset'], 'platform', a.platform), 'target', a.target), { tool: 'aft_reset', wait: 300 });
  }, { required: ['platform'], destructive: true, openWorld: true });

  def('aft_login', 'Signs in with a platform role\'s login steps and saves the login (auth/<platform>/<env>/<role>.json), off camera. SSO/MFA sign-ins need a person at the server (aft login --manual there).', {
    platform: appProps.platform, target: appProps.target, role: appProps.role, freshLogin: S.bool('Even if the saved login still works'),
  }, (a, ctx) => {
    refuseProduction(ctx.policy, a);
    const argv = flag(flag(flag(['login'], 'platform', a.platform), 'target', a.target), 'role', a.role);
    flag(argv, 'fresh-login', a.freshLogin);
    return cliTool(ctx, argv, { tool: 'aft_login', wait: 300 });
  }, { required: ['platform'], openWorld: true });

  def('aft_suggest_fix', 'An AI proposal (the server\'s Claude) for one review finding of a failed run: a corrected step, a story workaround, or "it\'s the app". Never edits the tour.', {
    run: S.str('The run folder'), finding: S.str('The finding id (aft_report findings, e.g. "fail|scene-02|click|Save")'),
  }, (a, ctx) => cliTool(ctx, ['suggest-fix', resolvePath(ctx.policy, a.run, { what: 'run folder' }), '--finding', a.finding, '--llm', 'claude'], { tool: 'aft_suggest_fix', wait: 300 }),
  { required: ['run', 'finding'], readOnly: true, openWorld: true });

  def('aft_export', 'One self-contained <name>.aft.json of a tour (fragments inlined, files embedded, its last result) to move it to another platform (dev → QA).', {
    tour: S.str('A tour file or a run folder'),
  }, (a, ctx) => cliTool(ctx, ['export', tourArg(ctx, a, { what: 'tour or run folder' })], { tool: 'aft_export', wait: 120 }), { required: ['tour'] });

  def('aft_import', 'Imports an exported tour (.aft.json) into a platform\'s tours (lists fixtures the platform lacks). Give a file on the server or the export itself.', {
    file: S.str('An .aft.json on the server'), content: S.any('Or the export document itself'),
    platform: appProps.platform, name: S.str('The tour\'s name there'), force: S.bool('Overwrite an existing tour'),
  }, (a, ctx) => {
    let file;
    if (a.content !== undefined) {
      const doc = typeof a.content === 'string' ? JSON.parse(a.content) : a.content;
      if (!ctx.policy.allowCode && doc?.code && Object.keys(doc.code).length) throw new ToolError('this server runs without --allow-code: the export carries code steps');
      const dir = path.join(ctx.policy.root, 'out', '.mcp', 'imports', `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
      fs.mkdirSync(dir, { recursive: true });
      file = path.join(dir, `${safeUser(doc?.tour?.name ?? 'import')}.aft.json`);
      fs.writeFileSync(file, JSON.stringify(doc, null, 2));
    } else file = resolvePath(ctx.policy, a.file, { what: 'export file' });
    const argv = ['import', file, '--platform', a.platform];
    flag(argv, 'name', a.name); flag(argv, 'force', a.force);
    return cliTool(ctx, argv, { tool: 'aft_import', wait: 120 });
  }, { required: ['platform'] });

  return T;
}

// ---- the protocol: JSON-RPC 2.0 over any transport -------------------------------------------------------------------

/**
 * One MCP server: handle(message, ctx) → the response (or null for a notification). ctx: { user, notify(msg) }.
 * fileRef(abs) → how a file is named in results ({ path } and, on HTTP, { url }).
 */
export function createServer({ policy, jobs = new Jobs({ policy }), audit = null, fileRef = abs => ({ path: relOf(policy, abs) }), log = () => {} } = {}) {
  const table = tools();
  const state = { lastSession: new Map() };
  const list = Object.values(table).map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
  const resources = () => {
    const out = [{ uri: 'aft://guide', name: 'AGENTS.md', description: 'The full guide', mimeType: 'text/markdown' }];
    const dir = path.join(policy.root, 'schemas');
    for (const f of isDir(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.schema.json')) : [])
      out.push({ uri: `aft://schema/${f.replace(/\.schema\.json$/, '')}`, name: f, mimeType: 'application/schema+json' });
    return out;
  };

  async function call(name, args, ctx) {
    const tool = table[name];
    if (!tool) throw Object.assign(new Error(`unknown tool ${name}`), { code: -32602 });
    const started = Date.now();
    const cctx = { ...ctx, policy, jobs, state, fileRef, job: null };
    let result;
    try { result = await tool.run(args ?? {}, cctx); } catch (e) {
      if (!(e instanceof ToolError)) log(`tool ${name}: ${e.stack ?? e}`);
      result = { content: [text(`error: ${e.message}`)], isError: true };
    }
    if (audit) audit({ time: new Date(started).toISOString(), user: ctx.user, tool: name, args: redact(args ?? {}), ms: Date.now() - started,
      ...(args?.publish === true ? { publish: true } : {}),   // a post to a Jira issue on someone's behalf: always visible in the audit
      ok: !result.isError, ...(cctx.job ? { job: cctx.job.id, class: cctx.job.result?.class ?? (cctx.job.done ? null : 'running'), runDir: cctx.job.runDir } : {}) });
    return result;
  }

  async function handle(msg, ctx = {}) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'not a JSON-RPC 2.0 message' } };
    const { id, method, params } = msg;
    if (method === undefined) return null;                     // a response to something we never ask: ignore
    const isRequest = id !== undefined && id !== null;
    const ok = result => (isRequest ? { jsonrpc: '2.0', id, result } : null);
    const fail = (code, message) => (isRequest ? { jsonrpc: '2.0', id, error: { code, message } } : null);
    try {
      switch (method) {
        case 'initialize': {
          const asked = params?.protocolVersion;
          return ok({ protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, logging: {} },
            serverInfo: { name: 'autofeaturetour', title: 'AutoFeatureTour', version: VERSION }, instructions: INSTRUCTIONS });
        }
        case 'notifications/initialized': case 'notifications/cancelled': case 'notifications/roots/list_changed': return null;
        case 'ping': return ok({});
        case 'logging/setLevel': return ok({});
        case 'tools/list': return ok({ tools: list });
        case 'tools/call': {
          const token = params?._meta?.progressToken;
          const progress = token !== undefined && ctx.notify
            ? (n, message) => ctx.notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: n, message: String(message ?? '').slice(0, 300) } })
            : null;
          return ok(await call(params?.name, params?.arguments, { ...ctx, progress }));
        }
        case 'resources/list': return ok({ resources: resources() });
        case 'resources/templates/list': return ok({ resourceTemplates: [{ uriTemplate: 'aft://file/{path}', name: 'A file in the checkout', description: 'Same rules as aft_read' }] });
        case 'resources/read': {
          const uri = String(params?.uri ?? '');
          let file, mimeType = 'text/plain';
          if (uri === 'aft://guide') { file = path.join(policy.root, 'AGENTS.md'); mimeType = 'text/markdown'; }
          else if (uri.startsWith('aft://schema/')) { file = path.join(policy.root, 'schemas', `${uri.slice(13).replace(/[^\w-]/g, '')}.schema.json`); mimeType = 'application/schema+json'; }
          else if (uri.startsWith('aft://file/')) file = resolvePath(policy, decodeURIComponent(uri.slice(11)));
          if (!file || !isFile(file)) return fail(-32002, `resource not found: ${uri}`);
          return ok({ contents: [{ uri, mimeType, text: fs.readFileSync(file, 'utf8') }] });
        }
        case 'prompts/list': return ok({ prompts: [] });
        default: return fail(-32601, `method not found: ${method}`);
      }
    } catch (e) {
      return fail(e.code ?? -32603, e.message);
    }
  }

  return { handle, tools: table, jobs, policy, state };
}

// ---- stdio ----------------------------------------------------------------------------------------------------------

/** Newline-delimited JSON-RPC on stdin/stdout; logs on stderr. Requests are answered as they finish (concurrently). */
export function serveStdio({ root = toolRoot, allowCode, input = process.stdin, output = process.stdout } = {}) {
  const policy = makePolicy({ root, transport: 'stdio', allowCode });
  const log = m => process.stderr.write(`[aft mcp] ${m}\n`);
  const server = createServer({ policy, log, fileRef: abs => ({ path: abs }) });
  const user = safeUser(os.userInfo().username);
  const write = m => { if (m) output.write(`${JSON.stringify(m)}\n`); };
  let buf = '';
  input.setEncoding('utf8');
  input.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); continue; }
      const batch = Array.isArray(msg) ? msg : [msg];
      for (const m of batch) server.handle(m, { user, notify: write }).then(write, e => log(e.stack ?? e));
    }
  });
  const stop = () => { server.jobs.stopAll(); process.exit(0); };
  input.on('end', () => { setTimeout(stop, 50); });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, stop);
  log(`AutoFeatureTour MCP server on stdio (${policy.root})`);
  return server;
}

/** `aft mcp …` (src/cli.mjs): stdio, --http, or token management. */
export async function main(args) {
  // stdout belongs to the protocol (stdio) or isn't used: every log line goes to stderr.
  console.log = (...a) => console.error(...a);
  const sub = args._[1];
  if (sub === 'token') {
    const { tokenCommand } = await import('./mcp-http.mjs');
    return tokenCommand({ root: args.root ? path.resolve(args.root) : toolRoot, action: args._[2], user: args._[3], json: !!args.json });
  }
  if (sub) throw new Error(`Unknown: aft mcp ${sub} (no argument: stdio; --http: a team server; token add|list|revoke)`);
  if (args.http) {
    const { serveHttp } = await import('./mcp-http.mjs');
    await serveHttp({ root: args.root ? path.resolve(args.root) : toolRoot, host: args.host, port: args.port, publicUrl: args.publicUrl,
      tlsCert: args.tlsCert, tlsKey: args.tlsKey, allowCode: !!args.allowCode });
  } else serveStdio({ root: args.root ? path.resolve(args.root) : toolRoot });
  return new Promise(() => {});   // runs until stopped
}
