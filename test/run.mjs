#!/usr/bin/env node
// The test runner behind `npm test` (unit tier) and `npm run test:e2e` (every tier):
//
//   node test/run.mjs [unit|e2e] [test files…]      default: unit, every test/*.test.mjs
//
// The e2e tier starts real CLI runs: a browser, ffmpeg, a voice. Run all at once, they used to take the whole machine,
// so this runner keeps them in bounds:
//   - every test process, and every browser and encoder it starts, runs at below-normal priority (Windows and Unix
//     children inherit it), so the desktop stays responsive;
//   - at most AFT_TEST_FILES test files at once (e2e default 2) and AFT_TEST_RUNS tests at once within a file
//     (default 2, via test/tier.mjs cap()), so at most about 4 runs record together;
//   - encodes use x264's ultrafast preset and AFT_FFMPEG_THREADS threads each (default 2); the videos are only checked
//     for existing and lasting, not for quality.
// Set any of these variables to override them.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const tier = ['e2e', 'all'].includes(argv[0]) ? 'all' : 'unit';
if (['unit', 'e2e', 'all'].includes(argv[0])) argv.shift();

const files = argv.length ? argv : fs.readdirSync(path.join(root, 'test')).filter(f => f.endsWith('.test.mjs')).sort().map(f => path.join('test', f));
const cores = os.availableParallelism?.() ?? os.cpus().length;
const env = { ...process.env, AFT_TEST_TIER: tier };
const def = (k, v) => { if (!env[k]) env[k] = String(v); };
def('AFT_X264_PRESET', 'ultrafast');
def('AFT_FFMPEG_THREADS', 2);
// The existing end-to-end tests check the plain video (hard cuts, the legacy lengths); look-render.test.mjs asks for
// the polished one with --look polished. An explicit AFT_LOOK wins.
def('AFT_LOOK', 'plain');
if (tier === 'all') { def('AFT_TEST_FILES', 2); def('AFT_TEST_RUNS', 2); }
else def('AFT_TEST_FILES', Math.max(2, Math.min(8, Math.floor(cores / 2))));

try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed here: normal priority */ }

console.error(`tests: ${tier === 'unit' ? 'unit tier (npm run test:e2e for the end-to-end tests)' : 'every tier'} · ${files.length} files, ${env.AFT_TEST_FILES} at once${tier === 'all' ? `, ${env.AFT_TEST_RUNS} runs each` : ''} · below-normal priority`);
const child = spawn(process.execPath, ['--test', '--import', './test/setup.mjs', `--test-concurrency=${env.AFT_TEST_FILES}`, ...files], { cwd: root, env, stdio: 'inherit' });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 130 : 1)));
