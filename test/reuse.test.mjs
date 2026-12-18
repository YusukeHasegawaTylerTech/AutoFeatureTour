import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bestSource, defaultSpeech, fingerprints, footageOf, plan, preview } from '../src/reuse.mjs';
import { applyAudience, audienceDefs, resolveAudience } from '../src/audiences.mjs';

const speech = (s, d) => ({ voice: s.voice ?? d.voice ?? null, rate: s.rate ?? 0, tail: s.hold ?? 0.75 });
const tour = (scenes, extra = {}) => ({ raw: { baseUrl: 'http://x/', scenes, ...extra }, pronounce: {}, env: 'local' });
const browser = (n, narration = `scene ${n}`) => ({ title: `B${n}`, narration, url: `#/${n}`, steps: [{ click: `Go ${n}` }, { verify: `Done ${n}` }] });
const slide = t => ({ title: t, narration: t, slide: { heading: t } });

/** An earlier run folder with a clip for each of its browser scenes. */
function runWith(fp) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-reuse-'));
  fs.mkdirSync(path.join(dir, 'clips'));
  for (const s of fp.scenes.filter(x => x.browser)) fs.writeFileSync(path.join(dir, 'clips', `${s.id}.mp4`), '');
  return dir;
}

test('reuse: unchanged browser scenes are reused even when slides are added or edited', () => {
  const old = fingerprints(tour([slide('A'), browser(1), browser(2)]), speech);
  const fresh = fingerprints(tour([slide('A, edited'), slide('New'), browser(1), browser(2)]), speech);
  const p = plan(fresh, old, runWith(old));
  assert.equal(p.all, true);
  assert.deepEqual(p.scenes.map(s => [s.id, s.from]), [['scene-03', 'scene-02'], ['scene-04', 'scene-03']]);
});

test('reuse: from the first changed browser scene on, everything is recorded', () => {
  const old = fingerprints(tour([browser(1), browser(2), browser(3)]), speech);
  const fresh = fingerprints(tour([browser(1), browser(2, 'new words'), browser(3)]), speech);
  const p = plan(fresh, old, runWith(old));
  assert.equal(p.all, false);
  assert.deepEqual(p.scenes.map(s => s.id), ['scene-01']);
  assert.equal(p.fromStep, 3); // scene 1's two steps run fast, unfilmed
  assert.match(p.changed, /scene-02/);
});

test('reuse: a changed step, voice or app setting counts as a change', () => {
  const base = [browser(1)];
  const old = fingerprints(tour(base), speech);
  const dir = runWith(old);
  const step = structuredClone(base); step[0].steps[0] = { click: 'Other' };
  assert.equal(plan(fingerprints(tour(step), speech), old, dir).scenes.length, 0);
  const voice = structuredClone(base); voice[0].voice = 'David';
  assert.equal(plan(fingerprints(tour(voice), speech), old, dir).scenes.length, 0);
  const p = plan(fingerprints(tour(base, { fixtureSteps: [{ goto: '/' }] }), speech), old, dir);
  assert.equal(p.scenes.length, 0);
  assert.match(p.changed, /app settings/);
  // Presentation only (the story, slide look): still reusable.
  assert.equal(plan(fingerprints(tour(base, { story: { id: 'X-1' }, slides: { theme: 'light' } }), speech), old, dir).all, true);
});

test('reuse: a scene chosen to record again is recorded, and every scene after it', () => {
  const old = fingerprints(tour([browser(1), browser(2), browser(3)]), speech);
  const fresh = fingerprints(tour([browser(1), browser(2), browser(3)]), speech);
  const dir = runWith(old);
  const p = plan(fresh, old, dir, { force: ['2'] });
  assert.deepEqual(p.scenes.map(s => s.id), ['scene-01']);
  assert.match(p.changed, /scene-02 was chosen/);
  const v = preview(fresh, old, dir, { force: [2] });
  assert.deepEqual(v.scenes.map(s => [s.number, s.state, s.changed, s.forced]), [[1, 'reuse', false, false], [2, 'record', false, true], [3, 'after', false, false]]);
});

test('reuse: a scene whose clip is missing is recorded', () => {
  const old = fingerprints(tour([browser(1)]), speech);
  const dir = runWith(old);
  fs.rmSync(path.join(dir, 'clips', 'scene-01.mp4'));
  assert.equal(plan(fingerprints(tour([browser(1)]), speech), old, dir).scenes.length, 0);
});

test('reuse: declaring audiences or voice roles in the tour is presentation', () => {
  const old = fingerprints(tour([browser(1)]), speech);
  const fresh = fingerprints(tour([browser(1)], { audiences: { sales: { voice: 'Jenny' } }, voices: { customer: 'Guy' } }), speech);
  assert.equal(fresh.context, old.context);
  assert.equal(fresh.scenes[0].key, old.scenes[0].key);
});

/** A tour whose second scene has support and training variants, as loadTourJson returns it, with an audience applied. */
function withAudience(name, support = 'Here is how to add one.') {
  const scenes = [browser(1), { ...browser(2), narrations: { support, training: 'scene 2' } }];
  const def = { ...tour(scenes), scenes: scenes.map((s, i) => ({ number: i + 1, title: s.title, narration: s.narration, offCamera: false })) };
  if (name) applyAudience(def, resolveAudience(name, audienceDefs()));
  return def;
}

test('reuse: a scene is recorded again only where the audience\'s spoken narration differs', () => {
  const key = (name, n) => fingerprints(withAudience(name, n), defaultSpeech).scenes.map(s => s.key);
  const plain = key(null), support = key('support');
  // Support (no voice or rate of its own): scene 1 has no variant, so its footage is the default's; scene 2's isn't.
  assert.equal(support[0], plain[0]);
  assert.notEqual(support[1], plain[1]);
  // The same narration keeps the key, whichever audience speaks it; different words change it.
  assert.deepEqual(key('support', 'Same words.'), key('support', 'Same words.'));
  assert.notEqual(key('support', 'Other words.')[1], key('support', 'Same words.')[1]);
  const tour2 = withAudience(null); tour2.raw.scenes[1].narrations = { support: 'scene 2' };
  applyAudience(tour2, resolveAudience('support', audienceDefs()));
  assert.equal(fingerprints(tour2, defaultSpeech).scenes[1].key, plain[1]);
  // An audience with a rate of its own (training: -1) says every scene differently.
  assert.notEqual(key('training')[1], plain[1]);
});

/** A finished recording made from these fingerprints: run.json done, timings.json, clips/ and reuse.json. */
function finished(fp) {
  const dir = runWith(fp);
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ command: 'run', status: 'done' }));
  fs.writeFileSync(path.join(dir, 'timings.json'), '{}');
  fs.writeFileSync(path.join(dir, 'reuse.json'), JSON.stringify(fp));
  return dir;
}

test('reuse: bestSource picks the earlier run that covers the most scenes', () => {
  const fresh = fingerprints(tour([browser(1), browser(2), browser(3)]), speech);
  const one = finished(fingerprints(tour([browser(1), browser(2, 'x'), browser(3)]), speech));
  const two = finished(fingerprints(tour([browser(1), browser(2), browser(3, 'y')]), speech));
  const none = finished(fingerprints(tour([browser(1, 'z')]), speech));
  const notDone = runWith(fresh); // clips but no run.json
  const best = bestSource(fresh, [none, one, notDone, two], { speech });
  assert.equal(best.dir, two);
  assert.deepEqual(best.plan.scenes.map(s => s.id), ['scene-01', 'scene-02']);
  assert.equal(bestSource(fresh, [none, notDone], { speech }), null);
  assert.equal(bestSource(fresh, [], { speech }), null);
});

test('reuse: defaultSpeech takes the audience\'s voice and rate, and voice roles', () => {
  assert.deepEqual(defaultSpeech({}, { voice: 'Mark', audience: { voice: 'Jenny', rate: 2 } }), { voice: 'Jenny', rate: 2, tail: 0.75 });
  assert.deepEqual(defaultSpeech({ voice: 'Zira', hold: 1 }, { voice: 'Mark', audience: { voice: 'Jenny' } }), { voice: 'Zira', rate: 0, tail: 1 });
  assert.equal(defaultSpeech({ voice: '@customer' }, { voiceRoles: { customer: 'Guy' } }).voice, 'Guy');
  assert.equal(defaultSpeech({ voice: '@nobody' }, {}).voice, '@nobody');
  assert.deepEqual(defaultSpeech({}, { voice: 'Mark', rate: -1 }), { voice: 'Mark', rate: -1, tail: 0.75 });
});

/** An earlier run folder made by one encode: footage.mp4 and each browser scene's range in timings.json. */
function runWithFootage(fp) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-reuse-'));
  fs.writeFileSync(path.join(dir, 'footage.mp4'), '');
  const scenes = fp.scenes.filter(x => x.browser).map((s, i) => ({ id: s.id, start: i * 4, end: i * 4 + 4 }));
  fs.writeFileSync(path.join(dir, 'timings.json'), JSON.stringify({ footage: { file: 'footage.mp4', scenes } }));
  return dir;
}

test('reuse: footage.mp4 with ranges in timings.json is reused like clips/', () => {
  const old = fingerprints(tour([browser(1), browser(2)]), speech);
  const dir = runWithFootage(old);
  const p = plan(fingerprints(tour([browser(1), browser(2)]), speech), old, dir);
  assert.equal(p.all, true);
  assert.deepEqual(footageOf(dir, 'scene-02'), { file: path.join(dir, 'footage.mp4'), start: 4, end: 8 });
});

test('reuse: footageOf falls back to clips/<id>.mp4 (whole file), else null', () => {
  const old = fingerprints(tour([browser(1)]), speech);
  const dir = runWith(old);
  assert.deepEqual(footageOf(dir, 'scene-01'), { file: path.join(dir, 'clips', 'scene-01.mp4'), start: 0, end: null });
  assert.equal(footageOf(dir, 'scene-09'), null);
});

test('reuse: a scene with no footage in either form is recorded', () => {
  const old = fingerprints(tour([browser(1), browser(2)]), speech);
  const dir = runWithFootage(old);
  const t = JSON.parse(fs.readFileSync(path.join(dir, 'timings.json'), 'utf8'));
  t.footage.scenes = t.footage.scenes.filter(x => x.id !== 'scene-01');
  fs.writeFileSync(path.join(dir, 'timings.json'), JSON.stringify(t));
  const p = plan(fingerprints(tour([browser(1), browser(2)]), speech), old, dir);
  assert.equal(p.scenes.length, 0);
  assert.match(p.changed, /no footage/);
});

test('reuse: "zoom": false on a step or a scene is presentation only; an "at" word anchor is not', () => {
  const base = [browser(1)];
  const key = scenes => fingerprints(tour(scenes), speech).scenes[0].key;
  const step = structuredClone(base); step[0].steps[0].zoom = false;
  assert.equal(key(step), key(base));
  const scene = structuredClone(base); scene[0].zoom = false;
  assert.equal(key(scene), key(base));
  const at = structuredClone(base); at[0].steps.unshift({ at: 0.5 });
  const word = structuredClone(base); word[0].steps.unshift({ at: 'word:Go' });
  assert.notEqual(key(word), key(at));
});
