import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { wavSeconds, writeSilentWav } from './render.mjs';
import { run } from './util.mjs';
import { homeRoot } from './home.mjs';

// Speech providers:
//   sapi    local Windows voices (default on Windows)
//   piper   local neural voices (Piper, https://github.com/OHF-Voice/piper1-gpl): free, offline, any OS; a Python
//           package and voice models in models/piper/ (aft voices --install-piper), see piperPaths()
//   silent  a silent track as long as the narration would take to say (default elsewhere); captions carry the words
// A cloud voice would slot in here.
export const PROVIDERS = ['sapi', 'piper', 'silent'];
const here = path.dirname(fileURLToPath(import.meta.url));
const sapi = path.join(here, 'tts-sapi.ps1');
const ps = args => run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', sapi, ...args], { capture: true });

export const defaultProvider = () => (process.platform === 'win32' ? 'sapi' : 'silent');

/** Seconds a narrator takes to say text (about 150 words a minute), used for the silent provider. */
export const estimateSeconds = text => Math.max(2, text.split(/\s+/).filter(Boolean).length / 2.5);

/**
 * Says text into wav. Returns { words: [{ start, char, length }] }: when each word starts (seconds into the wav) and
 * where it is in text, for captions that follow the voice. One narration: speakMany([item])[0].
 */
export async function speak({ provider, ...item }) {
  return (await speakMany([item], provider ? { provider } : {}))[0];
}

/**
 * The jobs file tts-sapi.ps1 -Jobs reads, for items [{ text, wav, voice, rate }]: jobs [{ text (the .txt file), wav,
 * words, voice, rate }] and files { jobs, texts: [{ file, text }], words: [] }, each beside its own wav (inside the
 * run's folder), the jobs file beside the first one. Pure: writes nothing.
 */
export function sapiJobs(items) {
  const jobs = items.map(({ wav, voice, rate }) => ({
    text: `${wav}.txt`, wav, words: `${wav}.words.json`, ...(voice ? { voice } : {}), rate: Number(rate) || 0 }));
  return {
    jobs,
    files: {
      jobs: items.length ? `${items[0].wav}.jobs.json` : null,
      texts: items.map((it, i) => ({ file: jobs[i].text, text: it.text })),
      words: jobs.map(j => j.words),
    },
  };
}

/**
 * Says each item ({ text, wav, voice, rate }) into its wav; results ({ words }) in the same order. SAPI: one
 * PowerShell for all of them, each wav written as 48 kHz 16-bit mono directly, and its word times (SAPI reports
 * them). Piper: one after another through the helper, at the voice's own sample rate. Silent: 48 kHz silence as long
 * as the narration would take, the words spread over it by length, with a pause after punctuation. A wav may come at
 * any sample rate: its consumers (wavSeconds, the encode) read it from the header.
 */
export async function speakMany(items, { provider = defaultProvider() } = {}) {
  if (!PROVIDERS.includes(provider)) throw new Error(`Unknown speech provider "${provider}" (${PROVIDERS.join(', ')})`);
  if (!items?.length) return [];
  if (provider === 'silent') {
    return items.map(({ text, wav }) => {
      const seconds = estimateSeconds(text);
      writeSilentWav(wav, seconds);
      return { words: estimateWords(text, seconds) };
    });
  }
  if (provider === 'piper') {
    const out = [];
    for (const item of items) out.push(await speakPiper(item));
    return out;
  }
  if (process.platform !== 'win32') throw new Error('The sapi speech provider needs Windows; use --speech silent');
  const { jobs, files } = sapiJobs(items);
  try {
    for (const t of files.texts) fs.writeFileSync(t.file, t.text, 'utf8');
    fs.writeFileSync(files.jobs, JSON.stringify(jobs), 'utf8');
    await ps(['-Jobs', files.jobs]);
    return items.map(({ text, wav }, i) => {
      let said = null;
      try { said = JSON.parse(fs.readFileSync(jobs[i].words, 'utf8').replace(/^\uFEFF/, '')); } catch { /* no word times: captions spread the words evenly */ }
      return { words: sapiWords(text, said, wavSeconds(wav) ?? 0) };
    });
  } finally {
    for (const f of [files.jobs, ...files.texts.map(t => t.file), ...files.words]) fs.rmSync(f, { force: true });
  }
}

/**
 * SAPI's word events ({ end, marks: [{ t, c, n }] }, src/tts-sapi.ps1) → [{ start, char, length }] in text and in seconds
 * of the wav (seconds long). Its times run fast by a voice-dependent factor: the bookmark at the end of the text
 * ("end") is where the wav ends. Its character positions are offset by the SSML header: the first word is where the
 * text's first letter or digit is. A word said in parts ("80 percent" for "80%") repeats; the first is kept.
 */
export function sapiWords(text, said, seconds) {
  const marks = (said?.marks ?? []).filter(m => Number.isFinite(m?.t) && Number.isFinite(m?.c));
  if (!marks.length) return [];
  const scale = said.end > 0 && seconds > 0 ? seconds / said.end : 1;
  const offset = marks[0].c - Math.max(0, text.search(/[\p{L}\p{N}]/u));
  const words = [];
  for (const m of marks) {
    const char = m.c - offset;
    if (!words.some(w => w.char === char)) words.push({ start: +Math.min(seconds || Infinity, m.t * scale).toFixed(3), char, length: m.n });
  }
  return words;
}

/** Word start times spread over seconds by length (a sentence or clause end counts as a few extra characters). */
export function estimateWords(text, seconds) {
  const words = [...text.matchAll(/\S+/g)].map(m => ({ char: m.index, length: m[0].length,
    weight: m[0].length + 1 + (/[.!?]["')\]]*$/.test(m[0]) ? 6 : /[,;:]$/.test(m[0]) ? 3 : 0) }));
  const total = words.reduce((a, w) => a + w.weight, 0) || 1;
  let at = 0;
  return words.map(w => { const start = (at / total) * seconds; at += w.weight; return { start: +start.toFixed(3), char: w.char, length: w.length }; });
}

let installed = null;
/** The installed voices: SAPI names ([] where there is no SAPI), or with provider "piper" the voice models' names. */
export async function listVoices({ provider = defaultProvider() } = {}) {
  if (provider === 'piper') return piperVoices();
  if (process.platform !== 'win32') return [];
  installed ??= (await ps(['-List'])).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return installed;
}

/**
 * A voice as written ("Zira", "microsoft david", the full name) → the installed voice's name. Exact match first, then
 * case-insensitive, then a unique substring. Throws, listing the installed voices, when none or several match.
 */
export async function resolveVoice(name, { provider = defaultProvider() } = {}) {
  if (provider === 'piper' && !name) return piperVoices()[0];
  if (!name || (provider !== 'sapi' && provider !== 'piper')) return name || undefined;
  const voices = await listVoices({ provider });
  const want = String(name).trim().toLowerCase();
  const hit = voices.find(v => v === name) ?? voices.find(v => v.toLowerCase() === want);
  if (hit) return hit;
  const some = voices.filter(v => v.toLowerCase().includes(want));
  if (some.length === 1) return some[0];
  const none = provider === 'piper' ? `none in ${piperPaths().voices} (aft voices --install-piper)` : 'none (add one in Windows Settings > Time & language > Speech)';
  const list = voices.length ? voices.map(v => `"${v}"`).join(', ') : none;
  throw new Error(some.length ? `voice "${name}" matches several voices: ${some.map(v => `"${v}"`).join(', ')}; be more specific`
    : `no ${provider === 'piper' ? 'Piper ' : ''}voice "${name}" is installed (installed: ${list}). aft voices${provider === 'piper' ? ' --speech piper' : ''} lists them; --speech silent needs none`);
}

// ---- Which voice says a scene ----------------------------------------------------------------------------------
// First match wins: the scene's "voice", --voice, the audience's voice, the tour's (or else its platform's) voice,
// the system default. Any of them may name a role ("@customer"), looked up in the voice roles: platform.json
// "voices" < the tour's "voices" < the audience's "voices" < --voice-for narrator=Jenny,customer=Guy.

const ROLE_ENTRY = /^([A-Za-z][\w-]*)\s*=\s*(\S.*)$/;

/** --voice-for 'narrator=Jenny,customer=Guy' → { narrator: 'Jenny', customer: 'Guy' }; an object is returned as is. */
export function parseVoiceRoles(spec) {
  if (spec == null || spec === '') return {};
  if (typeof spec === 'object' && !Array.isArray(spec)) return spec;
  if (spec === true) throw new Error('--voice-for needs role=voice pairs: --voice-for narrator=Jenny,customer=Guy');
  const out = {};
  for (const entry of (Array.isArray(spec) ? spec : [spec]).flatMap(s => String(s).split(',')).map(s => s.trim()).filter(Boolean)) {
    const m = ROLE_ENTRY.exec(entry);
    if (!m) throw new Error(`--voice-for: "${entry}" isn't role=voice (e.g. --voice-for narrator=Jenny,customer=Guy)`);
    out[m[1]] = m[2].trim();
  }
  return out;
}

/** The voice roles in force: platform < tour < audience < --voice-for. */
export const voiceRoles = ({ platform, tour, audience, cli } = {}) => ({ ...(platform ?? {}), ...(tour ?? {}), ...(audience ?? {}), ...(cli ?? {}) });

const given = v => (v == null || v === '' ? undefined : v);

/** The voice (as written, not yet resolved to an installed one) that says a scene; undefined: the system default. */
export function voiceFor({ scene, cli, audience, tour, roles } = {}) {
  const v = given(scene?.voice) ?? (cli === 'silent' ? undefined : given(cli)) ?? given(audience?.voice) ?? given(tour);
  if (typeof v !== 'string' || !v.startsWith('@')) return v;
  const role = v.slice(1);
  const known = Object.keys(roles ?? {});
  const hit = roles?.[role];
  if (hit == null || hit === '') throw new Error(`voice "${v}": no voice role "${role}" (roles: ${known.join(', ') || 'none'}; --voice-for ${role}=<voice>)`);
  if (String(hit).startsWith('@')) throw new Error(`voice "${v}": the role "${role}" is "${hit}", another role; a role names a voice (--voice-for ${role}=<voice>)`);
  return hit;
}

/** The speaking rate (-10 … 10) for a scene: the scene's, --rate, the audience's, the tour's (or platform's), 0. */
export const rateFor = ({ scene, cli, audience, tour } = {}) => Number(scene?.rate ?? cli ?? audience?.rate ?? tour ?? 0);

// ---- Piper -----------------------------------------------------------------------------------------------------

const toolRoot = homeRoot;   // models/piper is data: it lives beside platforms/ and out/
const piperScript = path.join(here, 'tts-piper.py');

/**
 * Where Piper lives: models/piper/.venv (its Python, with piper-tts and onnx) and models/piper/voices (<name>.onnx +
 * <name>.onnx.json, as `python -m piper.download_voices` writes them). models/ is git-ignored. AFT_PIPER_PYTHON and
 * AFT_PIPER_VOICES point elsewhere (a Python that already has piper-tts, a shared voices folder).
 */
export function piperPaths() {
  const home = path.join(toolRoot, 'models', 'piper');
  const venv = path.join(home, '.venv');
  const python = process.env.AFT_PIPER_PYTHON
    || (process.platform === 'win32' ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python'));
  return { home, venv, python, voices: process.env.AFT_PIPER_VOICES || path.join(home, 'voices') };
}

/** The Piper voice models in the voices folder, by name ("en_US-ljspeech-high"), sorted. */
export function piperVoices() {
  const dir = piperPaths().voices;
  try {
    return fs.readdirSync(dir).filter(f => f.endsWith('.onnx') && fs.existsSync(path.join(dir, `${f}.json`))).map(f => f.slice(0, -5)).sort();
  } catch { return []; }
}

/** SAPI's rate (-10 slow … 10 fast) as a speed for Piper: about 3× either way at the ends, as SAPI does. */
export const piperSpeed = rate => +(3 ** (Math.max(-10, Math.min(10, Number(rate) || 0)) / 10)).toFixed(3);

let piper = null; // { proc, ask(request) → answer }, one per process, started on the first scene

function startPiper() {
  const { python } = piperPaths();
  if (!fs.existsSync(python) && !process.env.AFT_PIPER_PYTHON) {
    throw new Error(`Piper speech provider: no Python at ${python}; run aft voices --install-piper (or set AFT_PIPER_PYTHON), or use --speech silent`);
  }
  const proc = spawn(python, ['-I', piperScript], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = [];
  let stderr = '', dead = null;
  proc.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
  const fail = e => { dead = e; while (waiting.length) waiting.shift().reject(e); piper = null; };
  proc.on('error', e => fail(new Error(`Piper speech provider: couldn't start ${python}: ${e.message}`)));
  proc.on('exit', code => fail(new Error(`Piper speech provider (tts-piper.py) exited with ${code}${stderr.trim() ? `: ${stderr.trim().split(/\r?\n/).slice(-3).join(' | ')}` : ''}`)));
  // Keeps the CLI alive only while an answer is awaited: idle, it never does, and when the CLI exits stdin closes and
  // the helper ends.
  const hold = on => { for (const s of [proc, proc.stdin, proc.stdout, proc.stderr]) (on ? s.ref : s.unref)?.call(s); };
  readline.createInterface({ input: proc.stdout }).on('line', line => {
    let answer;
    try { answer = JSON.parse(line); } catch { return; } // not ours (a library printing)
    const w = waiting.shift();
    if (!w) return;
    if (!waiting.length) hold(false);
    if (answer.ok) w.resolve(answer); else w.reject(new Error(`Piper speech provider: ${answer.error}`));
  });
  const ready = new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  let chain = ready;
  const ask = request => {
    const answer = chain.then(() => new Promise((resolve, reject) => {
      if (dead) return reject(dead);
      waiting.push({ resolve, reject });
      hold(true);
      proc.stdin.write(`${JSON.stringify(request)}\n`);
    }));
    chain = answer.catch(() => {});
    return answer;
  };
  return { proc, ask };
}

async function speakPiper({ text, wav, voice, rate }) {
  const name = voice ?? piperVoices()[0];
  if (!name) throw new Error(`Piper speech provider: no voices in ${piperPaths().voices}; run aft voices --install-piper, or use --speech silent`);
  const model = path.join(piperPaths().voices, `${name}.onnx`);
  piper ??= startPiper();
  // Written where it belongs, at the voice's own rate (22.05 kHz for most): the encode resamples, so no ffmpeg here.
  // Into a temporary name first, so a failure never leaves a half-written wav where a finished one is expected.
  const native = `${wav}.voice.wav`;
  try {
    const said = await piper.ask({ model, text, wav: native, speed: piperSpeed(rate) });
    fs.renameSync(native, wav);
    return { words: piperWords(text, said) };
  } finally {
    fs.rmSync(native, { force: true });
  }
}

/** The text's words ({ char, length }), as estimateWords and the voices count them. */
const textWords = text => [...text.matchAll(/\S+/g)].map(m => ({ char: m.index, length: m[0].length }));

/** Sentences of text, roughly as Piper splits them (after . ! ? and closing quotes), each { start, text }. */
function sentences(text) {
  const out = [];
  const re = /[^]*?(?:[.!?]+["')\]]*(?=\s|$)|$)/g;
  for (const m of text.matchAll(re)) if (m[0].trim()) out.push({ start: m.index, text: m[0] });
  return out;
}

/**
 * tts-piper.py's answer ({ seconds, chunks: [{ start, end, words: [start…] }] }) → [{ start, char, length }]. Piper
 * names no text positions, only where each word it said starts, sentence by sentence. When it said as many words as
 * the text has, they pair one for one; else sentence by sentence where the sentences pair, a sentence whose words
 * don't pair being spread over its own time (as estimateWords does); else the whole text is spread over the wav.
 */
export function piperWords(text, said) {
  const chunks = said?.chunks ?? [];
  const words = textWords(text);
  const starts = chunks.flatMap(c => c.words ?? []);
  if (words.length && starts.length === words.length && chunks.every(c => c.words)) {
    return words.map((w, i) => ({ start: starts[i], ...w }));
  }
  const parts = sentences(text);
  if (chunks.length > 1 && parts.length === chunks.length) {
    return parts.flatMap((p, i) => {
      const c = chunks[i], own = textWords(p.text).map(w => ({ ...w, char: w.char + p.start }));
      if (c.words?.length === own.length) return own.map((w, j) => ({ start: c.words[j], ...w }));
      return estimateWords(p.text, c.end - c.start).map(w => ({ ...w, start: +(c.start + w.start).toFixed(3), char: w.char + p.start }));
    });
  }
  return estimateWords(text, said?.seconds ?? 0);
}

/**
 * Sets Piper up in models/piper: a Python virtual environment with piper-tts and onnx (onnx: the word times), then
 * the voices (names from https://huggingface.co/rhasspy/piper-voices). Skips whatever is already there.
 * Each voice has its own licence (its MODEL_CARD): check it before using a voice outside a demo.
 */
export async function installPiper({ voices = ['en_US-ljspeech-high'], log = console.error } = {}) {
  const p = piperPaths();
  if (!fs.existsSync(p.python)) {
    const base = process.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3', []], ['python', []]];
    let made = false;
    for (const [exe, pre] of base) {
      try { await run(exe, [...pre, '--version'], { capture: true }); } catch { continue; }
      log(`piper: creating ${p.venv} with ${exe}`);
      await run(exe, [...pre, '-m', 'venv', p.venv]);
      made = true;
      break;
    }
    if (!made) throw new Error('Piper needs Python 3.9+ (none found: py / python3 / python). Install it (winget install Python.Python.3.12), then run this again');
  }
  try { await run(p.python, ['-I', '-c', 'import piper, onnx'], { capture: true }); log('piper: piper-tts installed'); } catch {
    log('piper: installing piper-tts and onnx');
    await run(p.python, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q', 'piper-tts', 'onnx']);
  }
  fs.mkdirSync(p.voices, { recursive: true });
  const have = new Set(piperVoices());
  for (const v of voices) {
    if (have.has(v)) { log(`piper: voice ${v} installed`); continue; }
    log(`piper: downloading voice ${v}`);
    await run(p.python, ['-I', '-m', 'piper.download_voices', v, '--data-dir', p.voices]);
  }
  return { ...p, installed: piperVoices() };
}
