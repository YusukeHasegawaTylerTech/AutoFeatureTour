// The tour editor's Slides panel (ui/public/slides-editor.js) end to end: the UI server on a throwaway data folder
// (one platform, one tour of a slide and a recorded scene), driven by Chromium: open the editor's Slides tab, insert
// the screenshot template from the gallery, drop an image, draw an annotation box with the mouse, preview, save, and
// the tour file on disk has all of it and still matches the tour schema. Also: an overfull gallery's fit warning.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { e2e } from './tier.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const write = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
const TOKEN = 'cd34ef56ab12cd34ef56ab12cd34ef56';
const TOUR = 'platforms/demo/tours/slides.tour.json';

describe('ui: the Slides panel', e2e({ timeout: 240000 }), () => {
  let root, server, base, browser, page;
  const tourFile = () => path.join(root, ...TOUR.split('/'));
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { cookie: `aft_ui=${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-ui-slides-'));
    fs.cpSync(path.join(repo, 'schemas'), path.join(root, 'schemas'), { recursive: true });
    const pd = path.join(root, 'platforms', 'demo');
    write(path.join(pd, 'platform.json'), { slides: { theme: 'dark', accent: '#2f5bd3', footer: 'Demo app' } });
    write(path.join(pd, 'environments.json'), { default: 'local', local: { baseUrl: 'http://localhost:1/app/' } });
    write(tourFile(), { name: 'slides', platform: 'demo', story: { id: 'DEMO-1', title: 'A demo story', acceptanceCriteria: ['It shows a list'] },
      scenes: [
        { title: 'Intro', narration: 'This is the intro.', slide: { heading: 'Intro', bullets: ['one', 'two'] } },
        { title: 'The list', narration: 'Here is the list.', url: '#/', steps: [{ verify: { text: 'List' } }] },
      ] });
    server = spawn(process.execPath, [path.join(repo, 'ui', 'server.mjs'), '--root', root, '--port', '0', '--no-open'],
      { windowsHide: true, env: { ...process.env, AFT_UI_TOKEN: TOKEN, AFT_HOME: root }, stdio: ['ignore', 'pipe', 'pipe'] });
    base = await new Promise((ok, bad) => {
      let out = '';
      server.stdout.on('data', c => { out += c; const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(out); if (m) ok(`http://127.0.0.1:${m[1]}`); });
      server.on('exit', code => bad(new Error(`server exited ${code}`)));
      setTimeout(() => bad(new Error('server did not start')), 15000);
    });
    const { launchChromium } = await import('../src/browser.mjs');
    browser = await launchChromium({ headless: true });
    page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    page.on('pageerror', e => console.error('page error:', e.message));
  });
  after(async () => { await browser?.close(); server?.kill(); fs.rmSync(root, { recursive: true, force: true }); });

  test('insert a template, drop an image, draw a box, preview, save', async () => {
    // A real picture to drop: 400×300 of the page itself.
    await page.setContent('<body style="margin:0;background:linear-gradient(90deg,#fff,#36c)"><h1 style="margin:40px">Order 42</h1></body>');
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 300 } });

    await page.goto(`${base}/?token=${TOKEN}`);
    await page.goto(`${base}/#/edit/${encodeURIComponent(TOUR)}`);
    await page.click('#tab-slides');
    await page.waitForSelector('.se-scene');
    assert.equal(await page.locator('.se-scene').count(), 2);
    assert.equal(await page.locator('.se-scene.se-off').count(), 1, 'the recorded scene is greyed out');

    // the gallery: the screenshot template adds a scene (after the selected one; none selected: at the end)
    await page.click('.se-tpl[data-name="screenshot"]');
    await page.waitForFunction(() => document.querySelectorAll('.se-scene').length === 3);
    let doc = JSON.parse(await page.$eval('#src', e => e.value));
    assert.equal(doc.scenes[2].slide.template, 'screenshot');

    // drop an image (the file input): saved under the tour's images/, and slide.image names it
    await page.setInputFiles('.se-file', { name: 'order.png', mimeType: 'image/png', buffer: png });
    await page.waitForSelector('.se-upmsg .ok');
    doc = JSON.parse(await page.$eval('#src', e => e.value));
    assert.equal(doc.scenes[2].slide.image, 'images/order.png');
    assert.ok(fs.existsSync(path.join(path.dirname(tourFile()), 'images', 'order.png')));

    // draw a box on the image canvas
    await page.waitForFunction(() => { const c = document.querySelector('.se-canvas'); return c && c.width > 50 && c.height > 50; });
    const r = await page.locator('.se-canvas').boundingBox();
    await page.mouse.move(r.x + r.width * 0.2, r.y + r.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width * 0.5, r.y + r.height * 0.5, { steps: 6 });
    await page.mouse.move(r.x + r.width * 0.6, r.y + r.height * 0.75, { steps: 6 });
    await page.mouse.up();
    doc = JSON.parse(await page.$eval('#src', e => e.value));
    const img = doc.scenes[2].slide.image;
    assert.equal(img.file, 'images/order.png');
    const box = img.annotations?.[0]?.box;
    assert.ok(box, `an annotation box: ${JSON.stringify(img)}`);
    for (const k of ['x', 'y', 'w', 'h']) assert.ok(box[k] >= 0 && box[k] <= 1, `${k} = ${box[k]} is a fraction`);
    assert.ok(Math.abs(box.x - 0.2) < 0.03 && Math.abs(box.y - 0.25) < 0.03 && Math.abs(box.w - 0.4) < 0.03 && Math.abs(box.h - 0.5) < 0.03, JSON.stringify(box));

    // preview: a PNG, no error
    await page.click('.se-preview-btn');
    await page.waitForSelector('.se-preview-img[src^="data:image/png"]', { timeout: 60000 });
    assert.equal(await page.locator('.se-preview-error').count(), 0);

    // save: the file on disk has the scene, the image and the annotation, and matches the tour schema
    await page.click('#save');
    await page.waitForSelector('#msg .ok');
    const saved = JSON.parse(fs.readFileSync(tourFile(), 'utf8'));
    assert.equal(saved.scenes.length, 3);
    assert.equal(saved.scenes[2].slide.template, 'screenshot');
    assert.equal(saved.scenes[2].slide.image.file, 'images/order.png');
    assert.deepEqual(saved.scenes[2].slide.image.annotations[0].box, box);
    const { check } = await import('../src/schema.mjs');
    assert.deepEqual(check('tour', saved), []);
  });

  test('reorder: ↑ moves a scene, and the selection follows it', async () => {
    await page.click('.se-scene[data-i="2"] .se-up');
    const doc = JSON.parse(await page.$eval('#src', e => e.value));
    assert.deepEqual(doc.scenes.map(s => s.slide?.template ?? s.title), ['Intro', 'screenshot', 'The list']);
    assert.equal(await page.locator('.se-scene.on').getAttribute('data-i'), '1');
  });

  test('slide-preview warns about an overfull gallery', async () => {
    const doc = JSON.parse(fs.readFileSync(tourFile(), 'utf8'));
    doc.scenes = [{ title: 'Gallery', slide: { template: 'gallery', images: Array.from({ length: 5 }, (_, i) => ({ file: 'images/order.png', caption: `Shot ${i + 1}` })) } }];
    const r = await post('/api/slide-preview', { path: TOUR, doc, scene: 0 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.match(r.json.image, /^data:image\/png;base64,/);
    assert.ok(r.json.warnings.some(w => /gallery|5 images|fit/i.test(w)), JSON.stringify(r.json.warnings));
  });
});
