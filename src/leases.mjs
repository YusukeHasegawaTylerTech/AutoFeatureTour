// Leases: what an aft process is using that another one running at the same time must not break.
//
// Runs are isolated by their folders, browsers and ports; the app, its data and the saved logins are not. A lease is a
// claim on one of those, by key, held by a process until it releases it or exits:
//
//   data:<platform>/<env>      the app's data. exclusive (default), or shared when the platform's concurrency policy
//                              allows it ("tagged": the tour's data carries {run.tag}; "shared": anything goes).
//                              `aft reset` takes it exclusive.
//   runs:<platform>/<env>      shared with a limit: concurrency.maxRuns runs at once in that environment.
//   app:<health url>           shared: a service in use. The service a run started is stopped when the last holder
//                              of its app lease lets go (not when the run that started it ends).
//   start:<health url>         exclusive, for a moment: probe-then-launch, so two runs don't both start the app.
//   login:<auth file>          exclusive, while signing in and saving the login (a renewal never races another).
//   slots                      shared with a limit: AFT_MAX_RUNS (default 3) runs, validations and stage builds with a
//                              browser at once on this machine (0: no limit), so many terminals don't starve each other.
//
// All of it is one file in the tool's own folder, <tool>/.locks/leases.json (git-ignored; AFT_LOCK_DIR to choose
// another), so every terminal using this checkout sees the same leases. It is changed under a mutex directory (mkdir is atomic). Each process holding a lease also touches
// a heartbeat file (beats/<process>) every few seconds from a worker thread (it keeps beating while the main thread
// is blocked in ffmpeg or a spawnSync): a holder whose process is gone, or whose heartbeat stopped (its pid reused by
// another program), is dropped by the next reader, so a crash never leaves a lock behind for long. Claims are all-or-nothing, and fair per key: a waiting claim is not overtaken by a later one that
// conflicts with it (a stream of shared runs can't starve an exclusive one). A process never waits for itself.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { Failure } from './failures.mjs';
import { sleep } from './util.mjs';

export const SCHEMA_LEASES = 'aft-leases/1';
const toolRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const locksDir = () => path.resolve(process.env.AFT_LOCK_DIR || path.join(toolRoot, '.locks'));
const stateFile = () => path.join(locksDir(), 'leases.json');
const mutexDir = () => path.join(locksDir(), '.mutex');
const host = os.hostname();

export const alive = pid => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// ---- Heartbeat: tells a live holder from a dead one whose pid another program got ----------------------------------

// AFT_LEASE_BEAT_MS / _STALE_MS / _CONFIRM_MS override them (the tests shorten them; keep stale well above beat).
const ms = (name, def) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : def);
const BEAT_MS = ms('AFT_LEASE_BEAT_MS', 3000), STALE_MS = ms('AFT_LEASE_STALE_MS', 30000), CONFIRM_MS = ms('AFT_LEASE_CONFIRM_MS', 15000);
/** This process, uniquely (a pid is reused; pid + start time isn't). */
export const procToken = `${host}-${process.pid}-${Math.round(Date.now() - process.uptime() * 1000).toString(36)}`;
const beatsDir = () => path.join(locksDir(), 'beats');
const beatFile = token => path.join(beatsDir(), `${token}.beat`);
let beating = null;

/** Starts this process's heartbeat (idempotent; it ends with the process, and its file goes on exit). */
export function startHeartbeat() {
  if (beating) return;
  const file = beatFile(procToken);
  fs.mkdirSync(beatsDir(), { recursive: true });
  fs.writeFileSync(file, String(process.pid));
  beating = file;
  try {
    const w = new Worker(`const fs = require('node:fs'); const { workerData: d } = require('node:worker_threads');
      setInterval(() => { const t = new Date(); try { fs.utimesSync(d.file, t, t); } catch { try { fs.writeFileSync(d.file, String(d.pid)); } catch {} } }, d.ms);`,
      { eval: true, workerData: { file, ms: BEAT_MS, pid: process.pid } });
    w.unref();
    w.on('error', () => {});
  } catch { /* no worker: holders without a heartbeat are judged by their pid alone */ beating = 'none'; }
}

// A reader only drops a holder for a stopped heartbeat after seeing it stopped for CONFIRM_MS of its own continuous
// looking: after a sleep or a long block of the reader itself, everyone's heartbeat looks old for a moment.
const staleSeen = new Map();
let lastLook = 0;

/** Whether the process behind a holder (or a run: { pid, proc }) is still there. */
export function procAlive(h, { now = Date.now() } = {}) {
  if (h.host && h.host !== host) return true; // another machine's (a shared AFT_LOCK_DIR): not ours to judge
  if (!alive(h.pid)) return false;
  if (!h.proc || h.proc === procToken) return true;
  let age;
  try { age = now - fs.statSync(beatFile(h.proc)).mtimeMs; } catch { return false; } // it removed its heartbeat on exit
  if (age < STALE_MS) { staleSeen.delete(h.proc); return true; }
  const first = staleSeen.get(h.proc) ?? now;
  staleSeen.set(h.proc, first);
  return now - first < CONFIRM_MS;
}

function sweepBeats(keep) {
  try {
    for (const f of fs.readdirSync(beatsDir())) {
      const tok = f.replace(/\.beat$/, '');
      if (keep.has(tok) || tok === procToken) continue;
      const full = path.join(beatsDir(), f);
      if (Date.now() - fs.statSync(full).mtimeMs > 10 * 60000) fs.rmSync(full, { force: true });
    }
  } catch {}
}
let swept = 0;

process.on('exit', () => { if (beating && beating !== 'none') try { fs.rmSync(beating, { force: true }); } catch {} });

let seq = 0;
const newId = () => `${process.pid}-${Date.now().toString(36)}-${++seq}`;

// ---- The file, under a mutex --------------------------------------------------------------------------------------

function lockSync() {
  fs.mkdirSync(locksDir(), { recursive: true });
  const until = Date.now() + 15000;
  for (;;) {
    try { fs.mkdirSync(mutexDir()); return; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    // Every holder keeps the mutex for a few milliseconds: one older than 10 s belongs to a process that died in there.
    try { if (Date.now() - fs.statSync(mutexDir()).mtimeMs > 10000) { fs.rmSync(mutexDir(), { recursive: true, force: true }); continue; } } catch {}
    if (Date.now() > until) throw new Error(`can't lock ${mutexDir()} (remove it if no aft process is running)`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 20);
  }
}

const unlockSync = () => fs.rmSync(mutexDir(), { recursive: true, force: true });

function readState() {
  try { const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); return { schema: SCHEMA_LEASES, holders: s.holders ?? [], services: s.services ?? [] }; }
  catch { return { schema: SCHEMA_LEASES, holders: [], services: [] }; }
}

function writeState(s) {
  const tmp = `${stateFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, stateFile());
}

/** Runs fn(state) under the mutex, with dead holders dropped (and services nobody uses any more stopped); saves it. */
function update(fn) {
  lockSync();
  try {
    const s = readState();
    const before = JSON.stringify(s);
    const now = Date.now();
    if (now - lastLook > 5000) staleSeen.clear(); // this reader wasn't looking (asleep, blocked): start counting again
    lastLook = now;
    s.holders = s.holders.filter(h => procAlive(h, { now }));
    if (now - swept > 60000) { swept = now; sweepBeats(new Set(s.holders.map(h => h.proc).filter(Boolean))); }
    const out = fn(s);
    stopUnused(s);
    if (JSON.stringify(s) !== before) writeState(s);
    return out;
  } finally { unlockSync(); }
}

// ---- Compatibility ------------------------------------------------------------------------------------------------

/** Claims: [{ key, mode: 'shared' | 'exclusive', limit? }] (a string is an exclusive key). Same key twice: the stronger. */
export function normalize(claims) {
  const by = new Map();
  for (const c0 of [claims ?? []].flat().filter(Boolean)) {
    const c = typeof c0 === 'string' ? { key: c0, mode: 'exclusive' } : { mode: 'exclusive', ...c0 };
    const was = by.get(c.key);
    if (!was || c.mode === 'exclusive') by.set(c.key, c);
  }
  return [...by.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Whether claims can be granted next to others (held, or waiting ahead of them): { ok, blockers }. Shared claims
 * share, up to a limit; anything exclusive conflicts. Entries of the same process never conflict (no self-deadlock).
 */
export function conflicts(claims, others, { pid = process.pid } = {}) {
  const blockers = [];
  for (const c of claims) {
    const on = others.filter(o => o.pid !== pid && o.claims.some(x => x.key === c.key));
    const excl = on.filter(o => c.mode === 'exclusive' || o.claims.find(x => x.key === c.key).mode === 'exclusive');
    if (excl.length) { blockers.push(...excl.map(o => ({ key: c.key, holder: o }))); continue; }
    // A limit counts what is granted: a claim waiting for something else (another key) doesn't take a slot meanwhile.
    const granted = on.filter(o => !o.waiting);
    if (c.limit && granted.length >= c.limit) blockers.push(...granted.map(o => ({ key: c.key, holder: o, limit: c.limit })));
  }
  return { ok: !blockers.length, blockers };
}

/** Holders and waiters right now (dead ones dropped). */
export function leases() {
  if (!fs.existsSync(stateFile())) return { schema: SCHEMA_LEASES, dir: locksDir(), holders: [], services: [] };
  return { ...update(s => JSON.parse(JSON.stringify(s))), dir: locksDir() };
}

/** Without taking anything: could these claims be granted now? { ok, blockers }. */
export function wouldGrant(claims, { pid = process.pid, extra = [] } = {}) {
  const s = leases();
  return conflicts(normalize(claims), [...s.holders, ...extra], { pid });
}

export const describeHolder = h => `${h.what ?? `pid ${h.pid}`}${h.run ? ` (${h.run})` : ''}, pid ${h.pid}, since ${String(h.since ?? '').slice(11, 19)}`;

// ---- Acquire / release --------------------------------------------------------------------------------------------

const mine = new Map(); // id → claims held by this process

/**
 * Takes the claims (all or none). Waits while they conflict, logging who holds them, unless wait is false (or
 * AFT_NO_WAIT=1, --no-wait): then a BUSY failure. timeoutMs (default AFT_LEASE_TIMEOUT seconds, --wait-timeout):
 * give up waiting after that long (BUSY). Returns a lease: { id, claims, release() } (release is idempotent; process
 * exit releases too).
 */
export async function acquire(claims0, { what, run, wait = process.env.AFT_NO_WAIT !== '1', timeoutMs = Number(process.env.AFT_LEASE_TIMEOUT) > 0 ? Number(process.env.AFT_LEASE_TIMEOUT) * 1000 : undefined, log = () => {}, pollMs = 400 } = {}) {
  const claims = normalize(claims0);
  if (!claims.length) return { id: null, claims, release() {} };
  const id = newId();
  startHeartbeat();
  const entry = { id, pid: process.pid, proc: procToken, host, what: what ?? `aft ${process.argv[2] ?? ''}`.trim(), ...(run ? { run } : {}), claims, since: new Date().toISOString() };
  const started = Date.now();
  let told = 0;
  for (;;) {
    const got = update(s => {
      const at = s.holders.findIndex(h => h.id === id);
      // Ahead of this claim: everything granted, and every waiter that queued before it.
      const ahead = s.holders.filter((h, i) => h.id !== id && (!h.waiting || at < 0 || i < at));
      const r = conflicts(claims, ahead);
      if (r.ok) { s.holders = s.holders.filter(h => h.id !== id); s.holders.push({ ...entry, granted: new Date().toISOString() }); return r; }
      if (wait && at < 0) s.holders.push({ ...entry, waiting: true });
      if (!wait) s.holders = s.holders.filter(h => h.id !== id);
      return r;
    });
    if (got.ok) {
      mine.set(id, claims);
      if (told) log(`lease: got ${claims.map(c => c.key).join(', ')} after ${Math.round((Date.now() - started) / 1000)} s`);
      return { id, claims, release: () => release(id) };
    }
    const who = [...new Map(got.blockers.map(b => [b.holder.id, b])).values()].map(b => `${b.key}${b.limit ? ` (limit ${b.limit})` : ''}, held by ${b.holder.waiting ? 'a command queued before it: ' : ''}${describeHolder(b.holder)}`);
    if (!wait || (timeoutMs !== undefined && Date.now() - started > timeoutMs)) {
      if (wait) update(s => { s.holders = s.holders.filter(h => h.id !== id); });
      throw new Failure('busy', `${what ?? 'this command'} needs ${who.join('; ')}${wait ? ` (gave up waiting after ${Math.round(timeoutMs / 1000)} s)` : ' (--no-wait)'}`);
    }
    if (Date.now() - told > 30000) { log(`lease: waiting for ${who.join('; ')}`); told = Date.now(); }
    await sleep(pollMs);
  }
}

/** Lets a lease go (and stops services nobody uses any more). */
export function release(id) {
  if (!id || !mine.has(id)) return;
  mine.delete(id);
  try { update(s => { s.holders = s.holders.filter(h => h.id !== id); }); } catch { /* the file is gone: nothing to release */ }
}

/** Every lease of this process (on exit). Synchronous. */
export function releaseAll() {
  if (!mine.size) return;
  const ids = new Set(mine.keys());
  mine.clear();
  try { update(s => { s.holders = s.holders.filter(h => !(h.pid === process.pid && ids.has(h.id)) && !(h.pid === process.pid && h.waiting)); }); } catch {}
}

process.on('exit', releaseAll);

/** Runs fn while holding the claims. */
export async function withLease(claims, opts, fn) {
  const l = await acquire(claims, opts);
  try { return await fn(l); } finally { l.release(); }
}

// ---- Services: stopped by whoever lets go of the last app lease ---------------------------------------------------

/**
 * A service a process started and that stops when nobody uses it (launch without "stop": false). key: its app lease
 * key; pid: the process tree to stop. The starter's own exit doesn't stop it while another holder uses it.
 */
export function registerService(key, { pid, name, log: logFile, startedAt = Date.now() }) {
  startHeartbeat();
  update(s => { s.services = s.services.filter(x => x.key !== key); s.services.push({ key, pid, host, name, log: logFile, startedBy: process.pid, startedAt, at: new Date().toISOString() }); });
}

/** When a process started (ms), or null if that can't be told (gone, another user's, no tool). */
export function procStart(pid) {
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `[DateTimeOffset]::new((Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds()`], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      const n = Number(r.stdout.trim());
      return r.status === 0 && n > 0 ? n : null;
    }
    const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(Number(pid))], { encoding: 'utf8', timeout: 5000 });
    const t = Date.parse(r.stdout.trim());
    return r.status === 0 && t > 0 ? t : null;
  } catch { return null; }
}

/** The service's own process, not another program that got its pid after it ended. */
function sameService(svc) {
  if (!alive(svc.pid)) return false;
  if (!svc.startedAt) return true;
  const t = procStart(svc.pid);
  return t !== null && Math.abs(t - svc.startedAt) < 15000; // ps has second precision; a shell starts its child late
}

/** Whether anyone else (another process) holds this key now. */
export function othersHold(key) {
  return leases().holders.some(h => !h.waiting && h.pid !== process.pid && h.claims.some(c => c.key === key));
}

function stopUnused(s) {
  const keep = [];
  for (const svc of s.services) {
    const used = s.holders.some(h => !h.waiting && h.claims.some(c => c.key === svc.key));
    if (used || svc.host !== host) keep.push(svc);
    else if (sameService(svc)) stopPid(svc.pid);
  }
  s.services = keep;
}

/** Stops a process and its children, by pid (synchronous: this runs on exit too). */
export function stopPid(pid) {
  if (!alive(pid)) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  else { try { process.kill(-pid); } catch { try { process.kill(pid); } catch {} } }
}

// ---- Claims for a command ------------------------------------------------------------------------------------------

/**
 * The concurrency policy of a platform environment (platform.json "concurrency", the environment's over it):
 * { data: 'exclusive' | 'tagged' | 'shared', maxRuns }. Default: a shared environment is "tagged", others exclusive.
 */
export function policyOf(cfg) {
  const c = cfg?.concurrency ?? {};
  return { data: c.data ?? (cfg?.shared ? 'tagged' : 'exclusive'), ...(c.maxRuns ? { maxRuns: c.maxRuns } : {}) };
}

/**
 * The data claims of a run on one platform environment. untagged: the tour creates data without {run.tag} (the
 * shared-environment warnings). readOnly: nothing it does changes data (a render, a dry run of a read-only tour).
 */
export function dataClaims({ platform, env, cfg, untagged = false }) {
  if (!platform) return [];
  const p = policyOf(cfg);
  const where = `${platform}/${env ?? 'default'}`;
  const mode = p.data === 'shared' || (p.data === 'tagged' && !untagged) ? 'shared' : 'exclusive';
  return [{ key: `data:${where}`, mode }, ...(p.maxRuns ? [{ key: `runs:${where}`, mode: 'shared', limit: p.maxRuns }] : [])];
}

/** The machine's run slots (AFT_MAX_RUNS, default 3; 0: no limit): taken by anything that drives a browser for a while. */
export function slotClaims() {
  const raw = process.env.AFT_MAX_RUNS;
  const n = raw === undefined || raw === '' ? 3 : Number(raw);
  return n > 0 ? [{ key: 'slots', mode: 'shared', limit: Math.floor(n) }] : [];
}

export const appKey = health => `app:${String(health).replace(/\/+$/, '')}`;
// The auth file's full path: every checkout has its own auth/ folder, and the lock folder is shared between them.
export const loginKey = file => { const p = path.resolve(file).replace(/\\/g, '/'); return `login:${process.platform === 'win32' ? p.toLowerCase() : p}`; };
