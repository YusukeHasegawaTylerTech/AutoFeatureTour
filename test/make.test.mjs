// aft make (src/make.mjs): the pipeline with its stories, autopilot and record helpers stubbed (unit tier); then the
// real CLI end to end on a static fixture app (test/fixture/make/) with a scripted agent (AFT_FAKE_AGENT), scripted
// fixes (AFT_FAKE_FIX) and recorded Jira responses (AFT_JIRA_FIXTURES): never a real Jira, never a real Claude.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { newConversation } from '../src/converse.mjs';
import { CLASSES, Failure } from '../src/failures.mjs';
import { blockerClass, makeInput, MAKE_SCHEMA, passThrough, recordArgv, runHeal, runMake, storyName } from '../src/make.mjs';
import { check } from '../src/schema.mjs';
import { e2e } from './tier.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(root, 'test', 'fixture', 'make');
const tmp = (p = 'aft-make-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const PRODUCTION = /^(prod|production|live)(\b|[-_])/i;
class UsageError extends Error {}

const STORY_TEXT = 'FIX-9 "Save a name"\nAcceptance criteria:\n- A saved name is confirmed.\n';

/** parseRef per the shared contract (src/stories.mjs is another task's): key, URL, '-', a file, else text. */
function parseRef(arg) {
  if (/^[A-Z][A-Z0-9]+-\d+$/.test(arg)) return { kind: 'jira', key: arg };
  const m = /\/browse\/([A-Z][A-Z0-9]+-\d+)|[?&]selectedIssue=([A-Z][A-Z0-9]+-\d+)/.exec(arg);
  if (/^https?:\/\//.test(arg) && m) return { kind: 'jira', key: m[1] ?? m[2], url: arg };
  if (arg === '-') return { kind: 'stdin' };
  if (fs.existsSync(arg)) return { kind: 'file', file: arg };
  return { kind: 'text', text: arg };
}

/**
 * Helpers as src/cli.mjs passes them, with every outside effect stubbed: stories (no Jira), autopilot (no agent),
 * spawnCli (no aft run). calls: what each was called with; phases: make.json at each change.
 */
function harness({ state = 'passed', blocker = null, platformEnv = 'local', needsLogin = false, interactive = false, recordCode = 0, story = {} } = {}) {
  const calls = { parseRef: [], read: [], resolve: [], publish: [], spawn: [], autopilot: [], withRun: [], ended: 0 };
  const phases = [];
  const base = tmp();
  const platDir = path.join(base, 'platforms', 'fix');
  fs.mkdirSync(platDir, { recursive: true });
  fs.writeFileSync(path.join(platDir, 'environments.json'), JSON.stringify({ default: 'local', local: { baseUrl: 'http://localhost:1/' } }));
  const stories = {
    parseRef: a => { calls.parseRef.push(a); return parseRef(a); },
    jiraConfig: env => { if (!env.JIRA_BASE_URL) throw Object.assign(new Error('JIRA_BASE_URL, JIRA_EMAIL, JIRA_TOKEN are not set'), { usage: true }); return { baseUrl: env.JIRA_BASE_URL }; },
    readStoryInput: async (arg, opts) => {
      let text = opts.text;
      if (arg === '-') text = await new Promise(ok => { let s = ''; opts.stdin.on('data', d => { s += d; }); opts.stdin.on('end', () => ok(s)); });
      calls.read.push({ arg, text, dir: opts.dir });
      const key = arg && parseRef(arg).kind === 'jira' ? parseRef(arg).key : null;
      return { id: key ?? 'FIX-9', title: 'Save a name', text: text ?? 'from Jira', acceptanceCriteria: ['A saved name is confirmed.'], project: 'FIX',
        source: key ? { kind: 'jira', key } : { kind: arg === '-' ? 'stdin' : arg ? 'file' : 'text' }, attachments: [], links: [], ...story };
    },
    resolvePlatform: async o => { calls.resolve.push(o); return { name: 'fix', env: platformEnv, dir: platDir, created: false, reason: 'project', needsLogin }; },
    publish: async o => { calls.publish.push(o); return { commentId: '1', attachmentId: '2', url: 'https://jira.example.test/browse/FIX-1' }; },
    fakeOrGlobalFetch: () => async () => { throw new Error('no network in tests'); },
  };
  const autopilot = {
    AUTOPILOT_RULES: 'rules',
    newAutopilotConversation: o => ({ ...newConversation(o), autopilot: true, assumptions: [] }),
    autopilot: async (dir, conv, deps, opts) => {
      calls.autopilot.push({ dir, opts, rules: deps.rules, hasFix: typeof deps.suggestFix === 'function' });
      deps.progress({ phase: 'exploring', turn: 1, message: 'turn 1' });
      deps.progress({ phase: 'repairing', round: 1, rounds: opts.rounds, message: 'round 1/4' });
      deps.progress({ phase: 'finishing', message: 'finishing' });
      const val = path.join(dir, 'validations', 'v1');
      fs.mkdirSync(val, { recursive: true });
      fs.writeFileSync(path.join(val, 'validation.json'), JSON.stringify({ review: { verdict: 'failed' } }));
      return { schema: 'aft-autopilot/1', state, tour: path.join(dir, 'tour.json'), repair: path.join(dir, 'repair.json'), rounds: 1,
        assumptions: [{ id: 'a1', kind: 'criterion-ambiguous', text: 'Which confirmation?', answer: 'the literal one', rule: 'first option', by: 'autopilot' }],
        blocker: blocker ? { validation: val, screenshot: null, scene: 'scene-01', step: 3, error: 'AC1 NOT MET', reason: 'the check failed', finding: 'fail|scene-01|verify|x', ...blocker } : null };
    },
    blockedTour: (result, { story: s }) => ({ name: `${s.id}-blocked`, style: 'explainer', scenes: [{ title: `${s.id}: blocked`, narration: 'It is blocked.', slide: { heading: `${s.id}: blocked` } }] }),
  };
  const stage = { ensure: async () => ({ state: 'staged' }), alive: () => true, end: async () => { calls.ended++; return null; }, call: async () => ({}), redo: async () => ({}) };
  const h = {
    UsageError, Failure, PRODUCTION, log: () => {}, json: true, toolRoot: base, envOf: a => a.target ?? a.env,
    stderr: { write: s => { calls.stderr = (calls.stderr ?? '') + s; } },
    withRun: async (name, args, command, fn) => {
      const dir = path.join(base, 'out', name, `run-${calls.withRun.length + 1}`);
      fs.mkdirSync(dir, { recursive: true });
      calls.withRun.push({ name, command, dir });
      return { runDir: dir, ...(await fn(dir)) };
    },
    conversationDeps: () => ({ ask: async () => ({ output: {} }), stage, validate: async () => ({}), suggestFix: async () => ({}), log: () => {} }),
    appSettings: () => ({ cfg: { login: fs.existsSync(path.join(platDir, 'login.json')) ? { role: 'user', steps: [] } : null }, authFile: () => path.join(base, 'auth', 'fix', 'local', 'user.json'), platform: { name: 'fix', dir: platDir } }),
    discoverApp: async () => null, platformParts: () => ({ fragments: [], fixtures: [] }),
    modules: { stories, autopilot },
    env: { JIRA_BASE_URL: 'https://jira.example.test' },
    interactive,
    onPhase: m => phases.push(m),
    spawnCli: async (argv, o = {}) => {
      calls.spawn.push({ argv, interactive: !!o.interactive });
      if (argv[0] === 'login') { const f = path.join(base, 'auth', 'fix', 'local', 'user.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{}'); return { code: 0, doc: null }; }
      const rec = path.join(base, 'out', 'rec', `r${calls.spawn.length}`);
      fs.mkdirSync(rec, { recursive: true });
      fs.writeFileSync(path.join(rec, 'report.json'), JSON.stringify({ review: { verdict: 'passed', label: 'PASSED' } }));
      return recordCode === 0 ? { code: 0, doc: { ok: true, runDir: rec, data: { video: path.join(rec, 'tour.mp4') } } }
        : { code: recordCode, doc: { ok: false, class: 'tooling', runDir: rec, error: { message: 'ffmpeg failed' } } };
    },
  };
  return { h, calls, phases, base, platDir };
}

describe('aft make: arguments', () => {
  test('a key, a URL, a file, "-" or --text; one of them, once', () => {
    assert.deepEqual(makeInput({ _: ['make', 'RMS-6795'] }, UsageError), { ref: 'RMS-6795', text: null });
    assert.deepEqual(makeInput({ _: ['make'], text: 'APP-1 story' }, UsageError), { ref: null, text: 'APP-1 story' });
    assert.throws(() => makeInput({ _: ['make'] }, UsageError), /Usage: aft make/);
    assert.throws(() => makeInput({ _: ['make', 'X-1'], text: 'y' }, UsageError), /once/);
    assert.throws(() => makeInput({ _: ['make'], text: true }, UsageError), /--text needs/);
    const dir = tmp();
    const file = path.join(dir, 'story.md');
    fs.writeFileSync(file, STORY_TEXT);
    assert.equal(storyName(parseRef('RMS-6795')), 'RMS-6795');
    assert.equal(storyName(parseRef('https://x.atlassian.net/browse/RMS-12')), 'RMS-12');
    assert.equal(storyName(parseRef('https://x.atlassian.net/jira/software/projects/RMS/boards/1?selectedIssue=RMS-13')), 'RMS-13');
    assert.equal(storyName(parseRef(file)), 'FIX-9', 'the id in the file');
    assert.equal(storyName({ kind: 'stdin' }, STORY_TEXT), 'FIX-9');
    assert.equal(storyName({ kind: 'text', text: 'no id here' }), 'story');
  });

  test('each kind reaches readStoryInput as the contract says', async () => {
    const dir = tmp();
    const file = path.join(dir, 'story.md');
    fs.writeFileSync(file, STORY_TEXT);
    for (const [args, want] of [
      [{ _: ['make', 'FIX-1'] }, { arg: 'FIX-1', name: 'FIX-1' }],
      [{ _: ['make', 'https://jira.example.test/browse/FIX-2'] }, { arg: 'https://jira.example.test/browse/FIX-2', name: 'FIX-2' }],
      [{ _: ['make', file] }, { arg: file, name: 'FIX-9' }],
      [{ _: ['make'], text: STORY_TEXT }, { arg: null, text: STORY_TEXT, name: 'FIX-9' }],
    ]) {
      const { h, calls } = harness();
      await runMake(args, h);
      assert.equal(calls.read[0].arg, want.arg, JSON.stringify(args));
      if (want.text) assert.equal(calls.read[0].text, want.text);
      assert.equal(calls.withRun[0].name, want.name);
      assert.equal(calls.withRun[0].command, 'make');
      assert.equal(calls.read[0].dir, calls.withRun[0].dir, 'the story is written into the make run folder');
      assert.match(calls.stderr, /^make: run folder .+/m);
    }
    const { h, calls } = harness();
    h.stdin = Readable.from([STORY_TEXT]);
    await runMake({ _: ['make', '-'] }, h);
    assert.equal(calls.read[0].arg, '-');
    assert.equal(calls.read[0].text, STORY_TEXT, 'stdin is read once and handed on');
    assert.equal(calls.withRun[0].name, 'FIX-9');
  });

  test('pass-through: --look/--audience/--size/--speech/--voice only when given', async () => {
    assert.deepEqual(passThrough({}), []);
    assert.deepEqual(passThrough({ look: 'demo', size: 'balanced', audience: 'sales', speech: 'silent', voice: 'zira', rounds: 3, publish: true }),
      ['--look', 'demo', '--audience', 'sales', '--size', 'balanced', '--speech', 'silent', '--voice', 'zira']);
    assert.deepEqual(passThrough({ look: true }), ['--look']);
    assert.deepEqual(recordArgv('/x/tour.json', { look: 'demo' }), ['run', '/x/tour.json', '--look', 'demo']);
    let { h, calls } = harness();
    await runMake({ _: ['make', 'FIX-1'] }, h);
    assert.deepEqual(calls.spawn[0].argv, ['run', path.join(calls.withRun[0].dir, 'tour.json')], 'nothing added that was not given');
    ({ h, calls } = harness());
    await runMake({ _: ['make', 'FIX-1'], look: 'demo', audience: 'sales', size: 'balanced', speech: 'silent' }, h);
    assert.deepEqual(calls.spawn[0].argv.slice(2), ['--look', 'demo', '--audience', 'sales', '--size', 'balanced', '--speech', 'silent']);
  });
});

describe('aft make: rules', () => {
  test('production is refused, given or resolved', async () => {
    let { h, calls } = harness();
    await assert.rejects(runMake({ _: ['make', 'FIX-1'], target: 'production' }, h), e => e instanceof UsageError && /not on "production"/.test(e.message));
    assert.equal(calls.withRun.length, 0, 'refused before a run folder exists');
    ({ h, calls } = harness({ platformEnv: 'live-eu' }));
    await assert.rejects(runMake({ _: ['make', 'FIX-1'] }, h), /not on "live-eu"/);
    assert.equal(calls.autopilot.length, 0);
    assert.equal(readJson(path.join(calls.withRun[0].dir, 'make.json')).phase, 'failed');
  });

  test('no --publish, no post; --publish posts once, with the record run\'s report and video', async () => {
    let { h, calls } = harness();
    const r = await runMake({ _: ['make', 'FIX-1'] }, h);
    assert.equal(calls.publish.length, 0);
    assert.equal(r.published, null);
    ({ h, calls } = harness());
    const p = await runMake({ _: ['make', 'FIX-1'], publish: true }, h);
    assert.equal(calls.publish.length, 1);
    assert.equal(calls.publish[0].key, 'FIX-1');
    assert.equal(calls.publish[0].report.review.verdict, 'passed');
    assert.match(calls.publish[0].video, /tour\.mp4$/);
    assert.equal(calls.publish[0].link, undefined, 'no link off the MCP HTTP server');
    assert.equal(p.published.commentId, '1');
    ({ h, calls } = harness());
    h.env = {};
    await assert.rejects(runMake({ _: ['make', 'FIX-1'], publish: true }, h), /--publish posts to the Jira issue: JIRA_BASE_URL/);
    ({ h, calls } = harness({ story: { id: null } }));
    await assert.rejects(runMake({ _: ['make'], text: 'no key at all\nAcceptance criteria:\n- it works well', publish: true }, h),
      e => e instanceof UsageError && /has no issue key/.test(e.message) && !calls.publish.length);
  });

  test('make.json: every phase written, in order; the result is the --json data', async () => {
    const { h, calls, phases } = harness();
    const r = await runMake({ _: ['make', 'FIX-1'], rounds: 3 }, h);
    const order = phases.map(p => p.phase).filter((p, i, a) => p !== a[i - 1]);
    assert.deepEqual(order, ['intake', 'platform', 'exploring', 'repairing', 'recording', 'done']);
    assert.equal(calls.autopilot[0].opts.rounds, 3);
    assert.equal(calls.autopilot[0].opts.maxTurns, 6);
    assert.equal(calls.autopilot[0].opts.start.kind, 'start', 'the first turn\'s input');
    assert.equal(calls.autopilot[0].rules, 'rules');
    assert.ok(calls.autopilot[0].hasFix, 'suggestFix comes with the conversation deps');
    const m = readJson(path.join(calls.withRun[0].dir, 'make.json'));
    assert.equal(m.schema, MAKE_SCHEMA);
    assert.deepEqual(m.story, { id: 'FIX-1', title: 'Save a name', criteria: ['A saved name is confirmed.'] });
    assert.equal(m.platform, 'fix');
    assert.equal(m.env, 'local');
    assert.equal(m.round, 1);
    assert.equal(m.turn, 1);
    assert.equal(m.result.state, 'passed');
    assert.equal(m.result.verdict, 'passed');
    assert.ok(m.result.recordRun && m.result.recordRun !== calls.withRun[0].dir, 'recorded into a run folder of its own');
    assert.equal(m.result.assumptions[0].id, 'a1');
    for (const k of ['state', 'verdict', 'video', 'recordRun', 'tour', 'repair', 'assumptions', 'blocker', 'published']) assert.ok(k in r, k);
    assert.ok(fs.existsSync(path.join(calls.withRun[0].dir, 'conversation.json')));
    assert.deepEqual(check('tour', readJson(path.join(calls.withRun[0].dir, 'tour.json'))), [], 'the draft is a valid tour from the start');
  });

  test('blocked on a CRITERION: the blocked video is recorded, then exit 4', async () => {
    const { h, calls, phases } = harness({ state: 'blocked', blocker: { class: 'criterion' } });
    const err = await runMake({ _: ['make', 'FIX-1'] }, h).then(() => null, e => e);
    assert.ok(err instanceof Failure);
    assert.equal(err.failure, 'criterion');
    assert.equal(CLASSES[err.failure].exit, 4);
    const dir = calls.withRun[0].dir;
    assert.ok(fs.existsSync(path.join(dir, 'blocked.tour.json')));
    assert.deepEqual(calls.spawn[0].argv, ['run', path.join(dir, 'blocked.tour.json')]);
    assert.equal(phases.at(-1).phase, 'blocked');
    assert.equal(err.data.state, 'blocked');
    assert.equal(err.data.verdict, 'failed', 'the verdict of the validation that blocked it');
    assert.ok(err.data.video);
    assert.equal(blockerClass({ class: 'app' }), 'app');
    assert.equal(CLASSES[blockerClass({ class: 'script' })].exit, 2);
    assert.equal(CLASSES[blockerClass({ class: 'blocked' })].exit, 2);
  });

  test('a recording that fails is a failed make with its class', async () => {
    const { h, calls } = harness({ recordCode: 7 });
    const err = await runMake({ _: ['make', 'FIX-1'], publish: true }, h).then(() => null, e => e);
    assert.equal(err.failure, 'tooling');
    assert.equal(err.data.state, 'failed');
    assert.equal(calls.publish.length, 0, 'nothing posted for a failed recording');
    assert.equal(readJson(path.join(calls.withRun[0].dir, 'make.json')).phase, 'failed');
  });

  test('sign-in: without a terminal, LOGIN (exit 6) with the exact command; with one, aft login --manual once', async () => {
    let { h, calls, platDir } = harness({ needsLogin: true, interactive: false });
    const err = await runMake({ _: ['make', 'FIX-1'] }, h).then(() => null, e => e);
    assert.equal(err.failure, 'login');
    assert.equal(CLASSES.login.exit, 6);
    assert.match(err.message, /aft login --platform fix --target local --manual/);
    assert.equal(calls.autopilot.length, 0);
    const login = readJson(path.join(platDir, 'login.json'));
    assert.deepEqual(login.roles, { user: { steps: [] } }, 'a role with no steps, so runs load the login saved by hand');
    assert.deepEqual(check('login', login), []);
    ({ h, calls } = harness({ needsLogin: true, interactive: true }));
    await runMake({ _: ['make', 'FIX-1'] }, h);
    assert.deepEqual(calls.spawn[0], { argv: ['login', '--platform', 'fix', '--target', 'local', '--manual'], interactive: true });
    assert.equal(calls.autopilot.length, 1);
  });
});

describe('aft heal', () => {
  test('--apply calls applyHeals with write: true; without, the plan', async () => {
    const dir = tmp();
    const seen = [];
    const heal = {
      healPlan: async d => { seen.push(['plan', d]); return { tourFile: 'x.tour.json', heals: [{ scene: 'scene-01', step: 2, scriptStep: 2, from: 'Svae', to: { role: 'button', name: 'Save' }, via: 'suggest', fragment: null, applicable: true }] }; },
      applyHeals: async (d, o) => { seen.push(['apply', d, o]); return { tourFile: 'x.tour.json', applied: [1], skipped: [], heals: [] }; },
    };
    const h = { UsageError, json: true, modules: { heal } };
    await runHeal({ _: ['heal', dir], apply: true }, h);
    assert.deepEqual(seen[0], ['apply', path.resolve(dir), { write: true }]);
    const plan = await runHeal({ _: ['heal', dir] }, h);
    assert.equal(seen[1][0], 'plan');
    assert.equal(plan.heals.length, 1);
    await assert.rejects(runHeal({ _: ['heal'] }, h), /Usage: aft heal/);
  });
});

// ---- The real CLI on the fixture app ---------------------------------------------------------------------------------

/** Serves test/fixture/make/app/ on a free port. */
function serveApp() {
  return new Promise(ok => {
    const server = http.createServer((req, res) => {
      const p = new URL(req.url, 'http://x').pathname.replace(/^\/$/, '/index.html');
      const f = path.join(fixtures, 'app', path.normalize(p).replace(/^[\\/]+/, ''));
      if (!f.startsWith(path.join(fixtures, 'app')) || !fs.existsSync(f)) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(fs.readFileSync(f));
    });
    server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
}

function cli(args, env) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(root, 'src', 'cli.mjs'), ...args, '--json'], { windowsHide: true, cwd: root, env: { ...process.env, MSYS_NO_PATHCONV: '1', ...env } });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('exit', code => { let doc = null; try { doc = JSON.parse(out); } catch { /* below */ } resolve({ code, doc, err }); });
  });
}

const fill = { fill: 'Name', text: 'Ann' };
const save = { click: { role: 'button', name: 'Save' } };

describe('aft make (fixture app, scripted agent, recorded Jira)', e2e({ timeout: 900000 }), () => {
  let app;
  before(async () => { app = await serveApp(); });
  after(() => app?.close());

  /** A temp checkout's data: platforms/fixapp ("projects": ["FIX"]), the agent's replies, the fixes, a copy of the Jira responses. */
  function setup({ replies, fixes = [] }) {
    const base = tmp('aft-make-e2e-');
    const p = path.join(base, 'platforms', 'fixapp');
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, 'platform.json'), JSON.stringify({ projects: ['FIX'], timeouts: { action: 4000, verify: 4000, navigation: 30000, optional: 1000 }, retries: 0, ignore: ['favicon'] }));
    fs.writeFileSync(path.join(p, 'environments.json'), JSON.stringify({ default: 'local', local: { baseUrl: `${app.url}/` } }));
    fs.writeFileSync(path.join(base, 'replies.json'), JSON.stringify(replies));
    fs.writeFileSync(path.join(base, 'fixes.json'), JSON.stringify(fixes));
    fs.copyFileSync(path.join(fixtures, 'jira.json'), path.join(base, 'jira.json'));
    return { base, env: { AFT_OUT_DIR: path.join(base, 'out'), AFT_PLATFORMS: path.join(base, 'platforms'), AFT_FAKE_AGENT: path.join(base, 'replies.json'),
      AFT_FAKE_FIX: path.join(base, 'fixes.json'), AFT_JIRA_FIXTURES: path.join(base, 'jira.json'),
      JIRA_BASE_URL: 'https://jira.example.test', JIRA_EMAIL: 'bot@example.test', JIRA_TOKEN: 'test-token' } };
  }
  /** The agent tries the steps on `tryUrl`, then writes them into scene 1 (url index.html) and is done. */
  const agentWrites = (steps, tryUrl = 'index.html') => [
    { say: 'Trying it.', probes: [{ kind: 'tryStep', url: tryUrl, steps, scene: 1 }] },
    { say: 'Scene 1 works.', scenes: [{ index: 1, title: 'Save a name', narration: 'AC1: we type a name, save it, and the page confirms it.', url: 'index.html', steps }], done: true },
  ];

  test('aft make FIX-1 passes with a video; --publish writes only to the .posted.jsonl', async () => {
    const { base, env } = setup({ replies: agentWrites([fill, save, { verify: { text: 'Saved Ann' } }]) });
    const r = await cli(['make', 'FIX-1', '--speech', 'silent', '--publish'], env);
    assert.equal(r.code, 0, r.err.slice(-4000));
    const d = r.doc.data;
    assert.equal(d.state, 'passed');
    assert.ok(d.video && fs.existsSync(d.video), 'a video');
    assert.notEqual(path.resolve(d.recordRun), path.resolve(r.doc.runDir), 'recorded into its own run folder');
    const m = readJson(path.join(r.doc.runDir, 'make.json'));
    assert.equal(m.phase, 'done');
    assert.equal(m.platform, 'fixapp');
    for (const f of ['story.json', 'story.md', 'conversation.json', 'tour.json', 'repair.json']) assert.ok(fs.existsSync(path.join(r.doc.runDir, f)), f);
    assert.match(r.err, /make: run folder /);
    const posted = fs.readFileSync(path.join(base, 'jira.json.posted.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(posted.every(p => p.method === 'POST' && p.path.startsWith('/rest/api/3/issue/FIX-1/')));
    assert.ok(posted.some(p => p.path === '/rest/api/3/issue/FIX-1/comment'));
    assert.ok(d.published);
  });

  test('a broken first step is fixed by one repair round (repair.json)', async () => {
    const broken = { fill: { css: '#who' }, text: 'Ann' };   // the field's id on the page the agent saw (?variant=old)
    const { env } = setup({ replies: agentWrites([broken, save], 'index.html?variant=old'),
      fixes: [{ diagnosis: 'script', explanation: 'The field is labelled "Name".', step: fill }] });
    const r = await cli(['make', 'FIX-1', '--speech', 'silent'], env);
    assert.equal(r.code, 0, r.err.slice(-4000));
    const repair = readJson(path.join(r.doc.runDir, 'repair.json'));
    assert.equal(repair.schema, 'aft-repair/1');
    assert.ok(repair.rounds?.length >= 1, 'at least one repair round');
    const tour = readJson(path.join(r.doc.runDir, 'tour.json'));
    assert.notDeepEqual(tour.scenes[0].steps[0], broken, 'the broken step was replaced');
    assert.ok(fs.existsSync(r.doc.data.video));
  });

  test('a check that can\'t pass ends blocked: exit 4, a blocked video, the check unchanged', async () => {
    const verify = { verify: { text: 'Saved Bob' } };   // true on the page the agent saw, false on the real one
    const { env } = setup({ replies: agentWrites([fill, save, verify], 'index.html?variant=old'),
      fixes: [{ diagnosis: 'script', explanation: 'Match what is shown.', step: { verify: { text: 'Saved Ann' } } }] });
    const r = await cli(['make', 'FIX-1', '--speech', 'silent'], env);
    assert.equal(r.code, 4, r.err.slice(-4000));
    assert.equal(r.doc.class, 'criterion');
    const d = r.doc.data;
    assert.equal(d.state, 'blocked');
    assert.equal(d.blocker.class, 'criterion');
    assert.ok(d.video && fs.existsSync(d.video), 'the blocked video');
    assert.ok(fs.existsSync(path.join(r.doc.runDir, 'blocked.tour.json')));
    const tour = readJson(path.join(r.doc.runDir, 'tour.json'));
    assert.deepEqual(tour.scenes[0].steps.at(-1), verify, 'the check is never weakened');
    assert.equal(readJson(path.join(r.doc.runDir, 'make.json')).phase, 'blocked');
  });
});
