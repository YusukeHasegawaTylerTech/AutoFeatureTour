// The polished look's builders: pure functions from a run's settings and event logs to ffmpeg filter expressions,
// .ass overlay events, crossfade times, chapter metadata and card slides. Nothing here runs ffmpeg or a browser
// (src/render.mjs executes what these describe; src/cli.mjs renderPolished wires them), so all of it is unit-tested.
//
// Coordinates: events are in CSS pixels of the viewport (timings.json scenes[].events), times in seconds. A zoom
// plan's state is { z, cx, cy }: z ≥ 1, (cx, cy) the centre of the visible part as fractions of the footage.

import { easeInOutCubic } from './recorder.mjs';

export const FPS = 30;

export const LOOK_DEFAULTS = {
  zoom: { max: 1.8, hold: 1.2, padding: 0.18, easeIn: 0.6, easeOut: 0.8, cluster: 2.5 },
  cursor: { size: 36, ripples: true, keys: true },
  frame: { scale: 0.9, radius: 24, shadow: 0.45, background: null },
  transitions: { seconds: 0.4, kind: 'fade' },
  pushIn: { to: 1.06 },
  cards: { title: true, end: true, seconds: 3 },
  loudness: { I: -16, TP: -1.5, LRA: 11 },
  music: { volume: 0.12, duck: true },
};
export const TRANSITIONS = ['fade', 'fadeblack', 'dissolve', 'smoothleft'];

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const part = (v, defaults, name) => {
  if (v === false) return false;
  if (v === undefined || v === null || v === true) return { ...defaults };
  if (!isObj(v)) throw new Error(`video.${name}: expected false or an object, not ${JSON.stringify(v)}`);
  return { ...defaults, ...v };
};
const range = (name, v, lo, hi) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`video.${name}: expected a number from ${lo} to ${hi}, not ${JSON.stringify(v)}`);
};

/**
 * The look of one render: video (the tour's merged "video") and the run's flags (--look, --no-zoom, --no-frame,
 * --no-transitions, --no-cards, --music <file>, --no-music). Returns { look: 'plain' | 'polished', zoom, cursor,
 * frame, transitions, pushIn, cards, loudness, music, chapters }, each part false or its settings over the defaults.
 * Throws on a bad value (the caller makes it a usage error).
 */
export function lookSettings(video = {}, args = {}) {
  const look = args.look ?? video.look ?? process.env.AFT_LOOK ?? 'polished';
  if (!['plain', 'polished'].includes(look)) throw new Error(`look: expected plain or polished, not ${JSON.stringify(look)}`);
  const zoom = args.noZoom ? false : part(video.zoom, LOOK_DEFAULTS.zoom, 'zoom');
  if (zoom) { range('zoom.max', zoom.max, 1, 3); for (const k of ['hold', 'easeIn', 'easeOut', 'cluster']) range(`zoom.${k}`, zoom[k], 0, 60); range('zoom.padding', zoom.padding, 0, 1); }
  const cursor = part(video.cursor, LOOK_DEFAULTS.cursor, 'cursor');
  if (cursor) range('cursor.size', cursor.size, 8, 120);
  const frame = args.noFrame ? false : part(video.frame, LOOK_DEFAULTS.frame, 'frame');
  if (frame) { range('frame.scale', frame.scale, 0.6, 1); range('frame.radius', frame.radius, 0, 400); range('frame.shadow', frame.shadow, 0, 1); }
  const transitions = args.noTransitions ? false : part(video.transitions, LOOK_DEFAULTS.transitions, 'transitions');
  if (transitions) {
    range('transitions.seconds', transitions.seconds, 0, 1.5);
    if (!TRANSITIONS.includes(transitions.kind)) throw new Error(`video.transitions.kind: expected one of ${TRANSITIONS.join(', ')}, not ${JSON.stringify(transitions.kind)}`);
  }
  const pushIn = part(video.pushIn, LOOK_DEFAULTS.pushIn, 'pushIn');
  if (pushIn) range('pushIn.to', pushIn.to, 1, 1.3);
  let cards = args.noCards ? false : part(video.cards, LOOK_DEFAULTS.cards, 'cards');
  if (cards) { range('cards.seconds', cards.seconds, 0.5, 10); if (cards.title === false && cards.end === false) cards = false; }
  let loudness = video.loudness;
  if (loudness === false) loudness = false;
  else if (loudness === undefined || loudness === null || loudness === true) loudness = { ...LOOK_DEFAULTS.loudness };
  else { range('loudness', loudness, -30, -10); loudness = { ...LOOK_DEFAULTS.loudness, I: loudness }; }
  let music = null;
  if (!args.noMusic) {
    const m = typeof args.music === 'string' && args.music ? { ...(isObj(video.music) ? video.music : {}), file: args.music } : video.music;
    if (typeof m === 'string' && m) music = { ...LOOK_DEFAULTS.music, file: m };
    else if (isObj(m)) {
      if (!m.file) throw new Error('video.music: needs "file"');
      music = { ...LOOK_DEFAULTS.music, ...m };
      range('music.volume', music.volume, 0, 1);
    } else if (m !== undefined && m !== null && m !== false) throw new Error(`video.music: expected a file or { file, volume, duck }, not ${JSON.stringify(m)}`);
  }
  return { look, zoom, cursor, frame, transitions, pushIn, cards, loudness, music, chapters: video.chapters !== false };
}

// ---- Cards ------------------------------------------------------------------------------------------------------

const GLYPH = { met: '✓', 'NOT MET': '✗', 'known issue': '△', 'met so far': '△', 'not run': '△', 'not checked': 'ℹ' };

/**
 * The title and end cards, as slide scenes for slides.mjs (minimal: a kicker, a heading, a subtitle or bullets) with
 * silent audio: { title?, end? }. The title card needs a story id or title; the end card a report (after a recording):
 * its verdict and each criterion ✓ ✗ △. Each: { id: 'card-title' | 'card-end', card: true, title, narration: '',
 * seconds, slide, cues: [] }.
 */
export function cardScenes({ story = null, app = null, report = null, cards = LOOK_DEFAULTS.cards } = {}) {
  if (!cards) return {};
  const seconds = Number(cards.seconds ?? LOOK_DEFAULTS.cards.seconds);
  const scene = (id, title, slide) => ({ id, card: true, number: '', title, narration: '', seconds, slide, cues: [] });
  const out = {};
  if (cards.title !== false && (story?.id || story?.title)) {
    out.title = scene('card-title', story.title || story.id, {
      ...(story.title && story.id ? { kicker: story.id } : {}), heading: story.title || story.id, ...(app ? { subtitle: app } : {}) });
  }
  if (cards.end !== false && report) {
    const label = report.review?.label ?? (report.result ? String(report.result).toUpperCase() : report.exitCode === 0 ? 'PASSED' : 'FAILED');
    const criteria = (report.criteria ?? []).slice(0, 6).map(c => `${GLYPH[c.status] ?? 'ℹ'} ${c.text || `Criterion ${c.id}`}${c.status && c.status !== 'met' ? ` (${c.status})` : ''}`);
    out.end = scene('card-end', 'Result', {
      ...(story?.id ? { kicker: story.id } : {}), heading: label,
      ...(criteria.length ? { bullets: criteria } : story?.title ? { subtitle: story.title } : {}) });
  }
  return out;
}

// ---- Zoom plans -------------------------------------------------------------------------------------------------

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r4 = v => +Number(v).toFixed(4);

/** An event's area in CSS px: its element's box, else a small square around its point (drags: both ends). */
function areaOf(e, viewport) {
  const pts = [];
  if (e.box) pts.push([e.box.x, e.box.y], [e.box.x + e.box.width, e.box.y + e.box.height]);
  else if (e.from && e.to) pts.push([e.from.x, e.from.y], [e.to.x, e.to.y]);
  else if (typeof e.x === 'number' && typeof e.y === 'number') pts.push([e.x, e.y]);
  if (!pts.length) return null;
  const pad = pts.length === 1 ? 40 : 0;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return { x0: clamp(Math.min(...xs) - pad, 0, viewport.width), y0: clamp(Math.min(...ys) - pad, 0, viewport.height),
    x1: clamp(Math.max(...xs) + pad, 0, viewport.width), y1: clamp(Math.max(...ys) + pad, 0, viewport.height) };
}

const ZOOMED = new Set(['click', 'type', 'press', 'drag', 'scroll']);

/** Actions close in time (gap ≤ cluster seconds), each with the area they cover: [{ t0, t1, x0, y0, x1, y1 }]. */
export function clusters(events, viewport, gap = LOOK_DEFAULTS.zoom.cluster) {
  const out = [];
  for (const e of [...events].filter(e => ZOOMED.has(e.kind) && !e.noZoom).sort((a, b) => a.t - b.t)) {
    const a = areaOf(e, viewport);
    if (!a) continue;
    const t1 = e.t1 ?? e.t, last = out.at(-1);
    if (last && e.t - last.t1 <= gap) Object.assign(last, { t1: Math.max(last.t1, t1), x0: Math.min(last.x0, a.x0), y0: Math.min(last.y0, a.y0), x1: Math.max(last.x1, a.x1), y1: Math.max(last.y1, a.y1) });
    else out.push({ t0: e.t, t1, ...a });
  }
  return out;
}

/** The valid centre for zoom z: the visible part never leaves the footage. */
const centre = (c, z) => clamp(c, 0.5 / z, 1 - 0.5 / z);

/**
 * Keyframes { t, z, cx, cy, ease? } for one scene's footage: eased zoom and pan onto each cluster of actions, held,
 * eased out; clusters too close for an ease-out pan from one to the next. pushIn: a slow linear push-in over the
 * hold at the end (from clipSeconds to length) instead of a frozen frame. [] means no movement at all.
 */
export function zoomKeys(events, { viewport, length, clipSeconds = length, zoom = LOOK_DEFAULTS.zoom, pushIn = false } = {}) {
  const keys = [];
  const at = (t, z, cx, cy, ease) => {
    t = r4(clamp(t, 0, length));
    const last = keys.at(-1);
    if (last && t < last.t) t = last.t;
    if (last && Math.abs(t - last.t) < 1e-3) keys.pop();
    keys.push({ t, z: r4(z), cx: r4(centre(cx, z)), cy: r4(centre(cy, z)), ...(ease ? { ease } : {}) });
  };
  if (zoom) {
    const list = clusters(events, viewport, zoom.cluster).map(c => {
      const w = (c.x1 - c.x0) / viewport.width, h = (c.y1 - c.y0) / viewport.height;
      const room = Math.max(0.05, 1 - zoom.padding);
      const z = clamp(Math.min(room / Math.max(w, 0.01), room / Math.max(h, 0.01)), 1, zoom.max);
      return { ...c, z, cx: (c.x0 + c.x1) / 2 / viewport.width, cy: (c.y0 + c.y1) / 2 / viewport.height };
    }).filter(c => c.z >= 1.1 && c.t0 < length);
    let state = { z: 1, cx: 0.5, cy: 0.5 };
    list.forEach((c, i) => {
      const next = list[i + 1];
      const start = Math.max(keys.at(-1)?.t ?? 0, c.t0 - zoom.easeIn);
      at(start, state.z, state.cx, state.cy); // from z = 1, or panning on from the previous cluster
      at(start + Math.max(0.2, zoom.easeIn), c.z, c.cx, c.cy);
      const holdEnd = Math.max(start + Math.max(0.2, zoom.easeIn), c.t1 + zoom.hold);
      state = { z: c.z, cx: c.cx, cy: c.cy };
      // The next cluster begins before this one would be out: hold, then pan straight there.
      if (next && next.z >= 1.1 && next.t0 - zoom.easeIn < holdEnd + zoom.easeOut) { at(Math.min(holdEnd, Math.max(next.t0 - zoom.easeIn, keys.at(-1).t)), c.z, c.cx, c.cy); return; }
      at(holdEnd, c.z, c.cx, c.cy);
      if (holdEnd >= length - 0.05) return; // still zoomed in when the scene ends
      at(holdEnd + zoom.easeOut, 1, c.cx, c.cy);
      state = { z: 1, cx: 0.5, cy: 0.5 };
    });
  }
  if (pushIn && length - clipSeconds >= 0.8) {
    // From the frozen frame on: whatever the zoom was there, push in a little more, linearly, to the end.
    const s = stateAt(keys, clipSeconds);
    while (keys.length && keys.at(-1).t > clipSeconds) keys.pop();
    at(clipSeconds, s.z, s.cx, s.cy);
    at(length, s.z * pushIn.to, s.cx, s.cy, 'linear');
  }
  // A plan that never leaves z = 1 doesn't move.
  return keys.some(k => k.z > 1.0001) ? keys : [];
}

/** The zoom state at time t: eased between keyframes (the segment's ease: cubic, or 'linear'), held outside them. */
export function stateAt(keys, t) {
  if (!keys?.length) return { z: 1, cx: 0.5, cy: 0.5 };
  if (t <= keys[0].t) return { z: keys[0].z, cx: keys[0].cx, cy: keys[0].cy };
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1], b = keys[i];
    if (t < b.t) {
      const p = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
      const e = b.ease === 'linear' ? p : easeInOutCubic(p);
      const z = a.z + (b.z - a.z) * e;
      return { z, cx: centre(a.cx + (b.cx - a.cx) * e, z), cy: centre(a.cy + (b.cy - a.cy) * e, z) };
    }
  }
  const l = keys.at(-1);
  return { z: l.z, cx: l.cx, cy: l.cy };
}

const n = v => String(r4(v));

/**
 * One of a plan's values (z, cx or cy) as an ffmpeg expression of time T (an expression itself, e.g. "on/30"):
 * nested if()s over the keyframes, each segment eased like stateAt (cubic: 4p³, else 1 − (2 − 2p)³ / 2).
 */
export function keyExpr(keys, key, T = `on/${FPS}`) {
  if (!keys.length) return key === 'z' ? '1' : '0.5';
  let expr = n(keys.at(-1)[key]);
  for (let i = keys.length - 1; i >= 1; i--) {
    const a = keys[i - 1], b = keys[i];
    const d = b.t - a.t;
    let seg;
    if (d <= 1e-6 || a[key] === b[key]) seg = n(b[key]);
    else {
      const p = `clip((${T}-${n(a.t)})/${n(d)},0,1)`;
      const e = b.ease === 'linear' ? p : `if(lt(${p},0.5),4*pow(${p},3),1-pow(2-2*${p},3)/2)`;
      seg = `${n(a[key])}+${n(b[key] - a[key])}*${e}`;
    }
    expr = `if(lt(${T},${n(b.t)}),${seg},${expr})`;
  }
  return `if(lt(${T},${n(keys[0].t)}),${n(keys[0][key])},${expr})`;
}

/**
 * ffmpeg's zoompan for a plan (one output frame per input frame, at w×h): crop to 1/z of the footage around (cx, cy),
 * clamped inside it, scaled to the output. null for an empty plan (a plain scale does).
 */
export function zoompanFilter(keys, [w, h]) {
  if (!keys?.length) return null;
  const z = keyExpr(keys, 'z'), cx = keyExpr(keys, 'cx'), cy = keyExpr(keys, 'cy');
  return `zoompan=z='${z}':x='clip((${cx})*iw-iw/zoom/2,0,iw-iw/zoom)':y='clip((${cy})*ih-ih/zoom/2,0,ih-ih/zoom)':d=1:s=${w}x${h}:fps=${FPS}`;
}

/**
 * One scene's footage plan: its events moved into clip time (through the trim plan: recording seconds → seconds into
 * the clip; events inside a cut collapse to its edge) and its zoom keyframes. zoom: false (the scene's "zoom": false)
 * leaves the zoom out, not the push-in. Returns { plan: { keys }, events }.
 */
export function scenePlan({ timing, length, clipSeconds, viewport, settings, zoom = true }) {
  const map = typeof timing?.trim?.map === 'function' ? timing.trim.map : t => t;
  const start = timing?.start ?? 0;
  const toClip = t => r4(Math.max(0, map(t) - start));
  const events = (timing?.events ?? []).map(e => ({ ...e, t: toClip(e.t), ...(e.t1 !== undefined ? { t1: toClip(e.t1) } : {}) }));
  const clip = clipSeconds ?? (timing ? timing.end - timing.start - (timing.trim?.saved ?? 0) : length);
  const keys = zoomKeys(events, { viewport, length, clipSeconds: Math.min(clip, length), zoom: zoom ? settings.zoom : false, pushIn: settings.pushIn });
  return { plan: { keys }, events };
}

// ---- Frame ------------------------------------------------------------------------------------------------------

const even = v => 2 * Math.round(v / 2);

/** Where footage of this aspect sits in a box: fitted, centred, even sizes. */
export function fitRect(box, aspect) {
  let w = box.w, h = w / aspect;
  if (h > box.h) { h = box.h; w = h * aspect; }
  w = even(w); h = even(h);
  return { x: Math.round(box.x + (box.w - w) / 2), y: Math.round(box.y + (box.h - h) / 2), w, h };
}

/**
 * The frame's geometry on the picture: the footage at frame.scale of it, centred, its viewport's aspect kept:
 * { size: [W, H], x, y, w, h, radius }.
 */
export function frameLayout(frame, size = [1920, 1080], viewport = { width: 1440, height: 810 }) {
  const [W, H] = size;
  const s = frame?.scale ?? LOOK_DEFAULTS.frame.scale;
  const r = fitRect({ x: (W - W * s) / 2, y: (H - H * s) / 2, w: W * s, h: H * s }, viewport.width / viewport.height);
  return { size: [W, H], ...r, radius: Math.min(frame?.radius ?? LOOK_DEFAULTS.frame.radius, r.w / 2, r.h / 2) };
}

/** Where the footage is on the picture: the frame's rectangle, or the whole picture (fitted) without a frame. */
export function footageRect(layout, viewport, size = [1920, 1080]) {
  if (layout) return { x: layout.x, y: layout.y, w: layout.w, h: layout.h };
  return fitRect({ x: 0, y: 0, w: size[0], h: size[1] }, viewport.width / viewport.height);
}

const SLIDE_THEMES = { dark: ['#1b2a41', '#24364f', '#5fb3f9'], light: ['#f7f8fb', '#e8ecf3', '#1f6fd1'] };

/** Mixes two #rrggbb colours (k of b). */
export function mix(a, b, k) {
  const p = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
}

/** The frame's background as a gradient [from, to]: frame.background, else the slides theme's (tour/platform "slides"). */
export function frameColors(frame, slides = {}) {
  const bg = frame?.background;
  if (Array.isArray(bg) && bg.length === 2) return [bg[0], bg[1]];
  if (typeof bg === 'string') return [bg, mix(bg, '#000000', 0.35)];
  const [base, , accent] = SLIDE_THEMES[slides.theme === 'light' ? 'light' : 'dark'];
  const a = /^#[0-9a-f]{6}$/i.test(slides.accent ?? '') ? slides.accent : accent;
  return [base, mix(base, a, 0.35)];
}

/** A rounded rectangle's coverage (0..1, antialiased) at pixel X, Y as a geq expression. */
export function roundedRectExpr({ x, y, w, h, radius }) {
  const r = Math.max(0.5, radius);
  return `clip(${n(r)}-hypot(max(0,abs(X+0.5-${n(x + w / 2)})-${n(w / 2 - r)}),max(0,abs(Y+0.5-${n(y + h / 2)})-${n(h / 2 - r)}))+0.5,0,1)`;
}

// ---- Transitions and chapters -----------------------------------------------------------------------------------

/**
 * Crossfades between segments of these lengths: d (shortened so no segment is shorter than two transitions), each
 * segment's start in the joined video, its effective length (the next one's start minus its own; the last keeps its
 * own), and the total. d = 0: back to back.
 */
export function xfadePlan(lengths, seconds = 0) {
  const shortest = lengths.length > 1 ? Math.min(...lengths) : Infinity;
  const d = lengths.length > 1 ? Math.max(0, Math.min(Number(seconds) || 0, shortest / 2)) : 0;
  const starts = [], effective = [];
  let t = 0;
  lengths.forEach((len, k) => { starts.push(+t.toFixed(4)); const e = k < lengths.length - 1 ? len - d : len; effective.push(+e.toFixed(4)); t += e; });
  return { d: +d.toFixed(4), starts, effective, total: +t.toFixed(4) };
}

const metaEscape = s => String(s).replace(/[\\=;#\n]/g, c => (c === '\n' ? ' ' : `\\${c}`));

/** ffmpeg's ffmetadata with one chapter per entry ({ title, start, end } in seconds), for -map_chapters. */
export function chaptersMetadata(list) {
  const ms = v => Math.max(0, Math.round(v * 1000));
  return `;FFMETADATA1\n${list.map(c => `\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=${ms(c.start)}\nEND=${Math.max(ms(c.start) + 1, ms(c.end))}\ntitle=${metaEscape(c.title)}\n`).join('')}`;
}

// ---- Overlay: the drawn cursor, click ripples, key chips (.ass) -------------------------------------------------

const assTime = s => {
  const cs = Math.max(0, Math.round(s * 100));
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const assColor = (hex, alpha = 0) => `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();
const assText = s => String(s).replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();
const p1 = v => +Number(v).toFixed(1);

/** Where the mouse is at clip time t (CSS px), from the move and drag events (eased like the live move); null before any. */
export function cursorAt(events, t) {
  let pos = null;
  for (const e of events) {
    if (e.kind === 'move' || e.kind === 'drag') {
      if (!e.from || !e.to) continue;
      const t0 = e.t, t1 = e.t1 ?? e.t;
      if (t < t0) { pos ??= { x: e.from.x, y: e.from.y }; break; }
      if (t < t1) { const k = e.kind === 'move' ? easeInOutCubic((t - t0) / (t1 - t0)) : (t - t0) / (t1 - t0); return { x: e.from.x + (e.to.x - e.from.x) * k, y: e.from.y + (e.to.y - e.from.y) * k }; }
      pos = { x: e.to.x, y: e.to.y };
    } else if (typeof e.x === 'number' && typeof e.y === 'number') {
      if (t < e.t) { pos ??= { x: e.x, y: e.y }; break; }
      pos = { x: e.x, y: e.y };
    }
  }
  return pos;
}

/** A CSS point of the viewport on the picture, through the zoom state and the footage's rectangle; null when out of view. */
export function toScreen(p, state, viewport, rect) {
  const nx = ((p.x / viewport.width) - state.cx) * state.z + 0.5, ny = ((p.y / viewport.height) - state.cy) * state.z + 0.5;
  if (nx < -0.001 || nx > 1.001 || ny < -0.001 || ny > 1.001) return null;
  return { x: rect.x + nx * rect.w, y: rect.y + ny * rect.h };
}

// An arrow cursor in 20-unit drawing space, its tip at (0, 0).
const ARROW = 'm 0 0 l 0 17 l 4.2 13.2 l 7 19.4 l 9.6 18.2 l 6.9 12.2 l 12.4 12.2';
const RING = 'm 0 -30 b 16.6 -30 30 -16.6 30 0 b 30 16.6 16.6 30 0 30 b -16.6 30 -30 16.6 -30 0 b -30 -16.6 -16.6 -30 0 -30';

/** What a key chip says: the text typed (quoted), or the keys pressed ("Control+A" → "Ctrl + A"). */
export function chipText(e) {
  if (e.kind === 'type') return e.text ? `“${assText(e.text)}”` : null;
  if (e.kind === 'press') return e.key ? assText(String(e.key).replace(/Control/g, 'Ctrl').replace(/Meta/g, 'Cmd').split('+').join(' + ')) : null;
  return null;
}

/**
 * The look's overlay as one .ass file: for each scene { start, length (its effective length in the joined video),
 * events (clip time), plan, viewport, cursor (draw the cursor and ripples: footage filmed without the page's dot) },
 * the cursor sampled along its eased path and the zoom (static stretches merged), a ripple at each click, and a chip
 * with the text typed or the keys pressed. settings: the look (settings.cursor: { size, ripples, keys }).
 * Returns '' when there is nothing to draw.
 */
export function overlayAss({ scenes, settings, layout = null, size = [1920, 1080], accent = '#5fb3f9', step = 1 / 20 }) {
  const c = settings?.cursor;
  if (!c) return '';
  const lines = [];
  const ev = (layer, a, b, text, style = 'Look') => { if (b - a >= 0.01) lines.push(`Dialogue: ${layer},${assTime(a)},${assTime(b)},${style},,0,0,0,,${text}`); };
  const scale = Math.round((c.size / 20) * 100);
  for (const s of scenes) {
    const rect = footageRect(layout, s.viewport, size);
    const keys = s.plan?.keys ?? [];
    const end = s.length;
    const events = [...(s.events ?? [])].sort((a, b) => a.t - b.t);
    if (s.cursor) {
      // Samples along the path; a run of equal samples is one static event, a moving one \move()s between them.
      let run = null;
      const flush = () => { if (run) ev(10, s.start + run.a, s.start + run.b, `{\\an7\\pos(${p1(run.p.x)},${p1(run.p.y)})\\p1\\bord1.5\\shad1\\4a&H80&\\fscx${scale}\\fscy${scale}}${ARROW}`); run = null; };
      for (let t = 0; t < end - 1e-6; t += step) {
        const t1 = Math.min(end, t + step);
        const at = pt => { const q = cursorAt(events, pt); return q && toScreen(q, stateAt(keys, pt), s.viewport, rect); };
        const a = at(t), b = at(t1);
        if (!a || !b) { flush(); continue; }
        if (Math.hypot(b.x - a.x, b.y - a.y) < 0.3) {
          if (run && Math.hypot(run.p.x - a.x, run.p.y - a.y) < 0.3) run.b = t1;
          else { flush(); run = { a: t, b: t1, p: a }; }
        } else {
          flush();
          ev(10, s.start + t, s.start + t1, `{\\an7\\move(${p1(a.x)},${p1(a.y)},${p1(b.x)},${p1(b.y)})\\p1\\bord1.5\\shad1\\4a&H80&\\fscx${scale}\\fscy${scale}}${ARROW}`);
        }
      }
      flush();
      if (c.ripples !== false) for (const e of events.filter(e => e.kind === 'click' && e.t < end)) {
        const q = cursorAt(events, e.t) ?? (typeof e.x === 'number' ? { x: e.x, y: e.y } : null);
        const p = q && toScreen(q, stateAt(keys, e.t), s.viewport, rect);
        if (!p) continue;
        ev(9, s.start + e.t, s.start + Math.min(end, e.t + 0.5),
          `{\\an7\\pos(${p1(p.x)},${p1(p.y)})\\p1\\1a&HFF&\\bord4\\shad0\\3c${assColor(accent)}\\fscx40\\fscy40\\t(0,500,\\fscx140\\fscy140\\3a&HFF&)}${RING}`);
      }
    }
    if (c.keys !== false) {
      const chips = events.map(e => ({ e, text: chipText(e) })).filter(x => x.text && x.e.t < end)
        .map(({ e, text }) => ({ a: e.t, b: Math.min(end, (e.t1 ?? e.t) + 1), text }));
      chips.forEach((k, i) => {
        const b = chips[i + 1] ? Math.min(k.b, chips[i + 1].a) : k.b;
        ev(11, s.start + k.a, s.start + b, `{\\an8\\pos(${p1(rect.x + rect.w / 2)},${p1(rect.y + 28)})\\fad(120,160)}${k.text}`, 'Chip');
      });
    }
  }
  if (!lines.length) return '';
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${size[0]}
PlayResY: ${size[1]}
ScaledBorderAndShadow: yes
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Look,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,1.5,1,7,0,0,0,1
Style: Chip,Segoe UI,34,&H00FFFFFF,&H00FFFFFF,&H33181818,&H33181818,1,0,0,0,100,100,0,0,3,12,0,8,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`;
}
