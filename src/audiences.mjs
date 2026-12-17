// Audiences: who a video is for (marketing, sales, engineering…). An audience is a named preset: the tone its
// narration is written in, its voice and rate, which scenes it sees, its captions and how long its video should be.
//
// Rendering never depends on an LLM: a scene's narration for an audience is written ahead of time, into the tour
// (`"narrations": { "sales": "…" }`, by a person or by `aft retell`, marked "generated" until reviewed). Here an
// audience is only applied to a loaded tour: its narration chosen per scene, the scenes it doesn't see taken off
// camera (they still run and are checked), an end card of the checks for engineering, its captions.
//
// Built-ins < platform.json "audiences" < the tour's "audiences", merged key by key. Nothing here knows about an app.

import crypto from 'node:crypto';
import path from 'node:path';
import { loadPlatform } from './platform.mjs';
import { estimateSeconds } from './tts.mjs';

/** The built-in audiences. They never set a voice: the installed voices differ per machine. */
export const BUILTIN_AUDIENCES = Object.freeze({
  marketing: { label: 'Marketing', tone: 'benefit-led and upbeat: what the viewer can now do, in plain words; no internals, ids or test talk',
    look: 'polished', captions: { preset: 'bold' }, maxSeconds: 90, skipStyles: ['verification'], intro: true, outro: 'See it in action',
    bookends: ['title', 'problem', 'closing'], sample: 'Here is what this means for you.' },
  sales: { label: 'Sales', tone: "benefits and outcomes, in the customer's words; no internals", rate: 1, look: 'polished',
    captions: { preset: 'bold' }, maxSeconds: 90, skipStyles: ['verification'], intro: true, outro: 'Book a demo',
    bookends: ['title', 'problem', 'closing'] },
  engineering: { label: 'Engineering', tone: 'precise: what changed, which screens, edge cases, the checks that ran', look: 'plain',
    showChecks: true, bookends: ['title', 'criteria', 'results'] },
  training: { label: 'Training', tone: 'second person, step by step, slower; explain each click', rate: -1, look: 'plain',
    captions: { highlight: 'word' }, bookends: ['title', 'how-to', 'closing'] },
  support: { label: 'Support', tone: 'calm and practical: how to do it, what the user sees, what to check when it goes wrong', look: 'plain',
    bookends: ['title', 'how-to', 'closing'] },
  exec: { label: 'Executive', tone: 'brief: the outcome, why it matters, the status of each criterion; one or two sentences a scene', rate: 1,
    look: 'polished', maxSeconds: 60, skipStyles: ['verification'], bookends: ['title', 'results', 'closing'] },
});

/** An audience's name; "default" is reserved: no audience (the tour's own narration). */
export const AUDIENCE_NAME = /^[a-z][a-z0-9-]*$/;

/** Keys merged one level deeper (key by key) instead of replaced. */
const NESTED = new Set(['captions', 'voices']);

const capital = s => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Every audience: builtin < platform < tour, key by key (captions and voices merged key by key too). A name no
 * built-in has is a custom audience. `source` says which layers it came from.
 */
export function audienceDefs({ platform, tour } = {}) {
  const out = {};
  const layers = [['builtin', BUILTIN_AUDIENCES], ['platform', platform], ['tour', tour]];
  for (const [layer, defs] of layers) {
    if (!defs || typeof defs !== 'object') continue;
    for (const [name, a] of Object.entries(defs)) {
      if (!a || typeof a !== 'object' || name === 'default' || name === '$schema') continue;
      const cur = out[name] ?? { name, sources: [] };
      for (const [k, v] of Object.entries(a)) {
        if (v === undefined || k === 'name' || k === 'source') continue;
        if (NESTED.has(k) && v && typeof v === 'object' && !Array.isArray(v)) cur[k] = { ...(cur[k] ?? {}), ...v };
        else cur[k] = Array.isArray(v) ? [...v] : v && typeof v === 'object' ? { ...v } : v;
      }
      cur.sources.push(layer);
      out[name] = cur;
    }
  }
  for (const a of Object.values(out)) {
    a.source = a.sources.join('+');
    delete a.sources;
    a.label ??= capital(a.name);
  }
  return out;
}

/** The audiences a loaded tour (loadTourJson) can use: its platform's and its own over the built-ins. */
export function audienceDefsFor(def, { toolRoot } = {}) {
  const platform = def.platform
    ? loadPlatform(toolRoot, def.platform, { from: def.tourFile ? path.dirname(def.tourFile) : undefined }).platform.audiences
    : undefined;
  return audienceDefs({ platform, tour: def.raw?.audiences });
}

export function resolveAudience(name, defs) {
  const a = defs?.[name];
  if (!a) throw new Error(`unknown audience "${name}" (audiences: ${Object.keys(defs ?? {}).join(', ') || 'none'})`);
  return a;
}

/** --audience sales,engineering (or an array) → ['sales', 'engineering']: trimmed, lower-cased, deduped. */
export function parseAudienceList(arg) {
  if (arg === true || arg == null) throw new Error('--audience needs a name, or several: --audience sales,engineering');
  const items = (Array.isArray(arg) ? arg : [arg]).flatMap(a => String(a).split(','))
    .map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!items.length) throw new Error('--audience needs a name, or several: --audience sales,engineering');
  const out = [];
  for (const n of items) {
    if (n !== 'default' && !AUDIENCE_NAME.test(n)) throw new Error(`--audience: "${n}" isn't an audience name (lower-case letters, digits and -, starting with a letter)`);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** A run's name for an audience: <base>-<audience>, the base for "default". */
export const audienceRunName = (base, name) => (!name || name === 'default' ? base : `${base}-${name}`);

/** A short hash of a narration, so a variant can say which default narration it was written from. */
export const narrationHash = text => crypto.createHash('sha256').update(String(text ?? '').trim()).digest('hex').slice(0, 8);

/** The narration a scene has for an audience: its variant, else the default. */
export function chooseNarration(scene, audienceName) {
  const fallback = { text: scene?.narration ?? '', variant: false, generated: false, stale: false };
  if (!audienceName || audienceName === 'default') return fallback;
  const v = scene?.narrations?.[audienceName];
  if (typeof v === 'string' && v.trim()) return { text: v, variant: true, generated: false, stale: false };
  if (v && typeof v === 'object' && typeof v.text === 'string' && v.text.trim()) {
    return { text: v.text, variant: true, generated: !!v.generated,
      stale: v.basedOn != null && v.basedOn !== narrationHash(scene.narration ?? '') };
  }
  return fallback;
}

/** Does the audience see this scene? (Hidden scenes still run and are checked; they aren't filmed.) */
export function sceneVisible(scene, audience) {
  if (!audience || audience.name === 'default') return true;
  const n = audience.name;
  const named = Array.isArray(scene?.audiences);
  if (named && !scene.audiences.includes(n)) return false;
  if (Array.isArray(scene?.skipFor) && scene.skipFor.includes(n)) return false;
  if (scene?.style && audience.skipStyles?.includes(scene.style) && !(named && scene.audiences.includes(n))) return false;
  return true;
}

const q = v => `"${v}"`;

/** A locator as a few words: button "Save", field "Name", "Buy milk". */
function targetText(t) {
  if (t == null) return 'the page';
  if (typeof t === 'string') return q(t);
  if (typeof t !== 'object') return String(t);
  if (t.role) return t.name != null ? `${t.role} ${q(t.name)}` : t.hasText != null ? `${t.role} ${q(t.hasText)}` : t.role;
  if (t.label != null) return `field ${q(t.label)}`;
  if (t.placeholder != null) return `field ${q(t.placeholder)}`;
  if (t.text != null) return q(t.text);
  if (t.testId != null) return `test id ${q(t.testId)}`;
  if (t.alt != null) return `image ${q(t.alt)}`;
  if (t.css != null) return t.hasText != null ? `${t.css} ${q(t.hasText)}` : t.css;
  return 'an element';
}

const isRegex = s => typeof s === 'string' && /^\/.+\/[a-z]*$/.test(s);
const contains = v => (isRegex(v) ? `matches ${v}` : `contains ${q(v)}`);

/** A verify step as a short sentence ('button "Save" is enabled'); null for any other step. */
export function describeCheck(step) {
  if (!step || typeof step !== 'object' || !('verify' in step)) return null;
  const t = step.verify;
  if (t && typeof t === 'object' && !Array.isArray(t)) {
    if (t.url != null && Object.keys(t).length === 1) return t.url === true ? 'the URL' : `the URL ${contains(t.url)}`;
    if (t.title != null && Object.keys(t).length === 1) return `the title ${contains(t.title)}`;
  }
  const what = targetText(t);
  if (step.count != null) return `${step.count} × ${what}`;
  if (step.exactText != null) return `${what} reads exactly ${q(step.exactText)}`;
  if (step.text != null) return `${what} ${isRegex(step.text) ? `matches ${step.text}` : `shows ${q(step.text)}`}`;
  if (step.value != null) return `${what} has the value ${q(step.value)}`;
  const state = step.state ?? 'visible';
  return `${what} is ${state === 'visible' ? 'shown' : state}`;
}

const criteriaOf = (step, scene) => {
  const c = step.criterion ?? scene.criteria;
  const list = (Array.isArray(c) ? c : c != null ? [c] : []).filter(x => x !== '' && x != null);
  return list.length ? `AC${list.join('/')} · ` : '';
};

const MAX_BULLETS = 12;

/** An end card listing every check the tour runs (engineering's showChecks); null when it has none. */
export function checksCard(def) {
  const checks = [];
  for (const s of def.raw?.scenes ?? []) {
    for (const step of s.steps ?? []) {
      const d = describeCheck(step);
      if (d) checks.push(criteriaOf(step, s) + d);
    }
  }
  if (!checks.length) return null;
  const n = checks.length;
  const bullets = n > MAX_BULLETS ? [...checks.slice(0, MAX_BULLETS - 1), `+${n - (MAX_BULLETS - 1)} more`] : checks;
  return {
    title: 'Checks that ran',
    narration: `This video ran ${n} check${n === 1 ? '' : 's'}; here they are.`,
    slide: { kicker: def.story?.id ? `${def.story.id} · verification` : 'Verification', heading: 'Checks that ran', bullets },
  };
}

/** About how long the video runs: each filmed scene's narration (as a voice would say it) and its pause. */
export function estimateVideoSeconds(def, { tail = 0.75 } = {}) {
  return (def.scenes ?? []).filter(s => !s.offCamera)
    .reduce((t, s) => t + estimateSeconds(s.narration ?? '') + Number(s.hold ?? tail), 0);
}

const clock = s => { const r = Math.round(s); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };

/** A warning when the video runs over its audience's maxSeconds; else null. */
export function lengthWarning(def, seconds = estimateVideoSeconds(def)) {
  const a = def.audience;
  if (!a?.maxSeconds || !(seconds > a.maxSeconds)) return null;
  return `the ${a.name} video runs about ${clock(seconds)}, over its ${clock(a.maxSeconds)} (audience "${a.name}" maxSeconds)`;
}

const sceneList = ns => `${ns.length === 1 ? 'scene' : 'scenes'} ${ns.join(', ')}`;

/**
 * Applies an audience to a loaded tour (loadTourJson's def), in place: each scene's narration for it, the scenes it
 * doesn't see off camera (browser scenes still run and are checked; scene numbers never change), the checks card,
 * its captions. Returns { warnings } (never throws over a missing or unreviewed variant).
 */
export function applyAudience(def, audience, { log } = {}) {
  const warnings = [];
  if (!audience || audience.name === 'default') return { warnings };
  const name = audience.name;
  const raw = def.raw ?? (def.raw = { scenes: [] });
  raw.scenes ??= [];
  def.scenes ??= [];
  const missing = [], generated = [], stale = [];
  let hidden = 0;
  for (const [i, rs] of raw.scenes.entries()) {
    const ds = def.scenes[i];
    const number = i + 1;
    const filmed = rs.camera !== false && !ds?.offCamera;
    const c = chooseNarration(rs, name);
    if (c.variant) {
      rs.narration = c.text;
      if (ds) ds.narration = c.text;
    }
    if (!sceneVisible(rs, audience)) {
      if (filmed) hidden++;
      if (!rs.slide) rs.camera = false;
      if (ds) ds.offCamera = true;
      continue;
    }
    if (!filmed) continue;
    if (!c.variant) { if ((rs.narration ?? '').trim()) missing.push(number); }
    else {
      if (c.generated) generated.push(number);
      if (c.stale) stale.push(number);
    }
  }
  if (audience.showChecks) {
    const card = checksCard(def);
    if (card) {
      raw.scenes.push(card);
      def.scenes.push({ number: def.scenes.length + 1, title: card.title, narration: card.narration, offCamera: false, slide: card.slide });
    }
  }
  if (audience.captions) def.video = { ...def.video, captions: { ...def.video?.captions, ...audience.captions } };
  def.audience = audience;
  const tour = def.tourFile ? path.basename(def.tourFile) : '<tour>';
  if (missing.length) warnings.push(`${sceneList(missing)} ${missing.length === 1 ? 'has' : 'have'} no ${name} narration: the default is used (aft retell ${tour} --audience ${name} --llm claude writes them)`);
  if (generated.length) warnings.push(`${sceneList(generated)} ${generated.length === 1 ? 'has' : 'have'} generated ${name} narration not yet reviewed`);
  if (stale.length) warnings.push(stale.length === 1 ? `scene ${stale[0]}'s ${name} narration was written for an older default narration`
    : `scenes ${stale.join(', ')}: their ${name} narration was written for an older default narration`);
  const long = lengthWarning(def);
  if (long) warnings.push(long);
  log?.(`audience ${name}: ${def.scenes.filter(s => !s.offCamera).length} scenes filmed${hidden ? `, ${hidden} off camera for it` : ''}`);
  return { warnings };
}

/** The audiences for listing: built-ins first, then custom ones. */
export function listAudiences(defs) {
  const builtin = Object.keys(BUILTIN_AUDIENCES);
  const names = [...builtin.filter(n => defs?.[n]), ...Object.keys(defs ?? {}).filter(n => !builtin.includes(n))];
  return names.map(n => {
    const a = defs[n];
    return { name: n, label: a.label, source: a.source, tone: a.tone, voice: a.voice, rate: a.rate, look: a.look,
      maxSeconds: a.maxSeconds, showChecks: a.showChecks, skipStyles: a.skipStyles, bookends: a.bookends, captions: a.captions, sample: a.sample };
  });
}
