// The recorder's pure parts (easing, cursor paths, the frame clock, word anchors) and its event log, without a browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Tour, easeInOutCubic, easedPath, framesDue, wordAnchor } from '../src/recorder.mjs';

test('easeInOutCubic: 0 at 0, 1 at 1, half way at the middle, clamped outside', () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(1), 1);
  assert.equal(easeInOutCubic(0.5), 0.5);
  assert.ok(easeInOutCubic(0.25) < 0.25, 'slow start');
  assert.ok(easeInOutCubic(0.75) > 0.75, 'slow end');
  assert.equal(easeInOutCubic(-1), 0);
  assert.equal(easeInOutCubic(2), 1);
});

test('easedPath: n points from near "from" to exactly "to", monotone along the move', () => {
  const from = { x: 10, y: 400 }, to = { x: 910, y: 100 };
  const p = easedPath(from, to, 20);
  assert.equal(p.length, 20);
  assert.deepEqual(p.at(-1), to);
  assert.ok(Math.hypot(p[0].x - from.x, p[0].y - from.y) < 0.05 * Math.hypot(to.x - from.x, to.y - from.y), 'the first point is near the start');
  for (let i = 1; i < p.length; i++) {
    assert.ok(p[i].x >= p[i - 1].x, `x never goes back (${i})`);
    assert.ok(p[i].y <= p[i - 1].y, `y never goes back (${i})`);
  }
  assert.equal(easedPath(from, to, 0).length, 1, 'at least one point');
});

test('framesDue: frames 0..floor(t·fps) are due; a late clock catches up', () => {
  assert.equal(framesDue(0, 0), 1, 'frame 0 at time 0');
  assert.equal(framesDue(0, 1), 0);
  assert.equal(framesDue(1 / 30, 1), 1);
  assert.equal(framesDue(0.5, 1), 15, 'half a second behind: 15 copies');
  assert.equal(framesDue(1, 31), 0);
  assert.equal(framesDue(1, 40), 0, 'never negative');
  assert.equal(framesDue(-1, 0), 0);
  assert.equal(framesDue(1, 0, 10), 11, 'another rate');
});

test('wordAnchor: timed words, case and punctuation, phrases, the n-th, estimates and misses', () => {
  const text = 'Click Export, then export again. The Clear completed button empties the list.';
  const words = [...text.matchAll(/\S+/g)].map((m, i) => ({ text: m[0], start: i * 0.5 }));
  const opts = { text, words, seconds: 7, scene: 'scene-03' };
  assert.equal(wordAnchor('word:Export', opts), 0.5, 'exact word (punctuation in the narration ignored)');
  assert.equal(wordAnchor('word:EXPORT!', opts), 0.5, 'case and punctuation in the spec ignored');
  assert.equal(wordAnchor('word:export#2', opts), 1.5, 'the second occurrence');
  assert.equal(wordAnchor('word:clear completed', opts), 3, 'a phrase: its first word');
  // No word times: by the word's character position in the text.
  const est = wordAnchor('word:clear', { text, seconds: 10 });
  assert.ok(Math.abs(est - (text.indexOf('Clear') / text.length) * 10) < 1e-9);
  assert.throws(() => wordAnchor('word:Missing', opts), /no word "Missing" in the narration of scene-03/);
  assert.throws(() => wordAnchor('word:export#3', opts), /no word "export".*scene-03/);
  assert.throws(() => wordAnchor('Export', opts), /isn't a word anchor/);
});

/** A Tour filming into a stub page: no browser, nothing slow except the 0.3 s settle before each scene. */
function stubTour() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-recorder-'));
  const t = new Tour({ outDir: dir, narration: [{ id: 'scene-01', seconds: 0.05 }, { id: 'scene-02', seconds: 0.05, text: 'Press Save now.' }] });
  const moves = [];
  t.page = { mouse: { move: async (x, y) => { moves.push([x, y]); } }, screenshot: async () => {}, locator: () => null };
  t.t0 = Date.now();
  return { t, dir, moves };
}
const target = box => ({ scrollIntoViewIfNeeded: async () => {}, boundingBox: async () => box });

test('scene events: only those inside the scene window, noZoom when the step says "zoom": false', async () => {
  const { t, dir, moves } = stubTour();
  try {
    t.logEvent('click', { x: 1, y: 1 }); // outside any scene: not logged
    await t.scene('scene-01', async () => {
      t.stepZoom = true;
      const at = await t.moveTo(target({ x: 100, y: 100, width: 40, height: 20 }));
      assert.deepEqual({ x: at.x, y: at.y }, { x: 120, y: 110 });
      assert.deepEqual(at.box, { x: 100, y: 100, width: 40, height: 20 });
      t.logEvent('click', { x: at.x, y: at.y, box: at.box });
      t.stepZoom = false;
      t.logEvent('press', { key: 'Enter' });
    });
    assert.ok(moves.length > 2, 'a filmed move goes along a path');
    assert.deepEqual(moves.at(-1), [120, 110]);
    await t.scene('scene-02', async () => {
      t.stepZoom = true;
      t.logEvent('type', { x: 5, y: 5, text: 'x'.repeat(60) });
    });
    const [s1, s2] = t.timings;
    assert.deepEqual(s1.events.map(e => e.kind), ['move', 'click', 'press']);
    for (const e of s1.events) assert.ok(e.t >= s1.start && e.t <= s1.end, `${e.kind} inside scene-01's window`);
    assert.equal(s1.events[0].t1 > s1.events[0].t, true, 'a move has a start and an end');
    assert.deepEqual(s1.events[0].to, { x: 120, y: 110 });
    assert.equal(s1.events[2].noZoom, true);
    assert.equal(s1.events[1].noZoom, undefined);
    assert.deepEqual(s2.events.map(e => e.kind), ['type'], 'scene-01 events are not repeated in scene-02');
    assert.equal(s2.events[0].text.length, 40, 'typed text is cut to 40 characters');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('unpaced moves are instant and dry runs log nothing', async () => {
  const { t, dir, moves } = stubTour();
  try {
    await t.scene('scene-01', async () => {
      t.fastMoves = true;
      await t.moveTo(target({ x: 0, y: 0, width: 10, height: 10 }), { steps: 1 });
    });
    assert.equal(moves.length, 1);
    const d = new Tour({ outDir: dir, dryRun: true, narration: [{ id: 'scene-01', seconds: 1, text: 'Open the menu.' }] });
    d.current = { id: 'scene-01', seconds: 1, start: 0 };
    assert.equal(d.logEvent('click', { x: 1, y: 1 }), null);
    await d.at('word:menu');
    await assert.rejects(d.at('word:Missing'), /no word "Missing" in the narration of scene-01/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Tour options: capture is checked, rendered cursor off by default', () => {
  assert.throws(() => new Tour({ capture: 'vhs' }), /capture: "vhs"/);
  const t = new Tour({ capture: 'playwright' });
  assert.equal(t.capture, 'playwright');
  assert.equal(t.renderedCursor, false);
});
