// Smaller and faster (workstream C) as the CLI wires it: the flags (--size, --codec, --legacy-render,
// --keep-intermediates, --trace), validate's "not reached", the single encode with footage.mp4, the run folder after a
// video, and --reuse from footage.mp4. The unit tier checks the flags; the rest runs the real CLI on the fixture app.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkVideoFlags, CODEC_CHOICES, SIZE_CHOICES, UsageError, videoChoice } from '../src/cli.mjs';
import { findVideo, parseArgs } from '../src/util.mjs';
import { startFixture } from './fixture/server.mjs';
import { E2E, e2e } from './tier.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));

describe('the flags of the final file', () => {
  test('parseArgs maps --size, --codec, --legacy-render, --keep-intermediates and --trace', () => {
    const a = parseArgs(['run', 't.tour.json', '--size', 'small', '--codec', 'av1', '--legacy-render', '--keep-intermediates', '--trace', 'always']);
    assert.deepEqual(a, { _: ['run', 't.tour.json'], size: 'small', codec: 'av1', legacyRender: true, keepIntermediates: true, trace: 'always' });
    assert.equal(checkVideoFlags(a), a);
  });

  test('a bad --size, --codec or --trace is a usage error (exit 1) that lists the choices', () => {
    const usage = re => e => e instanceof UsageError && re.test(e.message);
    assert.throws(() => checkVideoFlags({ size: 'huge' }), usage(/^--size takes small, balanced, archive \(got "huge"\)$/));
    assert.throws(() => checkVideoFlags({ size: true }), usage(/--size takes .* \(got no value\)/));
    assert.throws(() => checkVideoFlags({ codec: 'vp9' }), usage(/^--codec takes h264, av1/));
    assert.throws(() => checkVideoFlags({ trace: 'sometimes' }), usage(/^--trace takes always, on-failure, off/));
    assert.equal(checkVideoFlags({ trace: true }).trace, 'always', 'a bare --trace keeps the trace');
    assert.deepEqual(SIZE_CHOICES, ['small', 'balanced', 'archive']);
    assert.deepEqual(CODEC_CHOICES, ['h264', 'av1']);
  });

  test('the flag wins over the tour\'s "video", which has the platform\'s under it', () => {
    assert.deepEqual(videoChoice({}, undefined), { size: 'balanced', codec: 'h264', loudnorm: -16, legacy: false });
    assert.deepEqual(videoChoice({}, { size: 'archive', codec: 'av1', loudnorm: false }), { size: 'archive', codec: 'av1', loudnorm: false, legacy: false });
    assert.deepEqual(videoChoice({ size: 'small', codec: 'h264', legacyRender: true }, { size: 'archive', codec: 'av1', loudnorm: -20 }),
      { size: 'small', codec: 'h264', loudnorm: -20, legacy: true });
    assert.throws(() => videoChoice({}, { size: 'huge' }), e => e instanceof UsageError && /"video\.size" takes small, balanced, archive/.test(e.message));
  });
});

// ---- End to end: the real CLI on the fixture app ------------------------------------------------------------------

let app;
before(async () => { if (E2E) app = await startFixture(); });
after(() => app?.close());

function cli(args, env = {}) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(root, 'src', 'cli.mjs'), ...args], { windowsHide: true, cwd: root, env: { ...process.env, ...env } });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('exit', code => resolve({ code, out, err, log: out + err, json: (() => { try { return JSON.parse(out); } catch { return null; } })() }));
  });
}

function probe(file) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,channels,sample_rate', '-of', 'json', file], { windowsHide: true });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.on('error', reject);
    p.on('exit', code => (code ? reject(new Error(`ffprobe exit ${code}`)) : resolve(JSON.parse(out).streams)));
  });
}

/** A stand-alone tour on the fixture app, written to its own folder. */
function writeTour(name, scenes, extra = {}) {
  const dir = tmp('aft-perf-');
  const file = path.join(dir, `${name}.tour.json`);
  fs.writeFileSync(file, JSON.stringify({ name, baseUrl: app.url, timeouts: { action: 2500, verify: 2500, navigation: 30000, optional: 1000 }, retries: 0, scenes, ...extra }, null, 2));
  return file;
}

const saveScene = (who = 'Ann') => ({ title: 'Save', narration: 'We save a name.', url: '/ok',
  steps: [{ fill: 'Name', text: who }, { wait: 0.3 }, { click: { role: 'button', name: 'Save' } }, { verify: '#out', text: `Saved ${who}` }] });

describe('validate fails fast', e2e({ concurrency: 1, timeout: 600000 }), () => {
  test('steps after a blocking failure are not reached; a scene with a url starts again; the trace is kept as trace-failed.zip', async () => {
    const file = writeTour('notreached', [
      { title: 'One', narration: 'One.', url: '/ok', steps: [{ click: { role: 'button', name: 'Nowhere to be found' } }, { fill: 'Name', text: 'A' }, { click: 'Save' }, { verify: '#out', text: 'Saved A' }] },
      { title: 'Two', narration: 'Two.', steps: [{ fill: 'Name', text: 'B' }, { click: 'Save' }] },
      { title: 'Three', narration: 'Three.', url: '/ok', steps: [{ fill: 'Name', text: 'C' }, { click: 'Save' }, { verify: '#out', text: 'Saved C' }] },
    ]);
    const outRoot = tmp('aft-perf-out-');
    const started = Date.now();
    const r = await cli(['validate', file, '--json'], { AFT_OUT_DIR: outRoot });
    assert.equal(r.code, 2, r.log);
    const runDir = r.json.runDir;
    const v = readJson(path.join(runDir, 'validation.json'));
    assert.equal(v.blocking, 1, JSON.stringify(v.report, null, 1));
    assert.deepEqual(v.notReached.map(n => [n.scene, n.step]), [['scene-01', 2], ['scene-01', 3], ['scene-01', 4], ['scene-02', 1], ['scene-02', 2]]);
    assert.ok(v.notReached.every(n => /^not reached: /.test(n.reason)), JSON.stringify(v.notReached));
    assert.ok(!v.report.some(x => x.scene === 'scene-02'), 'scene 2 had no url to start from: nothing of it ran');
    assert.deepEqual(v.report.filter(x => x.scene === 'scene-03').map(x => x.ok), [true, true, true], 'scene 3 starts from its url');
    assert.equal(v.steps, v.report.length, 'not-reached steps are not counted');
    const md = fs.readFileSync(path.join(runDir, 'validation.md'), 'utf8');
    assert.match(md, /## Not reached \(5 steps\)/);
    assert.match(md, /5 step\(s\) not reached after a blocking failure \(fix the first failure; they run again then\)/);
    assert.ok(fs.existsSync(path.join(runDir, 'trace-failed.zip')), 'a failed dry run keeps its trace');
    assert.ok(!fs.existsSync(path.join(runDir, 'trace.zip')));
    assert.ok(Date.now() - started < 120000, 'the rest of scene 1 did not wait out its timeouts');
  });
});

describe('one encode, a lean run folder', e2e({ concurrency: 1, timeout: 900000 }), () => {
  test('a run keeps the video, footage.mp4 and the reports; --reuse takes footage.mp4; smaller than --legacy-render', async () => {
    const scenes = [saveScene(), { title: 'Summary', narration: 'That is all.', slide: { heading: 'Saved', bullets: ['A name was saved'] } }];
    const file = writeTour('lean', scenes);
    const outRoot = tmp('aft-perf-out-');
    const r = await cli(['run', file, '--speech', 'silent', '--json'], { AFT_OUT_DIR: outRoot });
    assert.equal(r.code, 0, r.log);
    const runDir = r.json.runDir;
    const video = findVideo(runDir);
    assert.ok(video, 'the video');
    assert.equal(r.json.data.bytes, fs.statSync(video).size);
    assert.equal(r.json.data.size, 'balanced');
    assert.equal(r.json.data.codec, 'h264');
    assert.match(r.log, /Done: .*\(\d+(\.\d+)? s, \d+\.\d MB, balanced h264\)/);
    const files = fs.readdirSync(runDir);
    for (const gone of ['trace.zip', 'trace-failed.zip', 'recording.webm', 'recording.mp4', 'clips']) assert.ok(!files.includes(gone), `${gone} is left in the run folder`);
    assert.deepEqual(files.filter(f => /^scene-\d+.*\.(wav|mp4|txt)$/.test(f)), [], 'no scene intermediates');
    assert.ok(files.includes('footage.mp4'), 'footage.mp4 is kept for --reuse');
    const timings = readJson(path.join(runDir, 'timings.json'));
    assert.equal(timings.footage.file, 'footage.mp4');
    assert.deepEqual(timings.footage.scenes.map(s => s.id), ['scene-01'], 'only browser scenes have footage');
    assert.ok(timings.footage.scenes[0].end > timings.footage.scenes[0].start);
    const audio = (await probe(video)).find(s => s.codec_type === 'audio');
    assert.equal(audio.channels, 1, 'mono narration');
    assert.equal(Number(audio.sample_rate), 48000);
    const pic = (await probe(video)).find(s => s.codec_type === 'video');
    assert.deepEqual([pic.width, pic.height], [1920, 1080]);

    // Nothing changed: every browser scene's footage comes from the run before, out of its footage.mp4.
    const again = await cli(['run', file, '--reuse', '--speech', 'silent', '--json'], { AFT_OUT_DIR: outRoot });
    assert.equal(again.code, 0, again.log);
    assert.match(again.log, /reuse: no browser scene changed/);
    const report = readJson(path.join(again.json.runDir, 'report.json'));
    assert.equal(report.reusedFrom, runDir);
    assert.ok(findVideo(again.json.runDir));
    const t2 = readJson(path.join(again.json.runDir, 'timings.json'));
    assert.deepEqual(t2.footage.scenes.map(s => s.id), ['scene-01'], 'the reused run has footage of its own, to be reused in turn');

    // The old pipeline: the same tour, a bigger file (stereo 160k audio, CRF 20, every frame).
    const legacy = await cli(['run', file, '--speech', 'silent', '--legacy-render', '--json'], { AFT_OUT_DIR: tmp('aft-perf-out-') });
    assert.equal(legacy.code, 0, legacy.log);
    assert.match(legacy.log, /legacy render\)/);
    assert.ok(fs.existsSync(path.join(legacy.json.runDir, 'clips', 'scene-01.mp4')), 'legacy keeps clips/ for its reuse');
    assert.ok(fs.statSync(video).size < fs.statSync(findVideo(legacy.json.runDir)).size,
      `new ${fs.statSync(video).size} bytes vs legacy ${fs.statSync(findVideo(legacy.json.runDir)).size}`);
  });

  test('--size small is 1280x720; --keep-intermediates keeps the scene audio', async () => {
    const file = writeTour('small', [saveScene('Bo')]);
    const r = await cli(['run', file, '--speech', 'silent', '--size', 'small', '--keep-intermediates', '--json'], { AFT_OUT_DIR: tmp('aft-perf-out-') });
    assert.equal(r.code, 0, r.log);
    const pic = (await probe(findVideo(r.json.runDir))).find(s => s.codec_type === 'video');
    assert.deepEqual([pic.width, pic.height], [1280, 720]);
    assert.equal(r.json.data.size, 'small');
    assert.ok(fs.existsSync(path.join(r.json.runDir, 'scene-01.wav')), '--keep-intermediates keeps scene-01.wav');
    // the raw recording: the screencast's recording.mp4, or recording.webm with AFT_CAPTURE=playwright
    assert.ok(['recording.mp4', 'recording.webm'].some(f => fs.existsSync(path.join(r.json.runDir, f))));
  });

  test('a bad --size stops the run before anything runs (exit 1)', async () => {
    const file = writeTour('badsize', [saveScene()]);
    const r = await cli(['run', file, '--size', 'huge', '--json'], { AFT_OUT_DIR: tmp('aft-perf-out-') });
    assert.equal(r.code, 1, r.log);
    assert.match(r.json.error.message, /--size takes small, balanced, archive/);
  });
});
