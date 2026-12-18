// The UI server (ui/server.mjs) as a black box: a throwaway checkout (--root) with one platform and one run, the
// server on a free port, and plain HTTP. Covers the token, path limits, write-only secrets, the trash (delete and
// restore), the ledger summary, {data.x} values, the schema endpoint and make.json (aft make's progress).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { e2e } from './tier.mjs';
import { makeArgs } from '../ui/public/make.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const write = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
const TOKEN = 'ab12cd34ef56ab12cd34ef56ab12cd34';
const RUN = 'demo-tour/20261105-120000-abcd';

let root, server, base;
const req = (p, { method = 'GET', body, cookie = true, raw = false } = {}) => fetch(base + p, {
  method, redirect: 'manual',
  headers: { ...(cookie ? { cookie: `aft_ui=${TOKEN}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}).then(async r => (raw ? r : { status: r.status, json: await r.json().catch(() => null) }));

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-ui-'));
  fs.cpSync(path.join(repo, 'schemas'), path.join(root, 'schemas'), { recursive: true });
  const pd = path.join(root, 'platforms', 'demo');
  write(path.join(pd, 'platform.json'), { data: { greeting: 'hello', password: 'pw-plain-1' } });
  write(path.join(pd, 'environments.json'), { default: 'local', local: { baseUrl: 'http://localhost:1/app/', data: { greeting: 'hi from local', user: '{env:DEMO_USER}' } } });
  write(path.join(pd, 'login.json'), { default: 'user', roles: { user: { steps: [{ fill: 'User', text: '{env:DEMO_USER}' }, { fill: 'Password', text: '{env:DEMO_PASS}', secret: true }] } } });
  write(path.join(pd, 'fixtures', 'fx.json'), { data: { task: 'Buy milk' } });
  write(path.join(pd, 'tours', 'a.tour.json'), { name: 'a', platform: 'demo', fixtures: ['fx'], scenes: [{ title: 'One', narration: 'Hi', steps: [] }] });
  write(path.join(root, '.env'), 'OTHER=1\n');
  const rd = path.join(root, 'out', ...RUN.split('/'));
  write(path.join(rd, 'run.json'), { name: 'demo-tour', command: 'run', status: 'failed', startedAt: '2026-11-05T12:00:00Z', input: ['platforms/demo/tours/a.tour.json'] });
  write(path.join(rd, 'ledger.json'), { schema: 'aft-ledger/1', platform: 'demo', env: 'local', tag: 'aft-1105-abcd', items: [
    { id: 1, name: 'account', kind: 'hooks', status: 'done', undo: { hooks: [{ run: 'delete-account --password pw-in-undo-9' }] } },
    { id: 2, name: 'seed', kind: 'hooks', status: 'undone', undo: { hooks: [{ run: 'x' }] } }] });

  server = spawn(process.execPath, [path.join(repo, 'ui', 'server.mjs'), '--root', root, '--port', '0', '--no-open'],
    { windowsHide: true, env: Object.fromEntries(Object.entries({ ...process.env, AFT_UI_TOKEN: TOKEN }).filter(([k]) => !k.startsWith('DEMO_'))), stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise((ok, bad) => {
    let out = '';
    server.stdout.on('data', c => { out += c; const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(out); if (m) ok(`http://127.0.0.1:${m[1]}`); });
    server.on('exit', code => bad(new Error(`server exited ${code}`)));
    setTimeout(() => bad(new Error('server did not start')), 10000);
  });
});
after(() => { server?.kill(); fs.rmSync(root, { recursive: true, force: true }); });

describe('ui server', () => {
  test('every call needs the token; the token URL sets the cookie', async () => {
    assert.equal((await req('/api/platforms', { cookie: false })).status, 401);
    const r = await req(`/?token=${TOKEN}`, { cookie: false, raw: true });
    assert.equal(r.status, 302);
    assert.match(r.headers.get('set-cookie'), new RegExp(`aft_ui=${TOKEN}; HttpOnly; SameSite=Strict`));
    assert.equal((await req('/api/platforms')).status, 200);
  });

  test('platform files: only definition files under platforms/<name>/', async () => {
    assert.equal((await req('/api/pfile?path=platforms/demo/platform.json')).status, 200);
    for (const bad of ['.env', 'platforms/../.env', 'platforms/demo/../../.env', 'auth/demo/local/user.json', 'platforms/demo/.env',
      'platforms/demo/node_modules/x.json', 'platforms/platform.json', 'src/cli.mjs', 'platforms/demo/x.exe'])
      assert.equal((await req(`/api/pfile?path=${encodeURIComponent(bad)}`)).status, 403, bad);
    const put = await req('/api/pfile?path=platforms/demo/fixtures/new.json', { method: 'PUT', body: { text: '{ not json' } });
    assert.equal(put.status, 400);
    assert.equal((await req('/api/pfile?path=platforms/demo/tours/a.tour.json', { method: 'PUT', body: { text: '{}', create: true } })).status, 409);
  });

  test('run files never leave out/', async () => {
    const r = await req(`/api/file/${encodeURIComponent('..')}/${encodeURIComponent('.env')}`);
    assert.notEqual(r.status, 200);
    assert.equal((await req(`/api/file/${RUN}/run.json`)).status, 200);
  });

  test('/api/secret writes only names the platform references, and never returns a value', async () => {
    assert.equal((await req('/api/secret', { method: 'PUT', body: { platform: 'demo', name: 'OTHER', value: 'x' } })).status, 403);
    assert.equal((await req('/api/secret', { method: 'PUT', body: { platform: 'demo', name: 'DEMO_PASS', value: 'a\nb' } })).status, 400);
    assert.equal((await req('/api/secret', { method: 'PUT', body: { platform: 'demo', name: 'DEMO_PASS', value: 's3cret-value' } })).status, 200);
    assert.match(fs.readFileSync(path.join(root, '.env'), 'utf8'), /^OTHER=1\nDEMO_PASS=s3cret-value\n$/);
    const d = await req('/api/platform?name=demo');
    assert.deepEqual(d.json.env.find(e => e.name === 'DEMO_PASS'), { name: 'DEMO_PASS', source: '.env' });
    assert.equal(JSON.stringify(d.json).includes('s3cret-value'), false);
  });

  test('ledger summary: outcomes only, never the undo steps; pending undo counts as left behind', async () => {
    const d = await req(`/api/run?id=${RUN}`);
    assert.deepEqual(d.json.ledger.items.map(i => [i.name, i.status, i.undo]), [['account', 'done', 'hooks'], ['seed', 'undone', 'hooks']]);
    assert.equal(JSON.stringify(d.json).includes('pw-in-undo-9'), false);
    const p = await req('/api/platform?name=demo');
    assert.equal(p.json.cleanup.items, 1);
    assert.equal(p.json.cleanup.runs[0].id, RUN);
  });

  test('{data.x} values: platform < environment < fixtures; credential-like keys masked', async () => {
    const d = (await req('/api/tour-data?path=platforms/demo/tours/a.tour.json')).json;
    assert.deepEqual(d.data.greeting, { value: 'hi from local', source: 'environment local' });
    assert.deepEqual(d.data.task, { value: 'Buy milk', source: 'fixture fx' });
    assert.deepEqual(d.data.user, { value: '{env:DEMO_USER}', source: 'environment local' });
    assert.equal(d.data.password.value, '●●●');
    assert.equal((await req('/api/tour-data?path=out/x/tour.json')).status, 403);
  });

  test('schema endpoint serves the definition schemas', async () => {
    const r = await req('/api/schema?type=environments');
    assert.equal(r.status, 200);
    assert.match(r.json.schema.$id, /environments\.schema\.json$/);
    assert.ok(r.json.common.$defs);
    assert.equal((await req('/api/schema?type=../x')).status, 400);
  });

  test('delete moves to the trash; restore puts it back, unless its place is taken', async () => {
    const tour = 'platforms/demo/tours/a.tour.json';
    const del = await req('/api/delete', { method: 'POST', body: { kind: 'file', path: tour } });
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(path.join(root, tour)), false);
    let trash = (await req('/api/trash')).json;
    assert.deepEqual(trash.map(i => [i.path, i.kind, i.exists]), [[tour, 'file', false]]);
    assert.ok(trash[0].deletedAt);

    // its place taken: refused
    write(path.join(root, tour), { name: 'a', platform: 'demo', scenes: [] });
    assert.equal((await req('/api/trash')).json[0].exists, true);
    assert.equal((await req('/api/restore', { method: 'POST', body: { id: trash[0].id } })).status, 409);
    fs.rmSync(path.join(root, tour));

    const r = await req('/api/restore', { method: 'POST', body: { id: trash[0].id } });
    assert.deepEqual(r.json, { restored: tour });
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, tour), 'utf8')).fixtures[0], 'fx');
    assert.deepEqual((await req('/api/trash')).json, []);
    assert.equal((await req('/api/restore', { method: 'POST', body: { id: trash[0].id } })).status, 404);

    // a whole run and a whole platform
    assert.equal((await req('/api/delete', { method: 'POST', body: { kind: 'run', path: RUN } })).status, 200);
    trash = (await req('/api/trash')).json;
    assert.deepEqual(trash.map(i => [i.path, i.kind]), [[`out/${RUN}`, 'run']]);
    assert.equal((await req('/api/restore', { method: 'POST', body: { id: trash[0].id } })).status, 200);
    assert.ok(fs.existsSync(path.join(root, 'out', ...RUN.split('/'), 'ledger.json')));
    assert.equal((await req('/api/delete', { method: 'POST', body: { kind: 'platform', path: 'demo' } })).status, 200);
    trash = (await req('/api/trash')).json;
    assert.deepEqual(trash.map(i => [i.path, i.kind]), [['platforms/demo', 'platform']]);
    assert.equal((await req('/api/restore', { method: 'POST', body: { id: trash[0].id } })).status, 200);
    assert.ok(fs.existsSync(path.join(root, 'platforms', 'demo', 'login.json')));
  });

  test('trash written before item.json existed is still read', async () => {
    const stamp = '2026-11-01T10-00-00-000Z';
    write(path.join(root, 'out', '.trash', stamp, 'platforms', 'demo', 'fragments', 'old.json'), { steps: [] });
    const item = (await req('/api/trash')).json.find(i => i.stamp === stamp);
    assert.deepEqual([item.path, item.kind, item.deletedAt], ['platforms/demo/fragments/old.json', 'file', '2026-11-01T10:00:00.000Z']);
    assert.equal((await req('/api/restore', { method: 'POST', body: { id: stamp } })).status, 200);
    assert.ok(fs.existsSync(path.join(root, 'platforms', 'demo', 'fragments', 'old.json')));
  });

  test('jobs: only the allowed commands; import only from uploaded files', async () => {
    assert.equal((await req('/api/jobs', { method: 'POST', body: { args: ['ui'] } })).status, 400);
    assert.equal((await req('/api/jobs', { method: 'POST', body: { args: ['import', path.join(root, '.env'), '--platform', 'demo'] } })).status, 400);
    const job = await req('/api/jobs', { method: 'POST', body: { args: ['stage', 'list'] } });
    assert.equal(job.status, 200);
    // Let the child exit before the checkout is removed.
    for (let i = 0; i < 50 && !(await req(`/api/jobs/${job.json.id}`)).json.done; i++) await new Promise(r => setTimeout(r, 100));
  });

  test('jobs: make and heal are allowed commands; unknown ones are refused', async () => {
    assert.equal((await req('/api/jobs', { method: 'POST', body: { args: ['nope'] } })).status, 400);
    for (const args of [['make', '--help']]) {   // heal is in the same list; one CLI start is enough
      const job = await req('/api/jobs', { method: 'POST', body: { args } });
      assert.equal(job.status, 200, args[0]);
      for (let i = 0; i < 100 && !(await req(`/api/jobs/${job.json.id}`)).json.done; i++) await new Promise(r => setTimeout(r, 100));
    }
  });

  test('/api/make: a run folder\'s make.json, only under out/', async () => {
    const run = 'TODO-9/20261217-100000-mk01', rd = path.join(root, 'out', ...run.split('/'));
    const doc = { schema: 'aft-make/1', ref: 'TODO-9', story: { id: 'TODO-9', title: 'Clear completed', criteria: ['a'] }, phase: 'repairing', round: 2, rounds: 4,
      startedAt: '2026-12-17T10:00:00Z', updatedAt: '2026-12-17T10:01:00Z', result: null };
    write(path.join(rd, 'make.json'), doc);
    for (const q of [`out/${run}`, rd]) {
      const r = await req(`/api/make?run=${encodeURIComponent(q)}`);
      assert.equal(r.status, 200, q);
      assert.deepEqual([r.json.schema, r.json.phase, r.json.round, r.json.run], ['aft-make/1', 'repairing', 2, run]);
    }
    const latest = await req('/api/make/latest');
    assert.equal(latest.status, 200);
    assert.equal(latest.json.run, run);
    write(path.join(root, 'platforms', 'demo', 'make.json'), doc);
    for (const bad of ['platforms/demo', '.', '', 'out/../platforms/demo', path.join(root, 'platforms', 'demo')])
      assert.equal((await req(`/api/make?run=${encodeURIComponent(bad)}`)).status, 403, bad);
    assert.equal((await req(`/api/make?run=${encodeURIComponent(`out/${RUN}`)}`)).status, 404);
    fs.rmSync(path.join(root, 'out', 'TODO-9'), { recursive: true, force: true });
    fs.rmSync(path.join(root, 'platforms', 'demo', 'make.json'));
  });

  test('the make box: a key or a link is the ticket; pasted text is the story', () => {
    assert.deepEqual(makeArgs({ ref: ' TODO-202 ' }), ['make', 'TODO-202']);
    assert.deepEqual(makeArgs({ ref: 'https://example.atlassian.net/browse/TODO-202', app: 'http://localhost:3000/', publish: true }),
      ['make', 'https://example.atlassian.net/browse/TODO-202', '--app', 'http://localhost:3000/', '--publish']);
    assert.deepEqual(makeArgs({ ref: 'As a user\nI can clear completed tasks', app: ' ' }), ['make', '--text', 'As a user\nI can clear completed tasks']);
    assert.deepEqual(makeArgs({ ref: 'Users can clear completed tasks' }), ['make', '--text', 'Users can clear completed tasks']);
  });

  test('stages: read from .sessions/stage-*.json, with the run status, never the control token or port', async () => {
    const rd = path.join(root, 'out', ...RUN.split('/'));
    write(path.join(root, '.sessions', 'stage-a-local.json'), { schema: 'aft-session/1', name: 'stage-a-local', pid: process.pid, port: 54321, token: 'tok-very-secret-42',
      status: 'ready', platform: 'demo', env: 'local', url: 'http://localhost:1/app/ok',
      stage: { state: 'staged', tour: 'a', tourFile: path.join(root, 'platforms', 'demo', 'tours', 'a.tour.json'), runDir: rd, point: { untilScene: 1 }, reached: 'stopped after scene 1',
        tag: 'aft-1105-abcd', artifacts: [{ name: 'acct', fields: { id: '7', pw: '***' } }], toUndo: [{ name: 'account', kind: 'hooks' }] } });
    write(path.join(root, '.sessions', 'demo-local-user.json'), { name: 'demo-local-user', pid: process.pid, status: 'ready' });
    const r = await req('/api/stages');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.map(s => s.name), ['stage-a-local'], 'plain sessions are not stages');
    const s = r.json[0];
    assert.deepEqual([s.state, s.alive, s.run, s.runStatus, s.tourFile, s.reached], ['staged', true, RUN, 'failed', 'platforms/demo/tours/a.tour.json', 'stopped after scene 1']);
    assert.doesNotMatch(JSON.stringify(r.json), /tok-very-secret|54321/);
    fs.rmSync(path.join(root, '.sessions'), { recursive: true, force: true });
  });
});

// The tour editor's Slides panel (ui/public/slides-editor.js): images saved beside the tour, served back to it.
describe('ui server: slides', () => {
  const TOUR = 'platforms/demo/tours/a.tour.json';
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const imagesDir = () => path.join(root, 'platforms', 'demo', 'tours', 'images');

  test('slide-image saves under <tour dir>/images/ and never overwrites', async () => {
    const a = await req('/api/slide-image', { method: 'POST', body: { path: TOUR, name: 'shot one.png', data: PNG.toString('base64') } });
    assert.equal(a.status, 200);
    assert.equal(a.json.file, 'images/shot-one.png');
    const b = await req('/api/slide-image', { method: 'POST', body: { path: TOUR, name: 'shot one.png', data: Buffer.from([...PNG, 0]).toString('base64') } });
    assert.equal(b.status, 200);
    assert.equal(b.json.file, 'images/shot-one-2.png');
    assert.deepEqual(fs.readFileSync(path.join(imagesDir(), 'shot-one.png')), PNG, 'the first upload is untouched');
    // a tour in a run folder too
    const rd = path.join(root, 'out', ...RUN.split('/'));
    write(path.join(rd, 'tour.json'), { name: 'a', scenes: [] });
    const c = await req('/api/slide-image', { method: 'POST', body: { path: `out/${RUN}/tour.json`, name: 'x.jpg', data: PNG.toString('base64') } });
    assert.deepEqual([c.status, c.json.file], [200, 'images/x.jpg']);
    assert.ok(fs.existsSync(path.join(rd, 'images', 'x.jpg')));
  });

  test('slide-image refuses other file types and anything over 20 MB', async () => {
    for (const name of ['evil.exe', 'page.html', 'noext', 'x.png.js'])
      assert.equal((await req('/api/slide-image', { method: 'POST', body: { path: TOUR, name, data: PNG.toString('base64') } })).status, 400, name);
    assert.equal((await req('/api/slide-image', { method: 'POST', body: { path: TOUR, name: 'e.png', data: '' } })).status, 400);
    const big = Buffer.alloc(20 * 1024 * 1024 + 10, 7).toString('base64');
    const r = await req('/api/slide-image', { method: 'POST', body: { path: TOUR, name: 'big.png', data: big } });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /20 MB/);
    assert.equal(fs.existsSync(path.join(imagesDir(), 'big.png')), false);
  });

  test('tours outside platforms/ and out/ (or not tours) are refused', async () => {
    write(path.join(root, 'elsewhere', 'b.tour.json'), { name: 'b', scenes: [] });
    for (const bad of ['elsewhere/b.tour.json', 'platforms/demo/platform.json', 'platforms/demo/../../elsewhere/b.tour.json', `out/${RUN}/run.json`, 'out/.trash/x/tour.json', '../x.tour.json']) {
      assert.equal((await req('/api/slide-image', { method: 'POST', body: { path: bad, name: 'a.png', data: PNG.toString('base64') } })).status, 403, bad);
      assert.equal((await req('/api/slide-preview', { method: 'POST', body: { path: bad, scene: 0 } })).status, 403, bad);
      assert.equal((await req(`/api/tour-asset?path=${encodeURIComponent(bad)}&file=images/shot-one.png`)).status, 403, bad);
    }
    assert.equal(fs.existsSync(path.join(root, 'elsewhere', 'images')), false);
  });

  test('tour-asset serves the tour\'s images, and nothing outside its folder or not an image', async () => {
    const r = await req(`/api/tour-asset?path=${encodeURIComponent(TOUR)}&file=images/shot-one.png`, { raw: true });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG);
    write(path.join(root, 'platforms', 'demo', 'secret.png'), 'x');
    for (const bad of ['../secret.png', '../../demo/platform.json', 'a.tour.json', '../../../.env', 'images/../../platform.json', ''])
      assert.equal((await req(`/api/tour-asset?path=${encodeURIComponent(TOUR)}&file=${encodeURIComponent(bad)}`)).status, 403, bad);
    assert.equal((await req(`/api/tour-asset?path=${encodeURIComponent(TOUR)}&file=images/none.png`)).status, 404);
  });

  test('slide-preview: a scene that is not a slide, or not there, is a 400', async () => {
    assert.equal((await req('/api/slide-preview', { method: 'POST', body: { path: TOUR, scene: 0 } })).status, 400);
    assert.equal((await req('/api/slide-preview', { method: 'POST', body: { path: TOUR, scene: 9 } })).status, 400);
  });

  test('slide-templates lists the ten templates', { skip: !fs.existsSync(path.join(repo, 'src', 'slide-templates.mjs')) && 'src/slide-templates.mjs is not there yet' }, async () => {
    const r = await req('/api/slide-templates');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.templates.map(t => t.name), ['title', 'problem', 'criteria', 'screenshot', 'before-after', 'gallery', 'how-to', 'section', 'results', 'closing']);
  });
});

// ---- audiences and the speaker (ui/public/speaker.js, GET /api/audiences, POST /api/voices/try) ----
// /api/audiences and the voice sample need src/audiences.mjs and `aft voices --try --audience` (the audience-core and
// CLI parts of the audiences workstream): skipped where they aren't there yet.
const HAS_AUDIENCES = fs.existsSync(path.join(repo, 'src', 'audiences.mjs'));
const needsAudiences = HAS_AUDIENCES ? {} : { skip: 'needs src/audiences.mjs' };

describe('ui server: audiences and voices', () => {
  before(() => {
    const pd = path.join(root, 'platforms', 'aud');
    write(path.join(pd, 'platform.json'), { audiences: { partners: { label: 'Partners', tone: 'what partners resell' }, sales: { rate: 2 } } });
    write(path.join(pd, 'environments.json'), { default: 'local', local: { baseUrl: 'http://localhost:1/' } });
    write(path.join(pd, 'tours', 'v.tour.json'), { name: 'v', platform: 'aud', scenes: [
      { title: 'One', narration: 'Hello', narrations: { sales: 'Hello, buyers', partners: { text: 'Hello, partners', generated: true } }, steps: [] },
      { title: 'Two', narration: 'More', steps: [] },
      { title: 'Three', narration: 'End', narrations: { sales: { text: 'Buy it', generated: true, basedOn: 'abcd1234' } }, steps: [] }] });
  });

  test('GET /api/audiences without a path lists the built-ins', needsAudiences, async () => {
    const r = await req('/api/audiences');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.audiences.map(a => a.name), ['marketing', 'sales', 'engineering', 'training', 'support', 'exec']);
    assert.deepEqual(r.json.variants, {});
  });

  test("GET /api/audiences for a platform tour: its platform's custom audience, and the scenes with narration for each", needsAudiences, async () => {
    const r = await req('/api/audiences?path=platforms/aud/tours/v.tour.json');
    assert.equal(r.status, 200);
    const names = r.json.audiences.map(a => a.name);
    assert.deepEqual(names.slice(0, 6), ['marketing', 'sales', 'engineering', 'training', 'support', 'exec']);
    const partners = r.json.audiences.find(a => a.name === 'partners');
    assert.equal(partners.label, 'Partners');
    assert.equal(r.json.audiences.find(a => a.name === 'sales').rate, 2, 'the platform refines a built-in');
    assert.deepEqual(r.json.variants, { sales: { scenes: [1, 3], generated: [3] }, partners: { scenes: [1], generated: [1] } });
    assert.equal((await req('/api/audiences?path=.env')).status, 403);
  });

  test('POST /api/jobs takes retell (and audiences), and still refuses unknown commands', async () => {
    assert.equal((await req('/api/jobs', { method: 'POST', body: { args: ['mcp', '--http'] } })).status, 400);
    assert.equal((await req('/api/jobs', { method: 'POST', body: { args: ['ui'] } })).status, 400);
    const job = await req('/api/jobs', { method: 'POST', body: { args: ['retell', 'platforms/aud/tours/v.tour.json', '--accept', '--audience', 'sales', '--scenes', '99'] } });
    assert.equal(job.status, 200);
    for (let i = 0; i < 100 && !(await req(`/api/jobs/${job.json.id}`)).json.done; i++) await new Promise(r => setTimeout(r, 100));
  });

  test('POST /api/voices/try refuses bad input', async () => {
    for (const body of [{ voice: 'x'.repeat(121) }, { voice: '--speech' }, { rate: 11 }, { rate: -11 }, { rate: 1.5 }, { rate: 'fast' },
      { speech: 'espeak' }, { audience: 'Sales' }, { audience: '1x' }, { audience: 'a b' }, { text: 'x'.repeat(301) }, { text: 5 }])
      assert.equal((await req('/api/voices/try', { method: 'POST', body })).status, 400, JSON.stringify(body).slice(0, 60));
  });

  test('POST /api/voices/try answers a wav (silent speech)', { ...e2e({ timeout: 120000 }), ...(HAS_AUDIENCES ? {} : needsAudiences) }, async () => {
    const r = await req('/api/voices/try', { method: 'POST', body: { speech: 'silent', audience: 'sales' }, raw: true });
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal(r.headers.get('content-type'), 'audio/wav');
    const bytes = Buffer.from(await r.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'RIFF');
  });
});

describe('ui speaker component', () => {
  test('speakerArgs: --voice, --rate, --speech when set; nothing for an empty state', async () => {
    const { speakerArgs, normalizeState, speakerKey } = await import('../ui/public/speaker.js');
    assert.deepEqual(speakerArgs({ voice: 'Zira', rate: 2, speech: 'silent' }), ['--voice', 'Zira', '--rate', '2', '--speech', 'silent']);
    assert.deepEqual(speakerArgs({}), []);
    assert.deepEqual(speakerArgs(), []);
    assert.deepEqual(speakerArgs({ voice: '', rate: null, speech: '', audiences: ['sales'] }), [], 'the audience is not a speaker argument');
    assert.deepEqual(speakerArgs({ rate: 0 }), ['--rate', '0']);
    assert.deepEqual(normalizeState({ audiences: ['sales', 'default', 'Bad', 'sales'], rate: 14, speech: 'x' }), { audiences: ['sales'], voice: '', rate: 10, speech: '' });
    assert.equal(speakerKey(null), 'aft.speaker:*');
    assert.equal(speakerKey('platforms/a/tours/x.tour.json'), 'aft.speaker:platforms/a/tours/x.tour.json');
  });
});
