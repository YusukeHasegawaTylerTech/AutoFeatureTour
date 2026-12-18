// Captures: stills of the app for slide images, shot off camera during the run.
//
//   "slide": { "template": "screenshot", "image": { "capture": { "url": "/orders/1", "highlight": { "role": "button", "name": "Pay" },
//              "crop": "element", "pad": 24 }, "annotations": [ { "target": "Total", "label": "the sum" } ] } }
//
// A slide scene whose images capture the app is shot when the run reaches it (between scene windows, so never filmed),
// in the run's own browser: "url" opens a new page of it (signed in like the run), else the main page is shot as the
// previous scene left it. The highlighted element's box, and each annotation target's, are measured on the page and
// stored as fractions of the picture, so nobody types coordinates. The platform's mask applies: its selectors are
// masked by Playwright on top of the in-page blur (the context's init script, on new pages too).
//
// Files: <run>/captures/<id>.png and <run>/captures.json ({ schema: "aft-captures/1", captures: [...] }); the slide
// renderer reads them with readCaptures().

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './failures.mjs';
import { fillArtifacts, resolve, settle, StepError, suggest } from './steps.mjs';

export const CAPTURES_SCHEMA = 'aft-captures/1';

/** A slide's images, [slide.image, ...slide.images] without the empty ones, in that order: [{ spec, index }]. */
export function imageSpecs(slide) {
  if (!slide) return [];
  return [slide.image, ...(Array.isArray(slide.images) ? slide.images : [])].filter(x => x != null).map((spec, index) => ({ spec, index }));
}

/** The id of a scene's index-th image capture: scene-03-1. */
export const captureId = (sceneId, index) => `${sceneId}-${index + 1}`;

/** JSON with object keys sorted, so the same spec always hashes the same. */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

const targetsOf = spec => (spec?.annotations ?? []).map(a => a?.target ?? null);

/** What a capture depends on (its capture spec and annotation targets): 16 hex digits of a sha256. */
export function captureHash(spec) {
  return crypto.createHash('sha256').update(stable({ capture: spec?.capture ?? null, targets: targetsOf(spec) })).digest('hex').slice(0, 16);
}

const sceneIdOf = (s, i) => s?.id ?? `scene-${String(i + 1).padStart(2, '0')}`;
const isCapture = spec => !!spec && typeof spec === 'object' && !!spec.capture;

/** Every capture a tour's scenes ask for: [{ id, sceneIndex, sceneId, index, capture, targets, hash }]. */
export function plannedCaptures(scenes) {
  const out = [];
  for (const [i, s] of (scenes ?? []).entries()) {
    const sceneId = sceneIdOf(s, i);
    for (const { spec, index } of imageSpecs(s?.slide)) if (isCapture(spec))
      out.push({ id: captureId(sceneId, index), sceneIndex: i, sceneId, index, capture: spec.capture, targets: targetsOf(spec), hash: captureHash(spec) });
  }
  return out;
}

const r4 = v => Math.round(v * 1e4) / 1e4;

/**
 * An element's box (page pixels, as boundingBox() gives it) as fractions of a clip of the page: clamped to the clip,
 * 4 decimals; null when it's outside the clip (or has no box).
 */
export function boxToFraction(bbox, clip) {
  if (!bbox || !clip || !(clip.width > 0) || !(clip.height > 0)) return null;
  const x0 = Math.max(bbox.x, clip.x), y0 = Math.max(bbox.y, clip.y);
  const x1 = Math.min(bbox.x + bbox.width, clip.x + clip.width), y1 = Math.min(bbox.y + bbox.height, clip.y + clip.height);
  if (!(x1 > x0) || !(y1 > y0)) return null;
  return { x: r4((x0 - clip.x) / clip.width), y: r4((y0 - clip.y) / clip.height), w: r4((x1 - x0) / clip.width), h: r4((y1 - y0) / clip.height) };
}

const capturesFile = outDir => path.join(outDir, 'captures.json');

function readDoc(outDir) {
  try {
    const doc = JSON.parse(fs.readFileSync(capturesFile(outDir), 'utf8'));
    return Array.isArray(doc?.captures) ? doc : { schema: CAPTURES_SCHEMA, captures: [] };
  } catch { return { schema: CAPTURES_SCHEMA, captures: [] }; }
}

/** A run's captures by id: { [id]: { file (absolute), width, height, highlight, targets, hash, url } }. */
export function readCaptures(outDir) {
  const out = {};
  if (!outDir) return out;
  for (const c of readDoc(outDir).captures) {
    if (!c?.id) continue;
    out[c.id] = { file: path.resolve(outDir, c.file ?? `captures/${c.id}.png`), width: c.width, height: c.height, highlight: c.highlight ?? null,
      targets: c.targets ?? [], hash: c.hash, url: c.url ?? null };
  }
  return out;
}

/** Adds (or replaces, by id) one entry of captures.json. */
function writeEntry(outDir, entry) {
  const doc = readDoc(outDir);
  doc.schema = CAPTURES_SCHEMA;
  doc.captures = [...doc.captures.filter(c => c.id !== entry.id), entry];
  fs.writeFileSync(capturesFile(outDir), JSON.stringify(doc, null, 2) + '\n');
}

/** {vars.x}, {data.x} and {artifact.…} in a capture spec, from what the run has so far. */
function fillValues(value, t) {
  let v = JSON.stringify(value ?? null);
  if (v.includes('{artifact')) v = JSON.stringify(fillArtifacts(value, t.artifacts ?? []));
  const sub = (ns, values) => {
    v = v.replace(new RegExp(`\\{${ns}\\.([A-Za-z0-9_.-]+)\\}`, 'g'), (m, k) => {
      if (!(k in (values ?? {}))) throw new StepError(`no ${ns === 'vars' ? 'captured' : 'data'} value "${k}"`);
      return JSON.stringify(String(values[k])).slice(1, -1);
    });
  };
  sub('vars', t.vars);
  sub('data', t.data);
  return JSON.parse(v);
}

/** The page's viewport as a clip. */
const viewportClip = (page, t) => {
  const vp = page.viewportSize() ?? t.viewport ?? { width: 1440, height: 810 };
  return { x: 0, y: 0, width: vp.width, height: vp.height };
};

/** A box grown by pad on every side, clamped to the viewport, in whole pixels. */
function padded(bbox, pad, vp) {
  const x0 = Math.max(vp.x, Math.floor(bbox.x - pad)), y0 = Math.max(vp.y, Math.floor(bbox.y - pad));
  const x1 = Math.min(vp.x + vp.width, Math.ceil(bbox.x + bbox.width + pad)), y1 = Math.min(vp.y + vp.height, Math.ceil(bbox.y + bbox.height + pad));
  return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
}

/**
 * Shoots a slide scene's capture images (off camera) into <outDir>/captures/ and captures.json. Returns the report
 * entries (also pushed to `report`): { scene, step: '-', action: 'capture', kind: 'action', ok, error?, spec: { capture } }.
 * A target that isn't on the page is a SCRIPT failure (StepError); in a dry run every failure is collected instead.
 */
export async function takeCaptures(t, scene, { sceneId, baseUrl, opts = {}, outDir, report, dryRun = false, log = () => {} } = {}) {
  const entries = [];
  const specs = imageSpecs(scene?.slide).filter(x => isCapture(x.spec));
  if (!specs.length) return entries;
  fs.mkdirSync(path.join(outDir, 'captures'), { recursive: true });
  const find = opts.timeouts?.find ?? 10000;
  for (const { spec, index } of specs) {
    const id = captureId(sceneId, index);
    const where = `${sceneId} capture ${index + 1}`;
    const entry = { scene: sceneId, step: '-', action: 'capture', kind: 'action', spec: { capture: spec.capture } };
    const started = Date.now();
    let page = null, own = false, scroll = null;
    t.stepKey = `${sceneId}#capture-${index + 1}`;
    try {
      const cap = fillValues(spec.capture, t);
      const targets = fillValues(targetsOf(spec), t);
      if (cap.url) {
        page = await t.context.newPage();
        own = true;
        const url = new URL(cap.url, baseUrl).href;
        const timeout = opts.timeouts?.navigation ?? 30000;
        await page.goto(url, { timeout }).catch(e => {
          if (/Timeout/i.test(e.message)) throw new Failure('app', `the app showed an error: page didn't load within ${timeout / 1000}s (${url})`);
          throw e;
        });
        await settle(page, opts.ready);
      } else {
        page = t.page;
        // The run's own page: its scroll position is put back afterwards, so the next scene films what it would without the slide.
        scroll = await page.evaluate(() => [window.scrollX, window.scrollY]).catch(() => null);
      }
      const locate = async (target, what) => {
        try { return await resolve(page, target, { timeout: find }); }
        catch (e) {
          if (!/Target not found/.test(e.message)) throw e;
          const s = await suggest(page, target);
          entry.expected = target;
          entry.suggestions = s;
          throw new StepError(`SCRIPT failure: ${where} ${what} ${JSON.stringify(target)}: ${e.message.split('\n')[0]}${s.length ? ` (did you mean ${s.map(x => JSON.stringify(x)).join(', ')}?)` : ''}`);
        }
      };
      if (cap.waitFor) await locate(cap.waitFor, 'waitFor');
      const crop = cap.crop ?? 'viewport';
      if (crop === 'element' && !cap.highlight) throw new StepError(`SCRIPT failure: ${where}: "crop": "element" needs a "highlight"`);
      const hl = cap.highlight ? await locate(cap.highlight, 'highlight') : null;
      const found = [];
      for (const [k, target] of targets.entries()) found.push(target ? await locate(target, `annotations[${k}].target`) : null);
      if (hl) await hl.scrollIntoViewIfNeeded({ timeout: find }).catch(() => {});
      const vp = viewportClip(page, t);
      const hlBox = hl ? await hl.boundingBox() : null;
      if (crop === 'element' && !hlBox) throw new StepError(`SCRIPT failure: ${where} highlight ${JSON.stringify(cap.highlight)}: it has no box on the page`);
      const clip = crop === 'element' ? padded(hlBox, Number(cap.pad ?? 24), vp) : vp;
      const rel = `captures/${id}.png`;
      const mask = (t.mask?.selectors ?? []).map(s => page.locator(s)); // on top of the in-page blur
      // The recorder's cursor dot (src/recorder.mjs, #tour-cursor) is for the video, not for a still.
      await page.screenshot({ path: path.join(outDir, rel), clip, mask, style: '#tour-cursor { display: none !important; }', timeout: 10000 });
      const boxes = [];
      for (const loc of found) boxes.push(loc ? boxToFraction(await loc.boundingBox(), clip) : null);
      // The image's own pixels: the page's device scale (2 when the run records the sharp screencast) times the clip.
      const dpr = await page.evaluate(() => window.devicePixelRatio).catch(() => 1) || 1;
      writeEntry(outDir, { id, scene: sceneId, index, hash: captureHash(spec), url: page.url(), file: rel, width: Math.round(clip.width * dpr), height: Math.round(clip.height * dpr),
        crop, highlight: hlBox ? boxToFraction(hlBox, clip) : null, targets: boxes });
      Object.assign(entry, { ok: true, ms: Date.now() - started, url: page.url(), file: rel });
      report?.push(entry);
      entries.push(entry);
      log(`${where}: ${rel}`);
    } catch (e) {
      const failure = e.failure ?? (e instanceof StepError ? 'script' : null);
      const message = e.message.split('\n')[0];
      Object.assign(entry, { ok: false, ...(failure ? { failure } : {}), error: message, ms: Date.now() - started, ...(page ? { url: page.url() } : {}) });
      report?.push(entry);
      entries.push(entry);
      if (!dryRun) throw e instanceof StepError ? Object.assign(e, { failure: 'script', entry }) : e;
      log(`${where} FAILED: ${message}`);
    } finally {
      if (!own && page && scroll) await page.evaluate(([x, y]) => window.scrollTo(x, y), scroll).catch(() => {});
      if (own && page) {
        const video = page.video?.();
        await page.close().catch(() => {});
        await video?.delete().catch(() => {}); // a recording context films every page: not this one
      }
    }
  }
  return entries;
}
