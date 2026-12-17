// A login renewed partway through a recorded tour goes into the running context, so filmed scenes keep their video.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Tour } from '../src/recorder.mjs';
import { e2e } from './tier.mjs';

let server, base, dir;
before(async () => {
  server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<!doctype html><p>app ${req.url}</p>`); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-session-'));
});
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('loadSession adds cookies and local storage, keeps the other ones and the video', e2e({ timeout: 60000 }), async () => {
  const t = new Tour({ outDir: dir, narration: [{ id: 'scene-01', seconds: 0.2 }], viewport: { width: 320, height: 240 } });
  await t.start({ trace: false, cursor: false });
  await t.page.goto(base + '/');
  await t.page.evaluate(() => { window.tourReady = true; });
  await t.context.addCookies([{ name: 'other', value: 'keep', url: 'http://other.test/' }]);
  await t.scene('scene-01', async () => {});
  assert.equal(t.filmed, true);
  await assert.rejects(t.restart({}), /would discard their video/);

  await t.loadSession({
    cookies: [{ name: 'session', value: 'new', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
    origins: [{ origin: base, localStorage: [{ name: 'token', value: 'abc' }] }],
  });
  assert.equal(t.context.pages().length, 1, 'the helper page is closed');
  const names = (await t.context.cookies()).map(c => c.name).sort();
  assert.deepEqual(names, ['other', 'session']);
  await t.page.goto(base + '/again');
  assert.equal(await t.page.evaluate(() => localStorage.getItem('token')), 'abc');
  assert.match(await t.page.textContent('p'), /app \/again/, 'the app itself serves the main page');

  const recording = await t.finish();
  await t.browser.close();
  assert.ok(fs.statSync(recording).size > 0);
  const timings = JSON.parse(fs.readFileSync(path.join(dir, 'timings.json'), 'utf8'));
  assert.deepEqual(timings.scenes.map(s => s.id), ['scene-01']);
  assert.equal(path.basename(recording), timings.recording);
  assert.equal(path.basename(recording), timings.capture.kind === 'screencast' ? 'recording.mp4' : 'recording.webm');
  assert.deepEqual(fs.readdirSync(dir).filter(f => /^page@.*\.webm$/.test(f)), [], 'no stray helper-page video');
});
