// aft heal (src/heal.mjs): writing healed targets into the tour; and end to end, a renamed button healed by its testId.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyHeals, healPlan } from '../src/heal.mjs';
import { e2e } from './tier.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-heal-'));

/** A run folder with a report.json and the tour it ran (run.json "input"). */
function synthetic({ validation = false } = {}) {
  const dir = tmp();
  const tourFile = path.join(dir, 'orders.tour.json');
  const tour = { name: 'orders', baseUrl: 'http://localhost:1/', scenes: [
    { title: 'Save', narration: 'n', steps: [{ fill: 'Note', text: 'A1' }, { click: { role: 'button', name: 'Save' }, timeout: 2000 }, { verify: { role: 'status', name: 'Result' }, text: 'Saved A1' }] },
    { title: 'Frag', narration: 'n', steps: [{ use: 'open-order', with: { id: 1 } }] },
  ] };
  fs.writeFileSync(tourFile, JSON.stringify(tour, null, 2) + '\n');
  const run = path.join(dir, 'run');
  fs.mkdirSync(run);
  fs.writeFileSync(path.join(run, 'run.json'), JSON.stringify({ command: 'run', input: [tourFile] }));
  const steps = [
    { scene: 'scene-01', step: 1, scriptStep: 1, action: 'fill', ok: true, spec: { fill: 'Note', text: 'A1' } },
    { scene: 'scene-01', step: 2, scriptStep: 2, action: 'click', ok: true, spec: { click: { role: 'button', name: 'Save' } },
      healed: { from: { name: 'Save', role: 'button' }, to: { testId: 'save-order' }, via: 'fingerprint:testId' } },
    { scene: 'scene-01', step: 3, scriptStep: 3, action: 'verify', kind: 'check', ok: true, spec: { verify: { role: 'status', name: 'Result' }, text: 'Saved A1' },
      healed: { from: { role: 'status', name: 'Result' }, to: { testId: 'result' }, via: 'fingerprint:testId' } },
    { scene: 'scene-02', step: 1, scriptStep: 1, action: 'click', ok: true, from: 'open-order', spec: { click: 'Open' },
      healed: { from: 'Open', to: { role: 'link', name: 'Open order', exact: true }, via: 'suggest' } },
  ];
  if (validation) fs.writeFileSync(path.join(run, 'validation.json'), JSON.stringify({ report: steps }));
  else fs.writeFileSync(path.join(run, 'report.json'), JSON.stringify({ steps }));
  return { run, tourFile, before: fs.readFileSync(tourFile, 'utf8') };
}

describe('aft heal', () => {
  test('healPlan: each healed step, applicable or why not', () => {
    const { run, tourFile } = synthetic();
    const p = healPlan(run);
    assert.equal(p.tourFile, tourFile);
    assert.deepEqual(p.heals.map(h => [h.scene, h.scriptStep, h.applicable]), [['scene-01', 2, true], ['scene-01', 3, true], ['scene-02', 1, false]]);
    assert.equal(p.heals[2].fragment, 'open-order');
    assert.match(p.heals[2].reason, /fragment "open-order"/);
  });

  test('applyHeals: write:false changes nothing; write:true replaces only the targets, never the expected value', () => {
    const { run, tourFile, before } = synthetic();
    const dry = applyHeals(run);
    assert.equal(dry.applied.length, 2);
    assert.equal(dry.written, false);
    assert.equal(fs.readFileSync(tourFile, 'utf8'), before, 'write:false leaves the tour alone');
    const r = applyHeals(run, { write: true });
    assert.equal(r.written, true);
    assert.deepEqual(r.skipped.map(h => h.fragment), ['open-order']);
    const t = JSON.parse(fs.readFileSync(tourFile, 'utf8'));
    assert.deepEqual(t.scenes[0].steps[1], { click: { testId: 'save-order' }, timeout: 2000 });
    assert.deepEqual(t.scenes[0].steps[2], { verify: { testId: 'result' }, text: 'Saved A1' }, 'the check keeps its text');
    assert.deepEqual(t.scenes[0].steps[0], { fill: 'Note', text: 'A1' });
    assert.deepEqual(t.scenes[1].steps[0], { use: 'open-order', with: { id: 1 } }, 'the fragment call is untouched');
    // Once applied, the tour no longer has the old target: a second apply changes nothing.
    const again = applyHeals(run, { write: true });
    assert.equal(again.applied.length, 0);
    assert.match(again.skipped[0].reason, /no longer has the target/);
  });

  test('from validation.json when there is no report.json; a run folder without either is an error', () => {
    const { run } = synthetic({ validation: true });
    assert.equal(healPlan(run).heals.length, 3);
    assert.throws(() => healPlan(tmp()), /no report\.json or validation\.json/);
  });
});

// ---- End to end: validate on one page, then a renamed button (same data-testid) ------------------------------------

function aft(args, env = {}) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(root, 'src', 'cli.mjs'), ...args, '--json'], { windowsHide: true, cwd: root,
      env: { ...process.env, AFT_OUT_DIR: path.join(os.tmpdir(), 'aft-test-out'), MSYS_NO_PATHCONV: '1', ...env } });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('exit', code => { let doc = null; try { doc = JSON.parse(out); } catch { /* asserted */ } resolve({ code, doc, out, err }); });
  });
}

describe('self-healing locators, end to end', e2e({ timeout: 300000 }), () => {
  let server, url, version = 'v1';
  before(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(path.join(here, 'fixture', 'heal', `${version}.html`)));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server?.close());

  test('a renamed button is healed by its testId; aft heal --apply writes it into the tour', async () => {
    const dir = tmp();
    const file = path.join(dir, 'orders.tour.json');
    fs.writeFileSync(file, JSON.stringify({ name: 'heal-orders', baseUrl: url, timeouts: { action: 2000, verify: 3000 }, retries: 0, scenes: [
      { title: 'Save', narration: 'Saving an order.', url: '/', steps: [
        { fill: 'Note', text: 'A1' }, { click: { role: 'button', name: 'Save' } }, { verify: { role: 'status' }, text: 'Saved A1' }] }] }, null, 2));
    version = 'v1';
    const first = await aft(['validate', file]);
    assert.equal(first.code, 0, first.err);
    const store = path.join(dir, 'orders.locators.json');
    assert.ok(fs.existsSync(store), 'orders.locators.json beside the tour');
    const saved = JSON.parse(fs.readFileSync(store, 'utf8'));
    assert.equal(saved.schema, 'aft-locators/1');
    assert.equal(Object.values(saved.targets).find(x => x.target?.role === 'button').fingerprint.testId, 'save-order');

    version = 'v2'; // the button now reads "Store order"
    const second = await aft(['validate', file]);
    assert.equal(second.code, 0, `${second.err}\n${second.out}`);
    const v = JSON.parse(fs.readFileSync(path.join(second.doc.runDir, 'validation.json'), 'utf8'));
    const click = v.report.find(s => s.action === 'click');
    assert.deepEqual(click.healed, { from: { role: 'button', name: 'Save' }, to: { testId: 'save-order' }, via: 'fingerprint:testId' });
    assert.ok(click.warnings.some(w => /^healed target .*aft heal .* --apply/.test(w)), JSON.stringify(click.warnings));
    assert.ok(v.report.find(s => s.action === 'verify').ok, 'the check after it passed');
    assert.ok(v.review.findings.some(f => f.id === 'heal|scene-01|2' && f.kind === 'heal'), JSON.stringify(v.review.findings.map(f => f.id)));
    assert.equal(v.review.verdict, 'needs-review');

    const r = applyHeals(second.doc.runDir, { write: true });
    assert.equal(r.applied.length, 1);
    const t = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(t.scenes[0].steps[1], { click: { testId: 'save-order' } });
    const third = await aft(['validate', file]);
    assert.equal(third.code, 0, third.err);
    const v3 = JSON.parse(fs.readFileSync(path.join(third.doc.runDir, 'validation.json'), 'utf8'));
    assert.ok(!v3.report.some(s => s.healed), 'nothing to heal once applied');
  });
});
