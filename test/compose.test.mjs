import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { buildGraph, compose, footageSeconds, sceneLength, trimPieces } from '../src/compose.mjs';
import { encodeSettings, hasEncoder, loudnormFilter, measureLoudness, parseLoudnorm, trimPlan, writeSilentWav } from '../src/render.mjs';
import { run } from '../src/util.mjs';
import { e2e } from './tier.mjs';

// Golden strings: fixed encoder settings, whatever AFT_X264_PRESET / AFT_FFMPEG_THREADS say.
const env = { preset: process.env.AFT_X264_PRESET, threads: process.env.AFT_FFMPEG_THREADS };
const settings = opts => {
  delete process.env.AFT_X264_PRESET; delete process.env.AFT_FFMPEG_THREADS;
  try { return encodeSettings(opts); } finally {
    if (env.preset !== undefined) process.env.AFT_X264_PRESET = env.preset;
    if (env.threads !== undefined) process.env.AFT_FFMPEG_THREADS = env.threads;
  }
};
const FONT = 'C:/Windows/Fonts/segoeui.ttf';
const plan = (scenes, extra = {}) => ({ outDir: 'out', output: 'tour.mp4', encode: settings(), font: FONT, scenes, overlays: [], softSubtitles: null, audio: { loudnorm: null }, footageOut: null, ...extra });
const footage = (extra = {}) => ({ id: 'scene-01', number: 1, title: 'Add', seconds: 3, wav: 'scene-01.wav', source: { kind: 'footage', file: 'C:/run/recording.webm', start: 2, end: 6, ...extra } });
const filterOf = p => buildGraph(p).filter.split(';\n');
const round = ps => ps.map(p => ({ a: +p.a.toFixed(6), b: +p.b.toFixed(6), f: p.f }));

const SCALE = 'scale=1920:1080:flags=lanczos:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p';
const H264 = ['-c:v', 'libx264', '-preset', 'medium', '-tune', 'stillimage', '-crf', '23', '-g', '300', '-pix_fmt', 'yuv420p'];
const AAC = ['-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '64k', '-ar', '48000', '-ac', '1'];

describe('compose graph (golden)', () => {
  test('one footage scene, no trim', () => {
    const g = buildGraph(plan([footage()]));
    assert.equal(g.filter, [
      '[0:v]setpts=PTS-STARTPTS[fv0]',
      `[fv0]${SCALE},tpad=stop_mode=clone:stop_duration=4,trim=duration=4[v0]`,
      '[1:a]aresample=48000,aformat=channel_layouts=mono,apad,atrim=0:4[a0]',
      '[v0]concat=n=1:v=1:a=0[vj]',
      '[vj]mpdecimate=max=15[vout]',
      '[a0]concat=n=1:v=0:a=1[an]',
    ].join(';\n'));
    assert.deepEqual(g.args, ['-y', '-v', 'error', '-ss', '2', '-to', '6', '-i', 'C:/run/recording.webm', '-i', 'scene-01.wav',
      '-/filter_complex', 'compose.filter', '-map', '[vout]', '-map', '[an]', ...H264, ...AAC,
      '-fps_mode', 'vfr', '-t', '4', '-movflags', '+faststart', 'tour.mp4']);
    assert.deepEqual(g.lengths, { 'scene-01': 4 });
    assert.deepEqual(g.files, {});
    assert.deepEqual(g.footage, []);
  });

  test('footage with a cut wait, and with a sped-up one: the pieces of cutClips', () => {
    const timing = { id: 'scene-01', start: 2, end: 12, waits: [{ reason: 'ready', start: 3, end: 8 }] };
    const cut = { ...footage({ end: 12, trim: trimPlan(timing, { mode: 'cut' }) }) };
    assert.deepEqual(round(trimPieces(cut.source)), [{ a: 0, b: 1.3, f: 1 }, { a: 6, b: 10, f: 1 }]);
    assert.ok(Math.abs(footageSeconds(cut.source) - (10 - cut.source.trim.saved)) < 1e-9);
    assert.deepEqual(filterOf(plan([cut])).slice(0, 5), [
      '[0:v]split=2[s0_0][s0_1]',
      '[s0_0]trim=start=0:end=1.3,setpts=(PTS-STARTPTS)/1[p0_0]',
      '[s0_1]trim=start=6:end=10,setpts=(PTS-STARTPTS)/1[p0_1]',
      '[p0_0][p0_1]concat=n=2:v=1:a=0[fv0]',
      `[fv0]${SCALE},tpad=stop_mode=clone:stop_duration=5.3,trim=duration=5.3[v0]`,
    ]);
    const fast = footage({ end: 12, trim: trimPlan(timing, { mode: 'speed', speed: 4 }) });
    assert.deepEqual(round(trimPieces(fast.source)), [{ a: 0, b: 1.3, f: 1 }, { a: 1.3, b: 6, f: 4 }, { a: 6, b: 10, f: 1 }]);
    assert.ok(Math.abs(footageSeconds(fast.source) - (10 - fast.source.trim.saved)) < 1e-9);
    assert.deepEqual(filterOf(plan([fast])).slice(0, 4), [
      '[0:v]split=3[s0_0][s0_1][s0_2]',
      '[s0_0]trim=start=0:end=1.3,setpts=(PTS-STARTPTS)/1[p0_0]',
      '[s0_1]trim=start=1.3:end=6,setpts=(PTS-STARTPTS)/4[p0_1]',
      '[s0_2]trim=start=6:end=10,setpts=(PTS-STARTPTS)/1[p0_2]',
    ]);
  });

  test('an image slide', () => {
    const g = buildGraph(plan([{ id: 'scene-01', number: 1, title: 'Hi', seconds: 2.5, wav: 'C:/run/scene-01.wav', source: { kind: 'image', file: 'C:/run/slides/scene-01.png' } }]));
    assert.deepEqual(g.args.slice(3, 13), ['-loop', '1', '-framerate', '30', '-t', '2.5', '-i', 'C:/run/slides/scene-01.png', '-i', 'C:/run/scene-01.wav']);
    assert.equal(g.filter.split(';\n')[0], `[0:v]${SCALE},tpad=stop_mode=clone:stop_duration=2.5,trim=duration=2.5[v0]`);
  });

  test('a reveal slide: the concat demuxer and its durations', () => {
    const g = buildGraph(plan([{ id: 'scene-02', number: 2, title: 'Steps', seconds: 4, narrationSeconds: 3, wav: 'scene-02.wav',
      source: { kind: 'frames', frames: [{ file: 'C:\\run\\slides\\a.png', at: 0 }, { file: "C:/run/slides/it's.png", at: 0.5 }] } }]));
    assert.deepEqual(g.args.slice(3, 9), ['-f', 'concat', '-safe', '0', '-i', 'scene-02-frames.txt']);
    assert.equal(g.files['scene-02-frames.txt'], "file 'C:/run/slides/a.png'\nduration 1.5\nfile 'C:/run/slides/it'\\''s.png'\nduration 2.5\nfile 'C:/run/slides/it'\\''s.png'\n");
    assert.equal(g.filter.split(';\n')[0], `[0:v]${SCALE},tpad=stop_mode=clone:stop_duration=4,trim=duration=4[v0]`);
  });

  test('a title card: textfile beside it, the font\'s drive colon escaped', () => {
    const g = buildGraph(plan([{ id: 'scene-03', number: 3, title: 'Done', seconds: 2, wav: 'scene-03.wav', source: { kind: 'card' } }]));
    assert.deepEqual(g.files, { 'scene-03.txt': '3. Done' });
    assert.deepEqual(g.args.slice(3, 7), ['-f', 'lavfi', '-i', 'color=c=0x1b2a41:s=1920x1080:r=30:d=2']);
    assert.equal(g.filter.split(';\n')[0],
      `[0:v]drawtext=fontfile='C\\:/Windows/Fonts/segoeui.ttf':textfile=scene-03.txt:fontcolor=white:fontsize=72:x=(w-tw)/2:y=(h-th)/2,${SCALE},tpad=stop_mode=clone:stop_duration=2,trim=duration=2[v0]`);
  });

  test('overlays burned in order, mpdecimate last', () => {
    const f = filterOf(plan([footage()], { overlays: ['captions.ass', 'timeline.ass'] }));
    assert.ok(f.includes('[vj]subtitles=captions.ass,subtitles=timeline.ass,mpdecimate=max=15[vout]'));
  });

  test('soft subtitles: the .vtt as the last input, mov_text, English, on by default', () => {
    const g = buildGraph(plan([footage()], { softSubtitles: 'tour.vtt' }));
    const a = g.args;
    assert.deepEqual(a.slice(a.indexOf('scene-01.wav') + 1, a.indexOf('scene-01.wav') + 3), ['-i', 'tour.vtt']);
    assert.deepEqual(a.slice(a.indexOf('-map'), a.indexOf('-map') + 6), ['-map', '[vout]', '-map', '[an]', '-map', '2:s']);
    const s = a.indexOf('-c:s');
    assert.deepEqual(a.slice(s, s + 6), ['-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng', '-disposition:s:0', 'default']);
  });

  test('speech loudnorm in the audio chain', () => {
    const ln = loudnormFilter(null);
    const g = buildGraph(plan([footage()], { audio: { loudnorm: ln } }));
    assert.ok(g.filter.endsWith('[a0]concat=n=1:v=0:a=1[an];\n[an]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[narr]'));
    assert.deepEqual(g.args.slice(g.args.indexOf('-map'), g.args.indexOf('-map') + 4), ['-map', '[vout]', '-map', '[narr]']);
  });

  test('decimate off (archive): no mpdecimate, constant frame rate', () => {
    const p = plan([footage()], { encode: settings({ size: 'archive' }) });
    const g = buildGraph(p);
    assert.ok(!g.filter.includes('mpdecimate'));
    assert.ok(!g.filter.includes('[vout]'));
    assert.deepEqual(g.args.slice(g.args.indexOf('-map'), g.args.indexOf('-map') + 4), ['-map', '[vj]', '-map', '[an]']);
    assert.equal(g.args[g.args.indexOf('-fps_mode') + 1], 'cfr');
    const on = buildGraph(plan([footage()], { overlays: ['captions.ass'] }));
    assert.match(on.filter, /subtitles=captions\.ass,mpdecimate=max=15\[vout\];?$/m);
    assert.equal(on.args[on.args.indexOf('-fps_mode') + 1], 'vfr');
  });

  test('size small: 1280×720, crf 26, 48 kbps, smaller card text', () => {
    const g = buildGraph(plan([footage(), { id: 'scene-02', number: 2, title: 'T', seconds: 1, wav: 'scene-02.wav', source: { kind: 'card' } }], { encode: settings({ size: 'small' }) }));
    assert.match(g.filter, /scale=1280:720:flags=lanczos:force_original_aspect_ratio=decrease,pad=1280:720:/);
    assert.match(g.filter, /fontsize=48:/);
    assert.ok(g.args.includes('color=c=0x1b2a41:s=1280x720:r=30:d=1'));
    assert.equal(g.args[g.args.indexOf('-crf') + 1], '26');
    assert.equal(g.args[g.args.indexOf('-b:a') + 1], '48k');
  });

  test('footage.mp4: a second output, cumulative ranges, crf - 3, no audio', () => {
    const timing = { id: 'scene-02', start: 10, end: 20, waits: [{ reason: 'ready', start: 11, end: 16 }] };
    const g = buildGraph(plan([
      footage(),
      { id: 'scene-02', number: 2, title: 'S', seconds: 1, wav: 'scene-02.wav', source: { kind: 'image', file: 's.png' } },
      { id: 'scene-03', number: 3, title: 'B', seconds: 1, wav: 'scene-03.wav', source: { kind: 'footage', file: 'C:/run/recording.webm', start: 10, end: 20, trim: trimPlan(timing, { mode: 'cut' }) } },
    ], { footageOut: 'footage.mp4' }));
    assert.deepEqual(g.footage, [{ id: 'scene-01', start: 0, end: 4 }, { id: 'scene-03', start: 4, end: 9.3 }]);
    const f = g.filter.split(';\n');
    assert.ok(f.includes('[fv0]split=2[fs0][fo0]'));
    assert.ok(f.includes(`[fs0]${SCALE},tpad=stop_mode=clone:stop_duration=4,trim=duration=4[v0]`));
    assert.ok(f.includes('[fv2]split=2[fs2][fo2]'));
    assert.equal(f.at(-1), '[fo0][fo2]concat=n=2:v=1:a=0[fout]');
    const at = g.args.indexOf('tour.mp4');
    assert.deepEqual(g.args.slice(at + 1), ['-map', '[fout]', '-an', ...H264.map(x => (x === '23' ? '20' : x)), '-fps_mode', 'vfr', '-movflags', '+faststart', 'footage.mp4']);
  });

  test('look hooks: scene filters before tpad, join, video filters before the overlays, music after loudnorm, output args', () => {
    const seen = [];
    const g = buildGraph(plan([footage(), { id: 'scene-02', number: 2, title: 'S', seconds: 2, wav: 'scene-02.wav', source: { kind: 'image', file: 's.png' } }], {
      overlays: ['captions.ass'],
      audio: { loudnorm: 'loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000' },
      look: {
        sceneFilters: (s, i) => { seen.push([s.id, i]); return [`zoompan_${i}`]; },
        join: (labels, scenes) => ({ filter: `${labels.join('')}xfade_${scenes.length}[vx]`, label: '[vx]' }),
        videoFilters: ['cursor'],
        extraInputs: [['-stream_loop', '-1', '-i', 'music.mp3']],
        audioGraph: (narr, idx) => ({ filter: `${narr}[${idx}:a]amix[mix]`, label: '[mix]' }),
        outputArgs: ['-map_metadata', '5'],
      },
    }));
    assert.deepEqual(seen, [['scene-01', 0], ['scene-02', 1]]);
    const f = g.filter.split(';\n');
    assert.ok(f.includes(`[fv0]${SCALE},zoompan_0,tpad=stop_mode=clone:stop_duration=4,trim=duration=4[v0]`));
    assert.ok(f.includes(`[2:v]${SCALE},zoompan_1,tpad=stop_mode=clone:stop_duration=2,trim=duration=2[v1]`));
    assert.ok(f.includes('[v0][v1]xfade_2[vx]'));
    assert.ok(!g.filter.includes('concat=n=2:v=1'));
    assert.ok(f.includes('[vx]cursor,subtitles=captions.ass,mpdecimate=max=15[vout]'));
    assert.deepEqual(f.slice(-2), ['[an]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[narr]', '[narr][4:a]amix[mix]']);
    const a = g.args;
    assert.deepEqual(a.slice(a.indexOf('scene-02.wav') + 1, a.indexOf('scene-02.wav') + 5), ['-stream_loop', '-1', '-i', 'music.mp3']);
    assert.deepEqual(a.slice(a.indexOf('-map'), a.indexOf('-map') + 4), ['-map', '[vout]', '-map', '[mix]']);
    assert.deepEqual(a.slice(-3), ['-map_metadata', '5', 'tour.mp4']);
    const simple = buildGraph(plan([footage()], { look: { audioFilters: ['volume=0.9', 'afade=t=out:st=3:d=1'] } }));
    assert.ok(simple.filter.endsWith('[an]volume=0.9,afade=t=out:st=3:d=1[aout]'));
    assert.ok(simple.args.includes('[aout]'));
  });

  test('reused footage needs its end (compose measures it); unknown kinds refused', () => {
    assert.throws(() => buildGraph(plan([footage({ end: null })])), /without an end/);
    assert.throws(() => buildGraph(plan([{ id: 'x', seconds: 1, wav: 'x.wav', source: { kind: 'gif' } }])), /unknown source kind/);
  });
});

describe('lengths, encode settings, loudness', () => {
  test('sceneLength and footageSeconds', () => {
    assert.equal(footageSeconds({ start: 2, end: 6 }), 4);
    const src = { start: 0, end: 10, trim: { mode: 'speed', speed: 4, windows: [{ start: 1, end: 5 }, { start: 6, end: 8, drop: true }] } };
    assert.equal(footageSeconds(src), 10 - 3 - 2);
    assert.equal(footageSeconds({ ...src, trim: { ...src.trim, mode: 'cut' } }), 10 - 4 - 2);
    assert.equal(sceneLength({ seconds: 3, source: { kind: 'footage', start: 0, end: 10 } }), 10);
    assert.equal(sceneLength({ seconds: 12, source: { kind: 'footage', start: 0, end: 10 } }), 12);
    for (const kind of ['image', 'frames', 'card']) assert.equal(sceneLength({ seconds: 2.5, source: { kind } }), 2.5);
  });

  test('encodeSettings for each size and codec; a bad one throws', () => {
    assert.deepEqual(settings(), { size: 'balanced', codec: 'h264', width: 1920, height: 1080, decimate: true, video: H264, audio: AAC });
    const small = settings({ size: 'small' });
    assert.deepEqual([small.width, small.height, small.decimate, small.video[small.video.indexOf('-crf') + 1], small.audio[5]], [1280, 720, true, '26', '48k']);
    const archive = settings({ size: 'archive' });
    assert.deepEqual([archive.width, archive.decimate, archive.video[archive.video.indexOf('-crf') + 1], archive.audio[5]], [1920, false, '18', '128k']);
    assert.deepEqual(settings({ codec: 'av1', av1: true }).video, ['-c:v', 'libsvtav1', '-preset', '8', '-crf', '35', '-g', '300', '-pix_fmt', 'yuv420p']);
    assert.equal(settings({ codec: 'av1', av1: true }).codec, 'av1');
    assert.equal(settings({ codec: 'av1', av1: false }).codec, 'h264');
    assert.throws(() => encodeSettings({ size: 'huge' }), /unknown size/);
    assert.throws(() => encodeSettings({ codec: 'vp9' }), /unknown codec/);
    const prev = process.env.AFT_FFMPEG_THREADS;
    process.env.AFT_FFMPEG_THREADS = '2';
    try { assert.deepEqual(encodeSettings().video.slice(-2), ['-threads', '2']); } finally {
      if (prev === undefined) delete process.env.AFT_FFMPEG_THREADS; else process.env.AFT_FFMPEG_THREADS = prev;
    }
  });

  test('loudnormFilter: silent, single pass, measured second pass', () => {
    assert.equal(loudnormFilter({ silent: true }), null);
    assert.equal(loudnormFilter(null), 'loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000');
    assert.equal(loudnormFilter({ I: -27.1, TP: -9.2, LRA: 3.4, thresh: -37.5, offset: 0.4 }, { target: -14 }),
      'loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=-27.1:measured_TP=-9.2:measured_LRA=3.4:measured_thresh=-37.5:offset=0.4:linear=true,aresample=48000');
  });

  test('parseLoudnorm reads ffmpeg\'s JSON from stderr', () => {
    const sample = `[Parsed_loudnorm_2 @ 000001f2a8c0e140] \n{\n\t"input_i" : "-27.12",\n\t"input_tp" : "-9.20",\n\t"input_lra" : "3.40",\n\t"input_thresh" : "-37.51",\n\t"output_i" : "-16.32",\n\t"output_tp" : "-1.50",\n\t"output_lra" : "2.80",\n\t"output_thresh" : "-26.61",\n\t"normalization_type" : "dynamic",\n\t"target_offset" : "0.32"\n}\n[out#0/null @ 000001f2a8b1e0c0] video:0KiB audio:...\n`;
    assert.deepEqual(parseLoudnorm(sample), { I: -27.12, TP: -9.2, LRA: 3.4, thresh: -37.51, offset: 0.32 });
    assert.deepEqual(parseLoudnorm(sample.replace('"-27.12"', '"-inf"')), { silent: true });
    assert.deepEqual(parseLoudnorm(sample.replace('"-27.12"', '"-91.00"')), { silent: true });
    assert.throws(() => parseLoudnorm('nothing here'), /no measurement/);
  });
});

const probe = async (file, entries) => JSON.parse(await run('ffprobe', ['-v', 'error', '-show_entries', entries, '-of', 'json', file], { capture: true }));

describe('compose with ffmpeg', e2e({ timeout: 300000 }), () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-compose-'));
  const ready = (async () => {
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1440x810:rate=25:duration=4', '-c:v', 'libvpx', '-b:v', '1M', path.join(dir, 'recording.webm')]);
    writeSilentWav(path.join(dir, 'scene-01.wav'), 1.5);
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=22050', '-c:a', 'pcm_s16le', path.join(dir, 'scene-02.wav')]);
    writeSilentWav(path.join(dir, 'scene-03.wav'), 1);
    writeSilentWav(path.join(dir, 'scene-04.wav'), 1);
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=1920x1080:d=1', '-frames:v', '1', path.join(dir, 'slide.png')]);
    fs.writeFileSync(path.join(dir, 'captions.ass'), ['[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080', '', '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Caption,Arial,48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,80,80,40,1', '', '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', 'Dialogue: 0,0:00:00.00,0:00:02.00,Caption,,0,0,0,,Hello'].join('\n'));
  })();
  const scenes = () => [
    { id: 'scene-01', number: 1, title: 'Open', seconds: 2.25, narrationSeconds: 1.5, wav: path.join(dir, 'scene-01.wav'), source: { kind: 'footage', file: path.join(dir, 'recording.webm'), start: 0, end: 2 } },
    { id: 'scene-02', number: 2, title: 'Wait', seconds: 2.75, narrationSeconds: 2, wav: path.join(dir, 'scene-02.wav'),
      source: { kind: 'footage', file: path.join(dir, 'recording.webm'), start: 2, end: 4, trim: { mode: 'cut', speed: 4, windows: [{ start: 2.5, end: 3.5 }] } } },
    { id: 'scene-03', number: 3, title: 'Slide', seconds: 1.5, wav: path.join(dir, 'scene-03.wav'), source: { kind: 'image', file: path.join(dir, 'slide.png') } },
    { id: 'scene-04', number: 4, title: 'Card', seconds: 1.25, wav: path.join(dir, 'scene-04.wav'), source: { kind: 'card' } },
  ];

  test('one encode: duration, mono 48 kHz AAC, 1080p h264, footage.mp4', async () => {
    await ready;
    const ss = scenes();
    const total = ss.reduce((a, s) => a + sceneLength(s), 0);
    const r = await compose({ outDir: dir, output: 'tour.mp4', encode: encodeSettings(), scenes: ss, overlays: ['captions.ass'],
      softSubtitles: null, audio: { loudnorm: loudnormFilter(null) }, footageOut: 'footage.mp4' }, { log: () => {} });
    assert.equal(r.file, path.join(dir, 'tour.mp4'));
    assert.ok(fs.existsSync(path.join(dir, 'compose.filter')));
    assert.ok(Math.abs(r.seconds - total) <= 0.1, `duration ${r.seconds} vs ${total}`);
    const info = await probe(r.file, 'stream=codec_type,codec_name,width,height,channels,sample_rate');
    const v = info.streams.find(s => s.codec_type === 'video'), a = info.streams.find(s => s.codec_type === 'audio');
    assert.deepEqual([v.codec_name, v.width, v.height], ['h264', 1920, 1080]);
    assert.deepEqual([a.codec_name, a.channels, a.sample_rate], ['aac', 1, '48000']);
    assert.deepEqual(r.footage, { file: 'footage.mp4', scenes: [{ id: 'scene-01', start: 0, end: 2 }, { id: 'scene-02', start: 2, end: 3 }] });
    const f = await probe(path.join(dir, 'footage.mp4'), 'format=duration:stream=width,height');
    assert.ok(Math.abs(Number(f.format.duration) - 3) <= 0.15, `footage ${f.format.duration}`);
    assert.deepEqual([f.streams[0].width, f.streams[0].height], [1440, 810]);
  });

  test('reused footage: a footage.mp4 range, and a legacy clip measured by compose', async () => {
    await ready;
    const ss = scenes().slice(0, 1);
    ss[0].source = { kind: 'footage', file: path.join(dir, 'recording.webm'), start: 0, end: null };
    const out = path.join(dir, 'reuse');
    fs.mkdirSync(out, { recursive: true });
    const r = await compose({ outDir: out, output: 'tour.mp4', encode: encodeSettings({ size: 'small' }), scenes: ss, audio: { loudnorm: null } }, { log: () => {} });
    assert.ok(Math.abs(r.seconds - 4) <= 0.1, `duration ${r.seconds}`);
    assert.equal(r.footage, null);
  });

  test('av1 when libsvtav1 is there', async t => {
    if (!(await hasEncoder('libsvtav1'))) return t.skip('this ffmpeg has no libsvtav1');
    await ready;
    const out = path.join(dir, 'av1');
    fs.mkdirSync(out, { recursive: true });
    const r = await compose({ outDir: out, output: 'tour.mp4', encode: encodeSettings({ codec: 'av1', av1: true }), scenes: scenes().slice(2), audio: { loudnorm: null } }, { log: () => {} });
    const info = await probe(r.file, 'stream=codec_type,codec_name');
    assert.equal(info.streams.find(s => s.codec_type === 'video').codec_name, 'av1');
  });

  test('measureLoudness: numbers for a tone, silent for silence', async () => {
    await ready;
    const m = await measureLoudness([path.join(dir, 'scene-02.wav')], { cwd: dir });
    for (const k of ['I', 'TP', 'LRA', 'thresh', 'offset']) assert.equal(typeof m[k], 'number', k);
    assert.ok(m.I > -40 && m.I < 0, `I ${m.I}`);
    assert.deepEqual(await measureLoudness(['scene-01.wav', 'scene-03.wav'], { cwd: dir }), { silent: true });
  });
});
