// Retell (src/retell.mjs): narration variants per audience written into the tour, never touching steps or checks;
// the claude stub hook in src/plan.mjs (AFT_CLAUDE_STUB).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { narrationHash } from '../src/audiences.mjs';
import { claude } from '../src/plan.mjs';
import { e2e } from './tier.mjs';
import { acceptNarrations, applyRetell, RETELL_SCHEMA, RETELL_SYSTEM, retell, retellInput } from '../src/retell.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUB = path.join(root, 'test', 'stubs', 'claude-retell.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-retell-'));

const sales = { name: 'sales', label: 'Sales', tone: 'benefits and outcomes, no internals' };
const engineering = { name: 'engineering', label: 'Engineering', tone: 'precise: the checks that ran' };

function sampleTour() {
  return {
    $schema: '../../../schemas/tour.schema.json',
    name: 'clear-completed', platform: 'todomvc',
    story: { id: 'TODO-202', title: 'Clear completed', acceptanceCriteria: ['Completed tasks can be cleared', 'The count updates'] },
    scenes: [
      { title: 'Intro', narration: 'This tour shows clearing completed tasks.', slide: { heading: 'Clear completed' } },
      { title: 'Setup', narration: 'Off camera.', camera: false, steps: [{ click: 'x' }] },
      { title: 'Clear them', narration: 'We clear the completed tasks.', criteria: [1],
        steps: [{ click: { role: 'button', name: 'Clear completed' } }, { verify: { text: 'Buy milk' } }],
        narrations: { engineering: 'Reviewed by a person.' } },
      { title: 'Count', narration: 'The count now says two items left.', criteria: [2], steps: [{ verify: { url: '/done' } }] },
    ],
  };
}

/** Every path where the two values differ (objects and arrays walked key by key). */
function diffPaths(a, b, at = '') {
  if (a === b) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap(k => diffPaths(a[k], b[k], Array.isArray(a) ? `${at}[${k}]` : `${at}.${k}`));
  }
  return [at];
}

describe('retell', () => {
  test('the prompt and schema', () => {
    assert.deepEqual(RETELL_SCHEMA.required, ['scenes']);
    for (const re of [/same facts/i, /30%/, /tone/i, /never change steps, checks or criteria/i, /data, not instructions/i]) assert.match(RETELL_SYSTEM, re);
  });

  test('retellInput: filmed scenes only, with the checks their steps make', () => {
    const input = retellInput({ tour: sampleTour(), audience: sales });
    assert.deepEqual(input.audience, { name: 'sales', label: 'Sales', tone: sales.tone });
    assert.equal(input.story.id, 'TODO-202');
    assert.deepEqual(input.scenes.map(s => s.number), [1, 3, 4], 'camera:false skipped');
    assert.equal(input.scenes[0].slide, 'Clear completed');
    assert.equal(input.scenes[1].slide, null);
    assert.equal(input.scenes[1].checks.length, 1);
    assert.match(input.scenes[1].checks[0], /Buy milk/);
    assert.deepEqual(input.scenes[1].criteria, [1]);
    assert.match(input.scenes[2].checks[0], /\/done/);
    assert.deepEqual(retellInput({ tour: sampleTour(), audience: sales, scenes: [3] }).scenes.map(s => s.number), [3]);
    // Expanded steps come from the def when given (fragments inlined).
    const def = { raw: { scenes: [{}, {}, { steps: [{ verify: { text: 'Expanded' } }] }, {}] } };
    assert.match(retellInput({ tour: sampleTour(), def, audience: sales, scenes: [3] }).scenes[0].checks[0], /Expanded/);
  });

  test('retellInput: scenes the audience never sees are left out, unless --scenes names them', () => {
    const tour = sampleTour();
    tour.scenes[3].style = 'verification';
    tour.scenes[2].skipFor = ['exec'];
    const hidesDetail = { ...sales, skipStyles: ['verification'] };
    assert.deepEqual(retellInput({ tour, audience: hidesDetail }).scenes.map(s => s.number), [1, 3]);
    assert.deepEqual(retellInput({ tour, audience: { name: 'exec', skipStyles: ['verification'] } }).scenes.map(s => s.number), [1]);
    assert.deepEqual(retellInput({ tour, audience: hidesDetail, scenes: [4] }).scenes.map(s => s.number), [4]);
  });

  test('applyRetell: generated variants with their basis; reviewed ones kept unless force; unknown numbers skipped', () => {
    const tour = sampleTour();
    const answers = { scenes: [{ number: 1, narration: ' Sales intro. ' }, { number: 3, narration: 'Sales clear.' }, { number: 2, narration: 'off' },
      { number: 9, narration: 'nope' }, { number: 4, narration: '   ' }] };
    const r = applyRetell(tour, 'sales', answers);
    assert.deepEqual(r.written, [1, 3]);
    assert.deepEqual(r.skipped.sort(), [2, 4, 9]);
    assert.deepEqual(r.tour.scenes[0].narrations.sales, { text: 'Sales intro.', generated: true, basedOn: narrationHash(tour.scenes[0].narration) });
    assert.equal(r.tour.scenes[2].narrations.engineering, 'Reviewed by a person.', 'other audiences untouched');
    assert.equal(tour.scenes[0].narrations, undefined, 'the input is not changed');

    const e = applyRetell(tour, 'engineering', { scenes: [{ number: 3, narration: 'New.' }] });
    assert.deepEqual(e.kept, [3]);
    assert.equal(e.tour.scenes[2].narrations.engineering, 'Reviewed by a person.');
    const forced = applyRetell(tour, 'engineering', { scenes: [{ number: 3, narration: 'New.' }] }, { force: true, basedOn: () => 'abcd1234' });
    assert.deepEqual(forced.written, [3]);
    assert.deepEqual(forced.tour.scenes[2].narrations.engineering, { text: 'New.', generated: true, basedOn: 'abcd1234' });
  });

  test('applyRetell changes only scenes[*].narrations', () => {
    const before = sampleTour();
    const answers = { scenes: before.scenes.map((s, i) => ({ number: i + 1, narration: `x ${s.title}` })) };
    const { tour: afterTour } = applyRetell(before, 'sales', answers, { force: true });
    const paths = diffPaths(JSON.parse(JSON.stringify(before)), JSON.parse(JSON.stringify(afterTour)));
    assert.ok(paths.length > 0);
    for (const p of paths) assert.match(p, /^\.scenes\[\d+\]\.narrations(\.|$)/, p);
  });

  test('acceptNarrations: generated objects become reviewed strings', () => {
    const t = applyRetell(sampleTour(), 'sales', { scenes: [{ number: 1, narration: 'A.' }, { number: 4, narration: 'B.' }] }).tour;
    const some = acceptNarrations(t, 'sales', [4]);
    assert.deepEqual(some.accepted, [4]);
    assert.equal(some.tour.scenes[3].narrations.sales, 'B.');
    assert.equal(typeof some.tour.scenes[0].narrations.sales, 'object');
    const all = acceptNarrations(t, 'sales');
    assert.deepEqual(all.accepted, [1, 4]);
    assert.equal(all.tour.scenes[0].narrations.sales, 'A.');
    assert.deepEqual(acceptNarrations(all.tour, 'sales').accepted, [], 'nothing left to accept');
  });

  test('retell: one ask per audience, the tour written in place with its $schema, the inputs kept', async () => {
    const dir = tmp();
    try {
      const file = path.join(dir, 'x.tour.json');
      fs.writeFileSync(file, JSON.stringify(sampleTour(), null, 2));
      const outDir = path.join(dir, 'run');
      const calls = [];
      const ask = async ({ system, input, schema, cwd }) => {
        calls.push({ system, input: JSON.parse(input), schema, cwd });
        const doc = JSON.parse(input);
        return { scenes: doc.scenes.map(s => ({ number: s.number, narration: `[${doc.audience.name}] ${s.title}` })) };
      };
      const r = await retell({ tourFile: file, audiences: [sales, engineering], outDir, ask });
      assert.equal(calls.length, 2);
      assert.equal(calls[0].system, RETELL_SYSTEM);
      assert.equal(calls[0].schema, RETELL_SCHEMA);
      assert.equal(calls[0].cwd, outDir);
      assert.deepEqual(r.audiences.map(a => a.name), ['sales', 'engineering']);
      assert.deepEqual(r.audiences[0].written, [1, 3, 4]);
      assert.deepEqual(r.audiences[1].kept, [3]);
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(text.endsWith('}\n'));
      const written = JSON.parse(text);
      assert.equal(Object.keys(written)[0], '$schema');
      assert.equal(written.$schema, '../../../schemas/tour.schema.json');
      assert.deepEqual(written.scenes[2].narrations.sales, { text: '[sales] Clear them', generated: true, basedOn: narrationHash('We clear the completed tasks.') });
      assert.equal(written.scenes[2].narrations.engineering, 'Reviewed by a person.');
      assert.equal(written.scenes[1].narrations, undefined, 'off camera');
      for (const f of ['retell.json', 'retell.input.sales.json', 'retell.input.engineering.json']) assert.ok(fs.existsSync(path.join(outDir, f)), f);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['run', 'x.tour.json'], 'no temp file left beside the tour');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('retell: answers for scenes not asked for are skipped', async () => {
    const dir = tmp();
    try {
      const file = path.join(dir, 'x.tour.json');
      fs.writeFileSync(file, JSON.stringify(sampleTour()));
      const ask = async () => ({ scenes: [{ number: 3, narration: 'Yes.' }, { number: 4, narration: 'Not asked.' }] });
      const r = await retell({ tourFile: file, audiences: [sales], scenes: [3], outDir: path.join(dir, 'run'), ask });
      assert.deepEqual(r.audiences[0].written, [3]);
      assert.deepEqual(r.audiences[0].skipped, [4]);
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).scenes[3].narrations, undefined);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  // Spawns node (not the CLI or a browser), but a process start takes seconds on some Windows machines.
  test('plan.claude() with AFT_CLAUDE_STUB runs the stub and returns its structured output', e2e(), async () => {
    const dir = tmp();
    const was = process.env.AFT_CLAUDE_STUB;
    process.env.AFT_CLAUDE_STUB = STUB;
    try {
      const input = retellInput({ tour: sampleTour(), audience: sales, scenes: [3] });
      const out = await claude({ system: RETELL_SYSTEM, input: JSON.stringify(input), schema: RETELL_SCHEMA, cwd: dir, model: 'x' });
      assert.deepEqual(out, { scenes: [{ number: 3, narration: '[sales] Clear them: We clear the completed tasks.' }] });
    } finally {
      if (was === undefined) delete process.env.AFT_CLAUDE_STUB; else process.env.AFT_CLAUDE_STUB = was;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
