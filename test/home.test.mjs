// AFT_HOME (the data folder apart from the code) and AFT_BROWSER_CHANNEL: what the desktop app sets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const fresh = async (rel, env) => {   // the module evaluated again with these variables set
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { return await import(`../src/${rel}?fresh=${++n}`); }
  finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};

test('without AFT_HOME the data is the checkout; with it, the data moves and the code stays', async () => {
  const a = await fresh('home.mjs', { AFT_HOME: undefined });
  assert.equal(a.codeRoot, checkout);
  assert.equal(a.homeRoot, checkout);
  const elsewhere = path.join(os.tmpdir(), 'aft-home-test');
  const b = await fresh('home.mjs', { AFT_HOME: elsewhere });
  assert.equal(b.codeRoot, checkout);
  assert.equal(b.homeRoot, elsewhere);
});

test('AFT_BROWSER_CHANNEL picks the browser; Edge is looked for where Windows installs it', async () => {
  assert.equal((await fresh('browser.mjs', { AFT_BROWSER_CHANNEL: undefined })).browserChannel(), null);
  const m = await fresh('browser.mjs', {});
  process.env.AFT_BROWSER_CHANNEL = 'msedge';
  try {
    assert.equal(m.browserChannel(), 'msedge');
    const exe = await m.browserExecutable();
    assert.match(exe.name, /^Microsoft Edge \(AFT_BROWSER_CHANNEL=msedge\)$/);
    if (exe.path) assert.match(exe.path, /msedge\.exe$/);
  } finally { delete process.env.AFT_BROWSER_CHANNEL; }
});

test('aft setup ffmpeg: a failed download says why, in plain words, with a fix', async () => {
  const http = await import('node:http');
  const fs = await import('node:fs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-setup-'));
  const server = http.createServer((req, res) => { res.writeHead(503); res.end('busy'); });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const { setupFfmpeg } = await fresh('setup-tools.mjs', { AFT_HOME: home });
  const attempt = async url => {
    process.env.AFT_FFMPEG_URL = url;
    try { await setupFfmpeg({ force: true }); return null; } catch (e) { return e; } finally { delete process.env.AFT_FFMPEG_URL; }
  };
  try {
    const busy = await attempt(`http://127.0.0.1:${server.address().port}/ffmpeg.zip`);
    assert.equal(busy?.data?.problem, 'busy');
    assert.match(busy.message, /busy or down/);
    assert.match(busy.data.detail, /HTTP 503/);
    const offline = await attempt('http://aft-no-such-host.invalid/ffmpeg.zip');
    assert.equal(offline?.data?.problem, 'offline');
    assert.match(offline.data.hint, /offline/);
    assert.ok(!fs.existsSync(path.join(home, 'tools', 'ffmpeg')), 'nothing installed');
  } finally { server.close(); fs.rmSync(home, { recursive: true, force: true }); }
});
