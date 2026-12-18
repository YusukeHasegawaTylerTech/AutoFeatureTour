// The MCP server (src/mcp.mjs, src/mcp-http.mjs): policy, the JSON-RPC protocol, jobs, the HTTP transport (tokens,
// sessions, streaming, signed file links); end-to-end: a real tour written, tried, validated and recorded over stdio.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { codeInTour, createServer, Jobs, makePolicy, redact, resolvePath, writable } from '../src/mcp.mjs';
import { addToken, serveHttp, signer, userFor } from '../src/mcp-http.mjs';
import { e2e } from './tier.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** A stand-in for src/cli.mjs: logs a run folder, waits AFT_STUB_MS, prints an aft-cli/1 document (argv echoed). */
function stubCli(dir) {
  const f = path.join(dir, 'stub-cli.mjs');
  fs.writeFileSync(f, `const argv = process.argv.slice(2).filter(a => a !== '--json');
const run = process.env.AFT_STUB_RUN;
if (run) console.error('run folder: ' + run);
console.error('working on ' + argv[0]);
setTimeout(() => {
  const fail = argv.includes('--fail');
  process.stdout.write(JSON.stringify({ schema: 'aft-cli/1', command: argv[0], ok: !fail, exitCode: fail ? 2 : 0, class: fail ? 'script' : 'ok',
    ...(run ? { runDir: run } : {}), ...(fail ? { error: { message: 'SCRIPT failure: stub' } } : {}), data: { argv, user: process.env.AFT_MCP_USER ?? null } }));
  process.exit(fail ? 2 : 0);
}, Number(process.env.AFT_STUB_MS ?? 0));
`);
  return f;
}

const textOf = r => r.result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
const jsonOf = r => JSON.parse(r.result.content[0].text);

describe('policy', () => {
  const policy = makePolicy({ root: '/srv/aft', transport: 'http' });
  test('http: paths stay inside the checkout, away from secrets', () => {
    assert.equal(resolvePath(policy, 'platforms/a/tours/x.tour.json'), path.resolve('/srv/aft/platforms/a/tours/x.tour.json'));
    for (const p of ['../etc/passwd', '.env', 'platforms/a/.env.local', 'auth/a/local/user.json', '.sessions/s.json', '.mcp-server/tokens.json', '.git/config'])
      assert.throws(() => resolvePath(policy, p), /inside the|private/, p);
    const local = makePolicy({ root: '/srv/aft', transport: 'stdio' });
    assert.equal(resolvePath(local, '/elsewhere/x.json'), path.resolve('/elsewhere/x.json'), 'stdio: the person\'s own machine');
    assert.throws(() => resolvePath(local, 'auth/a.json'), /private/);
  });

  test('writes: tours, decks, notes and stories; code and platform settings only with --allow-code', () => {
    const at = p => path.resolve('/srv/aft', p);
    for (const ok of ['platforms/a/tours/x.tour.json', 'platforms/a/notes/n.md', 'platforms/a/slides/closing.json', 'out/scratch/deck/deck.tour.json', 'examples/stories/S-1.md'])
      assert.equal(writable(policy, at(ok)), null, ok);
    for (const no of ['platforms/a/platform.json', 'platforms/a/fragments/f.mjs', 'platforms/a/fixtures/data.json', 'src/cli.mjs', 'out/run/x/report.json', 'platforms/a/tours/.hidden.json'])
      assert.ok(writable(policy, at(no)), no);
    const code = makePolicy({ root: '/srv/aft', transport: 'http', allowCode: true });
    assert.equal(writable(code, at('platforms/a/fragments/f.mjs')), null);
    assert.equal(writable(code, at('platforms/a/platform.json')), null);
    assert.ok(writable(code, at('src/cli.mjs')), 'never the engine');
  });

  test('a tour from a client may not carry hooks, launch commands or code steps', () => {
    assert.deepEqual(codeInTour({ scenes: [{ steps: [{ click: 'Save' }, { use: 'add-todo', with: { text: 'a' } }] }] }), []);
    const found = codeInTour({ hooks: { before: [] }, launch: {}, scenes: [{ steps: [{ code: 'x.mjs' }] }] });
    assert.equal(found.length, 3);
    assert.match(found[2], /scenes\[0\]\.steps\[0\]/);
  });

  test('redact: secret keys and secret steps', () => {
    const r = redact({ steps: [{ fill: 'Password', text: 'hunter2', secret: true }, { fill: 'Name', text: 'Ann' }], apiToken: 'abc', nested: { password: 'p' } });
    assert.equal(r.steps[0].text, '***');
    assert.equal(r.steps[1].text, 'Ann');
    assert.equal(r.apiToken, '***');
    assert.equal(r.nested.password, '***');
  });
});

describe('protocol', () => {
  let dir, server;
  before(() => {
    dir = tmp('aft-mcp-');
    fs.mkdirSync(path.join(dir, 'platforms', 'shop'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'platforms', 'shop', 'environments.json'), JSON.stringify({ default: 'production', production: { baseUrl: 'https://x/' }, qa: { baseUrl: 'https://q/' } }));
    fs.mkdirSync(path.join(dir, 'platforms', 'shop', 'tours'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'platforms', 'shop', 'tours', 't.tour.json'), JSON.stringify({ name: 't', platform: 'shop', scenes: [] }));
    const policy = makePolicy({ root: dir, transport: 'http' });
    server = createServer({ policy, jobs: new Jobs({ policy, cli: stubCli(dir) }) });
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const call = (name, args, user = 'ann') => server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { user });

  test('initialize negotiates the version; tools/list has schemas and hints', async () => {
    const r = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } });
    assert.equal(r.result.protocolVersion, '2025-03-26');
    assert.ok(r.result.capabilities.tools);
    assert.match(r.result.instructions, /aft_try_step/);
    const odd = await server.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
    assert.equal(odd.result.protocolVersion, '2025-06-18');
    const { result } = await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.ok(result.tools.length >= 20);
    for (const t of result.tools) {
      assert.equal(t.inputSchema.type, 'object', t.name);
      for (const r of t.inputSchema.required ?? []) assert.ok(t.inputSchema.properties[r], `${t.name}.${r}`);
    }
    assert.equal(result.tools.find(t => t.name === 'aft_read').annotations.readOnlyHint, true);
    assert.equal(result.tools.find(t => t.name === 'aft_try_step').annotations.destructiveHint, true);
  });

  test('notifications get no answer; unknown methods and bad messages are errors', async () => {
    assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
    assert.equal((await server.handle({ jsonrpc: '2.0', id: 9, method: 'nope' })).error.code, -32601);
    assert.equal((await server.handle({ id: 9, method: 'ping' })).error.code, -32600);
    assert.deepEqual((await server.handle({ jsonrpc: '2.0', id: 9, method: 'ping' })).result, {});
  });

  test('production environments are refused before anything runs', async () => {
    const tour = 'platforms/shop/tours/t.tour.json';
    const r = await call('aft_run', { tour });
    assert.equal(r.result.isError, true);
    assert.match(textOf(r), /production/);
    assert.match(textOf(await call('aft_session', { action: 'start', platform: 'shop', target: 'prod-eu' })), /production/);
    const qa = await call('aft_run', { tour, target: 'qa', speech: 'silent', reuse: true, timeline: false, wait: 30 });
    assert.equal(qa.result.isError, false);
    const argv = jsonOf(qa).data.argv;
    assert.deepEqual(argv.slice(2), ['--target', 'qa', '--speech', 'silent', '--no-timeline', '--reuse']);
    assert.equal(jsonOf(qa).data.user, 'ann', 'the child knows who asked (run.json requestedBy)');
  });

  test('audiences and voices: aft_run / aft_render / aft_validate / aft_generate pass them on', async () => {
    const tour = 'platforms/shop/tours/t.tour.json';
    const r = await call('aft_run', { tour, target: 'qa', audience: ['sales', 'engineering'], voiceFor: { customer: 'Guy' }, voice: 'Zira', rate: 1, wait: 30 });
    assert.equal(r.result.isError, false, textOf(r));
    const argv = jsonOf(r).data.argv;
    assert.deepEqual(argv.slice(2, 8), ['--target', 'qa', '--audience', 'sales,engineering', '--voice-for', 'customer=Guy']);
    assert.ok(argv.join(' ').includes('--voice Zira --rate 1'));
    const rd = jsonOf(await call('aft_render', { tour, audience: 'exec', voiceFor: 'narrator=Jenny,customer=Guy', wait: 30 })).data.argv;
    assert.deepEqual(rd.slice(2), ['--audience', 'exec', '--voice-for', 'narrator=Jenny,customer=Guy']);
    const v = jsonOf(await call('aft_validate', { tour, target: 'qa', audience: 'sales', wait: 30 })).data.argv;
    assert.deepEqual(v.slice(-2), ['--audience', 'sales']);
    const g = jsonOf(await call('aft_generate', { story: 'S-1 · x', llm: 'claude', audience: ['sales'], wait: 30 })).data.argv;
    assert.deepEqual(g.slice(-4), ['--llm', 'claude', '--audience', 'sales']);
  });

  test('aft_retell: --llm claude or --accept, only on tours the server may write', async () => {
    const tour = 'platforms/shop/tours/t.tour.json';
    const r = jsonOf(await call('aft_retell', { tour, audience: ['sales', 'exec'], scenes: [2, 3], force: true, model: 'm', wait: 30 })).data.argv;
    assert.deepEqual([r[0], ...r.slice(2)], ['retell', '--audience', 'sales,exec', '--llm', 'claude', '--scenes', '2,3', '--force', '--model', 'm']);
    assert.equal(path.resolve(r[1]), path.resolve(dir, tour));
    const a = jsonOf(await call('aft_retell', { tour, audience: 'sales', accept: true, wait: 30 })).data.argv;
    assert.deepEqual(a.slice(2), ['--audience', 'sales', '--accept']);
    assert.match(textOf(await call('aft_retell', { tour })), /audience/);
    const run = path.join(dir, 'out', 'shop-t', '20260101-000000-tour');
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'tour.json'), JSON.stringify({ name: 't', scenes: [] }));
    const refused = await call('aft_retell', { tour: 'out/shop-t/20260101-000000-tour/tour.json', audience: 'sales' });
    assert.equal(refused.result.isError, true);
    assert.match(textOf(refused), /can't write/);
  });

  test('aft_list audiences', async () => {
    assert.deepEqual(jsonOf(await call('aft_list', { kind: 'audiences' })).data.argv, ['audiences']);
    assert.deepEqual(jsonOf(await call('aft_list', { kind: 'audiences', platform: 'shop' })).data.argv, ['audiences', '--platform', 'shop']);
  });

  test('aft_run: size, codec, legacyRender, keepIntermediates and trace are options, passed on as flags', async () => {
    const { result } = await server.handle({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
    const props = result.tools.find(t => t.name === 'aft_run').inputSchema.properties;
    for (const k of ['size', 'codec', 'legacyRender', 'keepIntermediates', 'trace']) assert.ok(props[k], `aft_run has no "${k}"`);
    assert.deepEqual(props.size.enum, ['small', 'balanced', 'archive']);
    assert.deepEqual(props.codec.enum, ['h264', 'av1']);
    assert.deepEqual(props.trace.enum, ['on-failure', 'always', 'off']);
    const r = await call('aft_run', { tour: 'platforms/shop/tours/t.tour.json', target: 'qa', size: 'small', codec: 'av1', legacyRender: true, keepIntermediates: true, trace: 'always', wait: 30 });
    assert.equal(r.result.isError, false, textOf(r));
    assert.deepEqual(jsonOf(r).data.argv.slice(2), ['--target', 'qa', '--size', 'small', '--codec', 'av1', '--legacy-render', '--keep-intermediates', '--trace', 'always']);
    const plain = await call('aft_run', { tour: 'platforms/shop/tours/t.tour.json', target: 'qa', legacyRender: false, keepIntermediates: false, wait: 30 });
    assert.deepEqual(jsonOf(plain).data.argv.slice(2), ['--target', 'qa'], 'false flags are left out');
  });

  test('aft_make: listed with its schema; production refused; story text goes as --text, a key as is', async () => {
    const { result } = await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const make = result.tools.find(t => t.name === 'aft_make');
    assert.ok(make, 'aft_make is listed');
    assert.deepEqual(make.inputSchema.required, ['story']);
    for (const k of ['story', 'app', 'platform', 'target', 'role', 'publish', 'rounds', 'look', 'audience', 'size', 'wait']) assert.ok(make.inputSchema.properties[k], k);
    assert.ok(result.tools.find(t => t.name === 'aft_heal'));
    // shop's default environment is "production": refused, before anything runs.
    assert.match(textOf(await call('aft_make', { story: 'SHOP-1' , platform: 'shop' })), /production/);
    assert.match(textOf(await call('aft_make', { story: 'SHOP-1', target: 'prod' })), /production/);
    assert.match(textOf(await call('aft_make', { story: '  ' })), /give story/);
    const text = 'SHOP-2 "Pay"\nAcceptance criteria:\n- it pays';
    const byText = await call('aft_make', { story: text, platform: 'shop', target: 'qa', look: 'demo', wait: 30 });
    assert.equal(byText.result.isError, false, textOf(byText));
    assert.deepEqual(jsonOf(byText).data.argv, ['make', '--text', text, '--platform', 'shop', '--target', 'qa', '--look', 'demo', '--headless']);
    const byKey = await call('aft_make', { story: 'https://jira.example.test/browse/SHOP-3', target: 'qa', publish: true, wait: 30 });
    assert.deepEqual(jsonOf(byKey).data.argv, ['make', 'https://jira.example.test/browse/SHOP-3', '--target', 'qa', '--publish', '--headless']);
    assert.deepEqual(jsonOf(await call('aft_make', { story: 'SHOP-4', target: 'qa', wait: 30 })).data.argv.slice(0, 2), ['make', 'SHOP-4']);
  });

  test('tour listings skip <tour>.locators.json', async () => {
    const tours = path.join(dir, 'platforms', 'shop', 'tours');
    fs.writeFileSync(path.join(tours, 't.locators.json'), JSON.stringify({ schema: 'aft-locators/1', targets: {} }));
    fs.writeFileSync(path.join(tours, 'odd.tour.locators.json'), JSON.stringify({ schema: 'aft-locators/1', targets: {} }));
    const listed = jsonOf(await call('aft_list', { kind: 'tours' })).tours.map(t => t.path);
    assert.ok(listed.includes('platforms/shop/tours/t.tour.json'));
    assert.ok(!listed.some(p => /locators/.test(p)), listed.join(', '));
  });

  test('http sessions are named after the user, and probes use the one they started', async () => {
    const s = await call('aft_session', { action: 'start', platform: 'shop', target: 'qa', wait: 30 });
    assert.deepEqual(jsonOf(s).data.argv, ['session', 'start', '--session', 'ann-shop-qa-anon', '--platform', 'shop', '--target', 'qa']);
    // The stub's result has no data.name, so nothing was remembered: probes fall back to the platform.
    const p = await call('aft_snapshot', { platform: 'shop', target: 'qa', url: '#/' });
    assert.deepEqual(jsonOf(p).data.argv, ['snapshot', '--platform', 'shop', '--target', 'qa', '--url', '#/']);
    server.state.lastSession.set('ann', 'ann-shop-qa-anon');
    const l = await call('aft_locate', { target: { role: 'button', name: 'Save' } });
    assert.deepEqual(jsonOf(l).data.argv, ['locate', '{"role":"button","name":"Save"}', '--session', 'ann-shop-qa-anon']);
    assert.match(textOf(await call('aft_session', { action: 'stop', session: 'bob-shop-qa-anon' })), /isn't one of your sessions/);
  });

  test('writes: refused outside the allowed folders, code in a tour refused, JSON checked', async () => {
    assert.match(textOf(await call('aft_write', { path: 'platforms/shop/platform.json', content: {} })), /platform settings/);
    assert.match(textOf(await call('aft_write', { path: 'platforms/shop/tours/x.tour.json', content: '{nope' })), /isn't valid JSON/);
    assert.match(textOf(await call('aft_write', { path: 'platforms/shop/tours/x.tour.json', content: { name: 'x', hooks: {}, scenes: [] } })), /may not run commands/);
    const ok = await call('aft_write', { path: 'platforms/shop/notes/n.md', content: '# Notes\n' });
    assert.equal(jsonOf(ok).written, 'platforms/shop/notes/n.md');
    assert.equal(fs.readFileSync(path.join(dir, 'platforms/shop/notes/n.md'), 'utf8'), '# Notes\n');
    assert.match(textOf(await call('aft_try_step', { steps: { code: 'evil.mjs' }, platform: 'shop', target: 'qa' })), /--allow-code/);
  });

  test('a long command returns its job id; aft_job waits for it; failures are isError with the class', async () => {
    process.env.AFT_STUB_MS = '1500';
    const runDir = path.join(dir, 'out', 'x', '20260101-000000-abcd');
    fs.mkdirSync(runDir, { recursive: true });
    process.env.AFT_STUB_RUN = runDir;
    try {
      const r = await call('aft_validate', { tour: 'platforms/shop/tours/t.tour.json', target: 'qa', wait: 0 });
      const doc = jsonOf(r);
      assert.equal(doc.status, 'running');
      assert.match(doc.job, /^j-/);
      const done = await call('aft_job', { job: doc.job, wait: 20, log: 5 });
      const d = jsonOf(done);
      assert.equal(d.ok, true);
      assert.equal(d.runDir, 'out/x/20260101-000000-abcd');
      assert.match(textOf(done), /working on validate/);
      const listed = jsonOf(await call('aft_list', { kind: 'jobs' })).jobs;
      assert.ok(listed.some(j => j.job === doc.job && j.status === 'passed'));
    } finally { delete process.env.AFT_STUB_MS; delete process.env.AFT_STUB_RUN; }
    assert.match(textOf(await call('aft_job', { job: 'j-nope' })), /no job/);
  });

  test('aft_help: the guide by section', async () => {
    const policy = makePolicy({ root, transport: 'stdio' });
    const real = createServer({ policy });
    const r = await real.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'aft_help', arguments: { section: 'known issues' } } }, { user: 'me' });
    assert.match(textOf(r), /^### Known issues/);
    const cli = await real.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'aft_help', arguments: { cli: true } } }, { user: 'me' });
    assert.match(textOf(cli), /aft mcp/);
    const res = await real.handle({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'aft://schema/tour' } });
    assert.match(res.result.contents[0].text, /"\$id"/);
  });
});

describe('http transport', () => {
  let dir, srv, token;
  before(async () => {
    dir = tmp('aft-mcp-http-');
    process.env.AFT_MCP_CLI = stubCli(dir);
    token = addToken(dir, 'ann').token;
    srv = await serveHttp({ root: dir, port: 0, quiet: true });
    delete process.env.AFT_MCP_CLI;
  });
  after(async () => { await srv?.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const post = (body, { auth = token, sid, accept = 'application/json, text/event-stream', json = true } = {}) => fetch(srv.url, { method: 'POST',
    headers: { 'content-type': 'application/json', accept: json ? 'application/json' : accept, ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(sid ? { 'mcp-session-id': sid } : {}) },
    body: JSON.stringify(body) });

  test('tokens are stored hashed and name the user', () => {
    assert.equal(userFor(dir, token), 'ann');
    assert.equal(userFor(dir, 'aft_wrong'), null);
    assert.ok(!fs.readFileSync(path.join(dir, '.mcp-server', 'tokens.json'), 'utf8').includes(token));
  });

  test('no token: 401; initialize gives a session; an unknown session is 404', async () => {
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { auth: null })).status, 401);
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { auth: 'aft_wrong' })).status, 401);
    const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } });
    assert.equal(init.status, 200);
    const sid = init.headers.get('mcp-session-id');
    assert.ok(sid);
    assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { sid })).status, 202);
    const ping = await post({ jsonrpc: '2.0', id: 2, method: 'ping' }, { sid });
    assert.deepEqual((await ping.json()).result, {});
    assert.equal((await post({ jsonrpc: '2.0', id: 3, method: 'ping' }, { sid: 'not-a-session' })).status, 404);
    assert.equal((await fetch(srv.url, { method: 'DELETE', headers: { authorization: `Bearer ${token}`, 'mcp-session-id': sid } })).status, 200);
    assert.equal((await post({ jsonrpc: '2.0', id: 4, method: 'ping' }, { sid })).status, 404, 'ended');
    assert.equal((await fetch(srv.url, { headers: { authorization: `Bearer ${token}` } })).status, 405);
    assert.equal((await fetch(srv.url.replace('/mcp', '/health'))).status, 200);
  });

  test('a tools/call streams progress and the result as SSE; the audit log has the call', async () => {
    process.env.AFT_STUB_MS = '300';
    const r = await post({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'aft_list', arguments: { kind: 'platforms' }, _meta: { progressToken: 'p1' } } }, { json: false });
    delete process.env.AFT_STUB_MS;
    assert.match(r.headers.get('content-type'), /text\/event-stream/);
    const events = (await r.text()).split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
    const last = events.at(-1);
    assert.equal(last.id, 7);
    assert.deepEqual(JSON.parse(last.result.content[0].text).data.argv, ['platform', 'list']);
    const audit = fs.readFileSync(path.join(dir, '.mcp-server', 'audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(audit.some(a => a.user === 'ann' && a.tool === 'aft_list' && a.ok));
  });

  test('run files come with signed links that serve them (ranges too) and refuse anything else', async () => {
    const run = path.join(dir, 'out', 'demo', '20260101-000000-wxyz');
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'report.md'), '# Report\nPASSED\n');
    fs.writeFileSync(path.join(run, 'run.json'), JSON.stringify({ command: 'run', status: 'passed', startedAt: '2026-01-01T00:00:00Z' }));
    const r = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'aft_report', arguments: { run: 'out/demo/20260101-000000-wxyz' } } });
    const doc = JSON.parse((await r.json()).result.content[0].text);
    assert.equal(doc.status, 'passed');
    const link = doc.files.report.url;
    assert.ok(link.startsWith(srv.publicUrl));
    assert.equal(await (await fetch(link)).text(), '# Report\nPASSED\n');
    const part = await fetch(link, { headers: { range: 'bytes=2-7' } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), 'Report');
    assert.equal((await fetch(link.replace(/sig=[^&]+/, 'sig=forged'))).status, 403);
    const s = signer(dir, srv.publicUrl);
    assert.equal((await fetch(s.url('.mcp-server/tokens.json'))).status, 403, 'a signed link still only serves out/');
  });
});

// ---- end to end: the real CLI over stdio, against the fixture app ----------------------------------------------------

/** A stdio client for `aft mcp`. */
function stdioClient() {
  const p = spawn(process.execPath, [path.join(root, 'src', 'cli.mjs'), 'mcp'], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  let buf = '', id = 0;
  const pending = new Map(), notes = [];
  p.stdout.on('data', c => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m.id != null && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else notes.push(m);
    }
  });
  p.stderr.on('data', () => {});
  const request = (method, params) => new Promise(r => { const n = ++id; pending.set(n, r); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`); });
  return { request, notes, call: (name, args) => request('tools/call', { name, arguments: args, _meta: { progressToken: `t${id}` } }), close: () => p.stdin.end() };
}

describe('aft mcp over stdio', e2e({ timeout: 600000 }), () => {
  let app, client, deck;
  before(async () => {
    const { startFixture } = await import('./fixture/server.mjs');
    app = await startFixture();
    client = stdioClient();
    await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    deck = `mcp-test-${process.pid}`;
  });
  after(() => { client?.close(); app?.close(); for (const d of [path.join(root, 'out', 'scratch', deck), path.join(root, 'out', deck)]) fs.rmSync(d, { recursive: true, force: true }); });

  test('write a tour, try its steps, validate it and record it', async () => {
    const tourPath = `out/scratch/${deck}/${deck}.tour.json`;
    const steps = [{ fill: 'Name', text: 'Ann' }, { click: 'Save' }, { verify: { text: 'Saved Ann' } }];
    const w = await client.call('aft_write', { path: tourPath, content: { name: deck, baseUrl: app.url, scenes: [{ title: 'Save a name', narration: 'We save a name.', url: '/ok', steps }] } });
    assert.equal(jsonOf(w).schema, 'ok', textOf(w));

    const miss = await client.call('aft_try_step', { steps: { click: 'Svae' }, baseUrl: app.url, url: '/ok' });
    assert.equal(miss.result.isError, true);
    assert.match(textOf(miss), /did you mean|Save/);
    const tried = await client.call('aft_try_step', { steps, baseUrl: app.url, url: '/ok' });
    assert.equal(tried.result.isError, false, textOf(tried));

    const v = await client.call('aft_validate', { tour: tourPath, wait: 300 });
    assert.equal(jsonOf(v).ok, true, textOf(v));

    const r = await client.call('aft_run', { tour: tourPath, speech: 'silent', wait: 600 });
    const doc = jsonOf(r);
    assert.equal(doc.ok, true, textOf(r));
    assert.ok(doc.files.video && fs.existsSync(doc.files.video.path), 'the video');
    assert.ok(client.notes.some(n => n.method === 'notifications/progress'), 'progress while it ran');
    const rep = jsonOf(await client.call('aft_report', { run: doc.runDir }));
    assert.equal(rep.status, 'done');
    assert.ok(rep.files.video && rep.files.report, 'the video and report');
  });
});
