// Standard slides (src/slide-templates.mjs): templates, bindings, phases, checks, bookends, images and annotations,
// and how src/slides.mjs draws them. Golden HTML in test/fixture/slides/<template>.html (UPDATE_GOLDEN=1 rewrites).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  BindError, TEMPLATES, TEMPLATE_NAMES, bind, bindContext, bookendScenes, checkTemplates, countWords, templateWarnings, expandSlide, listTemplates,
  newTemplateScene, remapBox, slidePhase, templateTitle,
} from '../src/slide-templates.mjs';
import { closePreview, imageSize, outline, previewSlide, renderSlides, slideHtml } from '../src/slides.mjs';
import { e2e } from './tier.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const goldenDir = path.join(here, 'fixture', 'slides');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-tpl-'));

// ---- A PNG written here: w×h of one colour ----------------------------------------------------------------------

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(w, h, [r, g, b] = [128, 128, 128]) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

// ---- A fixed context ----------------------------------------------------------------------------------------------

const story = { id: 'TODO-202', title: 'Clear completed tasks', description: 'Completed tasks pile up and hide the ones still to do.',
  acceptanceCriteria: ['A Clear completed button removes every completed task', 'The items-left counter is unchanged', 'Active tasks stay in the list'] };
const report = { result: 'PASSED', review: { verdict: 'passed-with-issues', label: 'PASSED WITH KNOWN ISSUES' },
  criteria: [{ id: '1', status: 'met', checks: 1 }, { id: '2', status: 'NOT MET', checks: 1 }, { id: '3', status: 'known issue', checks: 1 }],
  steps: [{ kind: 'check', ok: true }, { kind: 'check', ok: false }, { kind: 'check', ok: false, knownIssue: {} }, { kind: 'action', ok: true }], time: { machine: 96 } };

const SLIDES = {
  title: { template: 'title' },
  problem: { template: 'problem', who: 'Anyone with a long list', goal: 'Tidy up in one click' },
  criteria: { template: 'criteria', marks: true },
  screenshot: { template: 'screenshot', image: { capture: { label: 'Clear completed' }, zoom: true, annotations: [{ box: { x: 0, y: 0, w: 0.5, h: 0.25 }, style: 'arrow', label: 'Title' }] } },
  'before-after': { template: 'before-after', images: [{ file: 'shot.png' }, { still: 1 }] },
  gallery: { template: 'gallery', images: [{ file: 'shot.png', caption: 'One' }, { file: 'shot.png', caption: 'Two', annotations: [{ box: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, style: 'blur' }] }, { file: 'shot.png', caption: 'Three', annotations: [{ box: { x: 0.5, y: 0, w: 0.25, h: 0.5 }, style: 'marker', label: 'Here' }] }] },
  'how-to': { template: 'how-to' },
  section: { template: 'section', heading: 'Part two', subtitle: 'The details' },
  results: { template: 'results' },
  closing: { template: 'closing', cta: 'Try it on the test environment', contact: 'Ask the todo team' },
};

function fixture() {
  const dir = tmp();
  const shot = path.join(dir, 'shot.png');
  fs.writeFileSync(shot, png(4, 3));
  const all = [{ title: 'Add tasks', steps: [] }, { title: 'Clear them', steps: [] }, ...TEMPLATE_NAMES.map(n => ({ slide: SLIDES[n] }))];
  const scenes = all.map((s, i) => ({ id: `scene-${String(i + 1).padStart(2, '0')}`, number: i + 1, written: i + 1, title: s.title ?? templateTitle(s.slide.template, s.slide), slide: s.slide, browser: !s.slide }));
  const shotScene = scenes.find(s => s.slide?.template === 'screenshot');
  const ctx = bindContext({ story, tour: { name: 'clear-completed', platform: 'todomvc' }, run: { id: '20261217-101010-abcd', date: '2026-12-17' }, scenes, report,
    stills: { 'scene-01': shot, 'scene-02': shot }, captures: { [`${shotScene.id}-1`]: { file: shot, width: 4, height: 3, highlight: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, targets: [null] } }, audience: 'QA', seconds: 96 });
  return { dir, shot, scenes, ctx };
}

test('templates: the registry matches the names, each with a title, phase and fields', () => {
  assert.deepEqual(Object.keys(TEMPLATES), TEMPLATE_NAMES);
  assert.deepEqual(TEMPLATE_NAMES, ['title', 'problem', 'criteria', 'screenshot', 'before-after', 'gallery', 'how-to', 'section', 'results', 'closing']);
  const list = listTemplates();
  assert.deepEqual(list.map(t => t.name), TEMPLATE_NAMES);
  for (const t of list) {
    assert.ok(t.title && t.shows && t.filledFrom, t.name);
    assert.ok(['pre', 'post', 'either'].includes(t.phase), t.name);
    for (const f of t.fields) assert.deepEqual(Object.keys(f), ['name', 'type', 'required', 'description']);
  }
  assert.equal(templateTitle('criteria'), 'Acceptance criteria');
  assert.equal(templateTitle('section', { heading: 'Part two' }), 'Part two');
  assert.equal(templateTitle('section'), 'Section');
  assert.equal(countWords(3), 'three');
  assert.equal(countWords(42), 'forty-two');
});

test('golden HTML: each of the ten templates', () => {
  const { dir, scenes, ctx } = fixture();
  fs.mkdirSync(goldenDir, { recursive: true });
  for (const s of scenes.filter(x => x.slide)) {
    const ex = expandSlide(s, ctx, { dir });
    const html = slideHtml({ number: s.number, title: ex.title, slide: ex.slide }, { dir, style: { footer: 'TODO-202' }, total: scenes.length });
    const file = path.join(goldenDir, `${s.slide.template}.html`);
    if (process.env.UPDATE_GOLDEN) fs.writeFileSync(file, html);
    assert.ok(fs.existsSync(file), `${file} is missing (UPDATE_GOLDEN=1 writes it)`);
    // A checkout may turn the golden's line ends into CRLF (core.autocrlf): compare the text.
    assert.equal(html, fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), `${s.slide.template}: differs from ${file} (UPDATE_GOLDEN=1 rewrites it)`);
    assert.match(html, new RegExp(`class="[^"]*t-${s.slide.template}`));
  }
});

test('templates: what each one fills in, and its default narration', () => {
  const { dir, scenes, ctx } = fixture();
  const ex = Object.fromEntries(scenes.filter(s => s.slide).map(s => [s.slide.template, expandSlide(s, ctx, { dir })]));
  assert.deepEqual([ex.title.slide.kicker, ex.title.slide.heading, ex.title.slide.subtitle], ['TODO-202', 'Clear completed tasks', 'todomvc · 2026-12-17 · QA']);
  assert.equal(ex.title.narration, 'This video shows TODO-202: Clear completed tasks. It covers three acceptance criteria.');
  assert.deepEqual(ex.problem.slide.columns.map(c => c.heading), ['The problem', 'Who it affects', 'The goal']);
  assert.equal(ex.problem.slide.columns[0].body, story.description);
  assert.deepEqual(ex.criteria.slide.table.rows.map(r => r.tone), ['ok', 'bad', 'warn']);
  assert.equal(ex.criteria.narration, '1 of 3 acceptance criteria are met.');
  // The capture's highlight box comes first, then the annotation; zoom: true is that box with room around it.
  const img = ex.screenshot.slide.images[0];
  assert.deepEqual(img.annotations.map(a => [a.style, a.label]), [['box', 'Clear completed'], ['arrow', 'Title']]);
  assert.deepEqual(img.zoom, { x: 0, y: 0.375, w: 1, h: 0.5 });
  assert.deepEqual(ex['before-after'].slide.images.map(i => [i.label, !!i.file]), [['Before', true], ['After', true]]);
  assert.equal(ex.gallery.slide.images.length, 3);
  assert.deepEqual(ex['how-to'].slide.images.map(i => [i.label, i.caption]), [['1', 'Add tasks'], ['2', 'Clear them']]);
  assert.deepEqual([ex.section.slide.heading, ex.section.slide.subtitle], ['Part two', 'The details']);
  assert.equal(ex.results.slide.stats[0].value, 'PASSED WITH KNOWN ISSUES');
  assert.deepEqual(ex.results.slide.stats.slice(1).map(s => s.value), ['2', '1 of 3', '1:36']);
  assert.equal(ex.results.narration, 'The result: PASSED WITH KNOWN ISSUES. 1 of 3 acceptance criteria are met.');
  assert.equal(ex.closing.slide.callout, 'TODO-202 is ready for review');
  assert.equal(ex.closing.narration, 'TODO-202 is ready for review. Try it on the test environment.');
  // Before the run: plain, with the count as said.
  const pre = expandSlide({ id: 'scene-01', title: 'AC', slide: { template: 'criteria' } }, bindContext({ story }), {});
  assert.equal(pre.slide.table.rows.length, 3);
  assert.ok(pre.slide.table.rows.every(r => Array.isArray(r)));
  assert.equal(pre.narration, 'There are three acceptance criteria.');
  // No story: graceful.
  const bare = expandSlide({ id: 'scene-01', slide: { template: 'title' } }, bindContext({ tour: { name: 'demo' } }), {});
  assert.equal(bare.slide.heading, 'demo');
  assert.equal(bare.slide.kicker, undefined);
  assert.equal(bare.narration, 'This video shows demo.');
  for (const s of ['title', 'criteria', 'results', 'closing']) for (const k of Object.keys(ex[s].slide)) assert.ok(!['marks', 'who', 'goal', 'cta', 'contact', 'template', '_images'].includes(k), `${s}: ${k}`);
});

test('bindings: every key, {{, untouched {data.x}, errors that name the scene, field and key, lenient ‹key›', () => {
  const { ctx } = fixture();
  const all = '{story.id}|{story.title}|{story.description}|{criteria}|{criteria.count}|{criteria.countWords}|{result.verdict}|{result.status}|{result.criteria}|{result.met}|{result.total}|{result.scenes}|{result.checks}|{result.time}|{run.date}|{run.id}|{platform}|{tour.name}|{audience}';
  const out = bind(all, ctx).split('|');
  assert.equal(out.length, 19);
  assert.ok(out.every(v => v && !/[{}‹]/.test(v)), out.join(' | '));
  assert.deepEqual(out.slice(4, 6), ['3', 'three']);
  assert.equal(out[7], 'passed-with-issues');
  assert.match(out[8], /^✓ A Clear .*; ✗ The items.*; △ Active/);
  assert.equal(out[13], '1:36');
  assert.equal(bind('{{story.id} and {data.x} and {nope}', ctx), '{story.id} and {data.x} and {nope}');
  const none = bindContext({ story: { title: 'x' } });
  assert.throws(() => expandSlide({ id: 'scene-03', title: 'T', slide: { heading: '{story.id} is here' } }, none, {}), e => e instanceof BindError
    && e.scene === 'scene-03' && e.field === 'slide.heading' && e.key === 'story.id' && e.message === 'scene-03 slide.heading: {story.id} has no value (the tour has no story.id)');
  assert.throws(() => expandSlide({ id: 'scene-02', title: 'T', narration: 'Result: {result.verdict}.', slide: {} }, none, {}), /scene-02 narration: \{result\.verdict\} has no value \(there is no run result yet\)/);
  const lenient = bindContext({ story: { title: 'x' }, lenient: true });
  assert.equal(expandSlide({ id: 'scene-03', title: 'T', slide: { heading: '{story.id} is here' } }, lenient, {}).slide.heading, '‹story.id› is here');
  assert.equal(bind('{audience}', bindContext({})), '');
  // A bullets item "{criteria}" is one item per criterion; "{result.criteria}" carries ✓ ✗ △, which become tones.
  const ex = expandSlide({ id: 'scene-04', title: 'T', slide: { bullets: ['first', '{criteria}', '{result.criteria}'] } }, ctx, {});
  assert.equal(ex.slide.bullets.length, 7);
  assert.deepEqual(ex.slide.bullets.slice(1, 4), story.acceptanceCriteria);
  assert.deepEqual(ex.slide.bullets.slice(4).map(b => b[0]), ['✓', '✗', '△']);
  const html = slideHtml({ number: 1, title: 'T', slide: ex.slide });
  assert.match(html, /<li class="ok">A Clear/);
  assert.match(html, /<li class="bad">The items/);
  assert.match(html, /<li class="warn">Active/);
  // Story text with braces stays as written.
  const braces = bindContext({ story: { id: 'X-1', title: 'Use {story.id} or {{' } });
  assert.equal(expandSlide({ id: 'scene-01', slide: { template: 'title' } }, braces, {}).slide.heading, 'Use {story.id} or {{');
});

test('slidePhase: templates, marks, images and {result.*}', () => {
  const app = { title: 'App', steps: [] };
  const crit = { slide: { template: 'criteria' } };
  const scenes = [crit, app, { slide: { template: 'criteria' } }];
  assert.equal(slidePhase(scenes[0], scenes), 'pre');
  assert.equal(slidePhase(scenes[2], scenes), 'post'); // marks auto, after the last browser scene
  assert.equal(slidePhase({ slide: { template: 'criteria', marks: true } }, [app]), 'post');
  assert.equal(slidePhase({ slide: { template: 'criteria', marks: false } }, [app]), 'pre');
  const noBrowser = [{ slide: { template: 'title' } }, { slide: { template: 'criteria' } }];
  assert.equal(slidePhase(noBrowser[1], noBrowser), 'pre');
  for (const t of ['results', 'how-to']) assert.equal(slidePhase({ slide: { template: t } }, []), 'post');
  for (const t of ['title', 'problem', 'section', 'closing']) assert.equal(slidePhase({ slide: { template: t } }, []), 'pre');
  assert.equal(slidePhase({ slide: { template: 'screenshot', image: { capture: {} } } }, []), 'post');
  assert.equal(slidePhase({ slide: { template: 'gallery', images: [{ file: 'a.png' }, { still: 2 }] } }, []), 'post');
  assert.equal(slidePhase({ slide: { template: 'screenshot', image: 'a.png' } }, []), 'pre');
  assert.equal(slidePhase({ slide: { heading: 'Verdict: {result.verdict}' } }, []), 'post');
  assert.equal(slidePhase({ narration: '{result.met} met', slide: {} }, []), 'post');
  assert.equal(slidePhase({ slide: { heading: '{{result.verdict}' } }, []), 'pre');
  assert.equal(slidePhase(app, [app]), 'pre');
});

test('checkTemplates: unknown fields, run-only templates without browser scenes; image counts are warnings', () => {
  const scenes = [
    { slide: { template: 'title', who: 'x' } },
    { slide: { template: 'before-after', images: [{ file: 'a.png' }] } },
    { slide: { template: 'gallery', images: Array(5).fill({ file: 'a.png' }) } },
    { slide: { template: 'gallery', image: 'a.png' } },
    { slide: { template: 'results' } },
    { slide: { template: 'screenshot', image: { capture: {} } } },
    { slide: { template: 'nope' } },
    { slide: { template: 'problem', who: 'w', goal: 'g', body: 'b', kicker: 'k' } },
    { title: 'plain', slide: { bullets: ['a'] } },
  ];
  const p = checkTemplates(scenes, { browser: false });
  assert.match(p[0], /^scene-01 \(title\): "who" is not a field of this template/);
  assert.match(p[1], /^scene-05 \(results\): needs browser scenes/);
  assert.match(p[2], /^scene-06 \(screenshot\): a capture image needs browser scenes/);
  assert.match(p[3], /^scene-07 \(nope\): unknown template/);
  assert.equal(p.length, 4);
  // The slide is still drawn: validate, run and render warn (AGENTS.md, the schema's "images").
  const w = templateWarnings(scenes);
  assert.match(w[0], /^scene-02 \(before-after\): needs 2 images/);
  assert.match(w[1], /^scene-03 \(gallery\): has 5 images; a gallery shows 2 to 4/);
  assert.match(w[2], /^scene-04 \(gallery\): has 1 image;/);
  assert.equal(w.length, 3);
  assert.deepEqual(checkTemplates([{ slide: { template: 'results' } }, { steps: [] }], { browser: true }), []);
});

test('bookends and new template scenes', () => {
  const b = bookendScenes(true, { story });
  assert.deepEqual(b.start.map(s => s.slide.template), ['title', 'criteria']);
  assert.deepEqual(b.end.map(s => s.slide.template), ['results', 'closing']);
  assert.deepEqual(b.start[1], { title: 'Acceptance criteria', slide: { template: 'criteria' } });
  assert.deepEqual(bookendScenes(false, { story }), { start: [], end: [] });
  const custom = bookendScenes({ start: ['title', 'problem'], end: ['closing'] }, { story });
  assert.deepEqual([custom.start.map(s => s.slide.template), custom.end.map(s => s.slide.template)], [['title', 'problem'], ['closing']]);
  const noAcs = bookendScenes(true, { story: { id: 'X-1', title: 'x' } });
  assert.deepEqual([noAcs.start.map(s => s.slide.template), noAcs.end.map(s => s.slide.template)], [['title'], ['closing']]);
  for (const name of TEMPLATE_NAMES) {
    const s = newTemplateScene(name, { story });
    assert.equal(s.slide.template, name);
    assert.equal(s.title, templateTitle(name, s.slide));
    assert.deepEqual(checkTemplates([s], { browser: true }), [], name);
  }
  assert.deepEqual(newTemplateScene('screenshot').slide.image, { capture: {} });
  assert.throws(() => newTemplateScene('nope'), /unknown template "nope"/);
});

test('remapBox and imageSize', () => {
  assert.deepEqual(remapBox({ x: 0.5, y: 0.5, w: 0.25, h: 0.1 }, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }), { x: 0.5, y: 0.5, w: 0.5, h: 0.2 });
  assert.deepEqual(remapBox({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, null), { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  const dir = tmp();
  const w = (name, buf) => { const f = path.join(dir, name); fs.writeFileSync(f, buf); return f; };
  assert.deepEqual(imageSize(w('a.png', png(4, 3))), { width: 4, height: 3 });
  const gif = Buffer.alloc(16); gif.write('GIF89a', 0, 'latin1'); gif.writeUInt16LE(320, 6); gif.writeUInt16LE(200, 8);
  assert.deepEqual(imageSize(w('a.gif', gif)), { width: 320, height: 200 });
  // JPEG: SOI, an APP0 segment, then SOF0 (height 480, width 640).
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(imageSize(w('a.jpg', jpg)), { width: 640, height: 480 });
  const riff = (chunk, body) => { const b = Buffer.alloc(40); b.write('RIFF', 0, 'latin1'); b.write('WEBP', 8, 'latin1'); b.write(chunk, 12, 'latin1'); body(b); return b; };
  assert.deepEqual(imageSize(w('a.webp', riff('VP8 ', b => { b.writeUInt16LE(800, 26); b.writeUInt16LE(600, 28); }))), { width: 800, height: 600 });
  assert.deepEqual(imageSize(w('b.webp', riff('VP8L', b => { b.writeUInt32LE((99) | (49 << 14), 21); }))), { width: 100, height: 50 });
  assert.deepEqual(imageSize(w('c.webp', riff('VP8X', b => { b.writeUIntLE(1919, 24, 3); b.writeUIntLE(1079, 27, 3); }))), { width: 1920, height: 1080 });
  assert.deepEqual(imageSize(w('a.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 150"></svg>')), { width: 300, height: 150 });
  assert.deepEqual(imageSize(w('b.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>')), { width: 1600, height: 900 });
});

test('images: crop is the viewBox, cover slices, annotations in image pixels, reveal builds them in, logo and font', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.png'), png(400, 300));
  fs.writeFileSync(path.join(dir, 'logo.png'), png(2, 1));
  fs.writeFileSync(path.join(dir, 'brand.woff2'), Buffer.from('fake font'));
  const ex = expandSlide({ id: 'scene-01', title: 'S', slide: { template: 'screenshot', reveal: true, image: { file: 'a.png', fit: 'cover', crop: { x: 0.25, y: 0, w: 0.5, h: 1 },
    annotations: [{ box: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }, { box: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }, style: 'marker' }, { box: { x: 0, y: 0, w: 0.2, h: 0.2 }, style: 'blur' }] } } }, bindContext({}), { dir });
  const html = slideHtml({ number: 1, title: ex.title, slide: ex.slide }, { dir, style: { logo: 'logo.png', font: 'brand.woff2' } });
  assert.match(html, /viewBox="100 0 200 300" preserveAspectRatio="xMidYMid slice"/);
  assert.match(html, /<rect x="100" y="75" width="200" height="150" rx="[\d.]+" fill="none" stroke="#5fb3f9" stroke-width="6" vector-effect="non-scaling-stroke"\/>/);
  assert.match(html, /<circle cx="200" cy="150"[^>]*\/><text[^>]*>2<\/text>/);
  assert.match(html, /<feGaussianBlur/);
  assert.match(html, /clip-path="url\(#cl0-2\)"><use href="#im0" filter="url\(#bl0\)"/);
  assert.equal((html.match(/data-i="/g) ?? []).length, 4); // the image, then its three annotations
  assert.match(html, /<img class="logo" alt="" src="data:image\/png;base64,/);
  assert.match(html, /@font-face \{ font-family: "AFT Brand"; src: url\(data:font\/woff2;base64,/);
  assert.match(slideHtml({ number: 1, title: 'x', slide: {} }, { style: { font: 'Inter, sans-serif' } }), /font-family: Inter, sans-serif, "Segoe UI"/);
  // Lenient: a missing capture is a placeholder frame; strict: an error naming the scene.
  const ph = expandSlide({ id: 'scene-02', title: 'S', slide: { template: 'screenshot', image: { capture: { url: '/x' } } } }, bindContext({ lenient: true }), { dir });
  assert.equal(ph.slide.images[0].file, null);
  assert.match(slideHtml({ number: 1, title: 'S', slide: ph.slide }), /capture of \/x \(taken during the run\)/);
  assert.throws(() => expandSlide({ id: 'scene-02', title: 'S', slide: { template: 'screenshot', image: { capture: {} } } }, bindContext({}), { dir }), /scene-02 slide\.image: \{capture\} has no value/);
  // The legacy string image keeps drawing as before.
  const legacy = expandSlide({ id: 'scene-03', title: 'L', slide: { bullets: ['a'], image: 'a.png', caption: 'c' } }, bindContext({}), { dir });
  assert.equal(legacy.slide.image, 'a.png');
  assert.match(slideHtml({ number: 1, title: 'L', slide: legacy.slide }, { dir }), /<div class="split">.*<figure class="img"><img src="data:image\/png/s);
});

test('outline: a Template: directive and a line of two images', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.png'), png(4, 3));
  fs.writeFileSync(path.join(dir, 'b.png'), png(4, 3));
  const md = '# Deck\n\n## Compare\nTemplate: Before-After\n![Old](a.png) ![New](b.png)\n\n## Odd\nTemplate: Fancy\n- x\n\n## AC\nTemplate: criteria\n';
  const { scenes } = outline(md, { dir });
  const cmp = scenes.find(s => s.title === 'Compare');
  assert.equal(cmp.slide.template, 'before-after');
  assert.deepEqual(cmp.slide.images, [{ file: path.join(dir, 'a.png'), label: 'Old' }, { file: path.join(dir, 'b.png'), label: 'New' }]);
  assert.equal(cmp.narration, undefined); // the template's own
  // A "Template:" line that names no template is prose, not a directive: the slide keeps it and its narration.
  const odd = scenes.find(s => s.title === 'Odd');
  assert.equal(odd.slide.template, undefined);
  assert.match(JSON.stringify(odd.slide), /Template: Fancy/);
  assert.match(odd.narration, /Template: Fancy/);
  assert.deepEqual(checkTemplates(scenes), []);
  assert.equal(scenes.find(s => s.title === 'AC').slide.template, 'criteria');
  const ex = expandSlide({ id: 'scene-02', ...cmp }, bindContext({}), { dir });
  assert.deepEqual(ex.slide.images.map(i => i.label), ['Old', 'New']);
});

// ---- In a browser -------------------------------------------------------------------------------------------------

test('renderSlides warns about an overfull gallery', e2e(), async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.png'), png(16, 9));
  const slide = { template: 'gallery', images: Array.from({ length: 5 }, (_, i) => ({ file: 'a.png', caption: `Image ${i + 1}` })) };
  const ex = expandSlide({ id: 'scene-04', title: 'G', slide }, bindContext({}), { dir });
  const r = await renderSlides([{ id: 'scene-04', number: 4, title: ex.title, narration: ex.narration, slide: ex.slide }], { outDir: dir, dir });
  assert.ok(r.warnings.includes('scene-04: the gallery doesn\'t fit (5 images: use at most 4, or shorter captions)'), r.warnings.join('\n'));
});

test('a box annotation is drawn in the accent colour where its box is', e2e(), async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'grey.png'), png(400, 300, [128, 128, 128]));
  const box = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
  const ex = expandSlide({ id: 'scene-01', title: 'Box', slide: { template: 'screenshot', image: { file: 'grey.png', annotations: [{ box }] } } }, bindContext({}), { dir });
  const { launchChromium } = await import('../src/browser.mjs');
  const browser = await launchChromium({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.setContent(slideHtml({ number: 1, title: 'Box', slide: ex.slide }, { dir, style: { accent: '#00ff00' } }), { waitUntil: 'load' });
    const f = await page.evaluate(() => { const r = document.querySelector('.shot .frame').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    // contain: the picture is scaled to fit the frame, centred.
    const scale = Math.min(f.w / 400, f.h / 300), ox = f.x + (f.w - 400 * scale) / 2, oy = f.y + (f.h - 300 * scale) / 2;
    const left = Math.round(ox + box.x * 400 * scale), midY = Math.round(oy + (box.y + box.h / 2) * 300 * scale), cx = Math.round(ox + 0.5 * 400 * scale);
    const shot = (await page.screenshot()).toString('base64');
    const px = await page.evaluate(async ({ data, points }) => {
      const img = new Image(); img.src = `data:image/png;base64,${data}`; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      return points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)]);
    }, { data: shot, points: [[left, midY], [cx, midY], [left - 12, midY]] });
    assert.deepEqual(px[0], [0, 255, 0], `stroke at the box's left edge (${left}, ${midY})`);
    assert.deepEqual(px[1], [128, 128, 128], 'inside the box: the picture');
    assert.deepEqual(px[2], [128, 128, 128], 'outside the box: the picture');
  } finally { await browser.close(); }
});

test('previewSlide draws one slide with a warm browser', e2e(), async () => {
  const dir = tmp();
  const tour = { name: 'demo', story, scenes: [{ title: 'App', steps: [] }, { slide: { template: 'criteria' } }, { slide: { template: 'results' } }] };
  try {
    const first = await previewSlide(tour.scenes[1], { tour, dir, number: 2, total: 3 });
    assert.equal(first.png.subarray(1, 4).toString('latin1'), 'PNG');
    assert.equal(first.title, 'Acceptance criteria');
    assert.equal(first.narration, 'There are three acceptance criteria.'); // after the last browser scene, but no report yet
    const t0 = Date.now();
    const second = await previewSlide(tour.scenes[2], { tour, dir, number: 3, total: 3 });
    assert.ok(Date.now() - t0 < 3000, `the second preview took ${Date.now() - t0} ms`);
    assert.match(second.narration, /‹result\.verdict›/);
    assert.ok(Array.isArray(second.warnings));
  } finally { await closePreview(); }
});
