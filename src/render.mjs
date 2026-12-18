import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { num, run, which } from './util.mjs';

export function requireFfmpeg() {
  for (const tool of ['ffmpeg', 'ffprobe'])
    if (!which(tool)) throw new Error(`${tool} not found on PATH (winget install Gyan.FFmpeg)`);
}

/**
 * An uncompressed .wav's length from its header (fmt's byte rate, data's size), or null if the header doesn't say
 * (streamed, compressed, damaged). Saves an ffprobe launch per scene, which costs a second or more on some machines.
 */
export function wavSeconds(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(20);
    if (fs.readSync(fd, buf, 0, 12, 0) < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
    let pos = 12, byteRate = 0;
    while (pos + 8 <= size) {
      fs.readSync(fd, buf, 0, 20, pos);
      const id = buf.toString('ascii', 0, 4), len = buf.readUInt32LE(4);
      if (id === 'fmt ') {
        if (![1, 3, 0xfffe].includes(buf.readUInt16LE(8))) return null; // PCM, float, extensible: bytes per second hold
        byteRate = buf.readUInt32LE(16);
      } else if (id === 'data') {
        if (!byteRate || !len || len === 0xffffffff) return null;
        return Math.min(len, size - pos - 8) / byteRate;
      }
      pos += 8 + len + (len % 2);
    }
    return null;
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** Seconds of 48 kHz mono 16-bit silence, written directly (no ffmpeg launch). */
export function writeSilentWav(file, seconds, rate = 48000) {
  const bytes = Math.round(seconds * rate) * 2;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + bytes, 4); head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(bytes, 40);
  fs.writeFileSync(file, Buffer.concat([head, Buffer.alloc(bytes)]));
}

/**
 * x264 settings for every encode. AFT_X264_PRESET (default medium) trades size for speed, e.g. ultrafast for tests;
 * AFT_FFMPEG_THREADS caps the threads each ffmpeg uses (default: all cores), so several encodes at once don't take
 * the whole machine.
 */
export function x264(crf) {
  const threads = Number(process.env.AFT_FFMPEG_THREADS) > 0 ? ['-threads', String(Number(process.env.AFT_FFMPEG_THREADS))] : [];
  return ['-c:v', 'libx264', '-preset', process.env.AFT_X264_PRESET || 'medium', '-crf', String(crf), ...threads];
}

export async function duration(file) {
  if (/\.wav$/i.test(file)) { const s = wavSeconds(file); if (s != null) return s; }
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], { capture: true });
  return parseFloat(out.trim().split(/\r?\n/)[0]);
}

/**
 * Which parts of a scene's waits ({ start, end, reason } in recording seconds, from timings.json) to cut or speed up:
 * waits longer than "over" seconds, minus a short lead-in so the cut isn't jarring. Overlapping waits are merged.
 * Returns { windows: [{ start, end }], saved (seconds removed), map(t): where recording time t lands in the trimmed
 * scene, as recording-relative seconds (start + offset) }.
 */
export function trimPlan(scene, { mode = 'cut', over = 1.5, speed = 4, leadIn = 0.3 } = {}) {
  const none = { mode, windows: [], saved: 0, map: t => t };
  if (!scene.waits?.length) return none;
  const merge = list => {
    const merged = [];
    for (const w of [...list].sort((a, b) => a.start - b.start)) {
      const last = merged[merged.length - 1];
      if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
      else merged.push({ start: w.start, end: w.end });
    }
    return merged;
  };
  const clip = w => ({ ...w, start: Math.max(scene.start, w.start), end: Math.min(scene.end, w.end) });
  // Off-camera steps ("camera": false) are always cut, whole, whatever the mode: they are not part of the video.
  const forced = merge(scene.waits.filter(w => w.reason === 'offCamera')).map(w => clip({ ...w, drop: true })).filter(w => w.end - w.start > 0.05);
  const outside = w => !forced.some(f => w.start < f.end && w.end > f.start);
  const waits = mode === 'off' ? [] : merge(scene.waits.filter(w => w.reason !== 'offCamera')).filter(w => w.end - w.start > over)
    .map(w => clip({ start: w.start + leadIn, end: w.end })).filter(w => w.end - w.start > 0.05 && outside(w));
  const windows = [...forced, ...waits].sort((a, b) => a.start - b.start);
  if (!windows.length) return none;
  // The fraction of each window that stays.
  const keep = w => (w.drop || mode !== 'speed' ? 0 : 1 / speed);
  const saved = windows.reduce((s, w) => s + (w.end - w.start) * (1 - keep(w)), 0);
  const map = t => {
    let shift = 0;
    for (const w of windows) {
      if (t >= w.end) shift += (w.end - w.start) * (1 - keep(w));
      else if (t > w.start) shift += (t - w.start) * (1 - keep(w));
    }
    return t - shift;
  };
  return { mode, windows, saved, map, speed };
}

/**
 * Cuts the recording into one clip per scene window ({ id, start, end } in seconds). With t.trim (see trimPlan), the
 * scene's long waits are left out ("cut") or played faster ("speed").
 */
export async function cutClips(recording, timings, clipsDir) {
  fs.mkdirSync(clipsDir, { recursive: true });
  const enc = ['-an', ...x264(18), '-pix_fmt', 'yuv420p'];
  for (const t of timings) {
    const out = path.join(clipsDir, `${t.id}.mp4`);
    const windows = t.trim?.windows ?? [];
    if (!windows.length) {
      await run('ffmpeg', ['-y', '-v', 'error', '-ss', num(t.start), '-to', num(t.end), '-i', recording, ...enc, out]);
      continue;
    }
    // Pieces in clip time (the input starts at t.start): kept parts at normal speed, windows dropped or sped up.
    const pieces = [];
    let at = t.start;
    for (const w of windows) {
      if (w.start > at) pieces.push({ a: at - t.start, b: w.start - t.start, f: 1 });
      if (t.trim.mode === 'speed' && !w.drop) pieces.push({ a: w.start - t.start, b: w.end - t.start, f: t.trim.speed });
      at = w.end;
    }
    if (t.end > at) pieces.push({ a: at - t.start, b: t.end - t.start, f: 1 });
    const filter = [`[0:v]split=${pieces.length}${pieces.map((_, i) => `[s${i}]`).join('')}`,
      ...pieces.map((p, i) => `[s${i}]trim=start=${num(p.a)}:end=${num(p.b)},setpts=(PTS-STARTPTS)/${p.f}[p${i}]`),
      `${pieces.map((_, i) => `[p${i}]`).join('')}concat=n=${pieces.length}:v=1:a=0[v]`].join(';');
    await run('ffmpeg', ['-y', '-v', 'error', '-ss', num(t.start), '-to', num(t.end), '-i', recording, '-filter_complex', filter, '-map', '[v]', ...enc, out]);
  }
}

const FONT = ['C:/Windows/Fonts/segoeui.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/System/Library/Fonts/Helvetica.ttc']
  .find(f => fs.existsSync(f));

/**
 * Puts a scene's narration over its clip (freezing the last frame if the narration is longer), or over a title card
 * when there is no clip. Every segment gets identical encoding so concat can join them without re-encoding.
 * scene.seconds is the narration length plus the tail. Returns the segment's file name (in outDir).
 */
export async function muxScene({ scene, clip, image, frames, outDir, size = [1920, 1080], background = '0x1b2a41' }) {
  const [w, h] = size;
  const common = `scale=${w}:${h}:flags=lanczos:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p`;
  let length, inputs, video;
  if (frames?.length) {
    // A slide that builds in ("reveal"): each frame from its moment in the narration (a fraction of it) to the next.
    length = scene.seconds;
    const said = scene.narrationSeconds ?? length;
    const at = frames.map(f => Math.min(length, f.at * said));
    const list = frames.map((f, k) => `file '${f.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\nduration ${num(Math.max(0.04, (k + 1 < frames.length ? at[k + 1] : length) - at[k]))}`);
    // The concat demuxer needs the last file again to hold its duration.
    fs.writeFileSync(path.join(outDir, `${scene.id}-frames.txt`), `${list.join('\n')}\nfile '${frames.at(-1).file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\n`, 'utf8');
    inputs = ['-f', 'concat', '-safe', '0', '-i', `${scene.id}-frames.txt`];
    video = `[0:v]${common},tpad=stop_mode=clone:stop_duration=${num(length)}[v]`;
    console.log(`${scene.id}  slide, ${frames.length} steps  ${num(length)}s`);
  } else if (image && fs.existsSync(image)) {
    // A slide (src/slides.mjs): the still, for as long as its narration lasts.
    length = scene.seconds;
    inputs = ['-loop', '1', '-framerate', '30', '-t', num(length), '-i', image];
    video = `[0:v]${common}[v]`;
    console.log(`${scene.id}  slide  ${num(length)}s`);
  } else if (clip && fs.existsSync(clip)) {
    length = Math.max(await duration(clip), scene.seconds);
    inputs = ['-i', clip];
    video = `[0:v]${common},tpad=stop_mode=clone:stop_duration=${num(length)}[v]`;
    console.log(`${scene.id}  clip + narration  ${num(length)}s`);
  } else {
    length = scene.seconds;
    fs.writeFileSync(path.join(outDir, `${scene.id}.txt`), `${scene.number}. ${scene.title}`, 'utf8');
    inputs = ['-f', 'lavfi', '-i', `color=c=${background}:s=${w}x${h}:r=30:d=${num(length)}`];
    // A relative textfile (ffmpeg runs in outDir) and an escaped drive colon keep the filter parseable.
    const font = FONT ? `fontfile='${FONT.replace(':', '\\:')}':` : '';
    video = `[0:v]drawtext=${font}textfile=${scene.id}.txt:fontcolor=white:fontsize=72:x=(w-tw)/2:y=(h-th)/2,${common}[v]`;
    console.log(`${scene.id}  title card  ${num(length)}s`);
  }
  await run('ffmpeg', ['-y', '-v', 'error', ...inputs, '-i', scene.wav,
    '-filter_complex', `${video};[1:a]aresample=48000,aformat=channel_layouts=stereo,apad[a]`,
    '-map', '[v]', '-map', '[a]', '-t', num(length),
    ...x264(20), '-c:a', 'aac', '-b:a', '160k', `${scene.id}.mp4`], { cwd: outDir });
  return { file: `${scene.id}.mp4`, length };
}

export async function concat(segments, outDir, name = 'tour.mp4') {
  const list = path.join(outDir, 'concat.txt');
  fs.writeFileSync(list, segments.map(s => `file '${s}'`).join('\n'), 'utf8');
  const file = path.join(outDir, name);
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', file]);
  return file;
}

/**
 * Draws .ass subtitle files (the captions, src/captions.mjs writeAss; the timeline bar, src/timeline.mjs) into the
 * video in one pass: input and the ass names are file names in cwd (a relative name keeps Windows drive colons out of
 * the filter); ass may be a list, drawn in order. The audio is copied.
 */
export async function burnCaptions(input, ass, output, cwd) {
  await run('ffmpeg', ['-y', '-v', 'error', '-i', input, '-vf', [ass].flat().map(a => `subtitles=${a}`).join(','), ...x264(20),
    '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', output], { cwd });
}

/** Adds a .vtt as a subtitle track (English, on by default) inside the mp4, without re-encoding. */
export async function embedCaptions(input, vtt, output, cwd) {
  await run('ffmpeg', ['-y', '-v', 'error', '-i', input, '-i', vtt, '-map', '0', '-map', '1', '-c', 'copy', '-c:s', 'mov_text',
    '-metadata:s:s:0', 'language=eng', '-disposition:s:0', 'default', '-movflags', '+faststart', output], { cwd });
}

// ---------------------------------------------------------------------------------------------------------------
// Encode settings and loudness for the single-pass compose (src/compose.mjs). The functions above are the
// --legacy-render path and stay as they were.

/**
 * Output sizes ("video.size", --size): picture, quality and audio rate. decimate: frozen frames (narration over a still
 * page, slides) are dropped and the file is variable frame rate, so they cost almost nothing.
 */
export const SIZES = {
  small: { width: 1280, height: 720, crf: 26, audioKbps: 48, decimate: true },
  balanced: { width: 1920, height: 1080, crf: 23, audioKbps: 64, decimate: true },
  archive: { width: 1920, height: 1080, crf: 18, audioKbps: 128, decimate: false },
};
export const CODECS = ['h264', 'av1'];

let encoders = null;
/** Whether this ffmpeg has an encoder (e.g. libsvtav1), from `ffmpeg -hide_banner -encoders`; asked once per process. */
export async function hasEncoder(name) {
  encoders ??= run('ffmpeg', ['-hide_banner', '-encoders'], { capture: true })
    .then(out => new Set(out.split(/\r?\n/).map(l => l.match(/^\s*[VAS][.A-Z]{5}\s+(\S+)/)?.[1]).filter(Boolean)))
    .catch(() => new Set());
  return (await encoders).has(name);
}

/**
 * The encoder arguments for a size and codec. av1: whether libsvtav1 is there (hasEncoder); codec "av1" without it
 * gives h264 (the caller warns). Throws on an unknown size or codec.
 * Returns { size, codec, width, height, decimate, video: [ffmpeg args], audio: [ffmpeg args] }.
 */
export function encodeSettings({ size = 'balanced', codec = 'h264', av1 = false } = {}) {
  const s = SIZES[size];
  if (!s) throw new Error(`unknown size "${size}" (one of ${Object.keys(SIZES).join(', ')})`);
  if (!CODECS.includes(codec)) throw new Error(`unknown codec "${codec}" (one of ${CODECS.join(', ')})`);
  const useAv1 = codec === 'av1' && av1;
  const threads = Number(process.env.AFT_FFMPEG_THREADS) > 0 ? ['-threads', String(Number(process.env.AFT_FFMPEG_THREADS))] : [];
  const video = useAv1
    ? ['-c:v', 'libsvtav1', '-preset', '8', '-crf', String(s.crf + 12), '-g', '300', '-pix_fmt', 'yuv420p']
    : ['-c:v', 'libx264', '-preset', process.env.AFT_X264_PRESET || 'medium', '-tune', 'stillimage', '-crf', String(s.crf), '-g', '300', '-pix_fmt', 'yuv420p', ...threads];
  const audio = ['-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', `${s.audioKbps}k`, '-ar', '48000', '-ac', '1'];
  return { size, codec: useAv1 ? 'av1' : 'h264', width: s.width, height: s.height, decimate: s.decimate, video, audio };
}

/**
 * The last loudnorm JSON block in ffmpeg's stderr (print_format=json) as numbers, or { silent: true } when the input
 * is silence (input_i -inf, or below -70 LUFS). Throws if there is no such block.
 */
export function parseLoudnorm(stderr) {
  const blocks = String(stderr).match(/\{[^{}]*"input_i"[^{}]*\}/g);
  if (!blocks) throw new Error('loudnorm: no measurement in ffmpeg\'s output');
  const j = JSON.parse(blocks.at(-1));
  const n = v => (/^-?inf$/i.test(String(v).trim()) ? (String(v).trim().startsWith('-') ? -Infinity : Infinity) : Number(v));
  const I = n(j.input_i);
  if (!Number.isFinite(I) || I < -70) return { silent: true };
  return { I, TP: n(j.input_tp), LRA: n(j.input_lra), thresh: n(j.input_thresh), offset: n(j.target_offset) };
}

/**
 * loudnorm's first pass over the narration (the wavs one after another): { I, TP, LRA, thresh, offset }, or
 * { silent: true } for silence (--speech silent). Throws if ffmpeg fails.
 */
export async function measureLoudness(wavs, { cwd, target = -16, tp = -1.5, lra = 11 } = {}) {
  const list = [wavs].flat();
  if (!list.length) return { silent: true };
  const chain = list.map((_, i) => `[${i}:a]aresample=48000,aformat=channel_layouts=mono[m${i}]`).join(';');
  const filter = `${chain};${list.map((_, i) => `[m${i}]`).join('')}concat=n=${list.length}:v=0:a=1,loudnorm=I=${target}:TP=${tp}:LRA=${lra}:print_format=json[out]`;
  const args = ['-hide_banner', '-nostats', ...list.flatMap(w => ['-i', w]), '-filter_complex', filter, '-map', '[out]', '-f', 'null', '-'];
  const stderr = await new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', d => { err += d; });
    proc.on('error', reject);
    proc.on('exit', code => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg (loudness) exited with ${code}: ${err.trim().split(/\r?\n/).slice(-3).join(' | ')}`))));
  });
  return parseLoudnorm(stderr);
}

/**
 * The narration's loudness filter: null for silence; single pass without a measurement; else loudnorm's linear
 * second pass from measureLoudness. loudnorm works at 192 kHz, so it resamples back to 48 kHz.
 */
export function loudnormFilter(measured, { target = -16, tp = -1.5, lra = 11 } = {}) {
  if (measured?.silent) return null;
  const base = `loudnorm=I=${target}:TP=${tp}:LRA=${lra}`;
  if (!measured) return `${base},aresample=48000`;
  return `${base}:measured_I=${measured.I}:measured_TP=${measured.TP}:measured_LRA=${measured.LRA}:measured_thresh=${measured.thresh}:offset=${measured.offset}:linear=true,aresample=48000`;
}

// ---- The polished look (src/look.mjs builds the expressions; these run them) ---------------------------------------

/** ffmpeg, its stderr kept (loudnorm's measurements are printed there). */
function ffmpegStderr(args, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', d => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    p.on('error', reject);
    p.on('exit', code => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg exited with ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`))));
  });
}

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

/**
 * The frame's two stills, drawn once per render with ffmpeg's geq: frame-bg.png (the gradient [from, to] with the
 * footage's soft shadow) and frame-mask.png (the footage's rounded corners, a grey alpha mask). layout: look.mjs
 * frameLayout. Returns their file names in outDir.
 */
export async function makeFrameAssets(layout, [from, to], outDir, shadow = 0.45) {
  const { roundedRectExpr } = await import('./look.mjs');
  const [W, H] = layout.size;
  const [a, b] = [rgb(from), rgb(to)];
  const P = `(X/${W}*0.55+Y/${H}*0.45)`;
  const ch = i => `${a[i]}+(${b[i] - a[i]})*${P}`;
  const off = Math.round(layout.h * 0.02);
  const shadowRect = roundedRectExpr({ ...layout, y: layout.y + off });
  const blur = Math.max(2, Math.round(layout.h * 0.03));
  const graph = [`color=c=black:s=${W}x${H}:d=1,format=rgb24,geq=r='${ch(0)}':g='${ch(1)}':b='${ch(2)}'[bg]`,
    ...(shadow > 0 ? [`color=c=black:s=${W}x${H}:d=1,format=rgba,geq=r=0:g=0:b=0:a='${Math.round(255 * shadow)}*${shadowRect}',boxblur=${blur}:2[sh]`,
      '[bg][sh]overlay=format=auto[out]'] : ['[bg]null[out]'])].join(';');
  await run('ffmpeg', ['-y', '-v', 'error', '-filter_complex', graph, '-map', '[out]', '-frames:v', '1', 'frame-bg.png'], { cwd: outDir });
  const mask = roundedRectExpr({ x: 0, y: 0, w: layout.w, h: layout.h, radius: layout.radius });
  await run('ffmpeg', ['-y', '-v', 'error', '-filter_complex', `color=c=black:s=${layout.w}x${layout.h}:d=1,format=gray,geq=lum='255*${mask}'[m]`,
    '-map', '[m]', '-frames:v', '1', 'frame-mask.png'], { cwd: outDir });
  return { background: 'frame-bg.png', mask: 'frame-mask.png' };
}

/**
 * A polished segment, <scene id>.mkv: like muxScene (a slide, its build frames, a card, or a clip under the
 * narration), but the audio stays PCM until the one final encode, and a clip's footage goes through its zoom plan
 * (look.mjs zoompanFilter) into the frame (footage: { plan, layout, assets, rect }) or the whole picture.
 * Returns { file, length }.
 */
export async function muxPolished({ scene, clip, image, frames, outDir, size = [1920, 1080], footage = null, background = '0x1b2a41' }) {
  const L = await import('./look.mjs');
  const [w, h] = size;
  const common = `scale=${w}:${h}:flags=lanczos:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${L.FPS},format=yuv420p`;
  let length, inputs, video;
  if (frames?.length) {
    length = scene.seconds;
    const said = scene.narrationSeconds || length;
    const at = frames.map(f => Math.min(length, f.at * said));
    const q = f => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
    const list = frames.map((f, k) => `${q(f.file)}\nduration ${num(Math.max(0.04, (k + 1 < frames.length ? at[k + 1] : length) - at[k]))}`);
    fs.writeFileSync(path.join(outDir, `${scene.id}-frames.txt`), `${list.join('\n')}\n${q(frames.at(-1).file)}\n`, 'utf8');
    inputs = ['-f', 'concat', '-safe', '0', '-i', `${scene.id}-frames.txt`];
    video = `[0:v]${common},tpad=stop_mode=clone:stop_duration=${num(length)}[v]`;
    console.log(`${scene.id}  slide, ${frames.length} steps  ${num(length)}s`);
  } else if (image && fs.existsSync(image)) {
    length = scene.seconds;
    inputs = ['-loop', '1', '-framerate', String(L.FPS), '-t', num(length), '-i', image];
    video = `[0:v]${common}[v]`;
    console.log(`${scene.id}  ${scene.card ? 'card' : 'slide'}  ${num(length)}s`);
  } else if (clip && fs.existsSync(clip)) {
    length = Math.max(await duration(clip), scene.seconds);
    inputs = ['-i', clip];
    const rect = footage?.rect ?? { w, h };
    const zoom = L.zoompanFilter(footage?.plan?.keys, [rect.w, rect.h]) ?? `scale=${rect.w}:${rect.h}:flags=lanczos`;
    const shot = `[0:v]fps=${L.FPS},tpad=stop_mode=clone:stop_duration=${num(length)},${zoom},setsar=1`;
    if (footage?.layout && footage.assets) {
      const { layout, assets } = footage;
      inputs.push('-loop', '1', '-framerate', String(L.FPS), '-i', assets.background, '-loop', '1', '-framerate', String(L.FPS), '-i', assets.mask);
      video = `${shot},format=yuva420p[fg];[3:v]format=gray,scale=${rect.w}:${rect.h}[m];[fg][m]alphamerge[fa];[2:v]format=yuv420p[bg];[bg][fa]overlay=${layout.x}:${layout.y}:shortest=1,fps=${L.FPS},format=yuv420p[v]`;
    } else video = `${shot},pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${background},fps=${L.FPS},format=yuv420p[v]`;
    console.log(`${scene.id}  clip + narration${footage?.plan?.keys?.length ? ', zoom' : ''}${footage?.layout ? ', frame' : ''}  ${num(length)}s`);
  } else {
    length = scene.seconds;
    fs.writeFileSync(path.join(outDir, `${scene.id}.txt`), `${scene.number}. ${scene.title}`, 'utf8');
    inputs = ['-f', 'lavfi', '-i', `color=c=${background}:s=${w}x${h}:r=${L.FPS}:d=${num(length)}`];
    const font = FONT ? `fontfile='${FONT.replace(':', '\\:')}':` : '';
    video = `[0:v]drawtext=${font}textfile=${scene.id}.txt:fontcolor=white:fontsize=72:x=(w-tw)/2:y=(h-th)/2,${common}[v]`;
    console.log(`${scene.id}  title card  ${num(length)}s`);
  }
  // The narration is input 1, right after the picture's own (a frame's stills come after it).
  const args = ['-y', '-v', 'error', ...inputs.slice(0, inputs.indexOf('-i') + 2), '-i', scene.wav, ...inputs.slice(inputs.indexOf('-i') + 2),
    '-filter_complex', `${video};[1:a]aresample=48000,aformat=channel_layouts=stereo,apad[a]`,
    '-map', '[v]', '-map', '[a]', '-t', num(length), ...x264(16), '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le', `${scene.id}.mkv`];
  await run('ffmpeg', args, { cwd: outDir });
  return { file: `${scene.id}.mkv`, length };
}

/**
 * Joins the polished segments into the video in one encode: crossfades (xfade + acrossfade, look.transitions) or
 * back to back, the .ass overlays drawn in order (file names in outDir), background music under the voice (ducked
 * with a sidechain compressor), two-pass loudnorm (look.loudness), and chapters (an ffmetadata file name).
 */
export async function joinPolished({ segments, outDir, output, look, ass = [], chaptersFile = null, music = null, encode = null }) {
  const { xfadePlan } = await import('./look.mjs');
  const n = segments.length;
  const x = xfadePlan(segments.map(s => s.length), look.transitions ? Number(look.transitions.seconds) : 0);
  const media = segments.flatMap(s => ['-i', s.file]);
  const mi = n;
  if (music) media.push('-stream_loop', '-1', '-i', music.file);
  const ci = chaptersFile ? n + (music ? 1 : 0) : null;
  const inputs = [...media, ...(chaptersFile ? ['-f', 'ffmetadata', '-i', chaptersFile] : [])];
  const v = [], a = [];
  if (x.d > 0 && n > 1) {
    let pv = '[0:v]', pa = '[0:a]';
    for (let k = 1; k < n; k++) {
      const last = k === n - 1;
      v.push(`${pv}[${k}:v]xfade=transition=${look.transitions.kind ?? 'fade'}:duration=${num(x.d)}:offset=${num(x.starts[k])}${last ? '[vj]' : `[v${k}]`}`);
      a.push(`${pa}[${k}:a]acrossfade=d=${num(x.d)}${last ? '[aj]' : `[a${k}]`}`);
      pv = `[v${k}]`; pa = `[a${k}]`;
    }
  } else if (n > 1) {
    v.push(`${segments.map((_, k) => `[${k}:v]`).join('')}concat=n=${n}:v=1:a=0[vj]`);
    a.push(`${segments.map((_, k) => `[${k}:a]`).join('')}concat=n=${n}:v=0:a=1[aj]`);
  } else { v.push('[0:v]null[vj]'); a.push('[0:a]anull[aj]'); }
  const overlays = [ass].flat().filter(Boolean);
  v.push(`[vj]${overlays.length ? overlays.map(f => `subtitles=${f}`).join(',') : 'null'}[vout]`);
  let voice = '[aj]';
  if (music) {
    const vol = Number(music.volume ?? 0.12);
    a.push(`[${mi}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${num(x.total)},volume=${vol}[mus]`);
    if (music.duck !== false) {
      a.push('[aj]asplit=2[vo][sc]', '[mus][sc]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=500[duck]', '[vo][duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[am]');
    } else a.push('[aj][mus]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[am]');
    voice = '[am]';
  }
  const audioGraph = norm => [...a, `${voice}${norm}aresample=48000[aout]`].join(';');
  let norm = '';
  if (look.loudness) {
    const { I, TP, LRA } = look.loudness;
    // Pass 1: measure the joined audio (no picture decoded); pass 2 applies it, linearly.
    const err = await ffmpegStderr(['-hide_banner', '-nostats', ...media, '-filter_complex',
      audioGraph(`loudnorm=I=${I}:TP=${TP}:LRA=${LRA}:print_format=json,`), '-map', '[aout]', '-vn', '-f', 'null', '-'], outDir);
    const m = err.match(/\{[^{}]*"input_i"[^{}]*\}/s);
    const j = m ? JSON.parse(m[0]) : null;
    norm = j && Number.isFinite(Number(j.input_i)) && Number(j.input_i) > -70
      ? `loudnorm=I=${I}:TP=${TP}:LRA=${LRA}:measured_I=${j.input_i}:measured_TP=${j.input_tp}:measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}:linear=true,`
      : ''; // silence (--speech silent): nothing to normalise
  }
  await run('ffmpeg', ['-y', '-v', 'error', ...inputs, '-filter_complex', [...v, audioGraph(norm)].join(';'),
    '-map', '[vout]', '-map', '[aout]', ...(ci !== null ? ['-map_chapters', String(ci)] : []),
    ...(encode ? [...encode.video, ...encode.audio] : [...x264(20), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k']), '-movflags', '+faststart', output], { cwd: outDir });
  return path.join(outDir, output);
}
