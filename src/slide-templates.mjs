// Standard slides: "slide": { "template": "<name>", … } with only the fields the template needs. The template supplies
// the layout, the blocks and their tones, and a default narration, so every tour that uses it looks the same.
//
// Text in any slide (and the narration) can use bindings: {story.id}, {story.title}, {story.description}, {criteria},
// {criteria.count}, {criteria.countWords}, {result.verdict}, {result.status}, {result.criteria}, {result.met},
// {result.total}, {result.scenes}, {result.checks}, {result.time}, {run.date}, {run.id}, {platform}, {tour.name},
// {audience}. Every other {…} ({data.x}) is left alone; {{ is a literal {. A bullets item that is exactly "{criteria}"
// or "{result.criteria}" becomes one item per acceptance criterion.
//
// Pure: expanding a slide reads only the context it is given (story, report, stills, captures); nothing here calls an
// LLM, opens a browser or knows about a particular app. src/slides.mjs draws what expandSlide returns.

import fs from 'node:fs';
import path from 'node:path';

export const TEMPLATE_NAMES = ['title', 'problem', 'criteria', 'screenshot', 'before-after', 'gallery', 'how-to', 'section', 'results', 'closing'];

const DEFAULT_TITLES = {
  title: 'Title', problem: 'The problem', criteria: 'Acceptance criteria', screenshot: 'Screenshot', 'before-after': 'Before and after',
  gallery: 'Gallery', 'how-to': 'How it works', results: 'Results', closing: 'Closing',
};

/** The scene title a template scene gets when it has none. */
export function templateTitle(name, slide = {}) {
  if (name === 'section') return slide?.heading ?? 'Section';
  return DEFAULT_TITLES[name] ?? String(name ?? 'Slide');
}

/** A binding with no value: names the scene, the field and the key. */
export class BindError extends Error {
  constructor(message, { scene = null, field = null, key = null } = {}) {
    super(message);
    this.name = 'BindError';
    this.scene = scene;
    this.field = field;
    this.key = key;
  }
}

// ---- Numbers as said ---------------------------------------------------------------------------------------------

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
/** 3 → "three", 42 → "forty-two", 120 → "one hundred twenty". */
export function countWords(n) {
  n = Math.trunc(Number(n));
  if (!Number.isFinite(n)) return String(n);
  if (n < 0) return `minus ${countWords(-n)}`;
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${countWords(n % 100)}` : ''}`;
  if (n < 1e6) return `${countWords(Math.floor(n / 1000))} thousand${n % 1000 ? ` ${countWords(n % 1000)}` : ''}`;
  return String(n);
}

const clock = s => { const t = Math.max(0, Math.round(Number(s))); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const today = () => new Date().toISOString().slice(0, 10);
/** Text put into a slide as it is: its braces are not bindings. */
const lit = s => String(s ?? '').replace(/\{/g, '{{');
const has = v => v != null && String(v).trim() !== '';

// ---- Images ------------------------------------------------------------------------------------------------------

/** [slide.image, ...slide.images], non-null, with their index (the capture id rule of src/slide-capture.mjs). */
const specsOf = slide => [slide?.image, ...(Array.isArray(slide?.images) ? slide.images : [])].map((spec, index) => ({ spec, index })).filter(x => x.spec != null);
/** `${sceneId}-${index+1}`: the id of a captured image (the same rule as src/slide-capture.mjs captureId). */
const captureIdOf = (sceneId, index) => `${sceneId}-${index + 1}`;
const kindOf = spec => (typeof spec === 'string' ? 'file' : spec?.capture ? 'capture' : spec?.still != null ? 'still' : spec?.file ? 'file' : null);
const round = n => Math.round(n * 1e6) / 1e6;

/** A box in fractions of the source image → fractions of the crop region. */
export function remapBox(box, crop) {
  if (!box) return null;
  if (!crop) return { ...box };
  return { x: round((box.x - crop.x) / crop.w), y: round((box.y - crop.y) / crop.h), w: round(box.w / crop.w), h: round(box.h / crop.h) };
}

/** A box with half its size again around it, inside the image. */
function padBox(b) {
  if (!b) return null;
  const x = Math.max(0, b.x - b.w / 2), y = Math.max(0, b.y - b.h / 2);
  return { x: round(x), y: round(y), w: round(Math.min(1, b.x + b.w * 1.5) - x), h: round(Math.min(1, b.y + b.h * 1.5) - y) };
}

/** The scene a still or a how-to step names: a number as written in the file, a title, or a scene id. */
function findScene(ref, ctx) {
  const list = ctx.scenes ?? [];
  if (typeof ref === 'number' || /^\d+$/.test(String(ref))) return list.find(s => s.written === Number(ref)) ?? null;
  const r = String(ref);
  return list.find(s => s.title === r) ?? list.find(s => s.id === r) ?? list.find(s => String(s.title ?? '').toLowerCase() === r.toLowerCase()) ?? null;
}

const fail = (ctx, info, field, key, why) => {
  throw new BindError(`${info.scene ?? 'slide'} ${field}: {${key}} has no value (${why})`, { scene: info.scene, field, key });
};

/** One authored image (string or ImageSpec) → { file, placeholder?, label, caption, fit, crop, zoom, annotations }. */
function normalizeImage(spec, index, ctx, info) {
  const s = typeof spec === 'string' ? { file: spec } : { ...spec };
  const field = `slide.${index === 0 && info.hasImage ? 'image' : `images[${index - (info.hasImage ? 1 : 0)}]`}`;
  let file = null, placeholder, annotations = [];
  const own = (s.annotations ?? []).map((a, k) => ({ ...a, k }));
  const kind = kindOf(s);
  if (kind === 'file') {
    const abs = path.resolve(info.dir ?? '.', s.file);
    if (fs.existsSync(abs)) file = abs;
    else if (ctx.lenient) placeholder = `${path.basename(s.file)} not found`;
    else throw new BindError(`${info.scene ?? 'slide'} ${field}: image "${s.file}" not found (looked in ${info.dir ?? '.'})`, { scene: info.scene, field, key: 'file' });
  } else if (kind === 'still') {
    const sc = findScene(s.still, ctx);
    const f = sc ? ctx.stills?.[sc.id] : null;
    if (f) file = f;
    else if (ctx.lenient) placeholder = `still of ${sc ? `scene ${sc.written ?? sc.number}${sc.title ? `: ${sc.title}` : ''}` : `"${s.still}"`}`;
    else fail(ctx, info, field, 'still', sc ? `scene "${s.still}" has no still yet` : `no scene "${s.still}" in the tour`);
  } else if (kind === 'capture') {
    const cap = ctx.captures?.[captureIdOf(info.scene, index)];
    if (cap?.file) {
      file = cap.file;
      // The highlighted element's box comes first, labelled and styled as the capture says.
      if (cap.highlight) annotations.push({ box: cap.highlight, label: s.capture.label, style: s.capture.style ?? 'box' });
    } else if (ctx.lenient) placeholder = `capture${s.capture?.url ? ` of ${s.capture.url}` : ''} (taken during the run)`;
    else fail(ctx, info, field, 'capture', 'it is taken during the run, and this run has none');
    for (const a of own) {
      const box = a.box ?? (a.target ? cap?.targets?.[a.k] ?? null : null);
      if (box) annotations.push({ ...a, box });
    }
  } else if (ctx.lenient) placeholder = 'no image';
  else throw new BindError(`${info.scene ?? 'slide'} ${field}: an image needs one of "file", "capture" or "still"`, { scene: info.scene, field, key: 'image' });
  if (kind !== 'capture') for (const a of own) if (a.box) annotations.push(a);
  annotations = annotations.map((a, n) => ({ box: a.box, label: a.label ?? null, style: a.style ?? 'box', tone: a.tone ?? null, n: a.n ?? n + 1 }));
  // zoom: true magnifies the first annotation's box, with room around it.
  const zoom = s.zoom === true ? padBox(annotations[0]?.box) : s.zoom ?? null;
  return { file, ...(placeholder ? { placeholder } : {}), label: s.label ?? null, caption: s.caption ?? null, fit: s.fit === 'cover' ? 'cover' : 'contain', crop: s.crop ?? null, zoom, annotations };
}

// ---- The templates -----------------------------------------------------------------------------------------------

const f = (name, type, description, required = false) => ({ name, type, required, description });
const COMMON = ['kicker', 'heading', 'subtitle', 'body', 'bullets', 'callout', 'note', 'reveal', 'dim', 'theme', 'accent', 'template', 'use'];
const IMAGE_FIELDS = [f('image', 'image', 'One image: a file (relative to the tour), { "capture": {…} } taken during the run, or { "still": <scene> }.'),
  f('images', 'image[]', 'Images: files, captures or stills, each with label, caption, fit, crop, zoom and annotations.')];

const plural = (n, one, many) => (Number(n) === 1 ? one : many);
const MARK = { met: ['✓', 'ok', 'met'], 'NOT MET': ['✗', 'bad', 'not met'], 'known issue': ['△', 'warn', 'known issue'] };
const markOf = status => MARK[status] ?? ['ℹ', 'info', String(status ?? 'not checked')];
const titleHeading = (slide, info) => slide.heading ?? lit(info.title);

export const TEMPLATES = {
  title: {
    title: 'Title', shows: 'ticket id, title, app, date, audience', filledFrom: 'story, platform, run', phase: 'pre',
    fields: [f('kicker', 'string', 'Default: the story id.'), f('heading', 'string', 'Default: the story title, else the tour name.'), f('subtitle', 'string', 'Default: platform · date · audience.')],
    expand(slide, ctx, info) {
      const v = ctx.values;
      return {
        kicker: slide.kicker ?? (v['story.id'] ? '{story.id}' : undefined),
        heading: slide.heading ?? (v['story.title'] ? '{story.title}' : v['tour.name'] ? '{tour.name}' : lit(info.title)),
        subtitle: slide.subtitle ?? ([v.platform && '{platform}', '{run.date}', v.audience && '{audience}'].filter(Boolean).join(' · ') || undefined),
      };
    },
    narration(slide, ctx) {
      const v = ctx.values;
      const n = ctx.acs.length;
      const covers = n ? ` It covers {criteria.countWords} acceptance ${plural(n, 'criterion', 'criteria')}.` : '';
      if (v['story.id'] && v['story.title']) return `This video shows {story.id}: {story.title}.${covers}`;
      if (v['story.id'] || v['story.title']) return `This video shows ${v['story.id'] ? '{story.id}' : '{story.title}'}.${covers}`;
      if (v['tour.name']) return `This video shows {tour.name}.${covers}`;
      return slide.heading ?? 'Welcome.';
    },
  },
  problem: {
    title: 'The problem', shows: 'the problem, who it affects, the goal', filledFrom: 'story description (or body)', phase: 'pre',
    fields: [f('body', 'string', 'The problem. Default: the story description.'), f('who', 'string', 'Who it affects.'), f('goal', 'string', 'The goal.')],
    expand(slide, ctx, info) {
      const problem = slide.body ?? (ctx.values['story.description'] ? '{story.description}' : null);
      const cards = [['The problem', problem], ['Who it affects', slide.who], ['The goal', slide.goal]].filter(([, t]) => has(t)).map(([heading, body]) => ({ heading, body }));
      return { kicker: slide.kicker, heading: titleHeading(slide, info), subtitle: slide.subtitle, ...(cards.length ? { columns: cards } : {}) };
    },
  },
  criteria: {
    title: 'Acceptance criteria', shows: 'the acceptance criteria, numbered; with marks: ✓ / ✗ / △ per criterion', filledFrom: 'story.acceptanceCriteria and the run\'s criteria', phase: 'either',
    fields: [f('marks', 'true | false | "auto"', 'Ticks from the run: true, false, or "auto" (default: ticks when the scene comes after the last browser scene).')],
    expand(slide, ctx, info) {
      const ticks = info.ticks;
      const base = { kicker: slide.kicker, heading: titleHeading(slide, info), subtitle: slide.subtitle };
      if (ticks && !ctx.result && !ctx.lenient) fail(ctx, info, 'slide.table', 'result.criteria', 'there is no run result yet');
      if (ticks && ctx.result) {
        const rows = ctx.result.criteria.map((c, i) => { const [g, tone, word] = markOf(c.status); return { cells: [String(i + 1), lit(c.text), `${word} ${g}`], tone }; });
        return { ...base, table: { head: ['', 'Criterion', 'Result'], rows } };
      }
      if (!ctx.acs.length) return { ...base, body: 'The story lists no acceptance criteria.' };
      return { ...base, table: { head: ['', 'Criterion'], rows: ctx.acs.map((t, i) => [String(i + 1), lit(t)]) } };
    },
    narration(slide, ctx, info) {
      if (info.ticks && ctx.result) return `{result.met} of {result.total} acceptance ${plural(ctx.result.total, 'criterion is', 'criteria are')} met.`;
      const n = ctx.acs.length;
      if (!n) return 'The story lists no acceptance criteria.';
      return n === 1 ? 'There is one acceptance criterion.' : 'There are {criteria.countWords} acceptance criteria.';
    },
  },
  screenshot: {
    title: 'Screenshot', shows: 'one image, large, with annotations and an optional zoom', filledFrom: 'a file, a still or a capture', phase: 'either',
    fields: [{ ...IMAGE_FIELDS[0], required: true }, IMAGE_FIELDS[1], f('caption', 'string', 'A line under the image.')],
    expand(slide, ctx, info) {
      const img = slide._images[0];
      const images = img ? [{ ...img, caption: img.caption ?? slide.caption ?? null }] : [];
      return { kicker: slide.kicker, heading: titleHeading(slide, info), subtitle: slide.subtitle, ...(images.length ? { images } : {}), ...(slide.callout ? { callout: slide.callout } : {}) };
    },
    narration(slide, ctx, info) { const img = slide._images[0]; return img?.caption ?? slide.caption ?? img?.label ?? slide.heading ?? lit(info.title); },
  },
  'before-after': {
    title: 'Before and after', shows: 'two images side by side, with labels', filledFrom: 'files, stills or captures', phase: 'either',
    fields: [{ ...IMAGE_FIELDS[1], required: true, description: 'Two images: before, then after (label each, default Before / After).' }, IMAGE_FIELDS[0]],
    expand(slide, ctx, info) {
      const images = slide._images.slice(0, 2).map((img, i) => ({ ...img, label: img.label ?? (i ? 'After' : 'Before') }));
      return { kicker: slide.kicker, heading: titleHeading(slide, info), subtitle: slide.subtitle, ...(images.length ? { images } : {}), ...(slide.callout ? { callout: slide.callout } : {}) };
    },
  },
  gallery: {
    title: 'Gallery', shows: '2 to 4 images in a grid, with captions', filledFrom: 'files, stills or captures', phase: 'either',
    fields: [{ ...IMAGE_FIELDS[1], required: true, description: '2 to 4 images, each with a caption.' }, IMAGE_FIELDS[0]],
    expand(slide, ctx, info) {
      return { kicker: slide.kicker, heading: titleHeading(slide, info), subtitle: slide.subtitle, ...(slide._images.length ? { images: slide._images } : {}) };
    },
  },
  'how-to': {
    title: 'How it works', shows: 'numbered steps, each with a thumbnail', filledFrom: 'the tour\'s scenes (titles and stills)', phase: 'post',
    fields: [f('scenes', '(integer | string)[]', 'The scenes to show: numbers as written in the file, or titles (default: every filmed browser scene).')],
    expand(slide, ctx, info) {
      const picked = slide.scenes?.length ? slide.scenes.map(r => findScene(r, ctx) ?? (ctx.lenient ? { id: null, title: String(r) } : fail(ctx, info, 'slide.scenes', 'scenes', `no scene "${r}" in the tour`)))
        : (ctx.scenes ?? []).filter(s => s.browser && !s.offCamera);
      const images = picked.map((sc, i) => {
        const file = sc.id ? ctx.stills?.[sc.id] ?? null : null;
        if (!file && !ctx.lenient) fail(ctx, info, `slide.scenes[${i}]`, 'still', `scene "${sc.title ?? sc.id}" has no still yet`);
        return { file, ...(file ? {} : { placeholder: `still of ${sc.title ?? sc.id}` }), label: String(i + 1), caption: lit(sc.title ?? ''), fit: 'contain', crop: null, zoom: null, annotations: [] };
      });
      return { kicker: slide.kicker, heading: titleHeading(slide, info), subtitle: slide.subtitle, ...(images.length ? { images } : { body: 'No filmed scenes to show.' }) };
    },
  },
  section: {
    title: 'Section', shows: 'a divider between parts', filledFrom: 'heading', phase: 'pre',
    fields: [f('heading', 'string', 'The part that starts here.'), f('subtitle', 'string', 'A line under it.')],
    expand(slide, ctx, info) { return { kicker: slide.kicker, heading: titleHeading(slide, info), subtitle: slide.subtitle }; },
  },
  results: {
    title: 'Results', shows: 'verdict, criteria table, stats (scenes, checks, time)', filledFrom: 'report.json, after the run', phase: 'post',
    fields: [],
    expand(slide, ctx, info) {
      const base = { kicker: slide.kicker, heading: titleHeading(slide, info), subtitle: slide.subtitle };
      const r = ctx.result;
      if (!r && !ctx.lenient) fail(ctx, info, 'slide.stats', 'result.verdict', 'there is no run result yet');
      const tone = { passed: 'ok', 'passed-with-issues': 'warn', 'needs-review': 'info', failed: 'bad', 'failed-app-issue': 'bad' }[r?.status] ?? (r ? 'info' : undefined);
      const stats = [{ value: '{result.verdict}', label: 'Verdict', ...(tone ? { tone } : {}) }, { value: '{result.scenes}', label: 'scenes' }, { value: '{result.checks}', label: 'checks passed' },
        ...(ctx.values['result.time'] || ctx.lenient ? [{ value: '{result.time}', label: 'machine time' }] : [])];
      const crit = r?.criteria ?? ctx.acs.map((text, i) => ({ id: String(i + 1), text, status: null }));
      const rows = crit.map((c, i) => { const [g, t, word] = r ? markOf(c.status) : ['', undefined, '‹result›']; return { cells: [String(i + 1), lit(c.text), `${word} ${g}`.trim()], ...(t ? { tone: t } : {}) }; });
      return { ...base, stats, ...(rows.length ? { table: { head: ['', 'Criterion', 'Result'], rows } } : {}) };
    },
    narration(slide, ctx) {
      const total = ctx.result?.total ?? ctx.acs.length;
      return `The result: {result.verdict}.${total ? ` {result.met} of {result.total} acceptance ${plural(total, 'criterion is', 'criteria are')} met.` : ''}`;
    },
  },
  closing: {
    title: 'Closing', shows: 'the takeaway, a call to action, contact', filledFrom: 'callout, the audience\'s outro', phase: 'pre',
    fields: [f('callout', 'string', 'The takeaway. Default: the audience\'s outro, else "<story id> is ready for review".'), f('cta', 'string', 'A call to action.'), f('contact', 'string', 'Who to ask.')],
    expand(slide, ctx, info) {
      return { kicker: slide.kicker, heading: titleHeading(slide, info), subtitle: slide.subtitle, callout: closingCallout(slide, ctx), ...([slide.cta, slide.contact].some(has) ? { body: [slide.cta, slide.contact].filter(has).join('\n\n') } : {}) };
    },
    narration(slide, ctx) {
      const c = typeof closingCallout(slide, ctx) === 'object' ? closingCallout(slide, ctx).text : closingCallout(slide, ctx);
      return [c, slide.cta].filter(has).map(t => (/[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`)).join(' ');
    },
  },
};

function closingCallout(slide, ctx) {
  if (slide.callout != null) return slide.callout;
  if (has(ctx.outro)) return lit(ctx.outro);
  if (ctx.values['story.id']) return '{story.id} is ready for review';
  if (ctx.values['tour.name']) return '{tour.name}';
  return 'Thank you';
}

/** Every template with what it shows, where it is filled from, its phase and fields. */
export function listTemplates() {
  return TEMPLATE_NAMES.map(name => { const t = TEMPLATES[name]; return { name, title: t.title, shows: t.shows, filledFrom: t.filledFrom, phase: t.phase, fields: t.fields.map(x => ({ ...x })) }; });
}

// ---- Phase and checks --------------------------------------------------------------------------------------------

const isSlideScene = s => !!s?.slide;
/** A filmed browser scene: not a slide, not off camera ("after the last browser scene" means after the last filmed one). */
const isFilmedBrowser = s => !isSlideScene(s) && s?.browser !== false && !s?.offCamera && s?.camera !== false;
const lastBrowser = scenes => (scenes ?? []).reduce((n, s, i) => (isFilmedBrowser(s) ? i : n), -1);
const RESULT_KEY = /(?<!\{)\{result\.[a-zA-Z]+\}/;

/** 'post' when a slide needs the run's results (or its stills and captures), else 'pre'. */
export function slidePhase(scene, scenes = []) {
  const s = scene?.slide;
  if (!s || s === true) return 'pre';
  if (s.template === 'results' || s.template === 'how-to') return 'post';
  if (s.template === 'criteria') {
    const marks = s.marks ?? 'auto';
    if (marks === true) return 'post';
    if (marks === 'auto') { const last = lastBrowser(scenes); const i = scenes.indexOf(scene); if (last >= 0 && i > last) return 'post'; }
  }
  if (specsOf(s).some(({ spec }) => ['capture', 'still'].includes(kindOf(spec)))) return 'post';
  if (RESULT_KEY.test(JSON.stringify(s)) || RESULT_KEY.test(String(scene.narration ?? ''))) return 'post';
  return 'pre';
}

const sid = i => `scene-${String(i + 1).padStart(2, '0')}`;

/** Problems with the template scenes of a tour: "scene-NN (template): …". */
export function checkTemplates(scenes = [], { browser = true } = {}) {
  const out = [];
  (scenes ?? []).forEach((scene, i) => {
    const s = scene?.slide;
    if (!s || typeof s !== 'object' || s.template == null) return;
    const name = s.template;
    const at = `${scene.id ?? sid(i)} (${name})`;
    const t = TEMPLATES[name];
    if (!t) { out.push(`${at}: unknown template (known: ${TEMPLATE_NAMES.join(', ')})`); return; }
    const allowed = new Set([...COMMON, ...t.fields.map(x => x.name)]);
    const unknown = Object.keys(s).filter(k => !allowed.has(k));
    if (unknown.length) out.push(`${at}: ${unknown.map(k => `"${k}"`).join(', ')} ${unknown.length > 1 ? 'are not fields' : 'is not a field'} of this template (it takes ${[...allowed].filter(k => k !== 'template' && k !== 'use').join(', ')})`);
    if (name === 'screenshot' && specsOf(s).length < 1) out.push(`${at}: needs an image`);
    if (!browser) {
      if (name === 'results' || name === 'how-to') out.push(`${at}: needs browser scenes, and this tour has none`);
      for (const { spec } of specsOf(s)) {
        const k = kindOf(spec);
        if (k === 'capture' || k === 'still') { out.push(`${at}: a ${k} image needs browser scenes, and this tour has none`); break; }
      }
    }
  });
  return out;
}

/**
 * Warnings about the template scenes of a tour (the slide is still drawn): a before-after without two images, a
 * gallery of fewer than two or more than four. "scene-NN (template): …".
 */
export function templateWarnings(scenes = []) {
  const out = [];
  (scenes ?? []).forEach((scene, i) => {
    const s = scene?.slide;
    if (!s || typeof s !== 'object' || !TEMPLATES[s.template]) return;
    const at = `${scene.id ?? sid(i)} (${s.template})`;
    const n = specsOf(s).length;
    if (s.template === 'before-after' && n !== 2) out.push(`${at}: needs 2 images, before and after (has ${n})`);
    if (s.template === 'gallery' && n > 4) out.push(`${at}: has ${n} images; a gallery shows 2 to 4`);
    if (s.template === 'gallery' && n < 2) out.push(`${at}: has ${n} image${n === 1 ? '' : 's'}; a gallery shows 2 to 4 (use "screenshot" for one)`);
  });
  return out;
}

// ---- Bookends and new scenes -------------------------------------------------------------------------------------

/** The scenes "bookends" adds: true = title + criteria at the start, results + closing at the end. */
export function bookendScenes(bookends, { story } = {}) {
  if (!bookends) return { start: [], end: [] };
  const sets = bookends === true ? {} : bookends;
  const acs = story?.acceptanceCriteria?.length > 0;
  const pick = list => list.filter(n => TEMPLATES[n] && (acs || (n !== 'criteria' && n !== 'results'))).map(n => ({ title: templateTitle(n), slide: { template: n } }));
  return { start: pick(sets.start ?? ['title', 'criteria']), end: pick(sets.end ?? ['results', 'closing']) };
}

const STARTERS = {
  title: () => ({}),
  problem: story => ({ ...(story?.description ? {} : { body: 'What goes wrong today' }), who: 'Who it affects', goal: 'What should change' }),
  criteria: () => ({ marks: 'auto' }),
  screenshot: () => ({ image: { capture: {} } }),
  'before-after': () => ({ images: [{ capture: {}, label: 'Before' }, { capture: {}, label: 'After' }] }),
  gallery: () => ({ images: [{ capture: {}, caption: 'First' }, { capture: {}, caption: 'Second' }] }),
  'how-to': () => ({}),
  section: () => ({ heading: 'Section' }),
  results: () => ({}),
  closing: story => ({ cta: story?.id ? 'Try it on the test environment' : 'Questions welcome' }),
};

/** A new scene of a template, with starter fields to fill in. */
export function newTemplateScene(name, { story } = {}) {
  if (!TEMPLATES[name]) throw new Error(`unknown template "${name}" (known: ${TEMPLATE_NAMES.join(', ')})`);
  const slide = { template: name, ...STARTERS[name](story) };
  return { title: templateTitle(name, slide), slide };
}

// ---- Context and binding -----------------------------------------------------------------------------------------

/**
 * The values bindings take, from the story, the tour, the run and (after it) its report, stills and captures.
 * lenient: a missing value is shown as ‹key›, a missing image as a placeholder frame (previews).
 */
export function bindContext({ story = null, tour = {}, run = {}, scenes = [], audience = null, outro = null, report = null, stills = {}, captures = {}, seconds = null, lenient = false } = {}) {
  const acs = (story?.acceptanceCriteria ?? []).map(String);
  const filmed = (scenes ?? []).filter(s => s.browser && !s.offCamera).length;
  let result = null;
  if (report) {
    const crit = (report.criteria ?? []).map(c => ({ id: String(c.id), text: c.text || acs[Number(c.id) - 1] || `Criterion ${c.id}`, status: c.status }));
    const checks = (report.steps ?? []).filter(s => s.kind === 'check');
    const okSteps = (report.steps ?? []).every(s => s.ok !== false);
    const status = report.review?.verdict ?? (report.class ? (report.class === 'ok' ? 'passed' : 'failed') : okSteps ? 'passed' : 'failed');
    const secs = seconds ?? report.time?.machine ?? report.seconds ?? null;
    result = {
      criteria: crit.length ? crit : acs.map((text, i) => ({ id: String(i + 1), text, status: 'not checked' })),
      verdict: report.review?.label ?? report.result ?? (status === 'passed' ? 'PASSED' : 'FAILED'), status,
      met: crit.filter(c => c.status === 'met').length, total: crit.length || acs.length, scenes: filmed,
      checks: `${checks.filter(c => c.ok).length} of ${checks.length}`, time: secs != null && Number.isFinite(Number(secs)) ? clock(secs) : null,
    };
  }
  const aud = audience && typeof audience === 'object' ? audience.name ?? audience.label ?? '' : audience ?? '';
  const resultItem = c => `${markOf(c.status)[0]} ${c.text}`;
  const values = {
    'story.id': story?.id ?? null, 'story.title': story?.title ?? null, 'story.description': has(story?.description) ? story.description : null,
    criteria: acs.length ? acs.join('; ') : null, 'criteria.count': String(acs.length), 'criteria.countWords': countWords(acs.length),
    'result.verdict': result?.verdict ?? null, 'result.status': result?.status ?? null, 'result.criteria': result ? result.criteria.map(resultItem).join('; ') : null,
    'result.met': result ? String(result.met) : null, 'result.total': result ? String(result.total) : null, 'result.scenes': result ? String(result.scenes) : null,
    'result.checks': result?.checks ?? null, 'result.time': result?.time ?? null,
    'run.date': run?.date ?? today(), 'run.id': run?.id ?? null, platform: tour?.platform ?? null, 'tour.name': tour?.name ?? null, audience: String(aud ?? ''),
  };
  for (const [k, v] of Object.entries(values)) if (v != null) values[k] = String(v);
  const noRun = 'there is no run result yet';
  const why = {
    'story.id': 'the tour has no story.id', 'story.title': 'the tour has no story.title', 'story.description': 'the tour has no story.description',
    criteria: 'the story has no acceptanceCriteria', 'result.time': result ? 'the run\'s machine time isn\'t known' : noRun,
    'run.id': 'the run has no id yet', platform: 'the tour has no platform', 'tour.name': 'the tour has no name',
  };
  for (const k of Object.keys(values)) if (k.startsWith('result.') && !why[k]) why[k] = noRun;
  return { lenient: !!lenient, story, tour: tour ?? {}, run: run ?? {}, scenes: scenes ?? [], audience: aud, outro, report, stills: stills ?? {}, captures: captures ?? {}, seconds,
    acs, result, values, why, resultItems: result ? result.criteria.map(resultItem) : null };
}

const KEY = /\{\{|\{(story\.(?:id|title|description)|criteria(?:\.count(?:Words)?)?|result\.(?:verdict|status|criteria|met|total|scenes|checks|time)|run\.(?:date|id)|platform|tour\.name|audience)\}/g;

/** One text with its bindings filled in. Throws a BindError for a key with no value (unless the context is lenient). */
export function bind(text, ctx, { scene = null, field = 'text' } = {}) {
  return String(text).replace(KEY, (m, key) => {
    if (m === '{{') return '{';
    const v = ctx.values[key];
    if (v != null) return v;
    if (ctx.lenient) return `‹${key}›`;
    throw new BindError(`${scene ?? 'slide'} ${field}: {${key}} has no value (${ctx.why[key] ?? 'it isn\'t known here'})`, { scene, field, key });
  });
}

/** Keys whose strings are not text: paths, names, colours, specs. */
const SKIP = new Set(['file', 'template', 'layout', 'theme', 'accent', 'use', 'fit', 'tone', 'code', 'capture', 'still', 'placeholder', 'style', 'marks', 'scenes', 'crop', 'zoom', 'box', 'target', 'reveal', 'dim', 'imageSide', '_images']);

/** Binds every text in a slide; bullets items "{criteria}" / "{result.criteria}" become one item per criterion. */
function bindDeep(v, ctx, info, field, escape) {
  const out = x => (escape ? lit(x) : x);
  if (typeof v === 'string') return out(bind(v, ctx, { scene: info.scene, field }));
  if (Array.isArray(v)) {
    const list = [];
    v.forEach((x, i) => {
      const f = `${field}[${i}]`;
      if (/(^|\.)bullets$/.test(field) && typeof x === 'string' && /^\s*\{(criteria|result\.criteria)\}\s*$/.test(x)) {
        const key = x.trim().slice(1, -1);
        const items = key === 'criteria' ? (ctx.acs.length ? ctx.acs : null) : ctx.resultItems;
        if (items) list.push(...items.map(out));
        else if (ctx.lenient) list.push(`‹${key}›`);
        else bind(x, ctx, { scene: info.scene, field: f }); // throws, naming the key
        return;
      }
      list.push(bindDeep(x, ctx, info, f, escape));
    });
    return list;
  }
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SKIP.has(k) ? x : bindDeep(x, ctx, info, `${field}.${k}`, escape)]));
  return v;
}

/** Content keys a concrete slide keeps. */
const KEEP = ['kicker', 'heading', 'subtitle', 'body', 'bullets', 'code', 'table', 'columns', 'stats', 'flow', 'chart', 'callout', 'image', 'caption', 'imageSide', 'images', 'note', 'reveal', 'dim', 'theme', 'accent'];

/**
 * A scene's slide made concrete: bindings filled in, a template's blocks and default narration, images resolved to
 * files (or placeholders, in a lenient context). scene: { id, number, title, narration, slide }; dir: the tour's folder
 * (image files are relative to it). Returns { title, narration, slide } (slide.layout: the template).
 */
export function expandSlide(scene, ctx, { dir = '.' } = {}) {
  const raw = scene.slide === true ? {} : { ...(scene.slide ?? {}) };
  const info = { scene: scene.id ?? sid((scene.number ?? 1) - 1), dir, title: scene.title ?? (raw.template ? templateTitle(raw.template, raw) : ''), hasImage: raw.image != null };
  const name = raw.template;
  const t = name != null ? TEMPLATES[name] : null;
  if (name != null && !t) throw new BindError(`${info.scene} slide.template: unknown template "${name}" (known: ${TEMPLATE_NAMES.join(', ')})`, { scene: info.scene, field: 'slide.template', key: 'template' });
  // Pass 1: the authored text, bound, kept literal from here on.
  const authored = bindDeep(raw, ctx, info, 'slide', true);
  const narration0 = scene.narration != null && String(scene.narration).trim() !== '' ? bind(scene.narration, ctx, { scene: info.scene, field: 'narration' }) : null;
  // Images: a legacy string image on a slide of blocks stays as it is (slides.mjs draws it); anything else is resolved.
  const specs = specsOf(raw);
  const legacy = !t && typeof raw.image === 'string' && !raw.images;
  const images = legacy ? [] : specs.map(({ spec, index }) => {
    const img = normalizeImage(spec, index, ctx, info);
    return { ...img, label: img.label != null ? lit(bind(img.label, ctx, { scene: info.scene, field: 'slide.images.label' })) : null, caption: img.caption != null ? lit(bind(img.caption, ctx, { scene: info.scene, field: 'slide.images.caption' })) : null,
      annotations: img.annotations.map(a => ({ ...a, label: a.label != null ? lit(bind(a.label, ctx, { scene: info.scene, field: 'slide.annotations.label' })) : null })) };
  });
  let slide;
  if (t) {
    const idx = (ctx.scenes ?? []).findIndex(s => s.id === info.scene);
    const last = lastBrowser(ctx.scenes);
    const marks = raw.marks ?? 'auto';
    // "auto" ticks only when there is a result to tick from (or a lenient preview); else the plain list.
    info.ticks = marks === true || (marks === 'auto' && last >= 0 && idx > last && (!!ctx.result || !!ctx.lenient));
    const src = { ...authored, _images: images };
    const blocks = t.expand(src, ctx, info);
    const common = Object.fromEntries(['note', 'reveal', 'dim', 'theme', 'accent'].filter(k => authored[k] != null).map(k => [k, authored[k]]));
    slide = { ...Object.fromEntries(Object.entries(blocks).filter(([, v]) => v != null)), ...common, layout: name };
    const narr = narration0 ?? bind(t.narration ? t.narration(src, ctx, info) : (src.heading ?? lit(info.title)), ctx, { scene: info.scene, field: 'narration' });
    // Pass 2: the template's own text (and the authored text, now literal).
    slide = bindDeep(slide, ctx, info, 'slide', false);
    return { title: info.title, narration: narr, slide };
  }
  slide = Object.fromEntries(Object.entries(authored).filter(([k]) => KEEP.includes(k)));
  if (!legacy) { delete slide.image; if (images.length) slide.images = images; else delete slide.images; }
  slide = bindDeep(slide, ctx, info, 'slide', false);
  return { title: info.title, narration: narration0 ?? scene.narration ?? '', slide };
}
