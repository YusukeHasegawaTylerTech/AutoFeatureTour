// Autopilot (src/autopilot.mjs): answers by rule, the repair loop and the blocked tour, with a scripted agent, a fake
// stage, a fake validate and a fake suggest-fix (no browser, no Claude). Unit tier.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { AUTOPILOT_RULES, REPAIR_SCHEMA, autoAnswer, autopilot, blockedTour, explore, newAutopilotConversation, repair, weakens } from '../src/autopilot.mjs';
import { draftTour, newConversation, readConversation, system } from '../src/converse.mjs';
import { suggestFix } from '../src/fix.mjs';
import { check } from '../src/schema.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJsonAt = rel => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const conversationSchema = (() => { const a = new Ajv2020({ strict: false }); a.addSchema(readJsonAt('schemas/common.schema.json')); return a.compile(readJsonAt('schemas/conversation.schema.json')); })();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-auto-'));
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const story = { id: 'TODO-9', title: 'Save a name', text: 'Save a name.', acceptanceCriteria: ['A name can be saved', 'Saved names are shown'], project: 'TODO', source: { kind: 'jira', key: 'TODO-9', url: 'https://jira.example.test/browse/TODO-9' } };

function agent(replies) {
  const sent = [];
  return { sent, ask: async ({ input, resume, system: sys }) => { sent.push({ input: JSON.parse(input), resume, system: sys }); return { output: replies[sent.length - 1] ?? { say: 'nothing more', done: true }, sessionId: 'sess-1' }; } };
}

function fakeStage() {
  const calls = [];
  return {
    calls, ended: null,
    alive: () => true, ensure: async () => ({ state: 'staged' }),
    async call(op, p) {
      calls.push([op, p]);
      if (op === 'snapshot') return { url: 'http://app/ok', title: 'OK', aria: '- button "Save"', text: 'OK' };
      if (op === 'try-step') {
        const bad = JSON.stringify(p.step).includes('Missing');
        return { ok: !bad, class: bad ? 'script' : 'ok', ...(bad ? { error: 'Target not found: "Missing"' } : {}), steps: p.step.map((s, i) => ({ step: i + 1, action: Object.keys(s)[0], ok: !bad })), after: { url: 'http://app/ok' } };
      }
      throw new Error(`fake stage: ${op}`);
    },
    async redo(point) { calls.push(['redo', point]); return { state: 'staged' }; },
    async end(o) { this.ended = o; return { undo: { undone: 1 } }; },
  };
}

const fill = { fill: { label: 'Name' }, text: 'Ann' };
const typo = { click: 'Svae' };
const save = { click: { role: 'button', name: 'Save' } };
const shown = { verify: { role: 'status' }, text: 'Saved Ann' };

/** A conversation with two written scenes, scene 1 step 2 a typo. */
function written() {
  const conv = Object.assign(newAutopilotConversation({ story, platform: 'app', env: 'local', stageName: 'stage-conv-x' }), { name: 'TODO-9' });
  conv.scenes = [
    { title: 'Save a name', narration: 'AC1: we type a name and save it.', url: '/ok', criteria: [1], steps: [fill, typo, shown], state: 'explored', todo: '' },
    { title: 'Names are shown', narration: 'AC2: the saved name is listed.', criteria: [2], steps: [{ verify: { role: 'listitem', name: 'Ann' } }], state: 'explored', todo: '' },
  ];
  return conv;
}

const ok = (scene, step, extra = {}) => ({ scene, step, scriptStep: step, ok: true, ...extra });
const fail = (scene, step, spec, extra = {}) => ({ scene, step, scriptStep: step, action: Object.keys(spec)[0], spec, ok: false, failure: 'script', error: 'Target not found: "Svae"', suggestions: ['Save'], ...extra });
const passing = [ok('scene-01', 1), ok('scene-01', 2), ok('scene-01', 3), ok('scene-02', 1)];
const failing = [ok('scene-01', 1), fail('scene-01', 2, typo), ok('scene-01', 3), ok('scene-02', 1)];

/** validate answers from a list of reports, in order (the last one repeats); counts calls. */
function fakeValidate(reports) {
  const calls = [];
  const fn = async file => {
    calls.push(file);
    const report = reports[Math.min(calls.length, reports.length) - 1];
    const blocking = report.filter(r => !r.ok && !r.optional).length;
    return { blocking, report, runDir: `v${calls.length}`, review: { findings: report.filter(r => !r.ok).map(r => ({ id: `fail|${r.scene}|${r.action}|x`, kind: 'failure', scene: r.scene, step: r.step, scriptStep: r.scriptStep })) } };
  };
  fn.calls = calls;
  return fn;
}

function fakeFix(outputs) {
  const calls = [];
  const fn = async args => { calls.push(args); const o = outputs[Math.min(calls.length, outputs.length) - 1]; return { ...o, finding: args.finding }; };
  fn.calls = calls;
  return fn;
}

const deps = extra => ({ ask: agent([]).ask, stage: fakeStage(), validate: null, suggestFix: null, log: () => {}, ...extra });

describe('autoAnswer: the rules', () => {
  const conv = written();
  const q = (type, extra = {}) => ({ id: 'q1', type, text: `a ${type} question`, scene: 1, ...extra });
  test('choose-target: the first option', () => {
    const a = autoAnswer(conv, q('choose-target', { options: [{ value: 'Save' }, { value: 'Save all' }] }));
    assert.equal(a.value, 'Save');
    assert.match(a.rule, /first option/);
    assert.equal(a.block, undefined);
    assert.equal(a.assumption.kind, 'choose-target');
  });
  test('role: the tour role, else the default role, else the first option', () => {
    assert.equal(autoAnswer({ ...conv, role: 'clerk' }, q('role', { options: [{ value: 'admin' }] })).value, 'clerk');
    assert.equal(autoAnswer({ ...conv, role: null }, q('role', { options: [{ value: 'admin' }] }), { defaultRole: 'user' }).value, 'user');
    assert.equal(autoAnswer({ ...conv, role: null }, q('role', { options: [{ value: 'admin' }] })).value, 'admin');
    assert.ok(autoAnswer({ ...conv, role: null }, q('role')).block);
  });
  test('missing-data: create it tagged and pinned, else block', () => {
    const a = autoAnswer(conv, q('missing-data', { options: [{ value: 'use an existing record' }, { value: 'create a new one' }] }));
    assert.match(a.value, /create a new one: create it with \{run\.tag\} in its name and pin it/);
    const b = autoAnswer(conv, q('missing-data', { options: [{ value: 'RMS-1' }, { value: 'RMS-2' }] }));
    assert.ok(b.block);
    assert.equal(b.value, null);
    assert.ok(autoAnswer(conv, q('missing-data')).block, 'no options: block');
  });
  test('confirm-destructive: only data the run created', () => {
    assert.equal(autoAnswer(conv, q('confirm-destructive', { text: 'Delete {artifact.newOrder.id}?' })).value, 'yes');
    assert.equal(autoAnswer(conv, q('confirm-destructive', { text: 'Delete it?', evidence: 'row "Case {run.tag}"' })).value, 'yes');
    const c = { ...conv, scenes: [{ ...conv.scenes[0], steps: [{ click: { role: 'button', name: 'Delete {vars.code}' } }] }] };
    assert.equal(autoAnswer(c, q('confirm-destructive', { text: 'Delete the record?' })).value, 'yes', 'the scene\'s steps name captured data');
    const d = autoAnswer(conv, q('confirm-destructive', { text: 'May I delete case 42?' }));
    assert.ok(d.block);
    assert.match(d.block, /didn't create/);
  });
  test('criterion-ambiguous: the first option, an assumption with its criterion', () => {
    const a = autoAnswer(conv, q('criterion-ambiguous', { options: [{ value: 'literal' }, { value: 'loose' }] }));
    assert.equal(a.value, 'literal');
    assert.equal(a.assumption.criterion, 1);
    assert.equal(a.assumption.scene, 1);
    assert.equal(a.assumption.by, 'autopilot');
  });
  test('blocked: blocks with the reason', () => {
    const a = autoAnswer(conv, q('blocked', { text: 'The save fails', request: 'POST /api/names', status: 500 }));
    assert.equal(a.block, 'The save fails (POST /api/names 500)');
  });
  test('record-this and free-text: no person', () => {
    assert.equal(autoAnswer(conv, q('record-this')).value, 'no person: build it with probes');
    assert.equal(autoAnswer(conv, q('free-text')).value, 'no person: take the most conservative option and say so in the scene todo');
  });
});

describe('explore', () => {
  test('answers questions by rule and reaches done; decisions and turns say autopilot', async () => {
    const dir = tmp();
    const conv = Object.assign(newAutopilotConversation({ story, platform: 'app', env: 'local', stageName: 's' }), { name: 'TODO-9' });
    const a = agent([
      { say: 'Two questions.', scenes: [{ index: 1, title: 'Save', narration: 'AC1: save.', steps: [fill, save] }],
        questions: [{ type: 'choose-target', text: 'Which Save?', scene: 1, options: [{ value: 'Save' }, { value: 'Save all' }] }, { type: 'criterion-ambiguous', text: 'Shown where?', scene: 2, options: [{ value: 'in the list' }, { value: 'anywhere' }] }] },
      { say: 'Done.', scenes: [{ index: 2, title: 'Shown', narration: 'AC2: listed.', steps: [{ verify: { role: 'listitem', name: 'Ann' } }] }], done: true },
    ]);
    const phases = [];
    const r = await explore(dir, conv, deps({ ask: a.ask, progress: p => phases.push(p) }), { maxTurns: 4 });
    assert.equal(r.state, 'done');
    assert.equal(a.sent.length, 2);
    assert.equal(a.sent[1].input.answers.q1, 'Save');
    assert.match(a.sent[0].system, /no person in this conversation \(autopilot\)/, 'the autopilot rules are in the system prompt');
    const saved = readConversation(dir);
    assert.ok(saved.decisions.length === 2 && saved.decisions.every(d => d.by === 'autopilot' && d.rule));
    assert.ok(saved.turns.some(t => t.who === 'autopilot' && t.answers?.q2 === 'in the list'));
    assert.equal(saved.assumptions.length, 2);
    assert.deepEqual(saved.assumptions.map(x => x.id), ['a1', 'a2']);
    assert.ok(conversationSchema(saved), JSON.stringify(conversationSchema.errors));
    assert.ok(phases.some(p => p.phase === 'exploring' && p.turn === 2));
    const tour = readJson(path.join(dir, 'tour.json'));
    assert.deepEqual(check('tour', tour), []);
    assert.equal(tour.review.assumptions[1].kind, 'criterion-ambiguous');
  });

  test('a question no rule answers blocks', async () => {
    const dir = tmp();
    const conv = Object.assign(newAutopilotConversation({ story, platform: 'app', stageName: 's' }), { name: 'b' });
    const a = agent([{ say: 'Stuck.', questions: [{ type: 'blocked', text: 'Saving fails', request: 'POST /api/x', status: 503 }] }]);
    const r = await explore(dir, conv, deps({ ask: a.ask }));
    assert.equal(r.state, 'blocked');
    assert.equal(r.blocker.class, 'blocked');
    assert.match(r.blocker.reason, /503/);
  });
});

describe('repair', () => {
  test('a script step fails in round 1, a tried fix passes in round 2', async () => {
    const dir = tmp();
    const conv = written();
    const validate = fakeValidate([failing, passing]);
    const suggest = fakeFix([{ diagnosis: 'script', explanation: 'The button is "Save".', step: save }]);
    const stage = fakeStage();
    const phases = [];
    const r = await repair(dir, conv, deps({ validate, suggestFix: suggest, stage, progress: p => phases.push(p) }));
    assert.equal(r.result, 'passed');
    assert.equal(r.ok, true);
    assert.equal(r.rounds, 2);
    assert.equal(validate.calls.length, 2);
    assert.deepEqual(conv.scenes[0].steps[1], save);
    assert.equal(suggest.calls[0].runDir, 'v1');
    assert.equal(suggest.calls[0].finding, 'fail|scene-01|click|x');
    assert.deepEqual(stage.calls.find(c => c[0] === 'redo')[1], { untilScene: 1, step: 1 }, 'staged up to the step before');
    assert.deepEqual(stage.calls.find(c => c[0] === 'try-step')[1].step, [save]);
    const doc = readJson(path.join(dir, 'repair.json'));
    assert.equal(doc.schema, REPAIR_SCHEMA);
    assert.equal(doc.result, 'passed');
    const fx = doc.rounds[0].fixes[0];
    assert.equal(fx.applied, true);
    assert.equal(fx.diagnosis, 'script');
    assert.deepEqual(fx.before, typo);
    assert.deepEqual(fx.after, save);
    assert.deepEqual(fx.tried, { ok: true, error: null });
    assert.equal(doc.rounds[1].blocking, 0);
    assert.ok(phases.some(p => p.phase === 'repairing' && p.round === 2 && p.rounds === 4));
  });

  test('weakens: a changed check or an added optional is weaker; a changed target is not', () => {
    assert.equal(weakens(shown, { ...shown, text: 'Saved' }), true);
    assert.equal(weakens(shown, { verify: { role: 'status' } }), true, 'condition removed');
    assert.equal(weakens(shown, { ...shown, optional: true }), true);
    assert.equal(weakens(shown, { ...shown, knownIssue: { note: 'x' } }), true);
    assert.equal(weakens(shown, { click: { role: 'status' } }), true, 'a verify became a click');
    assert.equal(weakens({ verify: { text: 'Saved Ann' } }, { verify: { text: 'Saved' } }), true, 'the expected text in the target');
    assert.equal(weakens({ verify: { url: '/done' } }, { verify: { url: '/' } }), true);
    assert.equal(weakens(shown, { verify: { testId: 'status' }, text: 'Saved Ann' }), false, 'another target, same check');
    assert.equal(weakens(typo, save), false);
  });

  test('a proposal that weakens a check is rejected, and with no agent turn left it is exhausted', async () => {
    const dir = tmp();
    const conv = written();
    conv.scenes[0].steps[2] = shown;
    const rep = [ok('scene-01', 1), ok('scene-01', 2), fail('scene-01', 3, shown, { error: 'Target not found: status' }), ok('scene-02', 1)];
    for (const proposal of [{ ...shown, text: 'Saved' }, { ...shown, optional: true }]) {
      const r = await repair(dir, conv, deps({ validate: fakeValidate([rep]), suggestFix: fakeFix([{ diagnosis: 'script', explanation: 'x', step: proposal }]) }), { agentTurns: 0 });
      assert.equal(r.result, 'exhausted');
      assert.equal(r.blocker.class, 'script');
      const fx = readJson(path.join(dir, 'repair.json')).rounds[0].fixes[0];
      assert.equal(fx.applied, false);
      assert.equal(fx.reason, 'would weaken a check');
      assert.deepEqual(conv.scenes[0].steps[2], shown, 'the check is unchanged');
    }
  });

  test('a CRITERION failure is a blocker at once, nothing applied', async () => {
    const dir = tmp();
    const conv = written();
    const before = structuredClone(conv.scenes);
    const suggest = fakeFix([{ diagnosis: 'script', step: save }]);
    const rep = [ok('scene-01', 1, { healed: { from: { label: 'Name' }, to: { label: 'Full name' }, via: 'fingerprint:label' } }), fail('scene-01', 2, typo),
      { scene: 'scene-01', step: 3, scriptStep: 3, action: 'verify', spec: shown, kind: 'check', ok: false, failure: 'criterion', error: 'Verification failed: expected "Saved Ann"' }];
    const r = await repair(dir, conv, deps({ validate: fakeValidate([rep]), suggestFix: suggest }));
    assert.equal(r.result, 'blocked');
    assert.equal(r.blocker.class, 'criterion');
    assert.equal(r.blocker.scene, 1);
    assert.equal(r.blocker.step, 3);
    assert.equal(r.blocker.validation, 'v1');
    assert.equal(suggest.calls.length, 0);
    assert.deepEqual(conv.scenes, before);
    const doc = readJson(path.join(dir, 'repair.json'));
    assert.equal(doc.rounds[0].fixes.length, 0);
    assert.equal(doc.blocker.class, 'criterion');
  });

  test('an "app" diagnosis is a blocker', async () => {
    const r = await repair(tmp(), written(), deps({ validate: fakeValidate([failing]), suggestFix: fakeFix([{ diagnosis: 'app', explanation: 'The Save button is really missing.' }]) }));
    assert.equal(r.result, 'blocked');
    assert.equal(r.blocker.class, 'app');
  });

  test('a healed entry is applied in round 1: the target only', async () => {
    const dir = tmp();
    const conv = written();
    const rep = [ok('scene-01', 1, { healed: { from: { label: 'Name' }, to: { label: 'Full name' }, via: 'fingerprint:label' } }), ok('scene-01', 2), ok('scene-01', 3), ok('scene-02', 1)];
    const r = await repair(dir, conv, deps({ validate: fakeValidate([rep]), suggestFix: fakeFix([]) }));
    assert.equal(r.result, 'passed');
    assert.deepEqual(conv.scenes[0].steps[0], { fill: { label: 'Full name' }, text: 'Ann' });
    const fx = readJson(path.join(dir, 'repair.json')).rounds[0].fixes[0];
    assert.equal(fx.diagnosis, 'heal');
    assert.equal(fx.applied, true);
    assert.equal(fx.finding, 'heal|scene-01|1');
  });

  test('the round budget runs out as exhausted', async () => {
    const dir = tmp();
    const validate = fakeValidate([failing]);
    const r = await repair(dir, written(), deps({ validate, suggestFix: fakeFix([{ diagnosis: 'script', explanation: 'x', step: save }]) }), { rounds: 2 });
    assert.equal(r.result, 'exhausted');
    assert.equal(r.ok, false);
    assert.equal(validate.calls.length, 2);
    assert.equal(r.blocker.class, 'script');
    assert.match(r.blocker.reason, /budget/);
    assert.equal(readJson(path.join(dir, 'repair.json')).result, 'exhausted');
  });

  test('scene-level issues go to one agent turn, answered by rule', async () => {
    const dir = tmp();
    const conv = written();
    conv.scenes[1].todo = 'find the list';
    const rep = [...passing, { scene: 'scene-02', step: '-', action: 'script', ok: false, error: 'to do: find the list' }];
    const a = agent([{ say: 'Fixed.', scenes: [{ index: 2, todo: '' }], done: true }]);
    const r = await repair(dir, conv, deps({ ask: a.ask, validate: fakeValidate([rep, passing]), suggestFix: fakeFix([]) }));
    assert.equal(r.result, 'passed');
    assert.equal(a.sent[0].input.kind, 'validation');
    assert.equal(a.sent[0].input.failures[0].scene, 2);
    assert.equal(readJson(path.join(dir, 'repair.json')).rounds[0].agentTurn, true);
  });
});

describe('autopilot', () => {
  test('explore, repair, finish: passed, the tour written, validated once after the last fix', async () => {
    const dir = tmp();
    const conv = Object.assign(newAutopilotConversation({ story, platform: 'app', env: 'local', stageName: 's' }), { name: 'TODO-9' });
    const a = agent([{ say: 'Written.', scenes: [
      { index: 1, title: 'Save a name', narration: 'AC1: we type a name and save it.', url: '/ok', steps: [fill, typo, shown] },
      { index: 2, title: 'Names are shown', narration: 'AC2: the saved name is listed.', steps: [{ verify: { role: 'listitem', name: 'Ann' } }] }],
      questions: [{ type: 'criterion-ambiguous', text: 'Listed where?', scene: 2, options: [{ value: 'in the list' }] }] }, { say: 'Done.', done: true }]);
    const validate = fakeValidate([failing, passing]);
    const stage = fakeStage();
    const r = await autopilot(dir, conv, deps({ ask: a.ask, stage, validate, suggestFix: fakeFix([{ diagnosis: 'script', explanation: 'x', step: save }]) }));
    assert.equal(r.schema, 'aft-autopilot/1');
    assert.equal(r.state, 'passed', JSON.stringify(r));
    assert.equal(r.rounds, 2);
    assert.equal(validate.calls.length, 2, 'finish reused the last validation');
    assert.equal(r.tour, path.join(dir, 'tour.json'));
    assert.equal(r.assumptions.length, 1);
    assert.equal(r.blocker, null);
    const tour = readJson(r.tour);
    assert.deepEqual(check('tour', tour), []);
    assert.equal(tour.draft, undefined);
    assert.equal(tour.needs, undefined);
    assert.ok(tour.scenes.every(s => !s.todo));
    assert.deepEqual(tour.scenes[0].steps[1], save);
    assert.equal(tour.review.assumptions[0].rule, 'criterion-ambiguous: the first option (the literal reading)');
    assert.deepEqual(tour.story.source, story.source);
    assert.equal(tour.story.project, 'TODO');
    assert.deepEqual(stage.ended, { keep: false });
    assert.equal(readConversation(dir).finished, true);
    assert.ok(conversationSchema(readConversation(dir)), JSON.stringify(conversationSchema.errors));
  });

  test('blocked: the stage is ended and the blocker returned', async () => {
    const dir = tmp();
    const conv = written();
    const rep = [{ scene: 'scene-01', step: 3, scriptStep: 3, action: 'verify', spec: shown, kind: 'check', ok: false, failure: 'criterion', error: 'expected "Saved Ann"' }];
    const stage = fakeStage();
    const r = await autopilot(dir, conv, deps({ ask: agent([{ say: 'ok', done: true }]).ask, stage, validate: fakeValidate([rep]), suggestFix: fakeFix([]) }));
    assert.equal(r.state, 'blocked');
    assert.equal(r.blocker.class, 'criterion');
    assert.deepEqual(stage.ended, { keep: false });
  });
});

describe('blockedTour', () => {
  test('slides only, schema-valid, with the failure screenshot', () => {
    const dir = tmp();
    const vdir = path.join(dir, 'validations', 'v1');
    fs.mkdirSync(path.join(vdir, 'screens'), { recursive: true });
    fs.writeFileSync(path.join(vdir, 'screens', 'failure.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    fs.writeFileSync(path.join(vdir, 'validation.json'), JSON.stringify({ review: { evidence: [{ id: 1, strength: 'strong' }, { id: 2, strength: 'failed' }] }, firstCause: { kind: 'network', method: 'POST', request: '/api/names?x=1', status: 500 } }));
    const result = { state: 'blocked', blocker: { class: 'app', scene: 2, step: 1, error: 'the app showed an error: Save failed', finding: 'fail|scene-02|verify|x', validation: vdir, screenshot: null, reason: 'the app showed an error' } };
    const tour = blockedTour(result, { story, platform: 'app', dir });
    assert.deepEqual(check('tour', tour), []);
    assert.ok(tour.scenes.every(s => s.slide && !s.steps));
    assert.equal(tour.scenes[0].slide.heading, 'TODO-9: blocked');
    assert.ok(fs.existsSync(path.join(dir, 'blocked', 'failure.png')));
    assert.ok(tour.scenes.some(s => s.slide.image === 'blocked/failure.png'));
    const what = tour.scenes.find(s => s.title === 'What failed');
    assert.ok(what.slide.bullets.some(b => /POST \/api\/names 500/.test(typeof b === 'string' ? b : b.text)));
    const table = tour.scenes.find(s => s.slide.table).slide.table;
    assert.equal(table.rows.length, 2);
    assert.equal(table.rows[1].tone, 'bad');
    assert.equal(tour.scenes.at(-1).title, 'Look next');
  });

  test('without a validation run: no image, still valid', () => {
    const tour = blockedTour({ state: 'blocked', blocker: { class: 'blocked', scene: null, step: null, error: 'Saving fails (POST /api/x 503)', reason: 'Saving fails (POST /api/x 503)' } }, { story: { id: 'X-1', title: 't' } });
    assert.deepEqual(check('tour', tour), []);
    assert.ok(!tour.scenes.some(s => s.slide.image));
  });
});

describe('converse changes', () => {
  test('draftTour with assumptions, story source and project is a valid tour', () => {
    const conv = written();
    conv.assumptions = [{ id: 'a1', kind: 'criterion-ambiguous', text: 'Shown where?', answer: 'in the list', rule: 'criterion-ambiguous: the first option (the literal reading)', criterion: 2, scene: 2, by: 'autopilot' }];
    const tour = draftTour(conv, {});
    assert.deepEqual(check('tour', tour), []);
    assert.equal(tour.review.assumptions[0].answer, 'in the list');
    assert.equal(tour.story.source.kind, 'jira');
    assert.equal(tour.story.project, 'TODO');
  });

  test('the person-mode system prompt has no autopilot rules', () => {
    assert.ok(!system(newConversation({ story, stageName: 's' })).includes(AUTOPILOT_RULES));
    assert.ok(!system().includes(AUTOPILOT_RULES));
    assert.ok(system(newAutopilotConversation({ story, stageName: 's' })).includes(AUTOPILOT_RULES));
    assert.ok(system({ autopilot: true }, 'CUSTOM RULES').endsWith('CUSTOM RULES'));
  });

  test('suggestFix with an injected ask', async () => {
    const runDir = tmp(), outDir = tmp();
    const tourFile = path.join(runDir, 'x.tour.json');
    fs.writeFileSync(tourFile, JSON.stringify({ name: 'x', scenes: [{ title: 'S', narration: 'n', steps: [fill, typo] }] }));
    fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({ input: [tourFile] }));
    fs.writeFileSync(path.join(runDir, 'validation.json'), JSON.stringify({ report: [ok('scene-01', 1), fail('scene-01', 2, typo)],
      review: { findings: [{ id: 'fail|scene-01|click|"Svae"', kind: 'failure', scene: 'scene-01', step: 2, scriptStep: 2, detail: 'Target not found' }] } }));
    const asked = [];
    const ask = async a => { asked.push(a); return { diagnosis: 'script', explanation: 'The button is "Save".', step: save }; };
    const r = await suggestFix({ runDir, finding: 'fail|scene-01|click|"Svae"', outDir, ask });
    assert.equal(asked.length, 1);
    assert.match(asked[0].system, /review a failed step/);
    assert.equal(JSON.parse(asked[0].input).failing.stepInScene, 2);
    assert.deepEqual(r.step, save);
    assert.deepEqual(r.before, typo);
    assert.equal(r.scene, 1);
    assert.equal(r.index, 2);
    assert.ok(fs.existsSync(path.join(outDir, 'suggest-fix.json')));
  });
});
