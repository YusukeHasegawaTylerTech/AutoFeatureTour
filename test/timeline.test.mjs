import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildTimeline, clock, earlierPhases, skipLabels, summaryLine, timelineSettings, writeTimelineAss } from '../src/timeline.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-timeline-'));

// A browser scene of 22 s with an 18 s page load (cut after a 0.3 s lead-in), a slide, and a plain 3 s scene.
const sample = (settings) => buildTimeline({
  settings,
  before: [{ phase: 'generate', label: 'generate', seconds: 40 }, { phase: 'render', label: 'voice & slides', seconds: 8 }, { phase: 'setup', label: 'setup', seconds: 30 }],
  scenes: [
    { id: 'scene-01', length: 2 },
    { id: 'scene-02', length: 4.5, gap: 1, timing: { start: 0, end: 22, waits: [{ reason: 'ready', start: 1, end: 19 }], trim: { mode: 'cut', windows: [{ start: 1.3, end: 19 }] } } },
    { id: 'scene-03', length: 3, timing: { start: 23, end: 26, trim: { mode: 'cut', windows: [] } } },
  ],
  after: [{ phase: 'setup', label: 'cleanup', seconds: 5 }, { phase: 'render', label: 'video', seconds: 12 }],
});

test('settings: off by default, video.timeline then the command line; run is always counted; unknown phases refused', () => {
  assert.equal(timelineSettings().bar, false);
  assert.equal(timelineSettings({ timeline: true }).bar, true);
  assert.equal(timelineSettings({ timeline: { bar: true } }, { noTimeline: true }).bar, false);
  assert.equal(timelineSettings({}, { timeline: true }).bar, true);
  assert.deepEqual(timelineSettings({}, { timelineInclude: 'setup, render' }).include, ['setup', 'render', 'run']);
  assert.throws(() => timelineSettings({}, { timelineInclude: 'coffee' }), /unknown phase/);
  assert.equal(timelineSettings({ timeline: true }).position, 'top');
  assert.deepEqual([timelineSettings({}, { timeline: 'bottom' }).bar, timelineSettings({}, { timeline: 'bottom' }).position], [true, 'bottom']);
  assert.throws(() => timelineSettings({ timeline: { position: 'left' } }), /top or bottom/);
});

test('machine time against video time: played parts advance both, skips only the bar, holds only the video', () => {
  const tl = sample();
  assert.equal(tl.video, 2 + 4.5 + 3);
  assert.equal(tl.machine, 40 + 8 + 30 + 1 + 22 + 3 + 5 + 12);
  const kinds = tl.segments.map(s => s.kind);
  assert.deepEqual(kinds, ['phase', 'phase', 'phase', 'slide', 'gap', 'real', 'slow', 'real', 'hold', 'real', 'phase', 'phase']);
  const slow = tl.segments.find(s => s.kind === 'slow');
  assert.equal(slow.v[1] - slow.v[0], 0);
  assert.ok(Math.abs(slow.x[1] - slow.x[0] - 17.7) < 1e-9);
  // The footage of scene-02 is 4.3 s; its narration is 4.5 s, so the last frame holds 0.2 s.
  const hold = tl.segments.find(s => s.kind === 'hold');
  assert.ok(Math.abs(hold.v[1] - hold.v[0] - 0.2) < 1e-9);
  assert.equal(tl.phases.generate, 40);
  assert.ok(Math.abs(tl.phases.setup - 35) < 1e-9);
});

test('a short wait or one that is not a load is a plain cut; a sped-up wait plays faster', () => {
  const tl = buildTimeline({ scenes: [{ id: 's', length: 3, timing: { start: 0, end: 6, waits: [{ reason: 'workaround', start: 1, end: 5 }], trim: { mode: 'cut', windows: [{ start: 1.3, end: 5 }] } } }] });
  assert.ok(tl.segments.some(s => s.kind === 'cut') && !tl.segments.some(s => s.kind === 'slow'));
  const fast = buildTimeline({ scenes: [{ id: 's', length: 3.5, timing: { start: 0, end: 6, trim: { mode: 'speed', speed: 4, windows: [{ start: 1, end: 5 }] } } }] });
  const f = fast.segments.find(s => s.kind === 'fast');
  assert.deepEqual([f.x[1] - f.x[0], f.v[1] - f.v[0]], [4, 1]);
});

test('excluded phases leave the bar; the summary and the skip labels', () => {
  const tl = sample({ include: ['run', 'setup'] });
  assert.ok(!tl.segments.some(s => s.phase === 'generate' || s.phase === 'render'));
  assert.equal(clock(75), '1:15');
  assert.equal(clock(3725), '1:02:05');
  assert.match(summaryLine(sample()), /^0:10 video · 2:01 machine time \(generate 0:40 · setup 0:35 · run 0:26 · render 0:20\) · 12\.\d×$/);
  const labels = skipLabels(sample());
  // Setup before the first frame, then the slow load; nothing for the 1 s off camera, or after the last frame.
  assert.equal(labels.length, 2);
  assert.deepEqual(labels[0].what, ['generate', 'voice & slides', 'setup']);
  assert.ok(labels[1].slow);
  assert.equal(Math.round(labels[1].seconds), 18);
});

test('the .ass file: a bar, a playhead per played stretch, the labels and the closing summary', () => {
  const dir = tmp(), file = path.join(dir, 'timeline.ass');
  const r = writeTimelineAss(sample(), file);
  const ass = fs.readFileSync(file, 'utf8');
  assert.equal(r.labels, 2);
  assert.match(ass, /PlayResX: 1920/);
  assert.match(ass, /\\move\(/);
  assert.match(ass, /skipped 1:18 · generate, voice & slides, setup/);
  assert.match(ass, /skipped 0:18 · slow wait/);
  assert.match(ass, /0:10 video · 2:01 machine time · 12\.\d×/);
  // At the top by default: the bar from y 0, labels hung below it; at the bottom, labels stand on it.
  assert.match(ass, /m 0 0 l 1920 0 l 1920 6 l 0 6/);
  assert.match(ass, /\\an7\\pos\(\d+,16\)/);
  writeTimelineAss(sample(), file, { position: 'bottom' });
  assert.match(fs.readFileSync(file, 'utf8'), /m 0 1074 l 1920 1074 l 1920 1080 l 0 1080/);
});

test('earlier phases: the generate run the tour sits in, and checks of the same tour since its last video', () => {
  const root = tmp(), base = path.join(root, 'out', 'TODO-1');
  const mk = (id, info) => { fs.mkdirSync(path.join(base, id), { recursive: true }); fs.writeFileSync(path.join(base, id, 'run.json'), JSON.stringify({ dir: path.join(base, id), ...info })); };
  const tour = path.join(base, 'g1', 'tour.json');
  mk('g1', { command: 'generate', startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:40Z' });
  fs.writeFileSync(tour, '{}');
  mk('v1', { command: 'validate', input: [tour], startedAt: '2026-12-01T10:05:00Z', finishedAt: '2026-12-01T10:06:00Z' });
  mk('r1', { command: 'run', input: [tour], startedAt: '2026-12-01T10:10:00Z', finishedAt: '2026-12-01T10:20:00Z' });
  mk('v2', { command: 'validate', input: [tour], startedAt: '2026-12-01T11:00:00Z', finishedAt: '2026-12-01T11:00:30Z' });
  mk('v3', { command: 'validate', input: [path.join(root, 'other.json')], startedAt: '2026-12-01T11:00:00Z', finishedAt: '2026-12-01T11:09:00Z' });
  fs.writeFileSync(path.join(base, 'runs.jsonl'), ['g1 generate', 'v1 validate', 'r1 run', 'v2 validate', 'v3 validate']
    .map(x => { const [dir, command] = x.split(' '); return JSON.stringify({ dir, command, status: 'done' }); }).join('\n') + '\n');
  const now = path.join(base, 'r2');
  const p = earlierPhases(tour, now);
  assert.deepEqual(p.map(x => [x.phase, x.seconds, x.runs]), [['generate', 100, ['g1']], ['validate', 30, ['v2']]]);
  assert.deepEqual(earlierPhases(null, now), []);
});
