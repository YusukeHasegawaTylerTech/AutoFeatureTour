// The polished look end to end: a stand-alone tour on the fixture app (a story, two browser scenes and a slide), run
// with --look polished: the sharp screencast and its event log, the title and end cards, crossfades that move the
// captions, chapters in the mp4; the plain look keeps the legacy video; changing only the look never records again.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startFixture } from './fixture/server.mjs';
import { findVideo, run } from '../src/util.mjs';
import { e2e } from './tier.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'src', 'cli.mjs');
const XFADE = 0.4;
let app;
before(async () => { app = await startFixture(); });
after(() => app?.close());

function runCli(args, env = {}) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [cli, ...args], { windowsHide: true, cwd: root, env: { ...process.env, AFT_OUT_DIR: path.join(os.tmpdir(), 'aft-test-out'), ...env } });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += d; });
    p.on('exit', code => resolve({ code, out }));
  });
}

const probe = async (file, entries) => JSON.parse(await run('ffprobe', ['-v', 'error', '-of', 'json', ...entries, file], { capture: true }));
const seconds = async file => Number((await probe(file, ['-show_entries', 'format=duration'])).format.duration);
const vttTime = t => { const [h, m, s] = t.split(':'); return Number(h) * 3600 + Number(m) * 60 + Number(s); };

function writeTour(dir, video = {}) {
  const file = path.join(dir, 'look.tour.json');
  fs.writeFileSync(file, JSON.stringify({
    name: 'look', baseUrl: app.url, timeouts: { action: 5000, verify: 5000, navigation: 10000 }, retries: 0,
    story: { id: 'LOOK-1', title: 'Save a name', acceptanceCriteria: ['The name is saved'] },
    video,
    scenes: [
      { title: 'Type a name', narration: 'We type a name into the form.', url: '/ok', criteria: [1],
        steps: [{ fill: 'Name', text: 'Ada' }, { at: 'word:form' }, { click: 'Save' }, { verify: { text: 'Saved Ada' } }] },
      { title: 'Why it matters', narration: 'Saved names show up at once.', slide: { heading: 'Why it matters', bullets: ['Saved at once'] } },
      { title: 'Save again', narration: 'Then we save it again.', criteria: [1], steps: [{ click: 'Save', zoom: false }, { verify: { text: 'Saved Ada' } }] },
    ],
  }, null, 2));
  return file;
}

describe('the polished look', e2e({ timeout: 900000 }), () => {
  let dir, tourFile, polished;
  before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-look-')); tourFile = writeTour(dir); });

  test('--look polished: cards, chapters, crossfades, the screencast and its events', async () => {
    polished = path.join(dir, 'polished');
    const r = await runCli(['run', tourFile, '--look', 'polished', '--speech', 'silent', '--captions', 'burn', '--out', polished], { AFT_LOOK: 'polished' });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /look: polished \(/);
    const video = findVideo(polished);
    assert.ok(video && fs.existsSync(video), r.out);
    const v = await probe(video, ['-show_entries', 'stream=width,height', '-select_streams', 'v:0']);
    assert.deepEqual([v.streams[0].width, v.streams[0].height], [1920, 1080]);
    // Title card + three scenes + end card.
    const chapters = (await probe(video, ['-show_chapters'])).chapters;
    assert.equal(chapters.length, 5, JSON.stringify(chapters));
    const ids = ['card-title', 'scene-01', 'scene-02', 'scene-03', 'card-end'];
    const lengths = [];
    for (const id of ids) {
      const seg = path.join(polished, `${id}.mkv`);
      assert.ok(fs.existsSync(seg), `${seg} missing`);
      lengths.push(await seconds(seg));
    }
    const total = lengths.reduce((a, b) => a + b, 0);
    const got = await seconds(video);
    assert.ok(Math.abs(got - (total - 4 * XFADE)) <= 0.3, `video ${got}s, segments ${total}s less 4 × ${XFADE}s`);
    const timings = JSON.parse(fs.readFileSync(path.join(polished, 'timings.json'), 'utf8'));
    assert.equal(timings.capture?.kind, 'screencast', JSON.stringify(timings.capture));
    assert.equal(timings.recording, 'recording.mp4');
    assert.ok(timings.scenes.some(s => (s.events ?? []).some(e => e.kind === 'click')), 'no click events in timings.json');
    // Captions follow the crossfades: scene-02 starts where the title card and scene-01 end, less their overlaps.
    const vtt = fs.readFileSync(path.join(polished, 'captions.vtt'), 'utf8');
    const m = vtt.match(/^scene-02\r?\n(\d\d:\d\d:\d\d\.\d{3}) -->/m);
    assert.ok(m, vtt);
    const want = (lengths[0] - XFADE) + (lengths[1] - XFADE);
    assert.ok(Math.abs(vttTime(m[1]) - want) <= 0.1, `scene-02 cue at ${m[1]}, expected ${want.toFixed(3)}s`);
    assert.doesNotMatch(vtt, /^card-/m);
  });

  test('--look plain: no chapters, the legacy length', async () => {
    const out = path.join(dir, 'plain');
    // plain is the single encode by default; the legacy pipeline keeps a segment per scene to add up.
    const r = await runCli(['run', tourFile, '--look', 'plain', '--legacy-render', '--keep-intermediates', '--speech', 'silent', '--out', out]);
    assert.equal(r.code, 0, r.out);
    const video = findVideo(out);
    assert.equal((await probe(video, ['-show_chapters'])).chapters.length, 0);
    let total = 0;
    for (const id of ['scene-01', 'scene-02', 'scene-03']) total += await seconds(path.join(out, `${id}.mp4`));
    assert.ok(Math.abs(await seconds(video) - total) <= 0.3);
    assert.ok(!fs.existsSync(path.join(out, 'card-title.mkv')));
  });

  test('--reuse after changing only the frame records nothing again', async () => {
    assert.ok(polished, 'needs the polished run');
    writeTour(dir, { frame: false });
    const out = path.join(dir, 'reused');
    const r = await runCli(['run', tourFile, '--reuse', polished, '--look', 'polished', '--speech', 'silent', '--out', out]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /reuse: no browser scene changed/);
    assert.ok(!fs.existsSync(path.join(out, 'recording.mp4')) && !fs.existsSync(path.join(out, 'recording.webm')), 'it recorded again');
    assert.ok(findVideo(out));
  });
});
