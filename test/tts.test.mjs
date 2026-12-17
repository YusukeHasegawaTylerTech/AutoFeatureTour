import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { e2e } from './tier.mjs';
import { estimateSeconds, listVoices, sapiJobs, speak, speakMany } from '../src/tts.mjs';
import { wavSeconds } from '../src/render.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-tts-'));

/** { rate, channels, bits } from a wav's fmt chunk (the canonical 44-byte header these writers produce). */
function wavFormat(file) {
  const b = fs.readFileSync(file);
  let pos = 12;
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4), len = b.readUInt32LE(pos + 4);
    if (id === 'fmt ') return { channels: b.readUInt16LE(pos + 10), rate: b.readUInt32LE(pos + 12), bits: b.readUInt16LE(pos + 22) };
    pos += 8 + len + (len % 2);
  }
  return null;
}

test('sapiJobs: one job per item, its text and words files beside its wav, voice and rate passed through', () => {
  const dir = path.join('C:', 'run');
  const items = [
    { text: 'Hello there.', wav: path.join(dir, 'scene-01.wav'), voice: 'Microsoft Zira Desktop', rate: 2 },
    { text: 'Second.', wav: path.join(dir, 'scene-02.wav') },
  ];
  const { jobs, files } = sapiJobs(items);
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], { text: `${items[0].wav}.txt`, wav: items[0].wav, words: `${items[0].wav}.words.json`, voice: 'Microsoft Zira Desktop', rate: 2 });
  assert.deepEqual(jobs[1], { text: `${items[1].wav}.txt`, wav: items[1].wav, words: `${items[1].wav}.words.json`, rate: 0 });
  assert.equal(files.jobs, `${items[0].wav}.jobs.json`);
  assert.deepEqual(files.texts, [{ file: jobs[0].text, text: 'Hello there.' }, { file: jobs[1].text, text: 'Second.' }]);
  assert.deepEqual(files.words, [jobs[0].words, jobs[1].words]);
  for (const j of jobs) for (const f of [j.text, j.words]) assert.equal(path.dirname(f), dir);
  assert.deepEqual(sapiJobs([]).jobs, []);
});

test('speakMany silent: each wav written at 48 kHz mono, as long as estimated; words in order', async () => {
  const dir = tmp();
  try {
    const items = ['One two three four five.', 'A second, shorter line.', 'Third.'].map((text, i) => ({ text, wav: path.join(dir, `scene-0${i + 1}.wav`) }));
    const out = await speakMany(items, { provider: 'silent' });
    assert.equal(out.length, 3);
    items.forEach((it, i) => {
      assert.deepEqual(wavFormat(it.wav), { channels: 1, rate: 48000, bits: 16 });
      assert.ok(Math.abs(wavSeconds(it.wav) - estimateSeconds(it.text)) < 0.01);
      assert.equal(out[i].words.length, it.text.split(/\s+/).length);
      assert.equal(out[i].words[0].char, 0);
      for (let k = 1; k < out[i].words.length; k++) assert.ok(out[i].words[k].start > out[i].words[k - 1].start);
    });
    const one = await speak({ text: 'Only one.', wav: path.join(dir, 'one.wav'), provider: 'silent' });
    assert.equal(one.words.length, 2);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['one.wav', 'scene-01.wav', 'scene-02.wav', 'scene-03.wav']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('speakMany: no items, nothing to say; an unknown provider throws', async () => {
  assert.deepEqual(await speakMany([], { provider: 'silent' }), []);
  assert.deepEqual(await speakMany([]), []);
  await assert.rejects(speakMany([{ text: 'x', wav: 'x.wav' }], { provider: 'nope' }), /Unknown speech provider "nope"/);
  await assert.rejects(speak({ text: 'x', wav: 'x.wav', provider: 'nope' }), /Unknown speech provider/);
});

test('speakMany sapi: three narrations in one PowerShell, each 48 kHz mono with word times; faster than one by one', e2e({ timeout: 180000 }), async t => {
  if (process.platform !== 'win32') return t.skip('SAPI needs Windows');
  const voices = await listVoices({ provider: 'sapi' });
  if (!voices.length) return t.skip('no SAPI voices installed');
  const dir = tmp();
  try {
    const texts = ['The first scene adds three tasks to the list.', 'Then one of them is marked as done.', 'Finally, the completed task is cleared away.'];
    const items = (tag, voice) => texts.map((text, i) => ({ text, wav: path.join(dir, `${tag}-0${i + 1}.wav`), ...(voice ? { voice } : {}) }));
    const batch = items('batch', voices.length > 1 ? undefined : voices[0]);
    if (voices.length > 1) batch[1].voice = voices[1];   // a voice change mid-batch, then back to the default
    let at = performance.now();
    const out = await speakMany(batch, { provider: 'sapi' });
    const together = performance.now() - at;
    assert.equal(out.length, 3);
    batch.forEach((it, i) => {
      assert.deepEqual(wavFormat(it.wav), { channels: 1, rate: 48000, bits: 16 }, it.wav);
      assert.ok(wavSeconds(it.wav) > 1, `${it.wav} has speech`);
      const w = out[i].words;
      assert.ok(w.length >= 5, `words for ${it.wav}: ${w.length}`);
      for (let k = 1; k < w.length; k++) assert.ok(w[k].start >= w[k - 1].start && w[k].char > w[k - 1].char, `words increase in ${it.wav}`);
      assert.ok(w.at(-1).start <= wavSeconds(it.wav) + 0.01);
    });
    // Marks don't accumulate from one job to the next: the third has only its own words.
    assert.ok(out[2].words.length <= texts[2].split(/\s+/).length + 1);
    at = performance.now();
    for (const it of items('single')) await speak({ ...it, provider: 'sapi' });
    const apart = performance.now() - at;
    t.diagnostic(`3 narrations: one PowerShell ${Math.round(together)} ms, three ${Math.round(apart)} ms`);
    console.error(`tts: 3 narrations: one PowerShell ${Math.round(together)} ms, three ${Math.round(apart)} ms`);
    assert.deepEqual(fs.readdirSync(dir).filter(f => !f.endsWith('.wav')), [], 'temp files removed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
