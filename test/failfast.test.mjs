// A dry run fails fast: the first blocking failure ends its scene (the rest is "not reached"), later lookups after a
// miss are short, and the trace is kept only when the run failed ("trace": "always" keeps it every time).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { lookupTimeouts, notReachedEntries, runSteps } from '../src/steps.mjs';
import { sceneAfterBlock } from '../src/declarative.mjs';
import { Tour } from '../src/recorder.mjs';
import { startFixture } from './fixture/server.mjs';
import { e2e } from './tier.mjs';

describe('fail fast: pure helpers', () => {
  test('notReachedEntries lists the steps from an index, 1-based, with the reason', () => {
    const steps = [{ click: 'Svae' }, { fill: 'Name', text: 'Ada' }, { click: 'Save' }, { verify: { text: 'Saved' } }];
    const reason = 'not reached: scene-01 step 1 failed';
    const got = notReachedEntries(steps, 1, { scene: 'scene-01', reason });
    assert.deepEqual(got, [
      { scene: 'scene-01', step: 2, action: 'fill', spec: { fill: 'Name', text: 'Ada' }, reason },
      { scene: 'scene-01', step: 3, action: 'click', spec: { click: 'Save' }, reason },
      { scene: 'scene-01', step: 4, action: 'verify', spec: { verify: { text: 'Saved' } }, reason },
    ]);
    assert.deepEqual(notReachedEntries(steps, 4, { scene: 'x', reason }), []);
    assert.equal(notReachedEntries(steps, 0, { scene: 'scene-02', reason: 'r' }).length, 4);
  });

  test('notReachedEntries never shows a secret value', () => {
    const [e] = notReachedEntries([{ fill: 'Password', text: 'hunter2', secret: true }], 0, { scene: 's', reason: 'r' });
    assert.ok(!JSON.stringify(e).includes('hunter2'));
  });

  test('sceneAfterBlock: a scene with a url starts afresh, one without is not reached', () => {
    const blocked = { scene: 'scene-01', step: 1, error: 'Target not found' };
    assert.equal(sceneAfterBlock({ url: '/ok', steps: [] }, blocked), 'run');
    assert.equal(sceneAfterBlock({ steps: [] }, blocked), 'not-reached');
    assert.equal(sceneAfterBlock({ steps: [] }, null), 'run');
    assert.equal(sceneAfterBlock({ url: '/ok' }, null), 'run');
  });

  test('lookupTimeouts lowers the action timeout only after a miss, never raising it', () => {
    const t = { action: 10000, verify: 15000 };
    assert.deepEqual(lookupTimeouts(t, false), t);
    assert.deepEqual(lookupTimeouts(t, true), { action: 3000, optional: 3000, verify: 15000 });
    assert.equal(lookupTimeouts({ optional: 8000 }, true).optional, 3000, 'optional steps look briefly too');
    assert.equal(lookupTimeouts({}, true).action, 3000);
    assert.equal(lookupTimeouts(undefined, true).action, 3000);
    assert.equal(lookupTimeouts({ action: 1000 }, true).action, 1000, 'a smaller timeout stays');
    assert.equal(lookupTimeouts({ action: 10000, afterMiss: 5000 }, true).action, 5000);
    assert.equal(lookupTimeouts({ action: 2000, afterMiss: 5000 }, true).action, 2000);
  });

  test('a Tour given a Promise of the narration resolves it (no browser)', async () => {
    const narration = [{ id: 'scene-01', seconds: 2.5 }];
    const t = new Tour({ outDir: os.tmpdir(), narration: new Promise(r => setTimeout(() => r(narration), 10)), dryRun: true });
    assert.deepEqual(await t.narrationReady(), narration);
    assert.equal(t.narration, narration);
    assert.equal(t.narration.find(n => n.id === 'scene-01').seconds, 2.5);
    const plain = new Tour({ outDir: os.tmpdir(), narration, dryRun: true });
    assert.equal(await plain.narrationReady(), narration);
  });

  test('a rejected narration is the scene\'s error, before the scene runs', async () => {
    const t = new Tour({ outDir: os.tmpdir(), narration: Promise.reject(new Error('voice failed')), dryRun: true });
    let ran = false;
    await assert.rejects(t.scene('scene-01', async () => { ran = true; }), /voice failed/);
    assert.equal(ran, false);
  });
});

describe('fail fast: a dry run in a real browser', e2e({ timeout: 120000 }), () => {
  let app, root;
  before(async () => { app = await startFixture(); root = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-failfast-')); });
  after(() => { app?.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const dryTour = name => {
    const outDir = path.join(root, name);
    return new Tour({ outDir, narration: [{ id: 'scene-01', seconds: 1 }], viewport: { width: 640, height: 400 }, dryRun: true });
  };

  test('the first blocking failure stops the list; the rest is not reached; the failed trace is kept', async () => {
    const t = dryTour('blocked');
    await t.start({ trace: true, cursor: false });
    try {
      await t.page.goto(app.url + '/ok');
      const timeouts = { action: 4000, verify: 4000 };
      const report = [];
      const steps = [{ click: 'Svae' }, { fill: 'Name', text: 'Ada' }, { click: 'Save' }, { verify: { text: 'Saved' } }];
      const started = Date.now();
      const r = await runSteps(t, steps, { baseUrl: app.url + '/', onError: 'collect', unpaced: true, timeouts, report, scene: 'scene-01', retries: 0 });
      const ms = Date.now() - started;
      assert.equal(report.filter(e => !e.ok).length, 1, 'exactly one failed entry');
      assert.equal(report.length, 1, 'nothing after it ran');
      assert.equal(report.notReached.length, 3);
      assert.deepEqual(report.notReached.map(e => e.step), [2, 3, 4]);
      assert.match(report.notReached[0].reason, /not reached: scene-01 step 1 failed/);
      assert.ok(ms < 2 * timeouts.action, `took ${ms} ms`);
      assert.deepEqual(r.blocked && { scene: r.blocked.scene, step: r.blocked.step }, { scene: 'scene-01', step: 1 });
      assert.equal(t.blocked, r.blocked);
      assert.equal(t.keepTrace, true);
      await t.finish();
      assert.ok(fs.existsSync(path.join(t.outDir, 'trace-failed.zip')));
      assert.ok(!fs.existsSync(path.join(t.outDir, 'trace.zip')));
    } finally { await t.close(); }
  });

  test('optional misses: later actions in the scene look only briefly', async () => {
    const t = dryTour('missed');
    await t.start({ trace: false, cursor: false });
    try {
      await t.page.goto(app.url + '/ok');
      const report = [];
      const steps = [{ click: 'Nope', optional: true, timeout: 500 }, { click: 'Also missing', optional: true }];
      const started = Date.now();
      const r = await runSteps(t, steps, { baseUrl: app.url + '/', onError: 'collect', unpaced: true, timeouts: { action: 10000, optional: 10000 }, report, scene: 'scene-01', retries: 0 });
      assert.equal(r.blocked, null);
      assert.equal(t.missedIn, 'scene-01');
      assert.equal(report.length, 2);
      assert.ok(!report.notReached);
      assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms (the second lookup should be 3 s, not 10)`);
    } finally { await t.close(); }
  });

  test('a passing dry run discards the trace; "always" keeps trace.zip', async () => {
    for (const [name, trace, want] of [['pass-default', true, []], ['pass-always', 'always', ['trace.zip']]]) {
      const t = dryTour(name);
      await t.start({ trace, cursor: false });
      try {
        await t.page.goto(app.url + '/ok');
        const report = [];
        const r = await runSteps(t, [{ fill: 'Name', text: 'Ada' }, { click: 'Save' }, { verify: { text: 'Saved Ada' } }],
          { baseUrl: app.url + '/', onError: 'collect', unpaced: true, timeouts: { action: 5000, verify: 5000 }, report, scene: 'scene-01' });
        assert.equal(r.blocked, null);
        assert.ok(report.every(e => e.ok), JSON.stringify(report));
        await t.finish();
        assert.deepEqual(fs.readdirSync(t.outDir).filter(f => f.endsWith('.zip')), want, name);
      } finally { await t.close(); }
    }
  });
});
