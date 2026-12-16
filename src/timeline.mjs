// The run's timeline: how long the machine spent on each part of making the video (generating and checking the
// script, setting up the app, the filmed scenes and their cut waits, rendering) against how long the viewer watches.
// Written to timeline.json (schema aft-timeline/1) after every recording, and, when asked for ("video.timeline"),
// drawn as a thin bar along the bottom of the video: its length is the machine time, solid where the video plays in
// real time, faint where a wait was skipped, amber where a skipped wait was slow; a playhead moves through it and
// jumps across each skip, with a short "skipped 0:18" over the jump. Presentation only: it never changes what runs.
import fs from 'node:fs';
import path from 'node:path';

export const PHASES = ['generate', 'validate', 'setup', 'run', 'render'];
export const TIMELINE_DEFAULTS = { bar: false, include: PHASES, slowOver: 3, labelOver: 2, height: 6, position: 'top' };

/** The timeline settings: video.timeline (true, or an object) on the platform/tour, then --timeline / --timeline-include. */
export function timelineSettings(video = {}, args = {}) {
  const v = video.timeline === true ? { bar: true } : video.timeline === false ? { bar: false } : video.timeline ?? {};
  const t = { ...TIMELINE_DEFAULTS, ...v };
  if (args.timeline !== undefined) t.bar = args.timeline !== 'off' && args.timeline !== 'false';
  if (args.timeline === 'top' || args.timeline === 'bottom') t.position = args.timeline; // --timeline bottom
  if (!['top', 'bottom'].includes(t.position)) throw new Error(`timeline: position is top or bottom (got "${t.position}")`);
  if (args.noTimeline) t.bar = false;
  if (args.timelineInclude !== undefined) t.include = String(args.timelineInclude).split(',').map(x => x.trim()).filter(Boolean);
  const bad = t.include.filter(p => !PHASES.includes(p));
  if (bad.length) throw new Error(`timeline: unknown phase(s) ${bad.join(', ')} (phases: ${PHASES.join(', ')})`);
  if (!t.include.includes('run')) t.include = [...t.include, 'run']; // the filmed part is always on it
  return t;
}

/** 75 → "1:15", 3725 → "1:02:05". */
export function clock(seconds) {
  const s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

const SLOW_REASONS = new Set(['ready', 'waitFor', 'waitForResponse']);

/**
 * The timeline from what a render measured.
 * before / after: [{ phase, label, seconds }] in the order they happened (generate, validate, narration, setup… /
 * cleanup, video). scenes: the filmed scenes in video order: { id, title, length (seconds in the video), gap (machine
 * seconds off camera since the previous recorded scene), timing (its timings.json entry with .trim, for a recorded
 * scene; none for a slide), reused }.
 * Returns { segments, phases, video, machine, ratio, skipped }: each segment { kind, phase, label?, scene?, x: [a, b]
 * (machine seconds on the bar), v: [c, d] (video seconds) }; kind: phase | real | cut | slow | fast | gap | hold | slide.
 */
export function buildTimeline({ before = [], after = [], scenes = [], settings = TIMELINE_DEFAULTS }) {
  const include = new Set(settings.include ?? PHASES);
  const segments = [];
  let x = 0, v = 0;
  const push = (seg, dx, dv) => { segments.push({ ...seg, x: [x, x + dx], v: [v, v + dv] }); x += dx; v += dv; };
  for (const p of before) if (include.has(p.phase) && p.seconds > 0.05) push({ kind: 'phase', phase: p.phase, label: p.label }, p.seconds, 0);
  for (const s of scenes) {
    if (s.gap > 0.05 && include.has('run')) push({ kind: 'gap', phase: 'run', label: 'off camera', scene: s.id }, s.gap, 0);
    if (!s.timing) { push({ kind: 'slide', phase: 'run', scene: s.id }, 0, s.length); continue; }
    const t = s.timing, trim = t.trim ?? {}, windows = trim.windows ?? [];
    const slow = w => (t.waits ?? []).some(x => SLOW_REASONS.has(x.reason) && x.end - x.start > settings.slowOver && x.start < w.end && x.end > w.start);
    let at = t.start, used = 0;
    const play = (dx, kind = 'real', dv = dx) => { const d = Math.min(dv, Math.max(0, s.length - used)); used += d; push({ kind, phase: 'run', scene: s.id, ...(s.reused ? { reused: true } : {}) }, dx, d); };
    for (const w of windows) {
      if (w.start > at) play(w.start - at);
      const len = w.end - w.start;
      if (trim.mode === 'speed' && !w.drop) play(len, 'fast', len / (trim.speed ?? 4));
      else play(len, w.drop ? 'gap' : slow(w) ? 'slow' : 'cut', 0);
      at = w.end;
    }
    if (t.end > at) play(t.end - at);
    // The narration ran longer than the footage: the last frame holds.
    if (s.length - used > 0.01) push({ kind: 'hold', phase: 'run', scene: s.id }, 0, s.length - used);
  }
  for (const p of after) if (include.has(p.phase) && p.seconds > 0.05) push({ kind: 'phase', phase: p.phase, label: p.label }, p.seconds, 0);
  const phases = {};
  for (const s of segments) phases[s.phase] = (phases[s.phase] ?? 0) + (s.x[1] - s.x[0]);
  const skipped = segments.filter(s => s.v[1] - s.v[0] < 1e-6).reduce((a, s) => a + s.x[1] - s.x[0], 0);
  return { segments, phases, video: v, machine: x, skipped, ratio: v > 0 ? x / v : null };
}

/** "3:16 video · 41:05 machine time (generate 1:40 · setup 6:10 · run 31:02 · render 2:13) · 12.6×" */
export function summaryLine(tl, { detail = true } = {}) {
  const parts = PHASES.filter(p => tl.phases[p] > 0.5).map(p => `${p} ${clock(tl.phases[p])}`);
  return `${clock(tl.video)} video · ${clock(tl.machine)} machine time${detail && parts.length > 1 ? ` (${parts.join(' · ')})` : ''}${tl.ratio ? ` · ${tl.ratio.toFixed(1)}×` : ''}`;
}

/**
 * The skip labels: each run of segments the video jumps over (no video time), long enough to mention, as
 * { at (video seconds), x (bar seconds where the playhead lands), seconds, slow, what }. Skips close together in the
 * video are one label.
 */
export function skipLabels(tl, { over = 2, join = 1.2 } = {}) {
  const out = [];
  for (const s of tl.segments) {
    if (s.v[1] - s.v[0] > 1e-6) continue;
    const seconds = s.x[1] - s.x[0], last = out.at(-1);
    const what = s.kind === 'phase' ? s.label : s.kind === 'gap' ? 'off camera' : null;
    if (last && s.v[0] - last.at < join) {
      Object.assign(last, { seconds: last.seconds + seconds, x: s.x[1], slow: last.slow || s.kind === 'slow' });
      if (what && !last.what.includes(what)) last.what.push(what);
    } else out.push({ at: s.v[0], x: s.x[1], seconds, slow: s.kind === 'slow', what: what ? [what] : [] });
  }
  // What comes after the last frame (cleanup, the encode) has no moment to be shown at.
  return out.filter(l => l.seconds >= over && l.at < tl.video - 0.5);
}

// ---- Drawing (an .ass file burned in with the captions, src/render.mjs) ------------------------------------------

const COLORS = { real: '#4ea1ff', fast: '#9ccbff', cut: '#8a8f98', slow: '#f0a830', gap: '#5f646c', phase: '#5f646c', slide: '#d8dde5' };
const bgr = hex => hex.replace('#', '').match(/../g).reverse().join('').toUpperCase();
const assTime = s => { const cs = Math.max(0, Math.round(s * 100)); return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`; };

/** Writes the bar, playhead, skip labels and the closing summary as an .ass file for the video's whole length. */
export function writeTimelineAss(tl, file, settings = TIMELINE_DEFAULTS, size = [1920, 1080]) {
  const [w, h] = size;
  // At the top by default: players draw their controls over the bottom edge, where the captions are too.
  const top = settings.position !== 'bottom';
  const bar = Math.max(2, settings.height ?? 6), y0 = top ? 0 : h - bar, y1 = y0 + bar, end = tl.video;
  // The labels sit just inside the picture from the bar: below it at the top, above it at the bottom.
  const labelAt = (x, align) => top ? `\\an${align === 'left' ? 7 : 9}\\pos(${x},${y1 + 10})` : `\\an${align === 'left' ? 1 : 3}\\pos(${x},${y0 - 10})`;
  const px = s => (tl.machine > 0 ? (s / tl.machine) * w : 0);
  const lines = ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${w}`, `PlayResY: ${h}`, 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Bar,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1',
    // Labels on a translucent dark box (BorderStyle 3: the box is the outline colour), readable on a light or dark app.
    'Style: Label,Segoe UI,22,&H00FFFFFF,&H00FFFFFF,&H50000000,&H00000000,0,0,0,0,100,100,0,0,3,5,0,1,0,0,0,1', '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
  const event = (layer, a, b, style, text) => { if (b - a >= 0.01) lines.push(`Dialogue: ${layer},${assTime(a)},${assTime(b)},${style},,0,0,0,,${text}`); };
  // One drawing per colour: every segment of that kind as a rectangle (slides as a thin tick), in picture coordinates.
  const rects = {};
  for (const s of tl.segments) {
    const kind = s.kind === 'hold' ? null : s.kind;
    if (!kind) continue;
    let a = px(s.x[0]), b = px(s.x[1]);
    if (kind === 'slide') { a -= 1.5; b += 1.5; }
    if (b - a < 0.5) continue;
    (rects[kind] ??= []).push(`m ${a.toFixed(1)} ${y0} l ${b.toFixed(1)} ${y0} l ${b.toFixed(1)} ${y1} l ${a.toFixed(1)} ${y1}`);
  }
  const drawing = (kind, alpha, extra = '') => `{\\an7\\pos(0,0)\\bord0\\shad0${extra}\\1c&H${bgr(COLORS[kind])}&\\1a&H${alpha}&\\p1}${rects[kind].join(' ')}{\\p0}`;
  // Under it all, a faint track; then each kind dim (what's still to come) and bright up to the playhead.
  const order = ['phase', 'gap', 'cut', 'slow', 'fast', 'real', 'slide'].filter(k => rects[k]);
  const DIM = { phase: 'A0', gap: 'A0', cut: 'A8', slow: '70', fast: '90', real: '90', slide: '80' };
  const LIT = { phase: '50', gap: '50', cut: '60', slow: '10', fast: '30', real: '18', slide: '20' };
  event(0, 0, end, 'Bar', `{\\an7\\pos(0,0)\\bord0\\shad0\\p1\\1c&H000000&\\1a&HB0&}m 0 ${y0} l ${w} ${y0} l ${w} ${y1} l 0 ${y1}{\\p0}`);
  for (const k of order) event(1, 0, end, 'Bar', drawing(k, DIM[k]));
  // The playhead: through each played segment at its own pace; across a skip it jumps (the next segment starts
  // further along). The played part is the bright layer, clipped up to the playhead.
  const played = tl.segments.filter(s => s.v[1] - s.v[0] > 0.01);
  for (const s of played) {
    const a = px(s.x[0]), b = px(s.x[1]), ms = Math.round((s.v[1] - s.v[0]) * 1000);
    const clip = (x1, x2) => `\\clip(0,0,${x1.toFixed(1)},${h})\\t(0,${ms},\\clip(0,0,${x2.toFixed(1)},${h}))`;
    for (const k of order) event(2, s.v[0], s.v[1], 'Bar', drawing(k, LIT[k], clip(a, b)));
    event(3, s.v[0], s.v[1], 'Bar', `{\\an7\\move(${(a - 1.5).toFixed(1)},${top ? 0 : y0 - 6},${(b - 1.5).toFixed(1)},${top ? 0 : y0 - 6},0,${ms})\\bord0\\shad0\\1c&HFFFFFF&\\1a&H10&\\p1}m 0 0 l 3 0 l 3 ${bar + 6} l 0 ${bar + 6}{\\p0}`);
  }
  // "skipped 0:18" just above where the playhead lands, for a moment.
  const labels = skipLabels(tl, { over: settings.labelOver ?? 2 });
  for (const l of labels) {
    const x = Math.min(w - 260, Math.max(16, px(l.x) - 60));
    const text = `skipped ${clock(l.seconds)}${l.what.length ? ` · ${l.what.join(', ')}` : l.slow ? ' · slow wait' : ''}`;
    const colour = l.slow ? `\\1c&H${bgr(COLORS.slow)}&` : '';
    event(4, l.at, Math.min(end, l.at + 2.2), 'Label', `{${labelAt(x.toFixed(0), 'left')}\\fad(150,450)\\1a&H30&${colour}}${text}`);
  }
  // The last seconds: the whole account, quietly, at the right end.
  const tailFrom = Math.max(0, end - 4);
  event(4, tailFrom, end, 'Label', `{${labelAt(w - 16, 'right')}\\fad(400,0)\\1a&H40&}${summaryLine(tl, { detail: false })}`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return { labels: labels.length };
}

// ---- What happened before this run (the script's generation, its checks) -----------------------------------------

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const span = info => (info?.startedAt && info?.finishedAt ? (Date.parse(info.finishedAt) - Date.parse(info.startedAt)) / 1000 : null);

/**
 * Machine time spent on this tour before this run: the generate run that wrote it (the tour sits in that run's
 * folder), and the validate runs of the same tour file since its last finished video. Hand edits are not measured.
 * Returns [{ phase, label, seconds, runs }] (empty when nothing is known).
 */
export function earlierPhases(tourFile, outDir) {
  const out = [];
  if (!tourFile) return out;
  const file = path.resolve(tourFile);
  const gen = readJson(path.join(path.dirname(file), 'run.json'));
  if (gen && ['generate', 'all'].includes(gen.command) && path.resolve(gen.dir ?? '') !== path.resolve(outDir)) {
    const s = span(gen);
    if (s) out.push({ phase: 'generate', label: 'generate', seconds: s, runs: [path.basename(gen.dir)] });
  }
  const base = path.dirname(outDir), index = path.join(base, 'runs.jsonl');
  if (!fs.existsSync(index)) return out;
  const entries = fs.readFileSync(index, 'utf8').split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const sameTour = e => { const i = readJson(path.join(base, e.dir, 'run.json')); return i && i.input?.[0] && path.resolve(i.input[0]) === file ? i : null; };
  let lastVideo = -1;
  entries.forEach((e, i) => { if (e.command === 'run' && e.status === 'done' && sameTour(e)) lastVideo = i; });
  let seconds = 0;
  const runs = [];
  entries.forEach((e, i) => {
    if (i <= lastVideo || e.command !== 'validate') return;
    const info = sameTour(e), s = span(info);
    if (s) { seconds += s; runs.push(e.dir); }
  });
  if (seconds) out.push({ phase: 'validate', label: runs.length > 1 ? `${runs.length} checks` : 'check', seconds, runs });
  return out;
}
