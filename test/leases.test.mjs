// Several aft processes at once: leases (src/leases.mjs: heartbeats, run slots), runs in use (src/ledger.mjs), batch
// --parallel's scheduling (src/batch.mjs), and the real CLI waiting for / refusing a lease.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startFixture } from './fixture/server.mjs';
import { e2e } from './tier.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-leases-'));
const write = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Every test process gets its own lease file: set before the module loads, since locksDir() reads it on each call.
const LOCKS = tmp();
process.env.AFT_LOCK_DIR = LOCKS;
// Heartbeats every 0.3 s, stale after 5 s, dropped after 1 s of seeing it stale (normally 3 s, 30 s, 15 s): the same
// rules, without waiting half a minute. Child processes (holders, the CLI) get them through the environment.
Object.assign(process.env, { AFT_LEASE_BEAT_MS: '300', AFT_LEASE_STALE_MS: '5000', AFT_LEASE_CONFIRM_MS: '1000' });
const L = await import('../src/leases.mjs');
const { runInUse, Ledger } = await import('../src/ledger.mjs');
const { earlierOpen } = await import('../src/fixtures.mjs');
const { schedule } = await import('../src/batch.mjs');

/** A node process that holds claims (or just lives) until killed; resolves once it holds them. */
function holder(claims, { lockDir = LOCKS } = {}) {
  const code = `const L = await import(${JSON.stringify(new URL('../src/leases.mjs', import.meta.url).href)});
    await L.acquire(${JSON.stringify(claims)}, { what: 'test holder' }); console.log('held'); setInterval(() => {}, 1000);`;
  const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: childEnv({ AFT_LOCK_DIR: lockDir }), stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise(resolve => p.stdout.on('data', d => { if (String(d).includes('held')) resolve(p); }));
}
const childEnv = (extra = {}) => { const e = { ...process.env, ...extra }; delete e.NODE_TEST_CONTEXT; return e; };
const ended = p => p.exitCode !== null || p.signalCode !== null;
const kill = p => new Promise(r => { if (ended(p)) return r(); p.on('exit', r); p.kill(); });

describe('leases', () => {
  test('shared claims share, exclusive ones conflict, a limit counts holders; the same process never conflicts', () => {
    const others = [{ pid: 1, claims: [{ key: 'data:a/x', mode: 'shared' }] }, { pid: 2, claims: [{ key: 'runs:a/x', mode: 'shared', limit: 2 }] }];
    assert.ok(L.conflicts([{ key: 'data:a/x', mode: 'shared' }], others).ok);
    assert.equal(L.conflicts([{ key: 'data:a/x', mode: 'exclusive' }], others).ok, false);
    assert.ok(L.conflicts([{ key: 'runs:a/x', mode: 'shared', limit: 2 }], others).ok);
    assert.equal(L.conflicts([{ key: 'runs:a/x', mode: 'shared', limit: 1 }], others).ok, false);
    assert.ok(L.conflicts([{ key: 'data:a/x', mode: 'exclusive' }], others, { pid: 1 }).ok, 'its own lease');
    assert.deepEqual(L.normalize(['k', { key: 'k', mode: 'shared' }, { key: 'a', mode: 'shared' }]).map(c => [c.key, c.mode]), [['a', 'shared'], ['k', 'exclusive']]);
  });

  test('a lease held by another process: --no-wait is BUSY naming the holder; waiting gets it once the holder exits', async () => {
    const h = await holder([{ key: 'data:p/e', mode: 'exclusive' }]);
    try {
      await assert.rejects(L.acquire([{ key: 'data:p/e', mode: 'shared' }], { wait: false }), e => e.failure === 'busy' && /data:p\/e, held by test holder/.test(e.message));
      await assert.rejects(L.acquire([{ key: 'data:p/e' }], { timeoutMs: 600, pollMs: 100 }), e => e.failure === 'busy' && /gave up waiting/.test(e.message));
      const logs = [];
      const got = L.acquire([{ key: 'data:p/e', mode: 'exclusive' }], { log: m => logs.push(m), pollMs: 100 });
      await sleep(400);
      assert.ok(L.leases().holders.some(x => x.pid === process.pid && x.waiting), 'queued as a waiter');
      await kill(h); // a crash: its lease goes when the next reader finds the process gone
      const l = await got;
      assert.match(logs.join('\n'), /waiting for data:p\/e/);
      l.release();
      assert.equal(L.leases().holders.length, 0);
    } finally { await kill(h); }
  });

  test('fair per key: a waiting exclusive claim is not overtaken by a later shared one', async () => {
    const h = await holder([{ key: 'data:f/e', mode: 'shared' }]);
    try {
      const excl = L.acquire([{ key: 'data:f/e', mode: 'exclusive' }], { pollMs: 100 });
      await sleep(300);
      // Another process asking for the key shared now queues behind the exclusive waiter instead of joining the holder.
      const later = spawn(process.execPath, ['--input-type=module', '-e', `const L = await import(${JSON.stringify(new URL('../src/leases.mjs', import.meta.url).href)});
        await L.acquire([{ key: 'data:f/e', mode: 'shared' }], { wait: false }).then(() => console.log('got'), e => console.log(e.failure));`], { env: childEnv(), stdio: ['ignore', 'pipe', 'inherit'] });
      let said = ''; later.stdout.on('data', d => { said += d; });
      await new Promise(r => later.on('exit', r));
      assert.equal(said.trim(), 'busy');
      await kill(h);
      (await excl).release();
    } finally { await kill(h); }
  });

  test('a service stops when the last holder of its app lease lets go, not when the one that started it does', async () => {
    const svc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const key = L.appKey('http://127.0.0.1:1/');
    const mine = await L.acquire([{ key, mode: 'shared' }]);
    L.registerService(key, { pid: svc.pid, name: 'svc' });
    const other = await holder([{ key, mode: 'shared' }]);
    try {
      mine.release();
      await sleep(300);
      assert.equal(svc.exitCode, null, 'still used by the other holder');
      assert.ok(L.leases().services.some(s => s.pid === svc.pid));
      await kill(other);
      L.leases(); // anyone reading the file finds no holder left and stops it
      await new Promise(r => (ended(svc) ? r() : svc.on('exit', r)));
      assert.equal(L.leases().services.length, 0);
    } finally { await kill(other); svc.kill(); }
  });

  test('a limit counts granted holders: a claim waiting for another key takes no slot meanwhile', () => {
    const slot = { key: 'slots', mode: 'shared', limit: 2 };
    const others = [{ pid: 1, claims: [slot] }, { pid: 2, waiting: true, claims: [slot, { key: 'data:a/x', mode: 'exclusive' }] }];
    assert.ok(L.conflicts([slot], others).ok);
    assert.equal(L.conflicts([slot], [...others, { pid: 3, claims: [slot] }]).ok, false);
    process.env.AFT_MAX_RUNS = '0';
    assert.deepEqual(L.slotClaims(), []);
    process.env.AFT_MAX_RUNS = '2';
    assert.deepEqual(L.slotClaims(), [slot]);
    delete process.env.AFT_MAX_RUNS;
    assert.equal(L.slotClaims()[0].limit, 3);
  });

  test('a holder whose heartbeat stopped (its pid now another program\'s) is dropped after a while; a beating one stays', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const beating = await holder([{ key: 'data:hb/e', mode: 'shared' }]);
    try {
      const beats = path.join(LOCKS, 'beats');
      fs.mkdirSync(beats, { recursive: true });
      const old = new Date(Date.now() - 120000);
      fs.writeFileSync(path.join(beats, 'ghost.beat'), String(other.pid));
      fs.utimesSync(path.join(beats, 'ghost.beat'), old, old);
      const file = path.join(LOCKS, 'leases.json');
      const doc = readJson(file);
      doc.holders.push({ id: 'ghost-1', pid: other.pid, proc: 'ghost', host: os.hostname(), what: 'a crashed run', claims: [{ key: 'data:hb/e', mode: 'exclusive' }] });
      write(file, doc);
      assert.ok(L.leases().holders.some(h => h.id === 'ghost-1'), 'not dropped at first sight (the reader may have just woken up)');
      const t0 = Date.now();
      while (L.leases().holders.some(h => h.id === 'ghost-1')) { assert.ok(Date.now() - t0 < 30000, 'dropped within the confirm time'); await sleep(500); }
      assert.ok(L.leases().holders.some(h => h.what === 'test holder'), 'the live holder keeps beating');
      assert.ok(L.procAlive({ pid: other.pid }), 'no token: the pid alone');
      assert.equal(L.procAlive({ pid: other.pid, proc: 'never-started' }), false, 'a token without a heartbeat file: ended');
    } finally { other.kill(); await kill(beating); }
  });

  test('data claims follow the concurrency policy', () => {
    assert.deepEqual(L.dataClaims({ platform: 'p', env: 'e', cfg: {} }), [{ key: 'data:p/e', mode: 'exclusive' }]);
    assert.equal(L.dataClaims({ platform: 'p', env: 'qa', cfg: { shared: true } })[0].mode, 'shared', 'shared environment: tagged');
    assert.equal(L.dataClaims({ platform: 'p', env: 'qa', cfg: { shared: true }, untagged: true })[0].mode, 'exclusive', 'untagged data on a tagged environment');
    assert.deepEqual(L.dataClaims({ platform: 'p', env: 'e', cfg: { concurrency: { data: 'shared', maxRuns: 2 } } }),
      [{ key: 'data:p/e', mode: 'shared' }, { key: 'runs:p/e', mode: 'shared', limit: 2 }]);
    assert.deepEqual(L.dataClaims({ platform: null, cfg: {} }), []);
  });
});

describe('runs in use', () => {
  test('a run folder is in use while its process lives and run.json says running; earlierOpen leaves it alone', async () => {
    const live = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      const base = path.join(tmp(), 'tour');
      const mk = (id, status, pid, proc) => {
        const dir = path.join(base, id);
        write(path.join(dir, 'run.json'), { status, pid });
        const l = new Ledger(path.join(dir, 'ledger.json'), { tour: 'tour', platform: 'p', env: 'e' });
        l.doc.pid = pid;
        l.doc.proc = proc;
        l.set(l.add({ name: 'item', kind: 'hook', undo: { hooks: [{ run: 'echo' }] } }), 'done');
        return dir;
      };
      const running = mk('20261201-100000-aaaa', 'running', live.pid);
      const crashed = mk('20261201-100001-bbbb', 'running', 999999);
      const finished = mk('20261201-100002-cccc', 'failed', live.pid); // a reused pid can't make a finished run "in use"
      const reused = mk('20261201-100004-eeee', 'running', live.pid, 'gone-proc'); // nor a crashed one: its heartbeat is gone
      assert.equal(runInUse(running, readJson(path.join(running, 'ledger.json'))), true);
      assert.equal(runInUse(crashed, readJson(path.join(crashed, 'ledger.json'))), false);
      assert.equal(runInUse(finished, readJson(path.join(finished, 'ledger.json'))), false);
      assert.equal(runInUse(reused, readJson(path.join(reused, 'ledger.json'))), false);
      const me = path.join(base, '20261201-100003-dddd');
      const found = earlierOpen(me, { platform: 'p', env: 'e' }).map(f => path.basename(f.dir)).sort();
      assert.deepEqual(found, ['20261201-100001-bbbb', '20261201-100002-cccc', '20261201-100004-eeee']);
    } finally { live.kill(); }
  });
});

describe('batch --parallel scheduling', () => {
  const job = (id, claims, extra = {}) => ({ id, seq: Number(id), status: 'pending', claims, ...extra });
  const X = k => [{ key: k, mode: 'exclusive' }];
  const S = k => [{ key: k, mode: 'shared' }];

  test('conflicting tours wait in order; others start beside them; parallel caps them; held leases count', () => {
    const jobs = [job('1', X('data:a/l')), job('2', X('data:a/l')), job('3', X('data:b/l')), job('4', []), job('5', [])];
    let r = schedule(jobs, { parallel: 3 });
    assert.deepEqual(r.start.map(j => j.id), ['1', '3', '4']);
    assert.match(r.waiting.get('2'), /data:a\/l: tour 1/);
    assert.match(r.waiting.get('5'), /3 running/);
    r = schedule(jobs, { parallel: 3, holders: [{ id: 'x', pid: 4242, what: 'aft run', claims: S('data:b/l') }] });
    assert.deepEqual(r.start.map(j => j.id), ['1', '4', '5'], 'an aft run in a terminal holds b');
  });

  test('a waiting tour keeps its place: later tours that conflict with it wait too', () => {
    const jobs = [job('1', X('data:a/l'), { status: 'running', pid: 10 }), job('2', X('data:a/l')), job('3', S('data:a/l')), job('4', S('data:c/l'))];
    const r = schedule(jobs, { parallel: 4, holders: [{ id: 'h', pid: 10, what: '1 itself', claims: X('data:a/l') }] });
    assert.deepEqual(r.start.map(j => j.id), ['4']);
    assert.match(r.waiting.get('3'), /ahead/);
  });
});

// ---- The real CLI ----------------------------------------------------------------------------------------------

function cli(args, env = {}) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(root, 'src', 'cli.mjs'), ...args], { windowsHide: true, cwd: root, env: childEnv(env) });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('exit', code => resolve({ code, log: out + err, json: (() => { try { return JSON.parse(out); } catch { return null; } })() }));
  });
}

describe('aft with other aft processes', e2e({ concurrency: 1, timeout: 900000 }), () => {
  let app;
  before(async () => { app = await startFixture(); });
  after(() => app?.close());

  function makeTour(name, platformName = `lp${Math.random().toString(36).slice(2, 7)}`) {
    const p = path.join(tmp(), 'platforms', platformName);
    write(path.join(p, 'platform.json'), { timeouts: { action: 5000, verify: 5000, navigation: 30000, optional: 1000 }, retries: 0, ignore: ['favicon'] });
    write(path.join(p, 'environments.json'), { default: 'local', local: { baseUrl: app.url + '/' } });
    const file = path.join(p, 'tours', `${name}.tour.json`);
    write(file, { name, platform: platformName, scenes: [{ title: 'S', narration: 'Testing.', url: '/ok', steps: [{ verify: { role: 'heading', name: 'Fixture' } }] }] });
    return { file, platform: platformName };
  }

  test('validate waits for the data lease another process holds; with --no-wait it is BUSY (exit 8)', async () => {
    const { file, platform } = makeTour('wait-for-it');
    const h = await holder([{ key: `data:${platform}/local`, mode: 'exclusive' }]);
    const out = tmp();
    try {
      const busy = await cli(['validate', file, '--no-wait', '--json'], { AFT_OUT_DIR: out });
      assert.equal(busy.code, 8, busy.log);
      assert.equal(busy.json.class, 'busy');
      assert.match(busy.json.error.message, new RegExp(`data:${platform}/local, held by test holder`));
      const waiting = cli(['validate', file, '--json'], { AFT_OUT_DIR: out });
      const t0 = Date.now();
      while (!L.leases().holders.some(x => x.waiting)) { assert.ok(Date.now() - t0 < 60000, 'the CLI queues for the lease'); await sleep(200); }
      await kill(h);
      const r = await waiting;
      assert.equal(r.code, 0, r.log);
      assert.match(r.log, /lease: waiting for data:/);
    } finally { await kill(h); }
  });

  test('runs in separate terminals: the same data one after the other, other data side by side up to AFT_MAX_RUNS', async () => {
    const out = tmp();
    const a = makeTour('same-one'), b = { file: path.join(path.dirname(a.file), 'same-two.tour.json') };
    write(b.file, { ...readJson(a.file), name: 'same-two' });
    const c = makeTour('other');
    const [r1, r2] = await Promise.all([cli(['validate', a.file, '--json'], { AFT_OUT_DIR: out }), sleep(300).then(() => cli(['validate', b.file, '--json'], { AFT_OUT_DIR: out }))]);
    assert.equal(r1.code, 0, r1.log);
    assert.equal(r2.code, 0, r2.log);
    assert.match(r1.log + r2.log, /lease: waiting for data:/, 'the same data: one waited');
    // One slot on the machine: tours on different data still take turns.
    const [r3, r4] = await Promise.all([cli(['validate', a.file, '--json'], { AFT_OUT_DIR: out, AFT_MAX_RUNS: '1' }), sleep(300).then(() => cli(['validate', c.file, '--json'], { AFT_OUT_DIR: out, AFT_MAX_RUNS: '1' }))]);
    assert.equal(r3.code, 0, r3.log);
    assert.equal(r4.code, 0, r4.log);
    assert.match(r3.log + r4.log, /lease: waiting for slots \(limit 1\)/);
    const l = await cli(['leases', '--json']);
    assert.equal(l.code, 0, l.log);
    assert.deepEqual(l.json.data.holders, [], 'everything released');
  });
});
