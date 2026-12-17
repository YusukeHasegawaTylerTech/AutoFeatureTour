// The video in one encode: a single ffmpeg filter graph per run instead of cutClips → muxScene → concat →
// burnCaptions (2N+1 lossy encodes; that path stays in src/render.mjs for --legacy-render).
//
//   footage scene i:  -ss start -to end -i <recording|footage.mp4>   (its own input: no long split buffering)
//                     trim pieces (cut or sped-up waits) → [fv_i] (→ split off for footage.mp4)
//                     → scale/pad/setsar/fps/format → look.sceneFilters → tpad → trim=duration=L → [v_i]
//   image / frames / card scenes: a still, a reveal (concat demuxer), a title card (lavfi color + drawtext)
//   audio scene i:    aresample=48000,aformat=channel_layouts=mono,apad,atrim=0:L → [a_i]
//   video:            join (concat) → look.videoFilters → subtitles=<each overlay> → mpdecimate (last)
//   audio:            concat → loudnorm (speech) → look.audioGraph | look.audioFilters
//   outputs:          the final mp4 (+ soft .vtt track) and, optionally, footage.mp4 (the footage at its own
//                     resolution, for --reuse) from the same command.
//
// buildGraph(plan) is pure (no fs, no ffmpeg): it returns the argv, the filter text and the side files, so the whole
// graph is tested with golden strings. compose(plan) writes them into outDir and runs ffmpeg there, so every file name
// inside the filter is outDir-relative (no Windows drive colons in the filter); inputs (-i) may be absolute.
//
// How the look (src/look.mjs, workstream B) plugs in: plan.look, every key optional, each a pure function or list:
//   sceneFilters(scene, index) => string[]   filters appended to a scene's chain after scale/pad/setsar/fps/format and
//                                            before tpad/trim (zoom and pan, the frame around footage, a push-in)
//   join(labels, scenes) => { filter, label } replaces the default concat of the scenes' video ("[v0]".."[vN]", with
//                                            brackets; return the joined label with brackets), e.g. xfade transitions
//   videoFilters: string[]                   after the join, before the overlays (cursor, click rings)
//   extraInputs: string[][]                  input argv lists (e.g. ['-stream_loop','-1','-i','music.mp3']), placed
//                                            after the scene inputs; the first one's index is given to audioGraph
//   audioGraph(narrationLabel, firstExtraIndex) => { filter, label }
//                                            after loudnorm (the narration label has brackets, e.g. "[narr]"):
//                                            music, sidechain ducking, acrossfade; return the final label
//   audioFilters: string[]                   a simple chain after loudnorm when there is no audioGraph
//   outputArgs: string[]                     extra output options of the final mp4 (e.g. -map_metadata for chapters)
// Loudness for speech (loudnorm) is compose's own (plan.audio.loudnorm, from render.mjs loudnormFilter).
// No app-specific code and no LLM here: the graph only depends on the plan.
import fs from 'node:fs';
import path from 'node:path';
import { duration } from './render.mjs';
import { log as defaultLog, num, run } from './util.mjs';

export const FONT = ['C:/Windows/Fonts/segoeui.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/System/Library/Fonts/Helvetica.ttc']
  .find(f => fs.existsSync(f)) ?? null;

/**
 * A footage scene's trim as pieces in clip time (the input starts at source.start): kept parts at normal speed (f 1),
 * windows dropped or sped up (f = speed). [] when nothing is trimmed. The same math as cutClips.
 */
export function trimPieces(source) {
  const windows = source.trim?.windows ?? [];
  if (!windows.length) return [];
  const pieces = [];
  let at = source.start;
  for (const w of windows) {
    if (w.start > at) pieces.push({ a: at - source.start, b: w.start - source.start, f: 1 });
    if (source.trim.mode === 'speed' && !w.drop) pieces.push({ a: w.start - source.start, b: w.end - source.start, f: source.trim.speed });
    at = w.end;
  }
  if (source.end > at) pieces.push({ a: at - source.start, b: source.end - source.start, f: 1 });
  return pieces;
}

/** Seconds of footage after the trim: drop windows removed whole, sped-up ones kept at 1/speed (trimPlan's "saved"). */
export function footageSeconds(source) {
  const whole = source.end - source.start;
  const windows = source.trim?.windows ?? [];
  const keep = w => (w.drop || source.trim.mode !== 'speed' ? 0 : 1 / source.trim.speed);
  return whole - windows.reduce((s, w) => s + (w.end - w.start) * (1 - keep(w)), 0);
}

/** A scene's length in the video: footage lasts at least its narration (the last frame holds); stills last scene.seconds. */
export function sceneLength(scene) {
  return scene.source?.kind === 'footage' ? Math.max(footageSeconds(scene.source), scene.seconds) : scene.seconds;
}

const q = f => f.replace(/\\/g, '/').replace(/'/g, "'\\''");

/** The ffmpeg graph for a plan (see the top of this file): { args, filter, files, lengths, footage }. Pure. */
export function buildGraph(plan) {
  const { encode, scenes } = plan;
  const look = plan.look ?? {};
  const W = encode.width, H = encode.height;
  const font = plan.font !== undefined ? plan.font : FONT;
  const common = `scale=${W}:${H}:flags=lanczos:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p`;
  const inputs = [], chains = [], files = {}, lengths = {}, footage = [], footLabels = [];
  let footAt = 0;
  scenes.forEach((s, i) => {
    const L = sceneLength(s);
    lengths[s.id] = L;
    const vin = `[${2 * i}:v]`, src = s.source;
    let head;
    if (src.kind === 'footage') {
      if (src.end == null) throw new Error(`${s.id}: footage without an end (compose fills it from the file)`);
      inputs.push('-ss', num(src.start), '-to', num(src.end), '-i', src.file);
      const pieces = trimPieces(src);
      if (pieces.length) {
        chains.push(`${vin}split=${pieces.length}${pieces.map((_, k) => `[s${i}_${k}]`).join('')}`,
          ...pieces.map((p, k) => `[s${i}_${k}]trim=start=${num(p.a)}:end=${num(p.b)},setpts=(PTS-STARTPTS)/${p.f}[p${i}_${k}]`),
          `${pieces.map((_, k) => `[p${i}_${k}]`).join('')}concat=n=${pieces.length}:v=1:a=0[fv${i}]`);
      } else chains.push(`${vin}setpts=PTS-STARTPTS[fv${i}]`);
      if (plan.footageOut) {
        chains.push(`[fv${i}]split=2[fs${i}][fo${i}]`);
        footLabels.push(`[fo${i}]`);
        const len = footageSeconds(src);
        footage.push({ id: s.id, start: +num(footAt), end: +num(footAt + len) });
        footAt += len;
        head = `[fs${i}]${common}`;
      } else head = `[fv${i}]${common}`;
    } else if (src.kind === 'image') {
      inputs.push('-loop', '1', '-framerate', '30', '-t', num(L), '-i', src.file);
      head = `${vin}${common}`;
    } else if (src.kind === 'frames') {
      // A slide that builds in ("reveal"): each frame from its moment in the narration (a fraction of it) to the next.
      const said = s.narrationSeconds ?? L;
      const at = src.frames.map(f => Math.min(L, f.at * said));
      const list = src.frames.map((f, k) => `file '${q(f.file)}'\nduration ${num(Math.max(0.04, (k + 1 < src.frames.length ? at[k + 1] : L) - at[k]))}`);
      // The concat demuxer needs the last file again to hold its duration.
      files[`${s.id}-frames.txt`] = `${list.join('\n')}\nfile '${q(src.frames.at(-1).file)}'\n`;
      inputs.push('-f', 'concat', '-safe', '0', '-i', `${s.id}-frames.txt`);
      head = `${vin}${common}`;
    } else if (src.kind === 'card') {
      files[`${s.id}.txt`] = src.text ?? `${s.number}. ${s.title}`;
      inputs.push('-f', 'lavfi', '-i', `color=c=${src.background ?? '0x1b2a41'}:s=${W}x${H}:r=30:d=${num(L)}`);
      // A relative textfile and an escaped drive colon keep the filter parseable.
      const ff = font ? `fontfile='${font.replace(':', '\\:')}':` : '';
      head = `${vin}drawtext=${ff}textfile=${s.id}.txt:fontcolor=white:fontsize=${Math.round(72 * H / 1080)}:x=(w-tw)/2:y=(h-th)/2,${common}`;
    } else throw new Error(`${s.id}: unknown source kind "${src.kind}"`);
    inputs.push('-i', s.wav);
    const extra = look.sceneFilters?.(s, i) ?? [];
    chains.push([head, ...extra, `tpad=stop_mode=clone:stop_duration=${num(L)}`, `trim=duration=${num(L)}[v${i}]`].join(','));
    chains.push(`[${2 * i + 1}:a]aresample=48000,aformat=channel_layouts=mono,apad,atrim=0:${num(L)}[a${i}]`);
  });
  const n = scenes.length;
  const total = Object.values(lengths).reduce((a, b) => a + b, 0);

  // Video: join, the look's filters, the overlays in order, then mpdecimate last (frozen frames cost nothing).
  const vlabels = scenes.map((_, i) => `[v${i}]`);
  let vj;
  if (look.join) { const j = look.join(vlabels, scenes); chains.push(j.filter); vj = j.label; }
  else { chains.push(`${vlabels.join('')}concat=n=${n}:v=1:a=0[vj]`); vj = '[vj]'; }
  const vchain = [...(look.videoFilters ?? []), ...(plan.overlays ?? []).map(a => `subtitles=${a}`), ...(encode.decimate ? ['mpdecimate=max=15'] : [])];
  let vout = vj;
  if (vchain.length) { chains.push(`${vj}${vchain.join(',')}[vout]`); vout = '[vout]'; }

  // Audio: the scenes one after another, speech loudness, then the look's audio (music, ducking).
  chains.push(`${scenes.map((_, i) => `[a${i}]`).join('')}concat=n=${n}:v=0:a=1[an]`);
  let aout = '[an]';
  if (plan.audio?.loudnorm) { chains.push(`[an]${plan.audio.loudnorm}[narr]`); aout = '[narr]'; }
  const extraInputs = look.extraInputs ?? [];
  if (look.audioGraph) { const g = look.audioGraph(aout, 2 * n); chains.push(g.filter); aout = g.label; }
  else if (look.audioFilters?.length) { chains.push(`${aout}${look.audioFilters.join(',')}[aout]`); aout = '[aout]'; }

  if (plan.footageOut && footLabels.length) chains.push(`${footLabels.join('')}concat=n=${footLabels.length}:v=1:a=0[fout]`);
  const filter = chains.join(';\n');

  const subIndex = 2 * n + extraInputs.length;
  const args = ['-y', '-v', 'error', ...inputs, ...extraInputs.flat(), ...(plan.softSubtitles ? ['-i', plan.softSubtitles] : []),
    plan.scriptFlag ?? '-/filter_complex', plan.filterFile ?? 'compose.filter',
    '-map', vout, '-map', aout, ...(plan.softSubtitles ? ['-map', `${subIndex}:s`] : []),
    ...encode.video, ...encode.audio,
    ...(plan.softSubtitles ? ['-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng', '-disposition:s:0', 'default'] : []),
    '-fps_mode', encode.decimate ? 'vfr' : 'cfr', '-t', num(total), '-movflags', '+faststart', ...(look.outputArgs ?? []), plan.output];
  if (plan.footageOut && footLabels.length) {
    const fv = [...encode.video];
    const c = fv.indexOf('-crf');
    if (c >= 0) fv[c + 1] = String(Number(fv[c + 1]) - 3);
    args.push('-map', '[fout]', '-an', ...fv, '-fps_mode', 'vfr', '-movflags', '+faststart', plan.footageOut);
  }
  return { args, filter, files, lengths, footage };
}

let flag = null;
/** "-/filter_complex" (ffmpeg 7 and later), else "-filter_complex_script"; asked once per process. */
export async function filterScriptFlag() {
  flag ??= run('ffmpeg', ['-version'], { capture: true }).then(out => {
    const m = out.match(/ffmpeg version n?(\d+)\./i);
    // Git builds ("N-112233-g…") are recent.
    return !m || Number(m[1]) >= 7 ? '-/filter_complex' : '-filter_complex_script';
  }).catch(() => '-filter_complex_script');
  return flag;
}

/**
 * Writes the side files and compose.filter into plan.outDir and runs the one ffmpeg (cwd outDir). Reused footage with
 * end null (a legacy clips/<id>.mp4) is measured first. Returns { file, seconds, footage, filterFile }.
 */
export async function compose(plan, { log = defaultLog } = {}) {
  const outDir = path.resolve(plan.outDir);
  const scenes = [];
  for (const s of plan.scenes) {
    if (s.source?.kind === 'footage' && s.source.end == null) {
      const file = path.resolve(outDir, s.source.file);
      scenes.push({ ...s, source: { ...s.source, start: s.source.start ?? 0, end: (s.source.start ?? 0) + await duration(file) } });
    } else scenes.push(s);
  }
  const scriptFlag = await filterScriptFlag();
  const g = buildGraph({ ...plan, scenes, scriptFlag, filterFile: 'compose.filter' });
  for (const [name, content] of Object.entries(g.files)) fs.writeFileSync(path.join(outDir, name), content, 'utf8');
  const filterFile = path.join(outDir, 'compose.filter');
  fs.writeFileSync(filterFile, g.filter, 'utf8');
  const t0 = Date.now();
  await run('ffmpeg', g.args, { cwd: outDir });
  log(`compose: ${scenes.length} scenes, ${plan.encode.size} ${plan.encode.codec}, ${num((Date.now() - t0) / 1000)}s in one encode`);
  const file = path.resolve(outDir, plan.output);
  const seconds = await duration(file);
  const footage = plan.footageOut && g.footage.length ? { file: plan.footageOut, scenes: g.footage } : null;
  return { file, seconds, footage, filterFile };
}
