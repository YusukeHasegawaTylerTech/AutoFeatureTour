// `aft make`: a ticket (a Jira key or URL, a story file, stdin or --text) to a finished, passing video with nobody
// at the keyboard, and `aft heal`: the targets a run healed, written back into its tour.
//
//   aft make <KEY|jira url|story file|-> [--text "<story>"] [--app <url>] [--platform p] [--target env] [--role r]
//            [--publish] [--rounds 4] [--max-turns 6] [--look …] [--audience …] [--size …] [--speech …] [--voice …]
//   aft heal <run folder> [--apply]
//
// The pipeline (make.json, schema aft-make/1, is written at every phase change, so the UI and an agent can follow it):
//   intake     the story (src/stories.mjs readStoryInput): story.json, story.md, story/attachments/
//   platform   the platform it belongs to (resolvePlatform: platform.json "projects", an environment at --app, or a
//              new one scaffolded from --app); production environments are refused
//   login      only when the app wants a sign-in and no saved login exists: `aft login --manual` once, headed (the
//              only interactive moment); with no terminal to sign in from it stops (LOGIN, exit 6) with the command
//   exploring  a conversation (src/converse.mjs) whose questions are answered by rules (src/autopilot.mjs)
//   repairing  validate → suggest-fix → try on the stage → apply, within a round budget; never weakens a check
//   recording  passed: `aft run <run>/tour.json` into a run folder of its own; blocked: blocked.tour.json (slides only:
//              what failed, the screenshot, the criteria) recorded the same way
//   publishing only with --publish: a comment on the issue (verdict, criteria, the video or a signed link)
//   done | blocked | failed
// Rendering never depends on an LLM: Claude only writes the tour (a file in the run folder a person can review).

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { missingCredentials } from './declarative.mjs';
import { inventoryFor, parseStory } from './plan.mjs';
import { saveConversation, writeDraft } from './converse.mjs';
import { schemaRef } from './schema.mjs';
import { findVideo } from './util.mjs';

export const MAKE_SCHEMA = 'aft-make/1';
export const PHASES = ['intake', 'platform', 'login', 'exploring', 'repairing', 'recording', 'publishing', 'done', 'blocked', 'failed'];
/** Flags passed on to `aft run` only when given (B: --look, V: --audience, C: --size; the voice). */
export const PASS_THROUGH = ['look', 'audience', 'size', 'speech', 'voice'];
const KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli.mjs');

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const kebab = k => k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);
const safeName = s => String(s).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'story';

/** A blocker's class as an exit class: a check that failed (4), the app (5), else the script isn't ready (2). */
export const blockerClass = b => ({ criterion: 'criterion', app: 'app', script: 'script', blocked: 'script' })[b?.class] ?? 'script';

/** The flags for `aft run` that make passes on: only those given. */
export function passThrough(args) {
  const out = [];
  for (const k of PASS_THROUGH) {
    const v = args[k];
    if (v === undefined || v === null || v === false || v === '') continue;
    out.push(`--${kebab(k)}`);
    if (v !== true) out.push(String(v));
  }
  return out;
}

export const recordArgv = (tourFile, args) => ['run', tourFile, ...passThrough(args)];

/** What `aft make` was given: { ref, text }. One of a positional (key, URL, file, '-') and --text. */
export function makeInput(args, UsageError = Error) {
  const ref = args._?.[1] !== undefined ? String(args._[1]) : null;
  if (args.text === true) throw new UsageError('--text needs the story text: aft make --text "APP-1 \\"Title\\" … Acceptance criteria: …"');
  const text = args.text !== undefined ? String(args.text) : null;
  if (ref && text !== null) throw new UsageError('give the story once: a key, a URL, a file or "-", or --text "<story>"');
  if (!ref && text === null) throw new UsageError('Usage: aft make <KEY|jira url|story file|-> [--text "<story>"] [--app <url>] [--platform p] [--target env] [--role r] [--publish] [--rounds 4] [--max-turns 6]');
  return { ref, text };
}

/** The run folder's name (out/<story id>/) before the story is read: the key, else the id in the text. */
export function storyName(parsed, text) {
  if (parsed.kind === 'jira') return parsed.key;
  let t = text;
  if (parsed.kind === 'file') { try { t = fs.readFileSync(parsed.file, 'utf8'); } catch { t = null; } }
  if (parsed.kind === 'text') t = parsed.text ?? text;
  return safeName((t && parseStory(t).id) || 'story');
}

/** make.json, written whole: to a temp name, renamed over the old one (a reader, the UI, sees one or the other). */
export function writeMake(dir, m) {
  m.updatedAt = new Date().toISOString();
  const f = path.join(dir, 'make.json'), tmp = `${f}.${process.pid}.tmp`, body = JSON.stringify(m, null, 2);
  fs.writeFileSync(tmp, body);
  // Windows: a reader (the UI polling it, a virus scanner) holding the old file makes the rename fail for a moment.
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, f); return; } catch (e) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      if (i >= 4) { fs.writeFileSync(f, body); fs.rmSync(tmp, { force: true }); return; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (i + 1));
    }
  }
}

const readAll = stream => new Promise((ok, bad) => {
  const parts = [];
  stream.on('data', c => parts.push(Buffer.from(c)));
  stream.on('end', () => ok(Buffer.concat(parts).toString('utf8')));
  stream.on('error', bad);
});

/** `aft <argv> --json` as a child process: { code, doc }. interactive: the terminal's stdin, its output on stderr, no --json. */
export function spawnCli(argv, { interactive = false, env = {}, cli = CLI } = {}) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [cli, ...argv, ...(interactive ? [] : ['--json'])], { windowsHide: true,
      env: { ...process.env, MSYS_NO_PATHCONV: '1', ...env }, stdio: interactive ? [0, 2, 2] : ['ignore', 'pipe', 'pipe'] });
    let out = '';
    if (!interactive) {
      p.stdout.on('data', d => { out += d; });
      p.stderr.on('data', d => process.stderr.write(d));
    }
    p.on('error', e => resolve({ code: 1, doc: null, error: e.message }));
    p.on('close', code => { let doc = null; try { doc = JSON.parse(out); } catch { /* none */ } resolve({ code: code ?? 1, doc }); });
  });
}

/** On the MCP HTTP server (AFT_MCP_PUBLIC_URL, set by aft_make): a signed link to the file, else null. */
async function signedLink(file) {
  const base = process.env.AFT_MCP_PUBLIC_URL, root = process.env.AFT_MCP_ROOT;
  if (!base || !root || !file) return null;
  const rel = path.relative(root, file).split(path.sep).join('/');
  if (!rel.startsWith('out/') || rel.startsWith('out/.mcp/')) return null;
  const { signer } = await import('./mcp-http.mjs');
  return signer(root, base).url(rel);
}

const here = f => new URL(f, import.meta.url).href;
async function load(h, name, file) {
  if (h.modules?.[name]) return h.modules[name];
  try { return await import(here(file)); } catch (e) { throw new Error(`aft ${name === 'heal' ? 'heal' : 'make'} needs src/${file.slice(2)} (${e.message.split('\n')[0]})`); }
}

/** The default environment of a platform folder (environments.json "default"), read as plain JSON. */
const defaultEnv = dir => readJson(path.join(dir ?? '', 'environments.json'))?.default ?? null;

/**
 * A sign-in the app needs: a saved login that exists is used; login steps with their credentials sign in by
 * themselves during the run; else `aft login --manual` once, in a headed window (a platform with no login.json gets
 * one with a role and no steps, so runs load the login saved by hand). No terminal: LOGIN with the command to run.
 */
async function ensureLogin({ plat, env, args, h, Failure }) {
  const appArgs = { platform: plat.name, target: env ?? undefined, role: args.role };
  let app = h.appSettings(appArgs);
  if (!app?.cfg?.login) {
    const file = path.join(plat.dir, 'login.json');
    fs.writeFileSync(file, JSON.stringify({ $schema: schemaRef(plat.dir, 'login'), comment: 'Written by aft make: the app wants a sign-in. No steps: sign in by hand once (aft login --platform <name> --manual); add steps and {env:…} credentials to let runs renew it themselves.',
      default: 'user', roles: { user: { steps: [] } } }, null, 2) + '\n');
    h.log(`${plat.name}: no login.json, wrote one (role "user", signed in by hand): ${file}`);
    app = h.appSettings(appArgs);
  }
  const saved = app.authFile(app.cfg.login.role);
  if (fs.existsSync(saved)) return { saved, how: 'saved' };
  if (app.cfg.login.steps?.length && !missingCredentials(app.cfg.login.steps).length) return { saved, how: 'steps' };
  const cmd = `aft login --platform ${plat.name}${env ? ` --target ${env}` : ''}${args.role ? ` --role ${args.role}` : ''} --manual`;
  const interactive = h.interactive ?? (process.stdin.isTTY && !process.env.AFT_MCP_USER);
  if (!interactive) throw new Failure('login', `${plat.name} needs a sign-in and has no saved login: run  ${cmd}  once (a browser opens: sign in, then press Enter), then aft make again`);
  h.log(`${plat.name}: signing in by hand, once: a browser window opens; sign in there, then press Enter here`);
  const r = await (h.spawnCli ?? spawnCli)(cmd.split(' ').slice(1), { interactive: true });
  if (r.code !== 0 || !fs.existsSync(saved)) throw new Failure('login', `signing in by hand didn't save a login (${saved}): run  ${cmd}  and try again`);
  return { saved, how: 'manual' };
}

/**
 * `aft make`. helpers (from src/cli.mjs): withRun, conversationDeps, commands, appSettings, toolRoot, log,
 * UsageError, Failure, PRODUCTION, json, envOf, discoverApp(runDir, args), platformParts(app); for tests also
 * modules { stories, autopilot }, spawnCli, stdin, env, interactive.
 */
export async function runMake(args, h) {
  const { UsageError, Failure, PRODUCTION, log } = h;
  const { ref, text } = makeInput(args, UsageError);
  const target = (h.envOf ?? (a => a.target ?? a.env))(args);
  const refuse = env => { if (env && PRODUCTION.test(env)) throw new UsageError(`aft make runs the app for real (it clicks, types and creates data): not on "${env}"; use a local or test environment`); };
  refuse(target);
  const stories = await load(h, 'stories', './stories.mjs');
  const autopilot = await load(h, 'autopilot', './autopilot.mjs');
  const env0 = h.env ?? process.env;
  const parsed = ref ? stories.parseRef(ref) : { kind: 'text', text };
  const stdinText = parsed.kind === 'stdin' ? await readAll(h.stdin ?? process.stdin) : null;
  let jira = null;
  if (args.publish) {
    try { jira = stories.jiraConfig(env0); } catch (e) { throw new UsageError(`--publish posts to the Jira issue: ${e.message}`); }
  }
  const name = storyName(parsed, stdinText);
  const rounds = Number(args.rounds ?? 4), maxTurns = Number(args.maxTurns ?? 6);
  const run = h.spawnCli ?? spawnCli;

  return h.withRun(name, args, 'make', async runDir => {
    (h.stderr ?? process.stderr).write(`make: run folder ${runDir}\n`);
    const m = { schema: MAKE_SCHEMA, ref: ref ?? '--text', story: null, platform: null, env: null, phase: 'intake', round: 0, rounds, turn: 0,
      message: 'reading the story', startedAt: new Date().toISOString(), updatedAt: null, result: null };
    const set = patch => { Object.assign(m, patch); writeMake(runDir, m); h.onPhase?.(structuredClone(m)); };
    set({});
    let conv = null, deps = null;
    try {
      // 1. The story.
      let story;
      try {
        story = await stories.readStoryInput(parsed.kind === 'text' ? null : ref, { text: text ?? undefined, env: env0, dir: runDir,
          ...(stdinText !== null ? { stdin: Readable.from([stdinText]) } : {}), ...(h.fetch ? { fetch: h.fetch } : {}) });
      } catch (e) { throw e.usage ? new UsageError(e.message) : e; }
      const key = story.source?.key ?? (KEY.test(story.id ?? '') ? story.id : null);
      if (args.publish && !key) throw new UsageError('--publish posts to a Jira issue: give its key or URL (this story has no issue key)');
      set({ story: { id: story.id ?? null, title: story.title ?? null, criteria: story.acceptanceCriteria ?? [] }, phase: 'platform', message: 'finding the app\'s platform' });

      // 2–3. The platform; never production.
      const plat = await stories.resolvePlatform({ toolRoot: h.toolRoot, story, app: args.app, platform: args.platform, env: target });
      const env = plat.env ?? target ?? defaultEnv(plat.dir);
      refuse(env);
      set({ platform: plat.name, env, message: `platform ${plat.name} (${plat.reason}${plat.created ? ', created' : ''})${env ? `, environment ${env}` : ''}` });
      const appArgs = { ...args, platform: plat.name, target: env ?? undefined };

      // 4. A sign-in, once.
      if (plat.needsLogin) {
        set({ phase: 'login', message: 'the app wants a sign-in' });
        const l = await ensureLogin({ plat, env, args, h, Failure });
        set({ message: `sign-in: ${l.how}` });
      }

      // 5. The conversation, with policy in place of a person.
      set({ phase: 'exploring', message: 'exploring the app' });
      conv = Object.assign(autopilot.newAutopilotConversation({ story, platform: plat.name, env, role: args.role ?? null, style: args.style ?? null,
        stageName: `stage-make-${safeName(name).slice(0, 30)}-${path.basename(runDir).slice(-4)}`, limit: Number(args.probeBudget ?? 80) }),
      { name, ...(args.headed ? {} : { headless: true }) });
      writeDraft(runDir, conv);
      saveConversation(runDir, conv);
      const discovery = args.noDiscover ? null : await h.discoverApp?.(runDir, appArgs) ?? null;
      deps = { ...h.conversationDeps(runDir, conv, appArgs), rules: autopilot.AUTOPILOT_RULES,
        progress: p => set({ phase: p.phase === 'exploring' ? 'exploring' : 'repairing', ...(p.round != null ? { round: p.round } : {}), ...(p.rounds != null ? { rounds: p.rounds } : {}),
          ...(p.turn != null ? { turn: p.turn } : {}), message: p.message ?? m.message }) };
      const stage = await deps.stage.ensure();
      saveConversation(runDir, conv);
      const app = h.appSettings(appArgs);
      const start = { kind: 'start', story, style: args.style ?? null, platform: plat.name, env, role: conv.role, ...(h.platformParts?.(app) ?? {}),
        inventory: discovery ? inventoryFor(discovery) : [], stage: { state: stage?.state, reached: stage?.reached, url: stage?.url, error: stage?.error, warnings: stage?.warnings },
        ask: 'Plan one scene per acceptance criterion. Explore the live app to find each one\'s steps (snapshot, locate, tryStep) and write the steps that worked. No person is watching: questions are answered by rules.' };

      // 6. Explore, repair, finish.
      const result = await autopilot.autopilot(runDir, conv, deps, { rounds, maxTurns, start });
      saveConversation(runDir, conv);
      // The stage's probe data is undone before recording (finish ends it on a pass; a blocked run leaves it to us).
      try { if (deps.stage.alive?.()) await deps.stage.end({ keep: false }); } catch (e) { log(`ending the stage: ${e.message.split('\n')[0]}`); }

      // 7. Record into a run folder of its own.
      const out = { state: result.state, verdict: null, video: null, recordRun: null, tour: result.tour ?? path.join(runDir, 'tour.json'), repair: result.repair ?? path.join(runDir, 'repair.json'),
        assumptions: result.assumptions ?? [], blocker: result.blocker ?? null, published: null };
      let rec = null, report = null;
      if (result.state === 'passed' || result.state === 'blocked') {
        let file = out.tour;
        if (result.state === 'blocked') {
          file = path.join(runDir, 'blocked.tour.json');
          fs.writeFileSync(file, JSON.stringify(autopilot.blockedTour(result, { story, platform: plat.name, dir: runDir }), null, 2) + '\n');
          out.blockedTour = file;
        }
        set({ phase: 'recording', message: result.state === 'passed' ? 'recording the video' : 'recording the blocked video (slides: what failed)' });
        rec = await run(recordArgv(file, args));
        out.recordRun = rec.doc?.runDir ?? null;
        out.video = rec.doc?.data?.video ?? (out.recordRun ? findVideo(out.recordRun, 'mp4') : null);
        report = out.recordRun ? readJson(path.join(out.recordRun, 'report.json')) : null;
        const val = result.blocker?.validation ? readJson(path.join(result.blocker.validation, 'validation.json')) : null;
        out.verdict = result.state === 'passed' ? report?.review?.verdict ?? (rec.code === 0 ? 'passed' : 'failed') : val?.review?.verdict ?? 'failed';
        if (rec.code !== 0) { out.state = 'failed'; out.recordError = rec.doc?.error?.message ?? `aft run exited with ${rec.code}`; out.recordClass = rec.doc?.class ?? 'error'; }
      }

      // 8. Publish: only with --publish.
      if (args.publish && rec?.code === 0) {
        set({ phase: 'publishing', message: `posting to ${key}` });
        const blockedReport = result.state === 'blocked' && result.blocker?.validation
          ? readJson(path.join(result.blocker.validation, 'report.json')) ?? readJson(path.join(result.blocker.validation, 'validation.json')) : null;
        const link = await signedLink(out.video);
        out.published = await stories.publish({ key, config: jira, fetch: h.fetch ?? stories.fakeOrGlobalFetch(), report: blockedReport ?? report, video: out.video, ...(link ? { link } : {}) });
      }

      // 9. The outcome.
      const phase = out.state === 'passed' ? 'done' : out.state === 'blocked' ? 'blocked' : 'failed';
      set({ phase, result: out, message: out.state === 'passed' ? `passed: ${out.video}` : out.state === 'blocked' ? `blocked (${out.blocker?.class ?? '?'})${out.blocker?.scene ? ` at ${out.blocker.scene} step ${out.blocker.step ?? '-'}` : ''}: ${[out.blocker?.error, out.blocker?.reason].filter(Boolean).join(' · ')} (blocked video: ${out.video ?? 'none'})`
        : `failed: ${out.recordError ?? out.blocker?.error ?? 'the autopilot did not finish'}` });
      if (!h.json) printMake(m, out);
      if (out.state === 'passed') return out;
      const cls = out.state === 'blocked' ? blockerClass(out.blocker) : out.recordClass ?? (out.blocker ? blockerClass(out.blocker) : 'error');
      throw new Failure(cls, m.message, { data: { runDir, ...out }, makeDone: true });
    } catch (e) {
      if (!e.makeDone) set({ phase: 'failed', message: e.message.split('\n')[0], result: m.result ?? { state: 'failed', error: e.message.split('\n')[0] } });
      if (deps?.stage?.alive?.()) await deps.stage.end({ keep: false }).catch(() => {});
      throw e;
    }
  });
}

function printMake(m, out) {
  console.log(`\n${m.story?.id ?? 'story'}: ${out.state}${out.verdict ? ` (${out.verdict})` : ''}`);
  if (out.video) console.log(`  video:  ${out.video}`);
  if (out.recordRun) console.log(`  run:    ${out.recordRun}`);
  console.log(`  tour:   ${out.tour}`);
  for (const a of out.assumptions ?? []) console.log(`  assumed ${a.id} (${a.kind}): ${a.text} → ${a.answer}`);
  if (out.blocker) console.log(`  blocked: ${out.blocker.class} ${out.blocker.scene ?? ''} step ${out.blocker.step ?? '-'}: ${out.blocker.error ?? out.blocker.reason ?? ''}`);
  if (out.published) console.log(`  posted: ${out.published.url ?? out.published.commentId}`);
}

/** `aft heal <run> [--apply]`: the targets a run healed (src/heal.mjs), and with --apply, written into its tour. */
export async function runHeal(args, h) {
  const dir = args._?.[1];
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new h.UsageError('Usage: aft heal <run folder> [--apply]  (a run or validate folder whose report has healed targets)');
  const heal = await load(h, 'heal', './heal.mjs');
  const runDir = path.resolve(dir);
  const r = args.apply ? await heal.applyHeals(runDir, { write: true }) : await heal.healPlan(runDir);
  if (!h.json) {
    const heals = r.heals ?? [];
    if (!heals.length) console.log(`no healed targets in ${runDir}`);
    for (const x of heals) {
      const where = `${x.scene} step ${x.scriptStep ?? x.step}`;
      const what = `${JSON.stringify(x.from)} → ${JSON.stringify(x.to)} (${x.via})`;
      console.log(`${x.applicable ? '✔' : '·'} ${where}: ${what}${x.fragment ? `  in fragment ${x.fragment}: edit that fragment` : ''}${!x.applicable && x.reason ? `  (${x.reason})` : ''}`);
    }
    if (args.apply) console.log(`applied ${r.applied?.length ?? r.applied ?? 0}, skipped ${r.skipped?.length ?? r.skipped ?? 0}: ${r.tourFile}`);
    else if (heals.some(x => x.applicable)) console.log(`next: aft heal "${runDir}" --apply  writes them into ${r.tourFile}`);
  }
  return r;
}
