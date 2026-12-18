// The autopilot benchmark: `aft make` on every examples/stories/*.md against the todomvc platform, with no person.
// What it tracks is the share that passes by itself and the median machine time: the numbers workstream A improves.
//
//   AFT_BENCH=1 node --test test/bench/make.bench.mjs        (also: AFT_BENCH_STORIES=TODO-202, AFT_BENCH_ARGS="--rounds 2")
//
// Opt in: it skips unless AFT_BENCH=1 and a todomvc platform exists (platforms/ is local: aft platform init), and it
// is e2e (a real agent, browser and encoder); its name never matches the *.test.mjs runner glob, so neither `npm test`
// nor `npm run test:e2e` runs it. It uses the machine's own Claude sign-in (--llm claude is implied by aft make) and
// todomvc's environment: synthetic data only. Writes out/bench/<YYYYMMDD-HHMMSS>-<id>/bench.json (schema aft-bench/1)
// and bench.md.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { platformsDir } from '../../src/platform.mjs';
import { homeRoot } from '../../src/home.mjs';
import { newRunDir } from '../../src/util.mjs';
import { e2e } from '../tier.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const todomvc = path.join(platformsDir(homeRoot), 'todomvc');
const skip = process.env.AFT_BENCH !== '1' ? 'benchmark: set AFT_BENCH=1' : !fs.existsSync(path.join(todomvc, 'platform.json')) ? `benchmark: no todomvc platform (${todomvc})` : false;

const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

function make(storyFile) {
  const extra = (process.env.AFT_BENCH_ARGS ?? '').split(/\s+/).filter(Boolean);
  return new Promise(resolve => {
    const started = Date.now();
    const p = spawn(process.execPath, [path.join(root, 'src', 'cli.mjs'), 'make', storyFile, '--platform', 'todomvc', '--speech', 'silent', ...extra, '--json'],
      { cwd: root, windowsHide: true, env: { ...process.env, MSYS_NO_PATHCONV: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => process.stderr.write(d));
    p.on('close', code => { let doc = null; try { doc = JSON.parse(out); } catch { /* none */ } resolve({ code: code ?? 1, doc, seconds: (Date.now() - started) / 1000 }); });
  });
}

test('aft make: share passing with no person, median machine time', e2e({ timeout: 4 * 3600 * 1000, ...(skip ? { skip } : {}) }), async () => {
  const dir = path.join(root, 'examples', 'stories');
  const only = (process.env.AFT_BENCH_STORIES ?? '').split(',').filter(Boolean);
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.md') && (!only.length || only.some(o => f.startsWith(o)))).sort();
  assert.ok(files.length, `no stories in ${dir}`);
  const out = newRunDir(path.join(path.resolve(process.env.AFT_OUT_DIR ?? path.join(homeRoot, 'out')), 'bench'));
  const stories = [];
  for (const f of files) {
    const r = await make(path.join(dir, f));
    const runDir = r.doc?.runDir ?? null;
    const m = runDir ? (() => { try { return JSON.parse(fs.readFileSync(path.join(runDir, 'make.json'), 'utf8')); } catch { return null; } })() : null;
    const repair = runDir ? (() => { try { return JSON.parse(fs.readFileSync(path.join(runDir, 'repair.json'), 'utf8')); } catch { return null; } })() : null;
    stories.push({ story: f.replace(/\.md$/, ''), state: m?.result?.state ?? r.doc?.data?.state ?? 'failed', exitCode: r.code, machineSeconds: Math.round(r.seconds),
      rounds: repair?.rounds?.length ?? m?.round ?? 0, runDir, class: r.doc?.class ?? null });
    console.error(`bench: ${f}: ${stories.at(-1).state} (exit ${r.code}) in ${Math.round(r.seconds)} s`);
  }
  const passed = stories.filter(s => s.state === 'passed').length;
  const bench = { schema: 'aft-bench/1', at: new Date().toISOString(), platform: 'todomvc', stories, passRate: Math.round((passed / stories.length) * 1000) / 1000,
    medianSeconds: median(stories.map(s => s.machineSeconds)) };
  fs.writeFileSync(path.join(out, 'bench.json'), JSON.stringify(bench, null, 2));
  fs.writeFileSync(path.join(out, 'bench.md'), [`# aft make benchmark (${bench.at})`, '', `${passed}/${stories.length} passed with no person (${Math.round(bench.passRate * 100)}%) · median ${bench.medianSeconds} s`, '',
    '| story | state | exit | seconds | rounds |', '|---|---|---|---|---|', ...stories.map(s => `| ${s.story} | ${s.state} | ${s.exitCode} | ${s.machineSeconds} | ${s.rounds} |`), ''].join('\n'));
  console.error(`bench: ${passed}/${stories.length} passed, median ${bench.medianSeconds} s → ${path.join(out, 'bench.json')}`);
  assert.equal(bench.stories.length, files.length);
});
