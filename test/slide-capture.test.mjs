// Slide captures (src/slide-capture.mjs), the loader's bookends, template scenes and slide look (src/declarative.mjs),
// and slide images in export/import (src/exchange.mjs).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boxToFraction, captureHash, captureId, imageSpecs, plannedCaptures, readCaptures, takeCaptures } from '../src/slide-capture.mjs';
import { ConfigError, loadTourJson } from '../src/declarative.mjs';
import { exportTour, importTour } from '../src/exchange.mjs';
import { check } from '../src/schema.mjs';
import { e2e } from './tier.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-capture-'));
const write = (file, doc) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof doc === 'string' || Buffer.isBuffer(doc) ? doc : JSON.stringify(doc)); return file; };
// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

// The loader tests need the slide-template schema (templates, image objects, bookends, logo); skipped until it is there.
const schemaReady = !check('tour', { bookends: true, slides: { logo: 'l.png' }, scenes: [{ slide: { template: 'title', images: [{ file: 'a.png' }, { capture: {} }] } }] }).length
  && !check('platform', { bookends: true, slides: { logo: 'l.png', font: 'Segoe UI' } }).length;
const needsSchema = schemaReady ? {} : { skip: 'needs the slide-template schema (src/schema-defs.mjs)' };

describe('boxToFraction', () => {
  const clip = { x: 100, y: 50, width: 400, height: 200 };
  test('inside the clip', () => {
    assert.deepEqual(boxToFraction({ x: 200, y: 100, width: 100, height: 50 }, clip), { x: 0.25, y: 0.25, w: 0.25, h: 0.25 });
  });
  test('partly outside: clamped to the clip', () => {
    assert.deepEqual(boxToFraction({ x: 50, y: 200, width: 100, height: 100 }, clip), { x: 0, y: 0.75, w: 0.125, h: 0.25 });
  });
  test('outside, or no box: null', () => {
    assert.equal(boxToFraction({ x: 600, y: 0, width: 10, height: 10 }, clip), null);
    assert.equal(boxToFraction({ x: 100, y: 50, width: 0, height: 10 }, clip), null);
    assert.equal(boxToFraction(null, clip), null);
  });
  test('rounded to 4 decimals', () => {
    assert.deepEqual(boxToFraction({ x: 1, y: 1, width: 1, height: 1 }, { x: 0, y: 0, width: 3, height: 7 }), { x: 0.3333, y: 0.1429, w: 0.3333, h: 0.1429 });
  });
});

describe('capture planning', () => {
  test('imageSpecs: image first, then images, empty ones left out', () => {
    assert.deepEqual(imageSpecs({ image: 'a.png', images: [{ file: 'b.png' }, { capture: {} }] }).map(x => [x.index, x.spec]),
      [[0, 'a.png'], [1, { file: 'b.png' }], [2, { capture: {} }]]);
    assert.deepEqual(imageSpecs({ images: [{ capture: {} }] }).map(x => x.index), [0]);
    assert.deepEqual(imageSpecs({}), []);
    assert.deepEqual(imageSpecs(undefined), []);
    assert.equal(captureId('scene-03', 0), 'scene-03-1');
  });
  test('captureHash: stable under key order, changes with the highlight or a target', () => {
    const a = { capture: { url: '/x', highlight: { role: 'button', name: 'Pay' } }, annotations: [{ target: 'Total', label: 'sum' }] };
    const b = { annotations: [{ label: 'other label', target: 'Total' }], capture: { highlight: { name: 'Pay', role: 'button' }, url: '/x' } };
    assert.match(captureHash(a), /^[0-9a-f]{16}$/);
    assert.equal(captureHash(a), captureHash(b));
    assert.notEqual(captureHash(a), captureHash({ ...a, capture: { ...a.capture, highlight: { role: 'button', name: 'Cancel' } } }));
    assert.notEqual(captureHash(a), captureHash({ ...a, annotations: [{ target: 'Subtotal' }] }));
  });
  test('plannedCaptures across scenes', () => {
    const scenes = [
      { title: 'App', steps: [] },
      { title: 'Shot', slide: { image: { capture: { highlight: '#hit' } }, images: [{ file: 'b.png' }, { capture: { url: '/b' }, annotations: [{ box: { x: 0, y: 0, w: 1, h: 1 } }, { target: 'B' }] }] } },
      { id: 'custom', title: 'Still', slide: { images: [{ still: 1 }, { capture: {} }] } },
    ];
    const p = plannedCaptures(scenes);
    assert.deepEqual(p.map(x => [x.id, x.sceneIndex, x.sceneId, x.index]), [['scene-02-1', 1, 'scene-02', 0], ['scene-02-3', 1, 'scene-02', 2], ['custom-2', 2, 'custom', 1]]);
    assert.deepEqual(p[1].targets, [null, 'B']);
    assert.deepEqual(p[0].capture, { highlight: '#hit' });
    assert.equal(p[0].hash, captureHash(scenes[1].slide.image));
  });
  test('readCaptures: absolute files by id; nothing yet is {}', () => {
    const dir = tmp();
    assert.deepEqual(readCaptures(dir), {});
    write(path.join(dir, 'captures.json'), { schema: 'aft-captures/1', captures: [{ id: 'scene-01-1', scene: 'scene-01', index: 0, hash: 'h', url: 'u', file: 'captures/scene-01-1.png', width: 10, height: 20, crop: 'viewport', highlight: null, targets: [] }] });
    assert.deepEqual(readCaptures(dir)['scene-01-1'], { file: path.join(dir, 'captures', 'scene-01-1.png'), width: 10, height: 20, highlight: null, targets: [], hash: 'h', url: 'u' });
  });
});

describe('loadTourJson: bookends, templates, slide look', needsSchema, () => {
  const story = { id: 'TODO-1', title: 'A story', acceptanceCriteria: ['one', 'two'] };
  const scenes = [{ title: 'Intro', narration: 'Hello.', slide: { body: 'x' } }];

  test('bookends: true adds 2 + 2 scenes, with no written number', () => {
    const dir = tmp();
    const def = loadTourJson(write(path.join(dir, 'a.tour.json'), { story, bookends: true, scenes }), {});
    assert.equal(def.scenes.length, 5);
    assert.equal(def.raw.scenes.length, 5);
    assert.deepEqual(def.scenes.map(s => s.slide?.template ?? null), ['title', 'criteria', null, 'results', 'closing']);
    assert.deepEqual(def.raw.scenes.map(s => s.slide?.template ?? null), ['title', 'criteria', null, 'results', 'closing']);
    assert.deepEqual(def.scenes.map(s => s.written), [null, null, 1, null, null]);
    assert.deepEqual(def.scenes.map(s => s.number), [1, 2, 3, 4, 5]);
    assert.equal(def.scenes[0].title, 'Title');
    assert.equal(def.bookends, true);
    // None: the scenes as written.
    const plain = loadTourJson(write(path.join(dir, 'b.tour.json'), { story, scenes }), {});
    assert.deepEqual(plain.scenes.map(s => s.written), [1]);
    assert.equal(plain.bookends, false);
  });

  test('the option beats the tour, the tour beats the platform', () => {
    const root = tmp();
    const pname = `bk${process.pid}`;
    const pdir = path.join(root, 'platforms', pname);
    write(path.join(pdir, 'platform.json'), { bookends: true });
    write(path.join(pdir, 'environments.json'), { default: 'local', local: { baseUrl: 'http://127.0.0.1:9/' } });
    const tourOf = (name, extra = {}) => write(path.join(pdir, 'tours', `${name}.tour.json`), { platform: pname, story, scenes, ...extra });
    assert.equal(loadTourJson(tourOf('p'), { toolRoot: root }).scenes.length, 5);
    assert.equal(loadTourJson(tourOf('off', { bookends: false }), { toolRoot: root }).scenes.length, 1);
    assert.equal(loadTourJson(tourOf('p2'), { toolRoot: root, bookends: false }).scenes.length, 1);
    const custom = loadTourJson(tourOf('off2', { bookends: false }), { toolRoot: root, bookends: { start: ['title'], end: [] } });
    assert.deepEqual(custom.scenes.map(s => s.slide?.template ?? null), ['title', null]);
  });

  test('a template scene needs no title or narration', () => {
    const dir = tmp();
    const def = loadTourJson(write(path.join(dir, 't.tour.json'), { story, scenes: [{ slide: { template: 'criteria' } }, { slide: { template: 'section', heading: 'Part two' } }] }), {});
    assert.deepEqual(def.scenes.map(s => s.title), ['Acceptance criteria', 'Part two']);
    assert.deepEqual(def.scenes.map(s => s.narration), ['', '']);
    // A scene without a template still needs its narration.
    assert.throws(() => loadTourJson(write(path.join(dir, 'n.tour.json'), { scenes: [{ title: 'X', slide: {} }] }), {}), /narration is required/);
  });

  test('platform slides: logo made absolute against the platform; the tour wins key by key', () => {
    const root = tmp();
    const pname = `sl${process.pid}`;
    const pdir = path.join(root, 'platforms', pname);
    write(path.join(pdir, 'platform.json'), { slides: { theme: 'light', accent: '#111111', logo: 'brand/logo.png', font: 'Segoe UI, sans-serif', footer: 'Team' } });
    write(path.join(pdir, 'environments.json'), { default: 'local', local: { baseUrl: 'http://127.0.0.1:9/' } });
    const tours = path.join(pdir, 'tours');
    const def = loadTourJson(write(path.join(tours, 'a.tour.json'), { platform: pname, slides: { accent: '#222222', font: 'fonts/x.woff2' }, scenes }), { toolRoot: root });
    assert.deepEqual(def.slides, { theme: 'light', accent: '#222222', logo: path.join(pdir, 'brand', 'logo.png'), font: path.join(tours, 'fonts', 'x.woff2'), footer: 'Team' });
    // A stand-alone tour's own logo, against the tour's folder; a font-family list is left alone.
    const dir = tmp();
    const own = loadTourJson(write(path.join(dir, 'b.tour.json'), { slides: { logo: 'logo.svg', font: 'Inter, Arial' }, scenes }), {});
    assert.deepEqual(own.slides, { logo: path.join(dir, 'logo.svg'), font: 'Inter, Arial' });
  });

  test('image objects: a missing "file" is a config error; captures and stills are the run\'s', () => {
    const dir = tmp();
    write(path.join(dir, 'a.png'), PNG);
    const ok = { title: 'S', narration: 'n', slide: { template: 'gallery', images: [{ file: 'a.png', caption: 'A' }, { still: 1 }, { capture: { highlight: '#x' } }] } };
    loadTourJson(write(path.join(dir, 'ok.tour.json'), { scenes: [ok] }), {});
    const bad = { title: 'S', narration: 'n', slide: { template: 'gallery', images: [{ file: 'a.png' }, { file: 'nope.png' }] } };
    assert.throws(() => loadTourJson(write(path.join(dir, 'bad.tour.json'), { scenes: [bad] }), {}), e => e instanceof ConfigError && /scenes\[0\]\.slide: slide image "nope\.png" not found/.test(e.message));
    assert.throws(() => loadTourJson(write(path.join(dir, 'bad2.tour.json'), { bookends: true, scenes: [{ title: 'S', narration: 'n', slide: { image: { file: 'gone.png' } } }] }), {}),
      e => e instanceof ConfigError && /scenes\[0\]\.slide: slide image "gone\.png"/.test(e.message));
  });

  test('export and import carry image objects and images[]', () => {
    const root = tmp();
    const pname = `ex${process.pid}`;
    write(path.join(root, 'platforms', pname, 'platform.json'), {});
    write(path.join(root, 'platforms', pname, 'environments.json'), { default: 'local', local: { baseUrl: 'http://127.0.0.1:9/' } });
    const dir = path.join(root, 'work');
    write(path.join(dir, 'shots', 'a.png'), PNG);
    write(path.join(dir, 'b.png'), Buffer.concat([PNG, Buffer.from([0])]));
    write(path.join(dir, 'logo.png'), PNG);
    const tourFile = write(path.join(dir, 'x.tour.json'), { name: 'x', slides: { logo: 'logo.png' }, scenes: [
      { title: 'One', narration: 'n', slide: { template: 'screenshot', image: { file: 'shots/a.png', annotations: [{ box: { x: 0, y: 0, w: 0.5, h: 0.5 }, label: 'here' }] } } },
      { title: 'Two', narration: 'n', slide: { template: 'gallery', images: ['b.png', { file: 'shots/a.png', caption: 'again' }, { capture: { highlight: '#hit' } }, { still: 1 }] } },
      { title: 'Three', narration: 'n', slide: { image: 'b.png' } }] });
    const { doc } = exportTour(tourFile, { toolRoot: root });
    assert.deepEqual(Object.keys(doc.files).sort(), ['a.png', 'b.png', 'logo.png']);
    assert.equal(doc.tour.scenes[0].slide.image.file, 'a.png');
    assert.deepEqual(doc.tour.scenes[0].slide.image.annotations, [{ box: { x: 0, y: 0, w: 0.5, h: 0.5 }, label: 'here' }]);
    assert.deepEqual(doc.tour.scenes[1].slide.images, ['b.png', { file: 'a.png', caption: 'again' }, { capture: { highlight: '#hit' } }, { still: 1 }]);
    const bundle = write(path.join(root, 'x.aft.json'), doc);
    const r = importTour(bundle, { toolRoot: root, platform: pname });
    const t = JSON.parse(fs.readFileSync(r.tour, 'utf8'));
    assert.equal(t.scenes[0].slide.image.file, 'x-files/a.png');
    assert.deepEqual(t.scenes[1].slide.images, ['x-files/b.png', { file: 'x-files/a.png', caption: 'again' }, { capture: { highlight: '#hit' } }, { still: 1 }]);
    assert.equal(t.scenes[2].slide.image, 'x-files/b.png');
    assert.equal(t.slides.logo, 'x-files/logo.png');
    assert.deepEqual(fs.readFileSync(path.join(path.dirname(r.tour), 'x-files', 'b.png')), fs.readFileSync(path.join(dir, 'b.png')));
    // The imported tour loads: its image files are where it says.
    assert.equal(loadTourJson(r.tour, { toolRoot: root }).scenes.length, 3);
  });
});

describe('takeCaptures in a real browser', e2e({ timeout: 120000 }), () => {
  const page = `<!doctype html><html><body style="margin:0;background:#fff">
    <div id="hit" style="position:absolute;left:100px;top:80px;width:200px;height:120px;background:#f00">Hit me</div>
    <div class="pii" style="position:absolute;left:400px;top:300px;width:100px;height:60px;background:#00f">secret</div>
    <button style="position:absolute;left:500px;top:100px;width:80px;height:30px">Save</button>
  </body></html>`;
  const pngSize = file => { const b = fs.readFileSync(file); return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }; };

  test('highlight boxes, element crops, masks and missing targets', async () => {
    const { Tour } = await import('../src/recorder.mjs');
    const { servePages } = await import('../src/slides.mjs');
    const { StepError } = await import('../src/steps.mjs');
    const site = tmp();
    write(path.join(site, 'index.html'), page);
    const pages = await servePages(site);
    const outDir = tmp();
    const t = new Tour({ outDir, viewport: { width: 800, height: 600 }, dryRun: true, mask: { selectors: ['.pii'] } });
    await t.start({ cursor: false, trace: false });
    try {
      const baseUrl = pages.url + '/';
      const opts = { timeouts: { find: 1500 } };
      const report = [];
      const scene = { title: 'Shot', slide: { template: 'gallery', images: [
        { capture: { url: 'index.html', highlight: '#hit' }, annotations: [{ target: { role: 'button', name: 'Save' } }, { box: { x: 0, y: 0, w: 0.1, h: 0.1 } }] },
        { capture: { url: 'index.html', highlight: '#hit', crop: 'element', pad: 10 } },
      ] } };
      const entries = await takeCaptures(t, scene, { sceneId: 'scene-02', baseUrl, opts, outDir, report, dryRun: false });
      assert.deepEqual(entries.map(e => [e.ok, e.action, e.step, e.kind, e.scene]), [[true, 'capture', '-', 'action', 'scene-02'], [true, 'capture', '-', 'action', 'scene-02']]);
      assert.equal(report.length, 2);
      assert.deepEqual(report[0].spec, { capture: scene.slide.images[0].capture });
      const caps = readCaptures(outDir);
      const doc = JSON.parse(fs.readFileSync(path.join(outDir, 'captures.json'), 'utf8'));
      assert.equal(doc.schema, 'aft-captures/1');
      assert.deepEqual(doc.captures.map(c => c.file), ['captures/scene-02-1.png', 'captures/scene-02-2.png']);
      // Viewport: the highlight is the element's box over the viewport.
      const v = caps['scene-02-1'];
      const near = (a, b) => assert.ok(Math.abs(a - b) <= 0.01, `${a} vs ${b}`);
      near(v.highlight.x, 100 / 800); near(v.highlight.y, 80 / 600); near(v.highlight.w, 200 / 800); near(v.highlight.h, 120 / 600);
      near(v.targets[0].x, 500 / 800); near(v.targets[0].y, 100 / 600);
      assert.equal(v.targets[1], null);
      assert.deepEqual(pngSize(v.file), { width: 800, height: 600 });
      assert.equal(v.hash, captureHash(scene.slide.images[0]));
      // Element crop: the box and its padding.
      const el = caps['scene-02-2'];
      assert.deepEqual(pngSize(el.file), { width: 220, height: 140 });
      assert.deepEqual([el.width, el.height], [220, 140]);
      near(el.highlight.x, 10 / 220); near(el.highlight.w, 200 / 220);
      // No extra page is left open, and no extra video.
      assert.equal(t.context.pages().length, 1);

      // The mask: Playwright paints the masked element over (magenta), on top of the in-page blur.
      const probe = await t.context.newPage();
      const px = await probe.evaluate(async ({ src, points }) => {
        const img = new Image(); img.src = src; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        const g = c.getContext('2d'); g.drawImage(img, 0, 0);
        return points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)]);
      }, { src: `data:image/png;base64,${fs.readFileSync(v.file).toString('base64')}`, points: [[450, 330], [200, 140]] });
      await probe.close();
      const [masked, hit] = px;
      assert.ok(masked[0] > 200 && masked[1] < 80 && masked[2] > 200, `masked pixel ${masked}`);
      assert.ok(hit[0] > 200 && hit[1] < 60 && hit[2] < 60, `highlighted element pixel ${hit}`);

      // The main page as the previous scene left it (no url).
      await t.page.goto(baseUrl + 'index.html');
      await takeCaptures(t, { slide: { image: { capture: { highlight: { role: 'button', name: 'Save' } } } } }, { sceneId: 'scene-03', baseUrl, opts, outDir, report, dryRun: false });
      near(readCaptures(outDir)['scene-03-1'].highlight.x, 500 / 800);
      assert.equal(JSON.parse(fs.readFileSync(path.join(outDir, 'captures.json'), 'utf8')).captures.length, 3);

      // A highlight that isn't on the page: a SCRIPT failure naming it; collected in a dry run.
      const missing = { slide: { image: { capture: { url: 'index.html', highlight: { role: 'button', name: 'Svae' } } } } };
      await assert.rejects(takeCaptures(t, missing, { sceneId: 'scene-04', baseUrl, opts, outDir, report, dryRun: false }),
        e => e instanceof StepError && e.failure === 'script' && /SCRIPT failure: scene-04 capture 1 highlight .*Svae/.test(e.message) && /did you mean "Save"/.test(e.message));
      const collected = await takeCaptures(t, missing, { sceneId: 'scene-04', baseUrl, opts, outDir, report: null, dryRun: true });
      assert.equal(collected[0].ok, false);
      assert.equal(collected[0].failure, 'script');
      assert.match(collected[0].error, /Svae/);
      assert.equal(t.context.pages().length, 1);
    } finally {
      await t.close();
      await pages.close();
    }
  });
});
