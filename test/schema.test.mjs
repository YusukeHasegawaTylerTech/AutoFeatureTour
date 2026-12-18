// The published schemas: generated from src/schema-defs.mjs, every definition file in the repo matches its schema,
// and problems come back as one precise line per path.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SCHEMAS } from '../src/schema-defs.mjs';
import { check } from '../src/schema.mjs';
import { initPlatform } from '../src/platform.mjs';
import { plan } from '../src/plan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const typeOf = f => {
  const b = path.basename(f), d = path.basename(path.dirname(f));
  if (b.endsWith('.tour.json')) return 'tour';
  if (['platform.json', 'environments.json', 'login.json'].includes(b)) return b.replace('.json', '');
  if (d === 'fragments' && b.endsWith('.json')) return 'fragment';
  if (d === 'fixtures' && b.endsWith('.json')) return 'fixture';
  return null;
};

test('schemas/*.schema.json are up to date with src/schema-defs.mjs (node src/schema-defs.mjs --write)', () => {
  for (const [k, v] of Object.entries(SCHEMAS)) {
    const file = path.join(root, 'schemas', `${k}.schema.json`);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), JSON.parse(JSON.stringify(v)), `${file} is stale`);
    if (k !== 'common') assert.match(v.$id, /\/v1\/[a-z]+\.schema\.json$/);
  }
});

// platforms/ is local and git-ignored: check a freshly scaffolded platform, plus whatever this machine has.
test('scaffolded and local definition files match their schemas and name them in "$schema"', () => {
  const scaffold = initPlatform(fs.mkdtempSync(path.join(os.tmpdir(), 'aft-scaffold-')), 'demo');
  const local = path.join(root, 'platforms');
  const files = [...walk(scaffold), ...(fs.existsSync(local) ? walk(local) : [])].filter(typeOf);
  assert.ok(files.length >= 4);
  for (const f of files) {
    const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.deepEqual(check(typeOf(f), doc), [], f);
    assert.ok(doc.$schema, `${f} has no $schema`);
    assert.ok(fs.existsSync(path.resolve(path.dirname(f), doc.$schema)), `${f}: $schema ${doc.$schema} doesn't resolve`);
  }
});

test('problems are reported per path, once', () => {
  const p = check('tour', { scenes: [{ title: 't', narration: 'n', steps: [
    { click: { nmae: 'Save' } }, { fill: 'Name', txet: 'x' }, { clik: 'Save' }, { click: 5 }, { click: 'A', fill: 'B', text: 'x' },
    { click: { role: 'button', within: { label: 'x', css: '.y' } } }, { at: 2 }, { wait: 'soon' },
  ] }], onError: 'never' });
  const want = [
    /^scenes\[0\]\.steps\[0\]\.click: a locator object needs exactly one of/,
    /^scenes\[0\]\.steps\[0\]\.click: unknown key "nmae"/,
    /^scenes\[0\]\.steps\[1\]: missing "text"$/,
    /^scenes\[0\]\.steps\[1\]: unknown key "txet"$/,
    /^scenes\[0\]\.steps\[2\]: no action; expected one of goto, click/,
    /^scenes\[0\]\.steps\[3\]\.click: expected a locator/,
    /^scenes\[0\]\.steps\[4\]: more than one action \(click, fill\)/,
    /^scenes\[0\]\.steps\[5\]\.click\.within: .*\(has label and css\)/,
    /^scenes\[0\]\.steps\[6\]\.at: must be <= 1$/,
    /^scenes\[0\]\.steps\[7\]\.wait: expected a number/,
    /^onError: expected one of "fail", "skip"$/,
  ];
  for (const re of want) assert.ok(p.some(x => re.test(x)), `no problem matching ${re}:\n${p.join('\n')}`);
  assert.equal(p.length, want.length, p.join('\n'));
});

test('a generated tour.json names its schema', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-gen-'));
  const tour = await plan({ discovery: null, outDir: out, name: 'x', story: { id: 'X-1', title: 't', acceptanceCriteria: ['a'] } });
  const doc = JSON.parse(fs.readFileSync(path.join(out, 'tour.json'), 'utf8'));
  assert.equal(Object.keys(doc)[0], '$schema');
  assert.ok(fs.existsSync(path.resolve(out, doc.$schema)));
  assert.deepEqual(check('tour', doc), []);
  assert.equal(tour.$schema, doc.$schema);
});

// ---- Standard slides: templates, images, annotations, captures, bookends, brand theme --------------------------------

const TEMPLATES = ['title', 'problem', 'criteria', 'screenshot', 'before-after', 'gallery', 'how-to', 'section', 'results', 'closing'];
const tourWith = (...slides) => ({ story: { id: 'DEMO-1', title: 'Demo', acceptanceCriteria: ['a', 'b'] },
  scenes: [{ title: 'App', narration: 'n', steps: [{ goto: '/' }] }, ...slides.map(slide => (slide.template ? { slide } : { title: 'Slide', narration: 'n', slide }))] });

test('the template enum is the contract\'s list, in order', () => {
  assert.deepEqual(SCHEMAS.tour.properties.scenes.items.properties.slide.properties.template.enum, TEMPLATES);
});

test('every template, image object, annotation, bookends and the brand theme are valid', () => {
  const doc = tourWith(
    ...TEMPLATES.map(template => ({ template })),
    { template: 'title', kicker: '{story.id}', heading: '{story.title}', subtitle: '{platform} · {run.date}', reveal: true, dim: true, theme: 'light', accent: '#c53030' },
    { template: 'problem', body: '{story.description}', who: 'Clerks', goal: 'Fewer mistakes' },
    { template: 'criteria', marks: true, bullets: ['{criteria}'] }, { template: 'criteria', marks: 'auto' }, { template: 'criteria', marks: false },
    { template: 'screenshot', image: 'shot.png' },
    { template: 'screenshot', image: { file: 'shot.png', fit: 'cover', crop: { x: 0, y: 0.1, w: 0.5, h: 0.5 }, zoom: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 }, caption: 'The form',
      annotations: [{ box: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 }, label: 'Save', style: 'arrow', tone: 'ok', n: 2 }, { box: { x: 0, y: 0, w: 1, h: 1 }, style: 'blur' }] } },
    { template: 'screenshot', image: { capture: { url: '/orders/1', highlight: { role: 'button', name: 'Save' }, label: 'Here', style: 'marker', crop: 'element', pad: 12, waitFor: 'Orders' },
      zoom: true, annotations: [{ target: { label: 'Customer' }, label: 'Who' }, { target: '#total', style: 'blur' }] } },
    { template: 'screenshot', image: { capture: {} } },
    { template: 'before-after', images: [{ still: 1, label: 'Before' }, { still: 'App', label: 'After' }] },
    { template: 'gallery', images: [{ file: 'a.png', caption: 'A' }, 'b.png', { capture: { highlight: 'Save' } }] },
    { template: 'how-to', scenes: [1, 'App'] },
    { template: 'section', heading: 'Part two' },
    { template: 'results', callout: '{result.verdict}', note: '{result.met} of {result.total}' },
    { template: 'closing', callout: 'Ship it', cta: 'Try it on QA', contact: '#team-channel' },
    { heading: 'A hand-made slide', images: [{ file: 'x.png' }], image: { still: 1 } },
  );
  assert.deepEqual(check('tour', doc), []);
  for (const bookends of [true, false, { start: ['title', 'criteria'], end: ['results', 'closing'] }, { end: ['closing'] }]) {
    assert.deepEqual(check('tour', { ...doc, bookends, slides: { theme: 'dark', logo: 'logo.svg', font: 'Inter, sans-serif', footer: 'f' } }), []);
    assert.deepEqual(check('platform', { bookends, slides: { logo: 'brand/logo.png', font: 'brand/font.woff2', accent: '#123456' } }), []);
  }
});

test('a template scene needs no title and no narration; a plain slide still needs a title', () => {
  assert.deepEqual(check('tour', { scenes: [{ slide: { template: 'closing' } }] }), []);
  assert.notDeepEqual(check('tour', { scenes: [{ slide: { heading: 'x' } }] }), []);
});

test('slide image problems are reported per path', () => {
  const one = (slide, re) => {
    const p = check('tour', tourWith(slide));
    assert.ok(p.some(x => re.test(x)), `no problem matching ${re}:\n${p.join('\n')}`);
  };
  one({ template: 'screenshot', image: { file: 'a.png', capture: {} } }, /^scenes\[1\]\.slide\.image: expected an image object with exactly one of "file", "capture" or "still"$/);
  one({ template: 'screenshot', image: { caption: 'x' } }, /^scenes\[1\]\.slide\.image: expected an image object with exactly one of/);
  one({ template: 'screenshot', image: { file: 'a.png', annotations: [{ label: 'x' }] } }, /^scenes\[1\]\.slide\.image\.annotations\[0\]: expected an annotation with exactly one of "box" or "target"$/);
  one({ template: 'screenshot', image: { file: 'a.png', crop: { x: 0, y: 0, w: 1.5, h: 1 } } }, /^scenes\[1\]\.slide\.image\.crop\.w: must be <= 1$/);
  one({ template: 'screenshot', image: { file: 'a.png', crop: { x: 0, y: 0, w: 1 } } }, /^scenes\[1\]\.slide\.image\.crop: missing "h"$/);
  one({ template: 'slideshow' }, /^scenes\[1\]\.slide\.template: expected one of "title", "problem", "criteria"/);
  one({ template: 'screenshot', image: { capture: { url: '/x', zoom: 2 } } }, /^scenes\[1\]\.slide\.image\.capture: unknown key "zoom"$/);
  one({ template: 'gallery', images: [{ file: 'a.png', capture: {} }] }, /^scenes\[1\]\.slide\.images\[0\]: expected an image object with exactly one of/);
  const p = check('tour', { ...tourWith(), bookends: { start: ['intro'] } });
  assert.ok(p.some(x => /^bookends/.test(x)), p.join('\n'));
});

test('the template enum matches the registry (src/slide-templates.mjs)', async t => {
  if (!fs.existsSync(path.join(root, 'src', 'slide-templates.mjs'))) return t.skip('src/slide-templates.mjs is not there yet');
  const { listTemplates } = await import('../src/slide-templates.mjs');
  assert.deepEqual(listTemplates().map(x => x.name), SCHEMAS.tour.properties.scenes.items.properties.slide.properties.template.enum);
});

test('audiences, voice roles and narration variants: tours and platforms', () => {
  const tour = {
    audiences: {
      sales: { voice: 'Jenny', rate: 1, tone: 'benefits and outcomes', look: 'polished', captions: { preset: 'bold', highlight: 'word' }, maxSeconds: 90,
        intro: true, outro: 'Book a demo', bookends: ['title', 'problem', 'closing'], skipStyles: ['verification'], sample: 'Here it is.', voices: { customer: 'Guy' } },
      partners: { label: 'Partners', description: 'Resellers', tone: 'friendly', showChecks: true },
    },
    voices: { narrator: 'Zira', customer: 'David' },
    scenes: [
      { title: 'One', narration: 'n', voice: '@narrator', narrations: { sales: 'Reviewed.', partners: { text: 'Draft.', generated: true, basedOn: 'abcd1234' } }, steps: [] },
      { title: 'Two', narration: 'n', style: 'verification', audiences: ['engineering'], skipFor: ['sales'], steps: [] },
    ],
  };
  assert.deepEqual(check('tour', tour), []);
  assert.deepEqual(check('platform', { audiences: { sales: { voice: 'Jenny' }, field: { label: 'Field team', tone: 'practical' } }, voices: { narrator: 'Zira' } }), []);
  // "default" is reserved (no audience); an audience takes only its own keys; a variant object needs its text.
  assert.ok(check('tour', { ...tour, audiences: { default: { tone: 'x' } } }).length);
  assert.ok(check('tour', { ...tour, audiences: { sales: { tone: 'x', colour: 'red' } } }).some(p => /colour/.test(p)));
  assert.ok(check('tour', { ...tour, audiences: { Sales: { tone: 'x' } } }).length);
  assert.ok(check('platform', { audiences: { sales: { look: 'flashy' } } }).length);
  assert.ok(check('tour', { scenes: [{ title: 'A', narration: 'n', narrations: { sales: { generated: true } } }] }).length);
  assert.ok(check('tour', { ...tour, audiences: { sales: { maxSeconds: 0 } } }).length);
});

test('video.captions and an audience\'s captions are the same definition', () => {
  const t = SCHEMAS.tour.properties;
  const audience = t.audiences.additionalProperties;
  assert.deepEqual(Object.keys(audience.properties.captions.properties), Object.keys(t.video.properties.captions.properties));
});

test('video.size, video.codec and video.loudnorm; trace as a boolean or a mode (tour and platform)', () => {
  const tour = extra => check('tour', { name: 't', scenes: [{ title: 's', narration: 'n' }], ...extra });
  assert.deepEqual(tour({ video: { size: 'small', codec: 'av1', loudnorm: -14 } }), []);
  assert.deepEqual(tour({ video: { size: 'archive', codec: 'h264', loudnorm: false } }), []);
  assert.deepEqual(check('platform', { video: { size: 'balanced', loudnorm: -16 }, trace: 'on-failure' }), []);
  const bad = tour({ video: { size: 'huge' } });
  assert.equal(bad.length, 1, bad.join('\n'));
  assert.match(bad[0], /^video\.size: expected one of "small", "balanced", "archive"$/);
  assert.match(tour({ video: { codec: 'vp9' } })[0], /^video\.codec: expected one of "h264", "av1"$/);
  assert.match(tour({ video: { loudnorm: true } })[0] ?? '', /^video\.loudnorm: /);
  for (const v of [true, false, 'always', 'on-failure']) {
    assert.deepEqual(tour({ trace: v }), [], `tour trace ${v}`);
    assert.deepEqual(check('platform', { trace: v }), [], `platform trace ${v}`);
  }
  assert.match(tour({ trace: 'sometimes' })[0] ?? '', /^trace: /);
  assert.match(check('platform', { trace: 'sometimes' })[0] ?? '', /^trace: /);
});

test('aft make fields: platform "projects", tour story.source / project and review.assumptions', () => {
  assert.deepEqual(check('platform', { projects: ['RMS', 'TODO'] }), []);
  assert.ok(check('platform', { projects: 'RMS' }).length, 'a list of keys');
  const tour = { story: { id: 'RMS-1', project: 'RMS', source: { kind: 'jira', key: 'RMS-1', url: 'https://jira.example.test/browse/RMS-1' } },
    review: { assumptions: [{ id: 'a1', kind: 'criterion-ambiguous', text: 'Which reading?', answer: 'literal', rule: 'first option', criterion: 1, scene: 1, by: 'autopilot' }] },
    scenes: [{ title: 't', narration: 'n', steps: [] }] };
  assert.deepEqual(check('tour', tour), []);
  assert.ok(check('tour', { ...tour, story: { source: { kind: 'email' } } }).some(p => /story\.source\.kind/.test(p)));
  assert.ok(check('tour', { ...tour, review: { assumptions: [{ id: 'a1', kind: 'free-text', text: 'x', answer: 'y', rule: 'z', by: 'person' }] } }).length, 'assumptions are by the autopilot');
});

test('the look: video keys, "zoom": false and "at" word anchors validate; bad values are named by path', () => {
  const tour = (video = {}, steps = [{ click: 'Save' }]) => ({ scenes: [{ title: 't', narration: 'n', steps }], video });
  assert.deepEqual(check('tour', tour({ look: 'polished', zoom: { max: 2 }, frame: false, cards: true, music: 'm.mp3', loudness: -16, chapters: true })), []);
  assert.deepEqual(check('tour', tour({ look: 'plain', cursor: { size: 40 }, transitions: { seconds: 0.5, kind: 'dissolve' }, pushIn: false,
    cards: { title: true, end: false }, music: { file: 'm.mp3', volume: 0.2 }, loudness: false, frame: { background: ['#112233', '#445566'] } })), []);
  assert.deepEqual(check('tour', { scenes: [{ title: 't', narration: 'n', zoom: false, steps: [{ at: 'word:Export' }, { click: 'Save', zoom: false }, { at: 'word:Export#2' }] }] }), []);
  const p = check('tour', tour({ zoom: { max: 5 }, transitions: { kind: 'spin' } }, [{ at: 'Export' }]));
  for (const re of [/^scenes\[0\]\.steps\[0\]\.at: expected a number/, /^video\.zoom\.max: must be <= 3$/, /^video\.transitions\.kind: expected one of "fade"/])
    assert.ok(p.some(x => re.test(x)), `no problem matching ${re}:\n${p.join('\n')}`);
  assert.equal(p.length, 3, p.join('\n'));
  assert.ok(check('tour', tour({ look: 'fancy' })).some(x => /^video\.look: expected one of "plain", "polished"$/.test(x)));
  assert.ok(check('tour', tour({ frame: true })).length, 'frame: true is not a setting');
});
