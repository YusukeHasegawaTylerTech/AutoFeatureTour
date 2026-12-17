#!/usr/bin/env node
// Workstream C's before/after: the same tour recorded the old way and the new way, side by side. Run by hand (not part
// of npm test; test/run.mjs only picks up test/*.test.mjs):
//
//   node test/bench/perf.bench.mjs [<tour.json>] [--speech sapi|piper|silent] [--keep]
//
// Default tour: test/bench/perf-tour/perf.tour.json (a stand-alone "pages" tour: two browser scenes on a static page,
// a slow load and a click, plus a slide). Give a tour path to measure another one (a recreated todomvc tour: platforms/
// is git-ignored, so worktrees have none). Speech: sapi when this machine has voices, else silent.
//
// Runs, each in a run folder of its own under a temporary AFT_OUT_DIR:
//   before  aft run <tour> --legacy-render --trace always --keep-intermediates   (today's pipeline and run folder)
//   after   aft run <tour>                                                       (the defaults)
//   vmaf    aft run <tour> --reuse <before>   the new encode of the *same* footage, so VMAF compares encodes, not two
//           recordings (only with libvmaf)
// Prints: mp4 bytes, run folder bytes, render "video" seconds (timeline.json: cut, mux and segments before the final
// encode) and the final encode, total machine seconds, wall seconds, integrated loudness (ffmpeg ebur128), and VMAF of
// the new encode against the old one (the new one scaled to the old one's size first).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const cli = path.join(root, 'src', 'cli.mjs');

const argv = process.argv.slice(2);
const opt = name => { const i = argv.indexOf(`--${name}`); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, v && !v.startsWith('--') ? 2 : 1); return v && !v.startsWith('--') ? v : true; };
const speechArg = opt('speech');
const keep = !!opt('keep');
const tour = path.resolve(argv[0] ?? path.join(here, 'perf-tour', 'perf.tour.json'));
if (!fs.existsSync(tour)) { console.error(`no such tour: ${tour}`); process.exit(1); }

function exec(cmd, args, { env = {}, input } = {}) {
  return new Promise(resolve => {
    const p = spawn(cmd, args, { windowsHide: true, cwd: root, env: { ...process.env, ...env } });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => resolve({ code: -1, out, err: err + e.message }));
    p.on('exit', code => resolve({ code, out, err }));
    if (input) p.stdin.end(input);
  });
}

async function hasVoices() {
  if (process.platform !== 'win32') return false;
  const r = await exec(process.execPath, [cli, 'voices', '--json']);
  try { const d = JSON.parse(r.out).data; return (Array.isArray(d) ? d : d?.voices ?? []).length > 0; } catch { return false; }
}

const folderBytes = dir => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => {
  const f = path.join(dir, e.name);
  return n + (e.isDirectory() ? folderBytes(f) : fs.statSync(f).size);
}, 0);
const mb = b => (b / 1e6).toFixed(2);
const s = x => (x == null ? '-' : Number(x).toFixed(1));

async function record(label, extra, outRoot, speech) {
  const t0 = Date.now();
  const r = await exec(process.execPath, [cli, 'run', tour, '--speech', speech, '--json', ...extra], { env: { AFT_OUT_DIR: outRoot } });
  const wall = (Date.now() - t0) / 1000;
  let doc = null;
  try { doc = JSON.parse(r.out); } catch { /* reported below */ }
  if (!doc?.ok) {
    console.error(`${label}: aft run failed (exit ${r.code})\n${(doc?.error?.message ?? r.err).split('\n').slice(-20).join('\n')}`);
    process.exit(1);
  }
  const dir = doc.runDir, video = doc.data.video;
  const tl = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8')); } catch { return null; } })();
  const videoPhase = tl?.after?.find(a => a.label === 'video')?.seconds ?? null;
  return { label, dir, video, wall, mp4: fs.statSync(video).size, folder: folderBytes(dir), seconds: doc.data.seconds,
    renderVideo: videoPhase, finalEncode: tl?.finalEncode ?? null, machine: tl ? tl.machine + (tl.finalEncode ?? 0) : null, lufs: await loudness(video) };
}

async function loudness(file) {
  const r = await exec('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128', '-f', 'null', '-']);
  const m = r.err.match(/Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+|-inf)\s*LUFS/);
  return m ? m[1] : null;
}

async function probeSize(file) {
  const r = await exec('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]);
  const [w, h] = r.out.trim().split(',').map(Number);
  return { w, h };
}

async function vmaf(distorted, reference) {
  const filters = await exec('ffmpeg', ['-hide_banner', '-filters']);
  if (!/\blibvmaf\b/.test(filters.out)) return { skipped: 'this ffmpeg has no libvmaf' };
  const { w, h } = await probeSize(reference);
  // Both at 30 fps (the new file is variable frame rate: repeated frames dropped), the new one at the old one's size.
  const graph = `[0:v]fps=30,scale=${w}:${h}:flags=bicubic,setpts=PTS-STARTPTS,format=yuv420p[d];[1:v]fps=30,setpts=PTS-STARTPTS,format=yuv420p[r];[d][r]libvmaf=n_threads=4`;
  const r = await exec('ffmpeg', ['-hide_banner', '-nostats', '-i', distorted, '-i', reference, '-lavfi', graph, '-shortest', '-f', 'null', '-']);
  const m = r.err.match(/VMAF score[:=]\s*([\d.]+)/);
  return m ? { score: Number(m[1]) } : { skipped: `libvmaf gave no score (${r.err.split('\n').filter(Boolean).slice(-2).join(' ')})` };
}

const speech = speechArg ?? ((await hasVoices()) ? 'sapi' : 'silent');
const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-bench-'));
console.error(`bench: ${tour}\n  speech ${speech}, runs in ${outRoot}${process.env.AFT_X264_PRESET ? `, AFT_X264_PRESET=${process.env.AFT_X264_PRESET}` : ''}`);

const before = await record('before (legacy)', ['--legacy-render', '--trace', 'always', '--keep-intermediates'], outRoot, speech);
console.error(`  before: ${before.video}`);
const after = await record('after (defaults)', [], outRoot, speech);
console.error(`  after:  ${after.video}`);
const same = await record('after, same footage', ['--reuse', before.dir], outRoot, speech);
console.error(`  same footage re-encoded: ${same.video}`);
const q = await vmaf(same.video, before.video);

const rows = [before, after, same];
const table = [['', 'mp4 MB', 'run folder MB', 'render video s', 'final encode s', 'machine s', 'wall s', 'LUFS'],
  ...rows.map(r => [r.label, mb(r.mp4), mb(r.folder), s(r.renderVideo), s(r.finalEncode), s(r.machine), s(r.wall), r.lufs ?? '-'])];
const width = table[0].map((_, c) => Math.max(...table.map(r => String(r[c]).length)));
console.log(table.map(r => r.map((x, c) => (c ? String(x).padStart(width[c]) : String(x).padEnd(width[c]))).join('  ')).join('\n'));
const pct = (a, b) => `${(((b - a) / a) * 100).toFixed(0)}%`;
console.log(`\nmp4 ${pct(before.mp4, after.mp4)}, run folder ${pct(before.folder, after.folder)}, render (video + final encode) ` +
  `${s((before.renderVideo ?? 0) + (before.finalEncode ?? 0))} s → ${s((after.renderVideo ?? 0) + (after.finalEncode ?? 0))} s, machine ${s(before.machine)} s → ${s(after.machine)} s`);
console.log(q.score != null ? `VMAF (new encode of the same footage vs the legacy render): ${q.score.toFixed(2)}` : `VMAF: skipped (${q.skipped})`);
if (!keep) fs.rmSync(outRoot, { recursive: true, force: true });
else console.log(`kept: ${outRoot}`);
