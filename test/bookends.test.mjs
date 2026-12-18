// Standard slides end to end (src/slide-templates.mjs, src/slide-capture.mjs, the CLI's render order): --bookends adds
// title + criteria before a tour and results + closing after it, slides filled in from the run's results are drawn
// after the browser scenes, a capture's highlight box lands on its element, validate reports an overfull gallery,
// `aft slide add` / `aft slides templates`, a binding with no value, and --reuse taking captures and stills along.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { e2e } from './tier.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(root, 'src', 'cli.mjs');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-bookends-'));
const outRoot = path.join(work, 'out');

/** Runs the CLI with --json; resolves { code, doc, stderr }. */
function cli(args, { cwd = work } = {}) {
  return new Promise(ok => {
    const p = spawn(process.execPath, [cliPath, ...args, '--json'], { windowsHide: true, cwd,
      env: { ...process.env, AFT_OUT_DIR: outRoot, MSYS_NO_PATHCONV: '1' } });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; });
    p.stderr.on('data', d => { stderr += d; });
    p.on('close', code => { let doc = null; try { doc = JSON.parse(stdout); } catch { /* below */ } ok({ code, doc, stderr }); });
  });
}

const write = (file, doc) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2)); return file; };
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));

// The tour's own page: a heading, a status line and a solid red button at a fixed place.
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bookends demo</title>
<style>body{margin:0;font:24px system-ui;background:#fff}h1{margin:40px}#status{margin:0 40px}
#hit{position:absolute;left:300px;top:260px;width:240px;height:120px;background:#ff0000;border:0;color:#ff0000;font-size:1px}</style></head>
<body><h1>Bookends demo</h1><p id="status">Ready</p><button id="hit">Press</button></body></html>`;
const BUTTON0 = { x: 300, y: 260, w: 240, h: 120 }, BUTTON = BUTTON0;

const STORY = { id: 'DEMO-7', title: 'Bookends demo', description: 'A page with a heading, a status and a button.',
  acceptanceCriteria: ['The heading shows', 'The status says Done', 'The button is there'] };

const TOUR = {
  name: 'bookends-demo', pages: 'pages', story: STORY,
  scenes: [
    { title: 'Heading', narration: 'The page opens with its heading.', url: 'index.html', criteria: [1],
      steps: [{ verify: { role: 'heading', name: 'Bookends demo' } }] },
    { title: 'Status', narration: 'The status should say done, but it does not yet.', criteria: [2],
      steps: [{ verify: '#status', text: 'Done', timeout: 1500, knownIssue: { note: 'the status never changes yet', ticket: 'DEMO-8' } }] },
    { title: 'Button', narration: 'The button is there.', criteria: [3], steps: [{ verify: { role: 'button', name: 'Press' } }] },
    { title: 'The button', narration: 'Here is the button, highlighted.', slide: { template: 'screenshot', image: { capture: { url: 'index.html', highlight: '#hit' } } } },
  ],
};

const tourDir = path.join(work, 'demo');
write(path.join(tourDir, 'pages', 'index.html'), PAGE);
const tourFile = write(path.join(tourDir, 'bookends-demo.tour.json'), TOUR);

/** The tone of the item of an expanded slide that mentions text: its "tone", else a leading or trailing ✓ △ ✗ ℹ. */
function toneOf(slide, text) {
  const glyph = { '✓': 'ok', '△': 'warn', '✗': 'bad', 'ℹ': 'info' };
  const fromText = s => { const m = String(s).trim().match(/^([✓△✗ℹ])|([✓△✗ℹ])$/u); return m ? glyph[m[1] ?? m[2]] : null; };
  let found = null;
  const walk = (v, tone) => {
    if (found) return;
    if (typeof v === 'string') { if (v.includes(text)) found = tone ?? fromText(v) ?? 'none'; return; }
    if (Array.isArray(v)) {
      // A table row of cells: a glyph in any cell is the row's tone.
      if (v.every(c => typeof c === 'string' || (c && typeof c === 'object' && 'text' in c)) && v.some(c => String(c.text ?? c).includes(text))) {
        found = tone ?? v.map(c => c.tone ?? fromText(c.text ?? c)).find(Boolean) ?? 'none';
        return;
      }
      for (const x of v) walk(x, tone);
      return;
    }
    if (v && typeof v === 'object') {
      if (Array.isArray(v.cells) && v.cells.some(c => String(c?.text ?? c).includes(text))) { found = v.tone ?? v.cells.map(c => c?.tone ?? fromText(c?.text ?? c)).find(Boolean) ?? 'none'; return; }
      for (const [k, x] of Object.entries(v)) if (k !== 'tone') walk(x, v.tone ?? tone);
    }
  };
  walk(slide);
  return found;
}

/** The share of pixels inside box (pixels) of a PNG that are red, read through a canvas in a real browser. */
async function redShare(png, box) {
  const { launchChromium } = await import('../src/browser.mjs');
  const browser = await launchChromium({ headless: true });
  try {
    const page = await browser.newPage();
    const data = `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`;
    return await page.evaluate(async ({ data, box }) => {
      const img = new Image();
      img.src = data;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const x = Math.max(0, Math.round(box.x)), y = Math.max(0, Math.round(box.y));
      const w = Math.min(c.width - x, Math.round(box.w)), h = Math.min(c.height - y, Math.round(box.h));
      const px = g.getImageData(x, y, w, h).data;
      let red = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60) red++;
      return red / (w * h);
    }, { data, box });
  } finally { await browser.close(); }
}

describe('standard slides end to end', e2e({ concurrency: 1, timeout: 900000 }), () => {
  let first = null;

  test('aft run --bookends: four slides around the tour, results with ✓ △ ✓, a capture on the red button', async () => {
    const r = await cli(['run', tourFile, '--bookends', '--speech', 'silent', '--keep-intermediates']); // the scene wavs are checked below
    assert.equal(r.code, 0, r.stderr.slice(-3000));
    assert.equal(r.doc.ok, true);
    const run = r.doc.runDir;
    first = run;
    // Four more scenes than the file has: each filmed scene is narrated (scene-NN.wav).
    const wavs = fs.readdirSync(run).filter(f => /^scene-\d+\.wav$/.test(f)).sort();
    assert.equal(wavs.length, TOUR.scenes.length + 4, wavs.join(', '));
    assert.deepEqual(wavs, wavs.map((_, i) => `scene-${String(i + 1).padStart(2, '0')}.wav`));
    // The results slide, as filled in from the run (slides/<id>.json).
    const expanded = fs.readdirSync(path.join(run, 'slides')).filter(f => /^scene-\d+\.json$/.test(f)).map(f => readJson(path.join(run, 'slides', f)));
    const results = expanded.find(x => x.slide.layout === 'results');
    assert.ok(results, `no results slide among ${expanded.map(x => `${x.id}:${x.slide.layout}`).join(', ')}`);
    assert.deepEqual(STORY.acceptanceCriteria.map(t => toneOf(results.slide, t)), ['ok', 'warn', 'ok'], JSON.stringify(results.slide));
    assert.ok(fs.existsSync(path.join(run, 'slides', `${results.id}.png`)));
    // The capture: its highlight box encloses the button, and the pixels inside it are mostly red.
    const caps = readJson(path.join(run, 'captures.json'));
    assert.equal(caps.schema, 'aft-captures/1');
    const cap = caps.captures.find(c => c.scene === 'scene-06');
    assert.ok(cap?.highlight, JSON.stringify(caps));
    const px = { x: cap.highlight.x * cap.width, y: cap.highlight.y * cap.height, w: cap.highlight.w * cap.width, h: cap.highlight.h * cap.height };
    // The image is in device pixels (2× when the run records the screencast); the button's box is in CSS pixels of the
    // 1440-wide viewport the capture keeps.
    const k = cap.width / 1440;
    const BUTTON = { x: BUTTON0.x * k, y: BUTTON0.y * k, w: BUTTON0.w * k, h: BUTTON0.h * k };
    const slack = 3 * k;
    assert.ok(px.x <= BUTTON.x + slack && px.y <= BUTTON.y + slack, JSON.stringify(px));
    assert.ok(px.x + px.w >= BUTTON.x + BUTTON.w - slack && px.y + px.h >= BUTTON.y + BUTTON.h - slack, JSON.stringify(px));
    assert.ok(px.w * px.h <= BUTTON.w * BUTTON.h * 3, `the box is much bigger than the button: ${JSON.stringify(px)}`);
    const share = await redShare(path.join(run, cap.file), px);
    assert.ok(share > 0.5, `only ${Math.round(share * 100)}% of the box is red`);
    // The copy of the tour says what this run did.
    const source = readJson(path.join(run, 'source', 'bookends-demo.tour.json'));
    assert.equal(source.bookends, true);
  });

  test('aft run --reuse with no browser change: captures and stills come along, the browser isn\'t started', async () => {
    assert.ok(first, 'needs the run above');
    const r = await cli(['run', tourFile, '--reuse', '--bookends', '--speech', 'silent']);
    assert.equal(r.code, 0, r.stderr.slice(-3000));
    assert.match(r.stderr, /the browser isn't started/);
    assert.match(r.stderr, /capture\(s\) taken from/);
    const run = r.doc.runDir;
    assert.notEqual(run, first);
    const caps = readJson(path.join(run, 'captures.json'));
    assert.ok(caps.captures.some(c => c.scene === 'scene-06' && fs.existsSync(path.join(run, c.file))));
    for (const id of ['scene-03', 'scene-04', 'scene-05']) assert.ok(fs.existsSync(path.join(run, 'screens', `${id}.png`)), `${id} still`);
    assert.ok(!fs.existsSync(path.join(run, 'recording.webm')));
  });

  test('aft validate: a gallery of five images is reported as not fitting', async () => {
    const dir = path.join(work, 'gallery');
    fs.mkdirSync(dir, { recursive: true });
    // Any small picture will do: the button capture above if there is one, else a 1×1 PNG.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
    for (let i = 1; i <= 5; i++) fs.writeFileSync(path.join(dir, `shot-${i}.png`), png);
    const file = write(path.join(dir, 'gallery.tour.json'), { name: 'gallery-demo', style: 'explainer',
      scenes: [{ title: 'Shots', narration: 'Five pictures on one slide.', slide: { template: 'gallery', images: [1, 2, 3, 4, 5].map(i => ({ file: `shot-${i}.png`, caption: `Shot ${i}` })) } }] });
    const r = await cli(['validate', file]);
    // A warning, not a failure (AGENTS.md, the schema's "images"): validate passes and the slide is drawn.
    assert.equal(r.code, 0, r.stderr.slice(-3000));
    const md = fs.readFileSync(path.join(r.doc.runDir, 'validation.md'), 'utf8');
    assert.match(md, /⚠ scene-01 \(gallery\): has 5 images/, md);
    assert.doesNotMatch(md, /✘/, md);
    assert.ok(fs.readdirSync(path.join(r.doc.runDir, 'slides')).some(f => f.endsWith('.png')), 'slide drawn');
    // render draws it too, with the warning in its log.
    const rr = await cli(['render', file, '--slides-only']);
    assert.equal(rr.code, 0, rr.stderr.slice(-3000));
    assert.match(rr.stderr, /⚠ scene-01 \(gallery\): has 5 images/);
  });

  test('aft slide add --template criteria --after 1 inserts scene 2, and the file still matches its schema', async () => {
    const file = path.join(work, 'add.tour.json');
    fs.copyFileSync(tourFile, file);
    const r = await cli(['slide', 'add', file, '--template', 'criteria', '--after', '1']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.doc.data.scene, 2);
    assert.equal(r.doc.data.template, 'criteria');
    const doc = readJson(file);
    assert.equal(doc.scenes.length, TOUR.scenes.length + 1);
    assert.equal(doc.scenes[1].slide.template, 'criteria');
    const v = await cli(['validate', file, '--schema-only']);
    assert.equal(v.code, 0, v.stderr);
    // An unknown template is a usage error naming the ones there are.
    const bad = await cli(['slide', 'add', file, '--template', 'nope']);
    assert.equal(bad.code, 1);
    assert.match(bad.doc.error.message, /closing/);
  });

  test('aft slides templates lists the ten templates', async () => {
    const r = await cli(['slides', 'templates']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.doc.data.templates.map(t => t.name), ['title', 'problem', 'criteria', 'screenshot', 'before-after', 'gallery', 'how-to', 'section', 'results', 'closing']);
  });

  test('{story.id} in a tour with no story: exit 1, naming the scene', async () => {
    const file = write(path.join(work, 'nostory', 'nostory.tour.json'), { name: 'nostory', style: 'explainer',
      scenes: [{ title: 'Intro', narration: 'An introduction.', slide: { heading: 'Intro' } }, { title: 'Ticket', narration: 'About the ticket.', slide: { heading: 'Ticket {story.id}' } }] });
    const r = await cli(['render', file, '--speech', 'silent']);
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.doc.error.message, /scene-02/);
    assert.match(r.doc.error.message, /story\.id/);
  });
});
