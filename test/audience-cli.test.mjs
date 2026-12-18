// Audiences from the command line (src/cli.mjs): --audience a,b makes one run folder and video per audience, aft
// retell writes narration variants (a stubbed Claude), aft audiences lists them, aft voices --try speaks a sample.
// A stand-alone tour on its own static pages, silent speech, so it needs no app, voice or LLM.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { e2e } from './tier.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-audience-'));
const cli = (args, { env = {}, ...opts } = {}) => {
  const r = spawnSync(process.execPath, [path.join(root, 'src', 'cli.mjs'), ...args, '--json'], { encoding: 'utf8', timeout: 800000,
    env: { AFT_X264_PRESET: 'ultrafast', ...process.env, MSYS_NO_PATHCONV: '1', ...env }, ...opts });
  let doc = null;
  try { doc = JSON.parse(r.stdout); } catch { /* below */ }
  return { ...r, doc };
};

const SALES = { 1: 'Sales hears that adding a task takes one line.', 3: 'Sales hears the list keeps everything in view.' };

/** A three-scene tour on its own page: scene 2 is a verification detail; scenes 1 and 3 have a sales variant. */
function makeTour(dir, extra = {}) {
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pages', 'index.html'), '<!doctype html><html><head><title>Tasks</title></head><body style="font: 32px system-ui">' +
    '<h1>Tasks</h1><label>New task <input></label><button>Add</button><ul><li>Buy milk</li></ul></body></html>');
  const tour = {
    name: 'tasks', pages: 'pages',
    story: { acceptanceCriteria: ['A task can be added', 'The list shows the tasks'] },
    audiences: { partners: { label: 'Partners', tone: 'friendly and short' } },
    scenes: [
      { title: 'Add a task', narration: 'Here we add a task to the list.', url: 'index.html', criteria: [1],
        narrations: { sales: SALES[1] }, steps: [{ verify: { role: 'button', name: 'Add' } }] },
      { title: 'The checks', style: 'verification', narration: 'This detail scene checks the heading.', criteria: [2],
        steps: [{ verify: { role: 'heading', name: 'Tasks' } }] },
      { title: 'The list', narration: 'The list shows every task.', narrations: { sales: SALES[3] }, steps: [{ point: { text: 'Buy milk' } }] },
    ],
    ...extra,
  };
  const file = path.join(dir, 'tasks.tour.json');
  fs.writeFileSync(file, JSON.stringify(tour, null, 2) + '\n');
  return file;
}

const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
/** The captions' words, cue lines joined (a burned-in run's .vtt is captions.vtt). */
const vttOf = dir => {
  const f = fs.readdirSync(dir).find(x => x.endsWith('.vtt'));
  const lines = f ? fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/) : [];
  return lines.filter(l => l && l !== 'WEBVTT' && !/-->/.test(l) && !/^scene-\d+/.test(l)).join(' ');
};

describe('audiences on the command line', e2e({ concurrency: 2, timeout: 1200000 }), () => {
  test('run --audience sales,engineering: a run folder, video, captions and scene list per audience', () => {
    const dir = tmp(), out = path.join(dir, 'out');
    const file = makeTour(dir);
    const r = cli(['run', file, '--audience', 'sales,engineering', '--speech', 'silent'], { env: { AFT_OUT_DIR: out } });
    assert.equal(r.status, 0, r.stderr.slice(-3000));
    const list = r.doc.data.audiences;
    assert.equal(list.length, 2);
    assert.deepEqual(list.map(a => [a.audience, a.ok]), [['sales', true], ['engineering', true]]);
    const [sales, eng] = list.map(a => a.runDir);
    assert.equal(path.basename(path.dirname(sales)), 'tasks-sales');
    assert.equal(path.basename(path.dirname(eng)), 'tasks-engineering');
    assert.equal(path.basename(list[0].video), `tour_tasks-sales-${path.basename(sales)}.mp4`);
    assert.equal(path.basename(list[1].video), `tour_tasks-engineering-${path.basename(eng)}.mp4`);
    for (const a of list) assert.ok(fs.existsSync(a.video), a.video);
    // The sales words are only in the sales captions.
    const sv = vttOf(sales), ev = vttOf(eng);
    assert.match(sv, /adding a task takes one line/);
    assert.doesNotMatch(ev, /adding a task takes one line/);
    assert.match(ev, /Here we add a task/);
    // Sales leaves the verification scene out; engineering adds the "Checks that ran" slide.
    const scenes = d => read(path.join(d, 'timings.json')).scenes.map(s => s.id);
    assert.ok(!scenes(sales).includes('scene-02'), 'sales: scene 2 off camera');
    assert.ok(scenes(eng).includes('scene-02'), 'engineering: scene 2 filmed');
    assert.ok(fs.existsSync(path.join(eng, 'slides')) && fs.readdirSync(path.join(eng, 'slides')).some(f => /scene-04/.test(f)), 'engineering: the checks slide');
    assert.match(fs.readFileSync(path.join(eng, 'script.md'), 'utf8'), /Checks that ran/);
    assert.doesNotMatch(fs.readFileSync(path.join(sales, 'script.md'), 'utf8'), /Checks that ran/);
    // report.json and the review record the audience.
    assert.deepEqual(read(path.join(sales, 'report.json')).audience, { name: 'sales', label: 'Sales' });
    assert.equal(read(path.join(eng, 'report.json')).audience.name, 'engineering');
    assert.equal(read(path.join(eng, 'report.json')).review?.audience, 'engineering');
    assert.match(fs.readFileSync(path.join(sales, 'report.md'), 'utf8'), /^Audience: Sales$/m);
  });

  test('retell writes only narration variants (marked generated); --accept makes them reviewed strings', () => {
    const dir = tmp(), out = path.join(dir, 'out');
    const file = makeTour(dir);
    const before = read(file);
    const env = { AFT_OUT_DIR: out, AFT_CLAUDE_STUB: path.join(root, 'test', 'stubs', 'claude-retell.mjs') };
    const r = cli(['retell', file, '--audience', 'sales', '--llm', 'claude', '--force'], { env });
    assert.equal(r.status, 0, r.stderr.slice(-3000));
    assert.equal(r.doc.data.tour, path.resolve(file));
    assert.equal(r.doc.data.audiences[0].name, 'sales');
    const after = read(file);
    // Everything but scenes[*].narrations is as it was.
    const strip = t => ({ ...t, scenes: t.scenes.map(({ narrations: _n, ...s }) => s) });
    assert.deepEqual(strip(after), strip(before));
    // Scene 2 is a verification detail sales never sees, so it gets no sales variant.
    assert.equal(after.scenes[1].narrations?.sales, undefined, 'scene 2: no sales variant');
    for (const [i, s] of after.scenes.entries()) {
      if (i === 1) continue;
      const v = s.narrations?.sales;
      assert.ok(v && typeof v === 'object', `scene ${i + 1} has a sales variant`);
      assert.equal(v.generated, true);
      assert.match(v.text, /^\[sales\] /);
    }
    const acc = cli(['retell', file, '--audience', 'sales', '--accept'], { env });
    assert.equal(acc.status, 0, acc.stderr.slice(-3000));
    assert.deepEqual(acc.doc.data.accepted, [1, 3]);
    for (const i of [0, 2]) assert.equal(typeof read(file).scenes[i].narrations.sales, 'string');
    // No --llm and no --accept: a usage error.
    assert.equal(cli(['retell', file, '--audience', 'sales'], { env }).status, 1);
  });

  test('audiences lists the built-ins and the tour\'s own; voices --try speaks a sample', () => {
    const dir = tmp(), out = path.join(dir, 'out');
    const file = makeTour(dir);
    const r = cli(['audiences', file], { env: { AFT_OUT_DIR: out } });
    assert.equal(r.status, 0, r.stderr.slice(-2000));
    const names = r.doc.data.audiences.map(a => a.name);
    for (const n of ['marketing', 'sales', 'engineering', 'training', 'support', 'exec', 'partners']) assert.ok(names.includes(n), n);
    assert.equal(names.length, 7);
    assert.equal(r.doc.data.audiences.find(a => a.name === 'partners').label, 'Partners');

    const v = cli(['voices', '--try', '--audience', 'sales', '--speech', 'silent', '--no-play'], { env: { AFT_OUT_DIR: out } });
    assert.equal(v.status, 0, v.stderr.slice(-2000));
    assert.ok(fs.existsSync(v.doc.data.wav), 'sample.wav');
    assert.equal(path.basename(v.doc.data.wav), 'sample.wav');
    assert.equal(path.basename(path.dirname(path.dirname(v.doc.data.wav))), 'voices');
    assert.equal(v.doc.data.rate, 1); // the sales audience speaks a little faster
    assert.equal(v.doc.data.audience, 'sales');
  });

  test('validate warns when an audience\'s video is over its maxSeconds; an unknown audience exits 1 with the list', () => {
    const dir = tmp(), out = path.join(dir, 'out');
    const file = makeTour(dir, { audiences: { sales: { maxSeconds: 1 } } });
    const r = cli(['validate', file, '--audience', 'sales'], { env: { AFT_OUT_DIR: out } });
    assert.equal(r.status, 0, r.stderr.slice(-3000));
    assert.equal(r.doc.data.audience, 'sales');
    const v = read(path.join(r.doc.runDir, 'validation.json'));
    assert.ok(v.warnings.some(w => /maxSeconds/.test(w)), v.warnings.join('\n'));
    assert.equal(path.basename(path.dirname(r.doc.runDir)), 'tasks-sales');

    const bad = cli(['run', file, '--audience', 'salse', '--speech', 'silent'], { env: { AFT_OUT_DIR: out } });
    assert.equal(bad.status, 1);
    assert.match(bad.doc.error.message, /unknown audience "salse"/);
    assert.match(bad.doc.error.message, /engineering/);
  });
});
