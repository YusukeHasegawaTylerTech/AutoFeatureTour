import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pruneIntermediates } from '../src/intermediates.mjs';

const KEEP = ['footage.mp4', 'tour_x-1.mp4', 'tour_x-1.vtt', 'captions.ass', 'timeline.json', 'timings.json', 'reuse.json', 'report.json',
  'report.md', 'run.json', 'ledger.json', 'compose.filter', 'trace-failed.zip', 'artifacts.json'];
const DROP = ['scene-01.wav', 'scene-02.wav', 'scene-01.mp4', 'scene-01-frames.txt', 'scene-03.txt', 'concat.txt', 'joined.mp4', 'burned.mp4',
  'a.voice.wav', 'scene-01.wav.jobs.json', 'recording.webm'];

function runFolder() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-prune-'));
  const dir = path.join(root, 'run');
  fs.mkdirSync(dir);
  for (const f of [...KEEP, ...DROP]) fs.writeFileSync(path.join(dir, f), 'xxxx');
  for (const d of ['clips', 'slides', 'screens', 'source']) { fs.mkdirSync(path.join(dir, d)); fs.writeFileSync(path.join(dir, d, 'a.png'), 'xx'); }
  fs.writeFileSync(path.join(root, 'scene-01.wav'), 'outside'); // another folder's file: never touched
  return { root, dir };
}

test('prune removes exactly the intermediates (and clips/), keeps the rest, counts bytes', () => {
  const { root, dir } = runFolder();
  const r = pruneIntermediates(dir);
  assert.deepEqual(r.removed.sort(), [...DROP, 'clips'].sort());
  assert.equal(r.bytes, DROP.length * 4 + 2);
  for (const f of KEEP) assert.ok(fs.existsSync(path.join(dir, f)), f);
  for (const d of ['slides', 'screens', 'source']) assert.ok(fs.existsSync(path.join(dir, d, 'a.png')), d);
  assert.ok(fs.existsSync(path.join(root, 'scene-01.wav')));
});

test('prune with legacy keeps clips/ (an --legacy-render run reuses from it)', () => {
  const { dir } = runFolder();
  const r = pruneIntermediates(dir, { legacy: true });
  assert.ok(!r.removed.includes('clips'));
  assert.ok(fs.existsSync(path.join(dir, 'clips', 'a.png')));
});

test('prune of a folder that is not there removes nothing', () => {
  assert.deepEqual(pruneIntermediates(path.join(os.tmpdir(), 'aft-prune-none-xyz')), { removed: [], bytes: 0 });
});
