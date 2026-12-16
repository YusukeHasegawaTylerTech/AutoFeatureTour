// aft batch: several tours, one environment reset. Each tour runs as its own `aft run` / `aft validate` child
// process (the normal run path, its own run folder); the batch folder only records what happened (batch.json, batch.md).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { conflicts, describeHolder } from './leases.mjs';

/** Tour files from arguments: files, folders (their *.tour.json, sorted) and globs, in the order given, no duplicates. */
export function expandTours(inputs) {
  const out = [];
  const add = f => { const a = path.resolve(f); if (!out.includes(a)) out.push(a); };
  for (const input of inputs) {
    if (fs.existsSync(input) && fs.statSync(input).isDirectory()) {
      for (const f of fs.readdirSync(input).filter(f => f.endsWith('.tour.json')).sort()) add(path.join(input, f));
    } else if (fs.existsSync(input)) add(input);
    else if (/[*?[]/.test(input)) {
      const found = fs.globSync(input.replace(/\\/g, '/')).filter(f => f.endsWith('.json')).sort();
      if (!found.length) throw Object.assign(new Error(`no tour matches ${input}`), { usage: true });
      found.forEach(add);
    } else throw Object.assign(new Error(`No such tour file: ${path.resolve(input)}`), { usage: true });
  }
  return out;
}

/** The flags passed on to each tour's run (batch-only ones are dropped). */
export function childArgs(args) {
  const skip = new Set(['_', 'json', 'reset', 'validateOnly', 'stopOnFail', 'out', 'name', 'parallel']);
  const flag = k => '--' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
  const out = [];
  for (const [k, v] of Object.entries(args)) {
    if (skip.has(k) || v === false || v == null) continue;
    out.push(flag(k));
    if (v !== true) out.push(String(v));
  }
  return out;
}

function runChild(cliPath, argv, onChild, { prefix } = {}) {
  return new Promise(resolve => {
    // Tours at the same time (--parallel): each one's log lines start with its name, so they can be told apart.
    const p = spawn(process.execPath, [cliPath, ...argv], { windowsHide: true, stdio: ['ignore', 'pipe', prefix ? 'pipe' : 'inherit'], env: process.env });
    onChild(p);
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    if (prefix) p.stderr.on('data', d => { err += d; const lines = err.split('\n'); err = lines.pop(); for (const l of lines) process.stderr.write(`[${prefix}] ${l}\n`); });
    p.on('exit', code => { if (err) process.stderr.write(`[${prefix}] ${err}\n`); let doc = null; try { doc = JSON.parse(out); } catch {} resolve({ code: code ?? 130, doc }); });
  });
}

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/**
 * Runs the tours: in order, or (parallel > 1) up to that many at once. `state.stop` (set on Ctrl+C) stops starting
 * tours; the rest are "skipped". With parallel, tours whose leases conflict (src/leases.mjs: the same platform
 * environment's data, unless its concurrency policy shares it) still run one after another, in the order given; the
 * others run side by side (schedule() below). claims: each tour's data leases.
 * Returns the batch document (schema aft-batch/1); batch.json is rewritten after every tour.
 */
export async function runBatch({ tours, args, cliPath, dir, reset, log, state, parallel = 1, holders = () => [] }) {
  const command = args.validateOnly ? 'validate' : 'run';
  const doc = { schema: 'aft-batch/1', command, dir, startedAt: new Date().toISOString(), status: 'running', platform: reset?.platform ?? null,
    env: reset?.env ?? null, reset: reset?.result ?? null, ...(parallel > 1 ? { parallel } : {}),
    tours: tours.map(t => ({ tour: t.file, name: t.name, status: 'pending' })) };
  const save = () => {
    fs.writeFileSync(path.join(dir, 'batch.json'), JSON.stringify(doc, null, 2));
    fs.writeFileSync(path.join(dir, 'batch.md'), batchMarkdown(doc));
  };
  save();
  const extra = childArgs(args);
  let stopNext = false;
  state.children ??= new Set();
  const runOne = async (t, onPid) => {
    log(`batch: ${command} ${t.tour}`);
    t.startedAt = new Date().toISOString();
    t.status = 'running';
    save();
    let child;
    const { code, doc: res } = await runChild(cliPath, [command, t.tour, '--json', ...extra], p => { child = p; state.child = p; state.children.add(p); onPid?.(p.pid); },
      { prefix: parallel > 1 ? t.name : undefined });
    state.children.delete(child);
    if (state.child === child) state.child = null;
    const runDir = res?.runDir ?? null;
    const report = runDir && (readJson(path.join(runDir, 'report.json')) ?? readJson(path.join(runDir, 'validation.json')));
    Object.assign(t, { status: code === 0 ? 'passed' : code === 130 ? 'interrupted' : 'failed', exitCode: code, class: res?.class ?? (code === 0 ? 'ok' : 'error'),
      runDir, verdict: report?.review?.verdict ?? null, ...(res?.error ? { error: res.error.message } : {}), finishedAt: new Date().toISOString() });
    if (code === 130) state.stop = true;
    if (code !== 0 && args.stopOnFail) stopNext = true;
    save();
  };
  if (parallel <= 1) {
    for (const t of doc.tours) {
      if (state.stop || stopNext) { t.status = 'skipped'; continue; }
      await runOne(t);
    }
  } else {
    const jobs = doc.tours.map((t, i) => ({ id: String(i), seq: i, status: 'pending', claims: tours[i].claims ?? [], tour: t }));
    const running = new Map();
    for (;;) {
      if (state.stop || stopNext) for (const j of jobs.filter(j => j.status === 'pending')) { j.status = 'skipped'; j.tour.status = 'skipped'; }
      const { start } = schedule(jobs, { holders: holders(), parallel });
      for (const j of start) {
        j.status = 'running';
        running.set(j.id, runOne(j.tour, pid => { j.pid = pid; }).then(() => { j.status = 'passed'; running.delete(j.id); }));
      }
      if (!running.size && !jobs.some(j => j.status === 'pending')) break;
      // A tour ending, or a lease another process let go of: look again.
      await Promise.race([...running.values(), new Promise(r => setTimeout(r, 1000))]);
    }
    save();
  }
  const first = doc.tours.find(t => t.exitCode && t.exitCode !== 0);
  Object.assign(doc, { finishedAt: new Date().toISOString(), status: state.stop ? 'interrupted' : first ? 'failed' : 'passed',
    exitCode: state.stop ? 130 : first?.exitCode ?? 0,
    counts: Object.fromEntries(['passed', 'failed', 'interrupted', 'skipped'].map(s => [s, doc.tours.filter(t => t.status === s).length])) });
  save();
  return doc;
}

/**
 * Which pending tours to start now (pure). jobs: { id, seq, status, claims, pid }; holders: the lease file's holders
 * (src/leases.mjs leases().holders), which include the running tours' own. A tour waits while its claims conflict with
 * a holder, a running tour or a pending tour ahead of it that is itself waiting (so it keeps its place); at most
 * "parallel" run at once. Returns { start: [jobs], waiting: Map(id → why) }.
 */
export function schedule(jobs, { holders = [], parallel = 2 } = {}) {
  const running = jobs.filter(j => j.status === 'running');
  const childPids = new Set(running.map(j => j.pid).filter(Boolean));
  // Running tours hold their claims from the moment they start (before their process takes the leases itself).
  const held = [...holders.filter(h => !childPids.has(h.pid)), ...running.map(j => ({ id: j.id, pid: -1, what: `tour ${j.id}`, claims: j.claims ?? [] }))];
  const reserved = [], start = [], waiting = new Map();
  let slots = Math.max(0, parallel - running.length);
  for (const j of jobs.filter(j => j.status === 'pending').sort((a, b) => a.seq - b.seq)) {
    const claims = j.claims ?? [];
    const r = conflicts(claims, [...held, ...reserved], { pid: -3 });
    if (!r.ok || !slots) {
      waiting.set(j.id, r.ok ? `${parallel} running` : [...new Set(r.blockers.map(b => `${b.key}: ${b.holder.pid < 0 ? b.holder.what : describeHolder(b.holder)}`))].join('; '));
      reserved.push({ id: j.id, pid: -2, what: `tour ${j.id} (ahead)`, claims });
      continue;
    }
    slots--;
    start.push(j);
    held.push({ id: j.id, pid: -1, what: `tour ${j.id}`, claims });
  }
  return { start, waiting };
}

export function batchMarkdown(doc) {
  const c = doc.counts;
  const lines = [`# Batch ${path.basename(doc.dir)}: ${doc.status.toUpperCase()}`, '',
    `${doc.command} of ${doc.tours.length} tour(s)${doc.platform ? ` on ${doc.platform}${doc.env ? ` / ${doc.env}` : ''}` : ''}` +
      (c ? `: ${c.passed} passed, ${c.failed} failed, ${c.skipped} skipped${c.interrupted ? `, ${c.interrupted} interrupted` : ''}` : ''),
    doc.reset ? `Reset: ran before the first tour (${doc.reset.runDir ?? ''}).` : 'Reset: not requested.', '',
    '| # | tour | status | exit | class | verdict | run folder |', '|---|---|---|---|---|---|---|'];
  doc.tours.forEach((t, i) => lines.push(`| ${i + 1} | ${t.name} | ${t.status} | ${t.exitCode ?? ''} | ${t.class ?? ''} | ${t.verdict ?? ''} | ${t.runDir ?? ''} |`));
  const failed = doc.tours.filter(t => t.error);
  if (failed.length) lines.push('', '## Failures', '', ...failed.map(t => `- **${t.name}**: ${t.error}`));
  return lines.join('\n') + '\n';
}
