// Screencast capture (CDP frames at 2× piped to ffmpeg), the action event log and the rendered-cursor switch, in a
// real browser against a local page.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Tour } from '../src/recorder.mjs';
import { e2e } from './tier.mjs';

const PAGE = `<!doctype html><title>cast</title><style>body{margin:0;font:16px sans-serif}button{margin:80px 0 0 60px;padding:10px}</style>
<button id="go" onclick="document.body.style.background='#cde'; this.textContent='Done'">Go</button>`;
const viewport = { width: 320, height: 240 };

let server, base, root;
before(async () => {
  server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(PAGE); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-cast-'));
});
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }); });

const probe = file => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' }));
const dirFor = name => { const d = path.join(root, name); fs.mkdirSync(d, { recursive: true }); return d; };

describe('screencast capture', e2e({ concurrency: 2, timeout: 120000 }), () => {
  test('records recording.mp4 at 2×, as long as the run, with move and click events in the scene', async () => {
    const outDir = dirFor('default');
    const saved = process.env.AFT_CAPTURE;
    delete process.env.AFT_CAPTURE;
    const t = new Tour({ outDir, viewport, narration: [{ id: 'scene-01', seconds: 1.5 }] });
    if (saved !== undefined) process.env.AFT_CAPTURE = saved;
    await t.start({ trace: false });
    await t.page.goto(base);
    assert.equal(await t.page.locator('#tour-cursor').count(), 1, 'the DOM dot is there by default');
    await t.scene('scene-01', async () => {
      await t.at(0.2);
      await t.click(t.page.locator('#go'));
    });
    const beforeFinish = Date.now();
    const recording = await t.finish();
    await t.close();
    assert.equal(path.basename(recording), 'recording.mp4');
    const info = probe(recording);
    assert.equal(info.streams[0].width, 2 * viewport.width);
    assert.equal(info.streams[0].height, 2 * viewport.height);
    // The page as it was at the end (after the navigation and the click): the background the click set.
    const px = execFileSync('ffmpeg', ['-v', 'error', '-sseof', '-0.2', '-i', recording, '-frames:v', '1', '-vf', 'crop=2:2:4:4', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    assert.ok(Math.abs(px[0] - 0xcc) < 12 && Math.abs(px[1] - 0xdd) < 12 && Math.abs(px[2] - 0xee) < 12, `last frame shows the clicked page (${[...px.subarray(0, 3)]})`);
    const elapsed = (beforeFinish - t.t0) / 1000 + 0.5; // finish() lets the page settle 0.5 s before it stops
    assert.ok(Math.abs(Number(info.format.duration) - elapsed) <= 0.5, `duration ${info.format.duration} ≈ ${elapsed.toFixed(2)}`);

    const timings = JSON.parse(fs.readFileSync(path.join(outDir, 'timings.json'), 'utf8'));
    assert.equal(timings.capture.kind, 'screencast');
    assert.equal(timings.capture.scale, 2);
    assert.deepEqual(timings.capture.size, [640, 480]);
    assert.equal(timings.recording, 'recording.mp4');
    assert.deepEqual(timings.viewport, viewport);
    const [scene] = timings.scenes;
    const kinds = scene.events.map(e => e.kind);
    assert.ok(kinds.includes('move') && kinds.includes('click'), kinds.join(', '));
    for (const e of scene.events) {
      assert.ok(e.t >= scene.start && e.t <= scene.end, `${e.kind} at ${e.t} inside ${scene.start}..${scene.end}`);
      assert.ok(e.box && e.box.width > 0 && e.box.height > 0, `${e.kind} has the element's box`);
    }
    const click = scene.events.find(e => e.kind === 'click');
    assert.ok(click.x > click.box.x && click.x < click.box.x + click.box.width);
    const move = scene.events.find(e => e.kind === 'move');
    assert.ok(move.t1 - move.t >= 0.2, 'a filmed move is eased over a quarter second or more');
    const shot = fs.readFileSync(path.join(outDir, 'screens', 'scene-01.png'));
    assert.equal(shot.readUInt32BE(16), viewport.width, 'stills keep CSS size');
  });

  test('renderedCursor leaves the DOM dot out of a headless recording', async () => {
    const outDir = dirFor('rendered');
    const t = new Tour({ outDir, viewport, renderedCursor: true, narration: [{ id: 'scene-01', seconds: 0.3 }] });
    await t.start({ trace: false });
    await t.page.goto(base);
    assert.equal(await t.page.locator('#tour-cursor').count(), 0);
    await t.scene('scene-01', async () => {});
    await t.finish();
    await t.close();
    assert.equal(JSON.parse(fs.readFileSync(path.join(outDir, 'timings.json'), 'utf8')).renderedCursor, true);
  });

  test('AFT_CAPTURE=playwright records recording.webm as before', async () => {
    const outDir = dirFor('playwright');
    const saved = process.env.AFT_CAPTURE;
    process.env.AFT_CAPTURE = 'playwright';
    let t;
    try { t = new Tour({ outDir, viewport, narration: [{ id: 'scene-01', seconds: 0.3 }] }); }
    finally { if (saved === undefined) delete process.env.AFT_CAPTURE; else process.env.AFT_CAPTURE = saved; }
    await t.start({ trace: false });
    await t.page.goto(base);
    await t.scene('scene-01', async () => {});
    const recording = await t.finish();
    await t.close();
    assert.equal(path.basename(recording), 'recording.webm');
    const timings = JSON.parse(fs.readFileSync(path.join(outDir, 'timings.json'), 'utf8'));
    assert.deepEqual([timings.capture.kind, timings.capture.scale, timings.recording], ['playwright', 1, 'recording.webm']);
    assert.ok(!fs.existsSync(path.join(outDir, 'recording.mp4')));
  });

  test('close() without finish() keeps the footage as recording-failed.mp4', async () => {
    const outDir = dirFor('failed');
    const t = new Tour({ outDir, viewport, capture: 'screencast', narration: [{ id: 'scene-01', seconds: 0.3 }] });
    await t.start({ trace: false });
    await t.page.goto(base);
    await t.scene('scene-01', async () => {});
    await t.close();
    assert.ok(fs.statSync(path.join(outDir, 'recording-failed.mp4')).size > 0);
    assert.ok(!fs.existsSync(path.join(outDir, 'recording.mp4')));
    assert.ok(!fs.existsSync(path.join(outDir, 'timings.json')));
  });

  test('a dry run rejects a word the narration does not have', async () => {
    const outDir = dirFor('dry');
    const t = new Tour({ outDir, viewport, dryRun: true, narration: [{ id: 'scene-01', seconds: 1, text: 'Click Go to start.' }] });
    await t.start({ trace: false });
    await t.page.goto(base);
    await t.scene('scene-01', async () => {
      await t.at('word:go');
      await assert.rejects(t.at('word:Missing'), /no word "Missing" in the narration of scene-01/);
    });
    await t.finish();
    await t.close();
    assert.ok(!fs.readdirSync(outDir).some(f => /\.(mp4|webm)$/.test(f)), 'a dry run films nothing');
  });
});
