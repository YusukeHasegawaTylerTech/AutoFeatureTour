// The polished look's pure builders (src/look.mjs): settings, cards, zoom plans and their ffmpeg expressions, the
// frame, crossfade times, chapters and the cursor overlay. No ffmpeg or browser here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as L from '../src/look.mjs';

const viewport = { width: 1440, height: 810 };

test('lookSettings: polished by default, parts merged over the defaults, flags turn parts off', () => {
  const d = L.lookSettings({}, {});
  assert.equal(d.look, process.env.AFT_LOOK ?? 'polished');
  assert.deepEqual(d.zoom, L.LOOK_DEFAULTS.zoom);
  assert.deepEqual(d.transitions, { seconds: 0.4, kind: 'fade' });
  assert.equal(d.loudness.I, -16);
  assert.equal(d.music, null);
  assert.equal(d.chapters, true);
  const s = L.lookSettings({ zoom: { max: 2.2 }, frame: false, loudness: -14, music: 'bed.mp3', cards: { end: false } }, { look: 'polished' });
  assert.equal(s.zoom.max, 2.2);
  assert.equal(s.zoom.hold, 1.2);
  assert.equal(s.frame, false);
  assert.equal(s.loudness.I, -14);
  assert.deepEqual(s.music, { volume: 0.12, duck: true, file: 'bed.mp3' });
  assert.equal(s.cards.title, true);
  assert.equal(s.cards.end, false);
  const off = L.lookSettings({ music: { file: 'a.mp3', volume: 0.3 } }, { look: 'polished', noZoom: true, noFrame: true, noTransitions: true, noCards: true, noMusic: true });
  assert.deepEqual([off.zoom, off.frame, off.transitions, off.cards, off.music], [false, false, false, false, null]);
  assert.equal(L.lookSettings({ music: 'a.mp3' }, { look: 'polished', music: 'b.mp3' }).music.file, 'b.mp3', '--music wins');
  assert.equal(L.lookSettings({ cards: { title: false, end: false } }, { look: 'polished' }).cards, false);
  assert.equal(L.lookSettings({}, { look: 'plain' }).look, 'plain');
});

test('lookSettings: bad values throw with the key', () => {
  assert.throws(() => L.lookSettings({}, { look: 'fancy' }), /look: expected plain or polished/);
  assert.throws(() => L.lookSettings({ zoom: { max: 5 } }, { look: 'polished' }), /video\.zoom\.max/);
  assert.throws(() => L.lookSettings({ transitions: { kind: 'spin' } }, { look: 'polished' }), /video\.transitions\.kind/);
  assert.throws(() => L.lookSettings({ music: { volume: 0.2 } }, { look: 'polished' }), /video\.music: needs "file"/);
  assert.throws(() => L.lookSettings({ loudness: -50 }, { look: 'polished' }), /video\.loudness/);
});

test('cardScenes: a title card from the story, an end card from the report', () => {
  const report = { review: { label: 'PASSED' }, criteria: [{ id: '1', text: 'Tasks can be added', status: 'met' }, { id: '2', text: '', status: 'NOT MET' }] };
  const c = L.cardScenes({ story: { id: 'TODO-1', title: 'Add tasks' }, app: 'todomvc', report });
  assert.equal(c.title.id, 'card-title');
  assert.equal(c.title.card, true);
  assert.equal(c.title.narration, '');
  assert.equal(c.title.seconds, 3);
  assert.deepEqual(c.title.slide, { kicker: 'TODO-1', heading: 'Add tasks', subtitle: 'todomvc' });
  assert.equal(c.end.id, 'card-end');
  assert.equal(c.end.slide.heading, 'PASSED');
  assert.deepEqual(c.end.slide.bullets, ['✓ Tasks can be added', '✗ Criterion 2 (NOT MET)']);
  assert.deepEqual(L.cardScenes({ story: null, report: null }), {}, 'no story, no report: no cards');
  assert.deepEqual(Object.keys(L.cardScenes({ story: { id: 'X' }, report, cards: { title: true, end: false, seconds: 2 } })), ['title']);
  assert.deepEqual(L.cardScenes({ story: { id: 'X' }, cards: false }), {});
});

/** Evaluates one of look.mjs's ffmpeg expressions in JS (if, lt, clip, pow, max, abs, hypot), for golden checks. */
function evalExpr(expr, vars) {
  const js = expr.replace(/\bif\(/g, 'IF(');
  const fn = new Function(...Object.keys(vars), 'IF', 'lt', 'clip', 'pow', 'max', 'abs', 'hypot', `return (${js});`);
  return fn(...Object.values(vars), (c, a, b) => (c ? a : b), (a, b) => (a < b ? 1 : 0), (v, a, b) => Math.min(b, Math.max(a, v)), Math.pow, Math.max, Math.abs, Math.hypot);
}

test('zoomKeys: eases in onto a click, holds, eases out; zoom false and noZoom leave it out', () => {
  const events = [{ t: 2, kind: 'click', x: 300, y: 200, box: { x: 250, y: 180, width: 100, height: 40 } }];
  const keys = L.zoomKeys(events, { viewport, length: 8, zoom: L.LOOK_DEFAULTS.zoom });
  assert.ok(keys.length >= 4, JSON.stringify(keys));
  assert.equal(keys[0].z, 1);
  const peak = Math.max(...keys.map(k => k.z));
  assert.equal(peak, 1.8, 'a small target zooms in to max');
  assert.equal(keys.at(-1).z, 1, 'and back out');
  const at = L.stateAt(keys, 2.2);
  assert.equal(at.z, 1.8);
  // The centre is kept inside the footage: the visible part never leaves it.
  assert.ok(at.cx >= 0.5 / at.z - 1e-9 && at.cx <= 1 - 0.5 / at.z + 1e-9);
  assert.deepEqual(L.zoomKeys(events, { viewport, length: 8, zoom: false }), []);
  assert.deepEqual(L.zoomKeys([{ ...events[0], noZoom: true }], { viewport, length: 8, zoom: L.LOOK_DEFAULTS.zoom }), []);
  assert.deepEqual(L.zoomKeys([{ t: 1, kind: 'move', from: { x: 0, y: 0 }, to: { x: 5, y: 5 } }], { viewport, length: 8, zoom: L.LOOK_DEFAULTS.zoom }), [], 'moves alone never zoom');
});

test('zoomKeys: actions close together are one cluster; a big area zooms less', () => {
  const a = { t: 1, kind: 'click', box: { x: 100, y: 100, width: 80, height: 30 } };
  const b = { t: 2, kind: 'type', t1: 3, box: { x: 700, y: 400, width: 300, height: 40 } };
  assert.equal(L.clusters([a, b], viewport).length, 1);
  assert.equal(L.clusters([a, { ...b, t: 9, t1: 9.5 }], viewport).length, 2);
  const keys = L.zoomKeys([a, b], { viewport, length: 10, zoom: L.LOOK_DEFAULTS.zoom });
  const peak = Math.max(...keys.map(k => k.z));
  assert.ok(peak > 1.1 && peak < 1.8, `peak ${peak}`);
});

test('zoomKeys: the push-in over the frozen hold at the end', () => {
  const keys = L.zoomKeys([], { viewport, length: 6, clipSeconds: 4, zoom: L.LOOK_DEFAULTS.zoom, pushIn: { to: 1.06 } });
  assert.deepEqual(keys.map(k => [k.t, k.z]), [[4, 1], [6, 1.06]]);
  assert.equal(keys[1].ease, 'linear');
  assert.equal(L.stateAt(keys, 5).z, 1.03, 'linear');
  assert.deepEqual(L.zoomKeys([], { viewport, length: 6, clipSeconds: 5.5, zoom: false, pushIn: { to: 1.06 } }), [], 'too short a hold');
});

test('keyExpr: the ffmpeg expression agrees with stateAt at every frame', () => {
  const events = [{ t: 1.5, kind: 'click', box: { x: 1200, y: 700, width: 120, height: 40 } }, { t: 6, kind: 'press', key: 'Enter', x: 200, y: 100 }];
  const keys = L.zoomKeys(events, { viewport, length: 12, clipSeconds: 10, zoom: L.LOOK_DEFAULTS.zoom, pushIn: { to: 1.06 } });
  assert.ok(keys.length > 4);
  const z = L.keyExpr(keys, 'z'), cx = L.keyExpr(keys, 'cx'), cy = L.keyExpr(keys, 'cy');
  for (let on = 0; on < 12 * 30; on += 7) {
    const s = L.stateAt(keys, on / 30);
    assert.ok(Math.abs(evalExpr(z, { on }) - s.z) < 1e-3, `z at frame ${on}`);
    // zoompan clamps the crop; stateAt clamps the centre: the same visible part.
    const zz = evalExpr(z, { on });
    const vx = Math.min(1 - 1 / zz, Math.max(0, evalExpr(cx, { on }) - 0.5 / zz));
    const vy = Math.min(1 - 1 / zz, Math.max(0, evalExpr(cy, { on }) - 0.5 / zz));
    assert.ok(Math.abs(vx - (s.cx - 0.5 / s.z)) < 2e-3, `x at frame ${on}`);
    assert.ok(Math.abs(vy - (s.cy - 0.5 / s.z)) < 2e-3, `y at frame ${on}`);
  }
  assert.equal(L.keyExpr([], 'z'), '1');
  const f = L.zoompanFilter(keys, [1728, 972]);
  assert.match(f, /^zoompan=z='if\(lt\(on\/30,/);
  assert.match(f, /:d=1:s=1728x972:fps=30$/);
  assert.match(f, /x='clip\(\(.*\)\*iw-iw\/zoom\/2,0,iw-iw\/zoom\)'/);
  assert.equal(L.zoompanFilter([], [10, 10]), null);
});

test('scenePlan: events moved into clip time through the trim plan', () => {
  const timing = { id: 'scene-01', start: 10, end: 20, events: [{ t: 11, kind: 'click', x: 10, y: 10 }, { t: 17, t1: 18, kind: 'type', text: 'Ada', x: 10, y: 10 }],
    trim: { saved: 3, map: t => (t >= 15 ? t - 3 : t > 12 ? 12 : t) } };
  const { plan, events } = L.scenePlan({ timing, length: 9, viewport, settings: L.lookSettings({}, { look: 'polished' }) });
  assert.deepEqual(events.map(e => [e.t, e.t1]), [[1, undefined], [4, 5]]);
  assert.ok(plan.keys.length > 0);
  assert.deepEqual(L.scenePlan({ timing, length: 9, viewport, settings: { zoom: false, pushIn: false } }).plan.keys, []);
});

test('frame: the footage at 90%, its aspect kept, the colours from the slides theme', () => {
  const l = L.frameLayout({ scale: 0.9, radius: 24 }, [1920, 1080], viewport);
  assert.deepEqual([l.x, l.y, l.w, l.h, l.radius], [96, 54, 1728, 972, 24]);
  const tall = L.frameLayout({ scale: 0.9 }, [1920, 1080], { width: 800, height: 800 });
  assert.equal(tall.w, tall.h);
  assert.equal(tall.h, 972);
  assert.deepEqual(L.footageRect(null, viewport), { x: 0, y: 0, w: 1920, h: 1080 });
  assert.deepEqual(L.footageRect(l, viewport), { x: 96, y: 54, w: 1728, h: 972 });
  assert.deepEqual(L.frameColors({ background: ['#000000', '#ffffff'] }), ['#000000', '#ffffff']);
  assert.equal(L.frameColors({}, {})[0], '#1b2a41');
  assert.equal(L.frameColors({}, { theme: 'light' })[0], '#f7f8fb');
  assert.equal(L.mix('#000000', '#ffffff', 0.5), '#808080');
  const e = L.roundedRectExpr({ x: 0, y: 0, w: 100, h: 50, radius: 10 });
  assert.equal(evalExpr(e, { X: 50, Y: 25 }), 1, 'inside');
  assert.equal(evalExpr(e, { X: 0, Y: 0 }), 0, 'a cut corner');
  assert.equal(evalExpr(e, { X: 150, Y: 25 }), 0, 'outside');
});

test('xfadePlan: starts and effective lengths overlap by the transition', () => {
  const x = L.xfadePlan([3, 5, 4], 0.4);
  assert.equal(x.d, 0.4);
  assert.deepEqual(x.starts, [0, 2.6, 7.2]);
  assert.deepEqual(x.effective, [2.6, 4.6, 4]);
  assert.equal(x.total, 11.2);
  assert.deepEqual(L.xfadePlan([3, 5], 0), { d: 0, starts: [0, 3], effective: [3, 5], total: 8 });
  assert.equal(L.xfadePlan([0.5, 5], 0.4).d, 0.25, 'never more than half the shortest');
  assert.equal(L.xfadePlan([5], 0.4).d, 0, 'one segment: nothing to fade');
});

test('chaptersMetadata: ffmetadata, milliseconds, escaped titles', () => {
  const m = L.chaptersMetadata([{ title: 'Intro', start: 0, end: 2.6 }, { title: 'a=b; #1', start: 2.6, end: 7 }]);
  assert.match(m, /^;FFMETADATA1\n/);
  assert.match(m, /\[CHAPTER\]\nTIMEBASE=1\/1000\nSTART=0\nEND=2600\ntitle=Intro\n/);
  assert.match(m, /START=2600\nEND=7000\ntitle=a\\=b\\; \\#1\n/);
});

test('cursorAt and toScreen: eased moves, through the zoom onto the picture', () => {
  const events = [{ t: 1, t1: 2, kind: 'move', from: { x: 0, y: 0 }, to: { x: 100, y: 100 } }, { t: 2.1, kind: 'click', x: 100, y: 100 }];
  assert.deepEqual(L.cursorAt(events, 0), { x: 0, y: 0 }, 'before the first move: where it starts');
  assert.deepEqual(L.cursorAt(events, 1.5), { x: 50, y: 50 }, 'half way (eased, symmetric)');
  assert.ok(L.cursorAt(events, 1.25).x < 25, 'slow start');
  assert.deepEqual(L.cursorAt(events, 3), { x: 100, y: 100 });
  assert.equal(L.cursorAt([], 1), null);
  const rect = { x: 96, y: 54, w: 1728, h: 972 };
  assert.deepEqual(L.toScreen({ x: 720, y: 405 }, { z: 1, cx: 0.5, cy: 0.5 }, viewport, rect), { x: 960, y: 540 });
  assert.deepEqual(L.toScreen({ x: 720, y: 405 }, { z: 2, cx: 0.5, cy: 0.5 }, viewport, rect), { x: 960, y: 540 }, 'the centre stays put');
  assert.equal(L.toScreen({ x: 0, y: 0 }, { z: 2, cx: 0.5, cy: 0.5 }, viewport, rect), null, 'zoomed out of view');
});

test('overlayAss: the cursor along its path, a ripple per click, key chips; nothing to draw is empty', () => {
  const events = [{ t: 0.5, t1: 1, kind: 'move', from: { x: 100, y: 100 }, to: { x: 400, y: 300 } }, { t: 1.2, kind: 'click', x: 400, y: 300 },
    { t: 1.5, t1: 2, kind: 'type', text: 'Ada', x: 400, y: 300 }, { t: 2.5, kind: 'press', key: 'Control+A' }];
  const settings = L.lookSettings({}, { look: 'polished' });
  const scene = { start: 3, length: 4, events, plan: { keys: [] }, viewport, cursor: true };
  const ass = L.overlayAss({ scenes: [scene], settings, layout: L.frameLayout(settings.frame, [1920, 1080], viewport) });
  assert.match(ass, /^\[Script Info\]/);
  assert.match(ass, /PlayResX: 1920/);
  assert.match(ass, /\\move\(/, 'the move is drawn');
  assert.match(ass, /Dialogue: 9,0:00:04\.20,0:00:04\.70,Look/, 'a ripple at the click, in video time');
  assert.match(ass, /Chip,,0,0,0,,\{[^}]*\}“Ada”/);
  assert.match(ass, /Ctrl \+ A/);
  const lines = ass.split('\n').filter(l => l.startsWith('Dialogue: 10,'));
  assert.ok(lines.length < 40, `static stretches merged (${lines.length} cursor events)`);
  assert.ok(!/Dialogue: 10,0:00:0[0-2]/.test(ass), 'nothing before the scene starts');
  const keysOnly = L.overlayAss({ scenes: [{ ...scene, cursor: false }], settings });
  assert.doesNotMatch(keysOnly, /Dialogue: 10,/, 'footage with the page\'s dot: no drawn cursor');
  assert.match(keysOnly, /“Ada”/);
  assert.equal(L.overlayAss({ scenes: [{ ...scene, events: [] }], settings }), '');
  assert.equal(L.overlayAss({ scenes: [scene], settings: { ...settings, cursor: false } }), '');
  assert.equal(L.chipText({ kind: 'type', text: 'a{b}\\c' }), '“abc”');
});
