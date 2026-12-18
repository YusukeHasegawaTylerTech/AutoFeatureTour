#!/usr/bin/env node
// AutoFeatureTour CLI: story → script (editable tour.json) → validate → run (record) → post-process (narration,
// captions, video). Non-interactive unless you ask for it (login --manual, --headed).
//
//   aft generate --story <file|text> [--platform <name> | --base-url <url>] [--llm claude] [--style verification|demo|training] [--prompt ...]
//   aft validate <tour.json> | --script <tour.json>   dry run: checks every step resolves, nothing recorded
//   aft run      <tour.json|tour.mjs>                 record the video (render --record)
//   aft run      <tour.json> --audience sales[,engineering,…]   one video per audience (out/<name>-<audience>/<run>/)
//   aft run      <tour.json> --reuse [<run folder>]   take unchanged browser scenes' footage from an earlier run (default:
//                                                    the newest finished one); none changed: the browser isn't started;
//                                                    --record-again 3,5: record those scenes (and what follows) anyway
//   aft generate --story <file|text> --platform <name> --llm claude --converse [--target <env>] [--role <r>] [--no-discover] [--headless]
//                                                    a conversation: the agent explores the live app (on a stage), asks, you decide;
//                                                    exit 0 with data.state "waiting" (data.questions) or "done"
//   aft converse <run> [--say "…"] [--answer q3=Approve ...] | --record N [--after-step J] | --steps [--drop-last] | --stop
//                | --accept p1 | --reject p1 | --finish [--force] | --end [--keep]    continue it (no flag: its state)
//   aft all      --story <file|text> --base-url <url> [--llm claude]   generate → validate → run, one run folder
//   aft make     <KEY|jira url|story file|-> [--text "<story>"] [--app <url>] [--platform p] [--target env] [--role r]
//                [--publish] [--rounds 4] [--max-turns 6] [--look …] [--audience …] [--size …] [--speech …] [--voice …]
//                                                    ticket → video, nobody at the keyboard (src/make.mjs): the story (Jira:
//                                                    JIRA_BASE_URL / JIRA_EMAIL / JIRA_TOKEN), its platform (found, or made from
//                                                    --app), a conversation answered by rules, repair rounds, then aft run;
//                                                    blocked: a slides video of what failed (exit: its class); make.json
//                                                    (aft-make/1) at every phase; --publish: a comment on the issue
//   aft heal     <run folder> [--apply]              the targets a run healed (<tour>.locators.json); --apply writes them into the tour
//   aft render   <tour>  [--record]                   narration over slides, clips or title cards, or a recording
//   aft run|render|validate <tour.json> --bookends | --no-bookends   standard slides from the story around the tour: title +
//                                                    criteria first, results + closing last (default: the tour's or
//                                                    platform's "bookends"; generate --story turns it on, --no-bookends off)
//   aft slides   templates                           the standard slide templates (title, problem, criteria, screenshot,
//                                                    before-after, gallery, how-to, section, results, closing), their fields
//   aft slide    add <tour.json> --template <name> [--after N]   insert a template scene (after scene N as written; default:
//                                                    at the end, before a closing slide), filled in from the story
//     (slides filled in from the run's results, captures and stills are spoken and drawn after the browser scenes;
//      <run>/slides/<scene>.json is each slide as filled in)
//   aft generate --from <doc.md> [--llm claude] [--platform <name>] [--max-scenes 12]
//                                                    an explainer: a document's outline as narrated slide scenes (no app)
//   aft scratch  [<name>] [--from <doc.md> [--update] [--max-scenes n] | --from-tour <scratch name|tour>] [--pages] [--force]   one-off tours in scratch/<name>/ (git-ignored); no name: the list
//   aft discover <url>   [--max-pages 12]             crawl screens (used by generate/auto)
//   aft plan     <discovery.json|run folder> [--story ...] [--prompt ...] [--llm claude]
//   aft auto     <url> [--prompt ...]                 discover → plan → run, no story needed
//   aft export   <tour.json|run folder>             one self-contained <name>.aft.json (fragments inlined, files embedded, the last result)
//   aft import   <file.aft.json> --platform <name> [--name n] [--force]   into platforms/<name>/tours/ (lists missing fixtures)
//   aft suggest-fix <run folder> --finding "<id>" [--llm claude]   AI proposal for a failure (a step, or a story workaround); writes nothing to the tour
//   aft login    --platform <name> | <tour.json> [--target <env>] [--role <name>] [--manual]   save auth/<platform>/<env>/<role>.json
//   aft platform list | init <name> [--base-url <url>] [--no-login] | discover <name> | check <name>   onboard an app (AGENTS.md, Platforms)
//   aft schema   [tour|platform|environments|login|fragment|fixture]   print a definition file's JSON Schema (no type: the list);
//                                                    --write <folder>: a copy in <folder>/.aft-schemas/ for files outside the checkout
//   aft validate <platform.json|environments.json|login.json|fragment|fixture|tour> --schema-only   check a file against its schema
//   aft cleanup  [<run folder>] [--platform p] [--target env] [--tag <prefix>] [--older-than 2d] [--all] [--dry-run]
//                                                    finish the undo of runs that left data behind (crash, Ctrl+C, failed teardown);
//                                                    no run, --all, --platform or --tag: only lists them
//   aft reset    --platform <name> [--target <env>]  the environment's "reset" hooks (never a shared one); --reset on run/validate
//   aft batch    <tour.json | folder | glob>... [--target <env>] [--reset] [--validate-only] [--stop-on-fail] [--parallel N]
//                                                    several tours in order, one reset first; each in its own run folder;
//                                                    out/batch/<run>/batch.json (aft-batch/1) + batch.md; exit: the first failure's;
//                                                    --parallel N: up to N at once (tours that can't share data still take turns)
//   aft leases                                       what every aft process on this machine holds and waits for (data, app, login,
//                                                    run slots), and the services aft started
//   aft doctor   [--platform <name>]                  check this machine (+ platforms' requirements.mjs); exit 1 if missing
//   aft setup    [browser|ffmpeg] [--force]           download what doctor says is missing: Playwright's Chromium, ffmpeg (Windows:
//                                                    gyan.dev's essentials build, into <data>/tools/ffmpeg); no item: both
//   aft session  start|status|stop [--platform <name>] [--target <env>] [--role <r>] [--session <name>] [--headed]
//                                                    a warm, signed-in browser for the commands below (stop: only what it started)
//   aft stage    <tour.json|run folder> [--target <env>] [--as <role>] [--until-scene N [--step J] | --until-step N | --setup-only]
//                [--keep] [--redo [--force]] [--headless]   do / redo until here: the tour unrecorded up to that point,
//                                                    then the live app is handed off (headed browser, data in place)
//   aft stage    list | end <name> [--keep]          the live stages; end one (undo its data in reverse, or keep it)
//   aft snapshot [--url <path>] [--screenshot]        the page now: URL, title, ARIA snapshot, visible text
//   aft locate   "<target>"                           how a step target resolves: strategy, matches, visible, alternatives
//   aft try-step '<step | [steps]>' [--url <path>]    perform steps live (fragments too): result per step + ARIA after
//     (snapshot/locate/try-step use --session, or the only session for --platform, else a one-shot browser)
//   aft session  wait [<call id>] [--session <name>] [--timeout <s>]
//                                                    a session (or stage) call the CLI stopped waiting for keeps running:
//                                                    wait for it (no id: the running one, else the last) and print its
//                                                    result, same exit code; AFT_CALL_TIMEOUT=<s> caps a call's wait
//   aft ui       [--port 4777] [--no-open] [--root <checkout>]   the local web UI (ui/server.mjs; Ctrl+C stops it)
//   aft mcp      [--http [--host 127.0.0.1] [--port 4778] [--public-url <url>] [--tls-cert f --tls-key f] [--allow-code]]
//                                                    an MCP server (src/mcp.mjs): these commands as tools for an agent; stdio, or
//                                                    Streamable HTTP for a team (bearer tokens, signed file links, audit log)
//   aft mcp      token add <user> | list | revoke <user>   the HTTP server's tokens (.mcp-server/tokens.json, hashed)
//   aft findings <run folder> [--from <doc.md>]       (re)write <run>/findings/: the spike summary (findings.md, findings.json aft-findings/1)
//   aft voices   [--try <name>] [--speech piper]     the installed narrators (tour "voice", a scene's "voice", --voice; short names work)
//   aft voices   --try [<name>] [--audience a] [--rate n] [--say "text"] [--no-play]   speak a sample line (--say, else the
//                                                    audience's sample) in that voice and rate: out/voices/<run>/sample.wav,
//                                                    played on Windows unless --no-play or --json
//   aft audiences [--platform <name>] [<tour.json>]  who a video can be for: the built-ins (marketing, sales, engineering,
//                                                    training, support, exec) and the platform's / tour's own
//   aft retell   <tour.json> --audience a[,b] --llm claude [--scenes 2,3] [--force] [--model m]
//                                                    write each scene's narration for those audiences into the tour
//                                                    ("narrations", marked generated until reviewed); never touches steps
//   aft retell   <tour.json> --audience a[,b] --accept [--scenes 2,3]   mark the generated variants reviewed (plain strings)
//   aft voices   --install-piper [<voice>,…]         set up Piper (free local neural voices) in models/piper: a Python venv
//                                                    with piper-tts, and the voices (default en_US-ljspeech-high); then --speech piper
//   aft --list-voices | --help | --version
//
// Git Bash rewrites arguments that start with / (a path like #/case/1 or /orders) into Windows paths; aft refuses
// such arguments. Run with MSYS_NO_PATHCONV=1 (export it), or use PowerShell / cmd.
//
// --json: on every command, one JSON document on stdout ("schema": "aft-cli/1": command, ok, exitCode, class, runDir,
// data | error); all logs go to stderr. Without it, stdout is human-readable.
// Target selection: a tour names its platform (platforms/<name>/); --target <environment> (alias --env) and --role pick
// among the platform's; --base-url <url> or BASE_URL override the URL. --platform <name> for generate/discover/login. Other flags:
// --out <folder>, --name <run name>, --headed, --speech sapi|piper|silent, --voice, --voice-for role=voice[,…], --rate, --tail, --no-captions,
// --captions file|soft|burn|off, --caption-style classic|bold|outline|box, --highlight [word|karaoke|box|off],
// --chars-per-line N, --caption-lines N, --caption-words N (see "video.captions"),
// --on-error fail|skip, --allow-draft (record a script that still has unresolved/empty scenes), --no-trim (keep long
// waits in the video; see "video" in the tour/platform), --timeline [top|bottom] / --no-timeline [--timeline-include
// generate,validate,setup,run,render] (a bar of machine time against video time along an edge; timeline.json always).
// The final file: --size small|balanced|archive (720p CRF 26 for chat and email | 1080p CRF 23, the default | 1080p
// CRF 18, every frame), --codec h264|av1 (av1: SVT-AV1 if ffmpeg has it, else h264), mono 48 kHz AAC narration
// normalised to -16 LUFS ("video": { "size", "codec", "loudnorm" } in the tour or platform; the flag wins). One ffmpeg
// encode makes it (src/compose.mjs) and footage.mp4 beside it (what --reuse takes); --legacy-render: the old
// clip-per-scene pipeline (clips/, one more pass for burned captions). After a video is made, the run folder keeps
// only what is worth keeping: scene wavs, recording.webm, segments and clips/ go (--keep-intermediates keeps them).
// --trace on-failure|always|off: the Playwright trace only for a failed run (trace-failed.zip, the default), on every
// run (trace.zip), or never (the tour's or platform's "trace" otherwise). validate: steps after a blocking failure in a
// scene aren't run (validation.md "Not reached"); the next scene starts again from its "url".
// The look ("video.look"; AGENTS.md, Look): --look plain|polished (default plain, the single encode; AFT_LOOK sets it for every run):
// polished zooms in on the actions, draws the cursor with click ripples and key chips, frames the footage, crossfades
// between scenes, adds a title and an end card, normalises loudness and writes chapters; --no-zoom, --no-frame,
// --no-transitions, --no-cards turn parts off; --music <file> / --no-music for background music (ducked under the voice).
// Presentation only: --reuse never records again for it. AFT_CAPTURE=playwright records with Playwright's own video
// (recording.webm) instead of the sharp screencast (recording.mp4).
// Hand triage: --headed --pause (stop at the failure with the Playwright inspector), --until-step N / --from-step N
// (scene steps counted across the tour; steps before --from-step run fast and unpaced), --zip (triage.zip).
// Iterating on later scenes of a tour that creates data: aft run --from-stage [<name>] [--from-scene N] records only
// scene N on, from a live aft stage of the tour (its browser state, {run.tag}, {vars.x}, pins); setup and the earlier
// scenes aren't run again, so nothing is re-created (no "id already in use"); the stage's data is undone at stage end. Credentials: env vars or a .env file (never committed).
// Audiences: --audience <a[,b,…]> on run, render, validate, generate and all: who the video is for (aft audiences lists
// them). Each scene says its "narrations.<a>" (else its narration, with a warning), scenes the audience skips are off
// camera, and its voice, rate and captions apply. One audience: out/<name>-<a>/<run>/, tour_<name>-<a>-<run>.mp4.
// Several: one run folder and video each, in turn (--out <dir>: <dir>/<a>/); each after the first reuses the footage of
// unchanged browser scenes from the earlier ones. generate/all --audience with --llm claude also write the variants.
// Voices: scene "voice" → --voice → the audience's → the tour's / platform's → the system's; "@role" names a voice role
// ("voices" in the platform or tour, an audience's "voices", --voice-for narrator=Jenny,customer=Guy).
//
// Every command writes into its own run folder, out/<name>/<YYYYMMDD-HHMMSS>-<id>/ (story id in the name when there
// is one), never reused; out/<name>/latest.json and runs.jsonl are pointers only.
//
// Exit codes: 0 ok · 1 usage/config/unexpected error · 2 SCRIPT failure (an action step couldn't be done, or the
// script isn't ready: unresolved/empty scenes) · 3 the app wasn't reachable · 4 CRITERION failure (a verify step
// ran and its check failed) · 5 APP error (its error UI, an HTTP error or exception per the tour's "appErrors", or a
// page that never loaded, during a step) · 6 LOGIN failure · 7 TOOLING failure (ffmpeg, voice, browser, disk) ·
// 8 BUSY (another aft process holds what it needs, with --no-wait or past --wait-timeout) ·
// 130 interrupted (Ctrl+C; the partial report and bundle are still written). A failed run writes no video; it
// leaves report.json, report.md, triage/, screens/failure.png, trace-failed.zip and recording-failed.mp4 (.webm with
// AFT_CAPTURE=playwright).
// --fresh-login: sign in again even if a saved session exists (expired sessions are renewed automatically anyway).
// Commands at the same time (terminals, checkouts, a script with &): a run waits while another aft process uses the
// same platform environment's data (unless its "concurrency" policy shares it) or while AFT_MAX_RUNS (default 3) runs
// are recording on this machine, and a service is stopped only when the last run using it ends. --no-wait: exit 8 (BUSY) instead of waiting; --wait-timeout <s>: wait at most that long.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { saveLogin } from './auth.mjs';
import { ConfigError, loadTourJson, materialize, missingCredentials } from './declarative.mjs';
import { check as checkSchema, schemaFor, schemaRef, schemasDir, schemaTypes, writeSchemaCopy } from './schema.mjs';
import { writeFindings } from './findings.mjs';
import { contactSheet, deckSettings, narrationWarnings, OUTLINE_SCHEMA, OUTLINE_SYSTEM, outline, renderSlides } from './slides.mjs';
import { BindError, bindContext, checkTemplates, expandSlide, listTemplates, newTemplateScene, slidePhase, templateWarnings } from './slide-templates.mjs';
import { plannedCaptures, readCaptures } from './slide-capture.mjs';
import { appSettingsFor } from './cli-app.mjs';
import { platformCommand } from './platform-cli.mjs';
import { call, parseArg, waitCall, readSessions, Session, sessionName, sessionsDir, startDaemon } from './session.mjs';
import { loadPlatform } from './platform.mjs';
import { describePoint, endStage, listStages, stageName, stagePoint, stageSource, stageView, startStage } from './stage.mjs';
import { exportTour, importTour } from './exchange.mjs';
import { notesForPrompt, readNotes, snapshotNotes } from './notes.mjs';
import { discover } from './discover.mjs';
import { doctor } from './doctor.mjs';
import { claude, inventoryFor, plan, readStory, toScriptMarkdown } from './plan.mjs';
import { applyAnswers, decideProposal, finish, newConversation, openQuestions, parseAnswers, readConversation, recordedSteps, saveConversation, startRecording, stopRecording, turn, view as conversationView, writeDraft } from './converse.mjs';
import { Tour } from './recorder.mjs';
import { burnCaptions, concat, cutClips, duration, embedCaptions, muxScene, requireFfmpeg, trimPlan, wavSeconds, x264 } from './render.mjs';
// The encode settings (SIZES, encodeSettings, hasEncoder, measureLoudness, loudnormFilter) and speakMany are used through
// their module objects, and compose.mjs / intermediates.mjs are loaded when a render needs them, so this file loads (and
// its pure helpers can be tested) on its own.
import * as media from './render.mjs';
import * as voices from './tts.mjs';
import * as reuseFiles from './reuse.mjs';
import { captionSettings, timeWords, videoCues, writeAss, writeVtt } from './captions.mjs';
import { buildTimeline, earlierPhases, skipLabels, summaryLine as timeSummary, timelineSettings, writeTimelineAss } from './timeline.mjs';
import { parseScript, spokenText } from './script.mjs';
import { bestSource, fingerprints, findSource, plan as reusePlan, sourceFingerprints, writeFingerprints } from './reuse.mjs';
import { applyAudience, audienceDefs, audienceDefsFor, audienceRunName, lengthWarning, listAudiences, parseAudienceList, resolveAudience } from './audiences.mjs';
import { acceptNarrations, retell as retellTour } from './retell.mjs';
import { runSteps, StepError, StopRun } from './steps.mjs';
import { Ledger, openLedgers, parseAge, runInUse } from './ledger.mjs';
import { expandTours, runBatch } from './batch.mjs';
import { finishUndo, resetEnvironment } from './fixtures.mjs';
import { leases as currentLeases, procToken, startHeartbeat, withLease } from './leases.mjs';
import { CLASSES, classify, exitCode, Failure, summaryLine } from './failures.mjs';
import { audienceOf, criteriaOf, finalize, progress } from './triage.mjs';
import { review as reviewOf } from './review.mjs';
import { suggestFix } from './fix.mjs';
import { defaultProvider, estimateSeconds, installPiper, listVoices, parseVoiceRoles, PROVIDERS, rateFor, resolveVoice, speak, voiceFor, voiceRoles } from './tts.mjs';
import { log, newRunDir, num, parseArgs, run, sleep, videoName } from './util.mjs';
import { codeRoot, homeRoot } from './home.mjs';
import { setup as setupTools, trustSystemCertificates, useInstalledTools } from './setup-tools.mjs';

const toolRoot = homeRoot;   // the data: platforms/, out/, auth/, .sessions/ (AFT_HOME, else the checkout); code paths use codeRoot
const ENGINE = new Set(['_', 'record', 'noRecord', 'out', 'clips', 'voice', 'rate', 'tail', 'noCaptions', 'captions', 'captionStyle', 'captionWords', 'highlight', 'charsPerLine', 'captionLines', 'listVoices', 'speech', 'name',
  'prompt', 'story', 'llm', 'model', 'maxScenes', 'maxPages', 'tour', 'include', 'exclude', 'manual', 'baseUrl', 'script', 'style',
  'headed', 'headless', 'target', 'help', 'version', 'allowDraft', 'from', 'write', 'slidesOnly', 'fromTour', 'update', 'try', 'zip', 'pause', 'fromStep', 'untilStep', 'fromStage', 'fromScene', 'platform', 'json', 'noTrim', 'reset', 'tag', 'olderThan', 'all', 'dryRun', 'validateOnly', 'stopOnFail', 'reuse', 'recordAgain', 'installPiper', 'timeline', 'noTimeline', 'timelineInclude', 'noWait', 'waitTimeout', 'parallel', 'bookends', 'noBookends', 'template', 'after',
  'audience', 'voiceFor', 'accept', 'scenes', 'say', 'noPlay', 'force', 'reuseFrom',
  // The final file (C3/C4): --size, --codec, --legacy-render, --keep-intermediates. --trace is NOT here: it reaches the
  // tour as ctx.options.trace (src/declarative.mjs).
  'size', 'codec', 'legacyRender', 'keepIntermediates',
  'look', 'noZoom', 'noFrame', 'noTransitions', 'noCards', 'music', 'noMusic']);
const safeName = s => String(s).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'tour';

/** A spike's write-up in the standard form (src/findings.mjs); `aft scratch --from findings.md` makes the deck from it. */
const FINDINGS_TEMPLATE = name => `---
title: ${name}
question: What did this spike set out to answer?
footer: ${name}
reveal: auto
---
# ${name}: what we found

One line on the question and the answer.

Say: This video reviews what the spike found.

## Context: why we looked

- What prompted it
- What was in scope, and what wasn't

Say: Here is why we looked.

## Findings

### F-1 · The first finding, as a claim
- status: confirmed
- severity: medium
- area: where it applies
- evidence: scene 3; report.md; the run's screens
- suggested: the next step

### F-2 · A concern that turned out not to hold
- status: refuted
- severity: low
- evidence: the measurement that showed it

Say: Two findings: one confirmed, one that didn't hold.

## Next steps

1. What to do now
2. Who decides

Say: Here is what happens next.
`;

/**
 * out/scratch/: one-off tours live beside their runs. Decks made before, in <checkout>/scratch/, move there the first
 * time (each folder once; a name already in out/scratch/ stays where it was), with their "$schema" paths fixed.
 */
function scratchRoot() {
  const root = path.join(path.resolve(process.env.AFT_OUT_DIR ?? path.join(toolRoot, 'out')), 'scratch');
  const legacy = path.join(toolRoot, 'scratch');
  if (fs.existsSync(legacy) && path.resolve(legacy) !== path.resolve(root)) {
    for (const d of fs.readdirSync(legacy)) {
      const from = path.join(legacy, d), to = path.join(root, d);
      if (!fs.statSync(from).isDirectory() || fs.existsSync(to)) continue;
      fs.mkdirSync(root, { recursive: true });
      try { fs.renameSync(from, to); } catch { fs.cpSync(from, to, { recursive: true }); fs.rmSync(from, { recursive: true, force: true }); }
      for (const f of fs.readdirSync(to).filter(f => /\.tour\.json$/.test(f))) {
        try { const t = JSON.parse(fs.readFileSync(path.join(to, f), 'utf8')); if (t.$schema) { t.$schema = schemaRef(to, 'tour'); fs.writeFileSync(path.join(to, f), JSON.stringify(t, null, 2) + '\n'); } } catch { /* not ours to fix */ }
      }
      log(`moved scratch/${d} to ${to}`);
    }
    if (!fs.readdirSync(legacy).length) fs.rmdirSync(legacy);
  }
  return root;
}

/**
 * A three-way merge of a generated tour: `current` (the file, maybe edited by hand), `prev` (what the last generation
 * wrote, .generated.json) and `next` (the new generation). A value the person changed since `prev` is kept; everything
 * else follows `next`. Slide fields merge one by one. Scenes added by hand stay, after the scene they followed.
 *
 * Pairing never trusts titles alone (they change between generations: a renamed heading, a new title rule):
 * - prev ↔ next by "$key" (the document section each came from), else by position when the counts match, else by a
 *   title both have once;
 * - prev ↔ current in order: the file was written from prev, so its scenes come in prev's order, with hand-added
 *   ones between; a scene whose title was edited by hand pairs by its place between paired neighbours.
 * Returns { tour, kept: [descriptions] }.
 */
function mergeEdits(current, prev, next) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const strip = s => { const { $key: _k, ...rest } = s; return rest; };
  const kept = [];
  const pick = (where, cur, old, neu) => {
    const out = {};
    for (const k of new Set([...Object.keys(neu ?? {}), ...Object.keys(cur ?? {})])) {
      const edited = !same(cur?.[k], old?.[k]);
      if (edited && (k in (cur ?? {}))) { out[k] = cur[k]; if (!same(cur[k], neu?.[k])) kept.push(`${where}${k}`); }
      else if (edited) { if (neu && k in neu && old && k in old) kept.push(`${where}${k} (removed)`); } // removed by hand: stays removed
      else if (neu && k in neu) out[k] = neu[k];
    }
    return out;
  };
  const top = t => Object.fromEntries(Object.entries(t).filter(([k]) => k !== 'scenes'));
  const tour = pick('', top(current), top(prev), top(next));
  const P = prev.scenes, N = next.scenes, C = current.scenes;
  // prev ↔ current, in order.
  const curOf = new Array(P.length).fill(-1);
  const claimed = new Set();
  let from = 0;
  for (const [j, p] of P.entries()) {
    const i = C.findIndex((c, k) => k >= from && !claimed.has(k) && c.title === p.title);
    if (i >= 0) { curOf[j] = i; claimed.add(i); from = i + 1; }
  }
  for (const [j] of P.entries()) {
    if (curOf[j] >= 0) continue;
    const lo = curOf.slice(0, j).filter(x => x >= 0).at(-1) ?? -1;
    const hi = curOf.slice(j + 1).find(x => x >= 0) ?? C.length;
    const gap = [...Array(Math.max(0, hi - lo - 1)).keys()].map(k => lo + 1 + k).filter(k => !claimed.has(k));
    if (gap.length === 1 && !P.some(p => p.title === C[gap[0]].title)) { curOf[j] = gap[0]; claimed.add(gap[0]); }
  }
  // prev ↔ next.
  const keyed = P.every(p => p.$key) && N.every(n => n.$key);
  const once = (list, t) => list.filter(x => x.title === t).length === 1;
  const prevOf = N.map((n, i) => {
    if (keyed) { const j = P.findIndex(p => p.$key === n.$key); return j; }
    if (P.length === N.length) return i;
    return once(N, n.title) && once(P, n.title) ? P.findIndex(p => p.title === n.title) : -1;
  });
  const scenes = N.map((n0, i) => {
    const n = strip(n0);
    const j = prevOf[i];
    if (j < 0 || curOf[j] < 0) return j >= 0 && curOf[j] < 0 ? null : n; // deleted by hand: stays deleted
    const old = strip(P[j]), cur = C[curOf[j]];
    const where = `scene "${n.title}": `;
    const { slide: cs, ...cRest } = cur, { slide: os, ...oRest } = old, { slide: ns, ...nRest } = n;
    const merged = pick(where, cRest, oRest, nRest);
    if (cs || ns) merged.slide = pick(`${where}slide.`, cs, os, ns);
    return { at: curOf[j], scene: merged };
  });
  // In the new generation's order; hand-added scenes after the scene they followed in the file.
  const out = scenes.filter(Boolean).map(x => (x.scene ? x : { at: -1, scene: x }));
  for (const [k, c] of C.entries()) {
    if (claimed.has(k)) continue;
    let before = -1;
    out.forEach((x, i) => { if (x.at >= 0 && x.at < k) before = i; });
    out.splice(before + 1, 0, { at: k, scene: c });
    kept.push(`scene "${c.title}" (added by hand)`);
  }
  return { tour: { ...tour, scenes: out.map(x => x.scene) }, kept };
}

/**
 * `aft generate --from <doc.md>`: a document (findings, a spike write-up, release notes) as an explainer tour of
 * slide scenes, in a new run folder (tour.json + script.md). No AI: the document's outline (src/slides.mjs outline);
 * --llm claude: Claude writes the slides and the narration from it (it sends the document to Claude). --platform
 * names the platform the tour belongs to (so app scenes can be added between the slides later).
 */
async function generateExplainer(args) {
  const docFile = path.resolve(String(args.from));
  if (!fs.existsSync(docFile)) throw new UsageError(`--from ${args.from}: no such file`);
  const text = fs.readFileSync(docFile, 'utf8');
  const docDir = path.dirname(docFile);
  const max = args.maxScenes ? Number(args.maxScenes) : undefined;
  let heuristic;
  try { heuristic = outline(text, { dir: docDir, ...(max ? { maxScenes: max } : {}) }); } catch (e) { throw new UsageError(`${path.basename(docFile)}: ${e.message}`); }
  if (heuristic.dropped) log(`warning: --max-scenes ${max}: the last ${heuristic.dropped} section(s) of ${path.basename(docFile)} were left out`);
  if (!heuristic.scenes.length) throw new UsageError(`${args.from}: nothing to outline (no headings or text)`);
  const name = safeName(args.name ?? heuristic.meta.name ?? heuristic.title);
  const names = audienceList(args);
  return withRun(name, args, 'generate', async out => {
    let title = heuristic.title, scenes = heuristic.scenes, by = 'outline';
    if (args.llm === 'claude') {
      log('sending the document to Claude for slides and narration');
      const r = await claude({ system: OUTLINE_SYSTEM, input: JSON.stringify({ maxScenes: max ?? 15, document: text }), schema: OUTLINE_SCHEMA, cwd: out, model: args.model });
      title = r.title; by = 'claude';
      scenes = r.scenes.slice(0, max ?? Infinity).map(s => ({ title: s.title, narration: s.narration, slide: { heading: s.slide.heading ?? s.title, ...s.slide } }));
    } else if (args.llm) throw new UsageError(`Unknown planner "${args.llm}" (claude)`);
    // Images the document points at come along, relative to the run folder's tour.json.
    for (const s of scenes) if (s.slide?.image) s.slide.image = path.relative(out, s.slide.image).split(path.sep).join('/');
    if (args.platform) loadPlatform(toolRoot, args.platform); // fails early on a typo
    const { name: _n, ...deck } = deckSettings(heuristic.meta);
    deck.findings = path.relative(out, docFile).split(path.sep).join('/'); // the document is the run's findings
    if (deck.pages) deck.pages = path.relative(out, path.resolve(docDir, deck.pages)).split(path.sep).join('/'); // as written: relative to the document
    const tour = { $schema: schemaRef(out, 'tour'), name, ...deck, ...(args.platform ? { platform: args.platform } : {}), style: 'explainer',
      comment: `Generated from ${path.basename(docFile)} (${by}). Edit the slides and narration, add app scenes (steps) between them if useful, then aft run it.${by === 'outline' && !heuristic.said ? ' The narration is the document\'s text: write "Say: …" under each heading in the document to give each slide its own spoken words.' : ''}`,
      generatedBy: by, plannedAt: new Date().toISOString(), scenes };
    const tourFile = path.join(out, 'tour.json');
    fs.writeFileSync(tourFile, JSON.stringify(tour, null, 2) + '\n');
    fs.writeFileSync(path.join(out, 'script.md'), toScriptMarkdown(tour));
    const retold = await retellGenerated(tourFile, names, out, args);
    log(`${scenes.length} slide scene(s) from ${path.basename(docFile)} (${by}); next: aft render "${tourFile}" (a preview), or aft run it`);
    return { tour: tourFile, scenes: scenes.length, title, generatedBy: by, ...(names ? { audiences: retold ?? names.map(n => ({ name: n, written: [], kept: [], skipped: [] })) } : {}) };
  });
}

export class UsageError extends Error {}
class UnreachableError extends Error {}

// ---- The final file: size, codec, loudness, trace ------------------------------------------------------------------

export const SIZE_CHOICES = ['small', 'balanced', 'archive'];
export const CODEC_CHOICES = ['h264', 'av1'];
export const TRACE_CHOICES = ['always', 'on-failure', 'off'];

/**
 * --size, --codec and --trace, checked before anything runs (a UsageError lists the choices). A bare --trace is
 * "always". Returns args (trace normalised).
 */
export function checkVideoFlags(args) {
  const one = (flag, v, choices) => {
    if (v !== undefined && !choices.includes(v)) throw new UsageError(`--${flag} takes ${choices.join(', ')} (got ${v === true ? 'no value' : `"${v}"`})`);
  };
  if (args.trace === true) args.trace = 'always';
  one('size', args.size, SIZE_CHOICES);
  one('codec', args.codec, CODEC_CHOICES);
  one('trace', args.trace, TRACE_CHOICES);
  return args;
}

/**
 * How the final file is made: the flag, else the tour's "video", else the platform's (def.video holds both, the tour's
 * keys winning). { size, codec, loudnorm: LUFS | false, legacy }.
 */
export function videoChoice(args, video = {}) {
  checkVideoFlags(args);
  const size = args.size ?? video?.size ?? 'balanced', codec = args.codec ?? video?.codec ?? 'h264';
  if (!SIZE_CHOICES.includes(size)) throw new UsageError(`"video.size" takes ${SIZE_CHOICES.join(', ')} (got "${size}")`);
  if (!CODEC_CHOICES.includes(codec)) throw new UsageError(`"video.codec" takes ${CODEC_CHOICES.join(', ')} (got "${codec}")`);
  const loudnorm = video?.loudnorm === false ? false : Number(video?.loudnorm ?? -16);
  if (loudnorm !== false && !Number.isFinite(loudnorm)) throw new UsageError(`"video.loudnorm" takes a loudness in LUFS (e.g. -16) or false (got "${video.loudnorm}")`);
  return { size, codec, loudnorm, legacy: !!args.legacyRender };
}

const megabytes = bytes => `${(bytes / 1e6).toFixed(1)} MB`;

/** KEY=value lines from ./.env (else the data folder's .env) into process.env, without overriding variables that are already set. */
function loadDotEnv(file = path.resolve('.env')) {
  if (!fs.existsSync(file)) { const home = path.join(homeRoot, '.env'); if (file !== home) loadDotEnv(home); return; }
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

// ---- Run folders --------------------------------------------------------------------------------------------------

function startRun(name, args, command) {
  // Output lives under the tool's out/ (or AFT_OUT_DIR), whichever folder aft is run from.
  const base = path.join(path.resolve(process.env.AFT_OUT_DIR ?? path.join(toolRoot, 'out')), safeName(name));
  const dir = args.out ? newRunDir(path.resolve(args.out), { explicit: true }) : newRunDir(base);
  const info = { name: safeName(name), command, args: Object.fromEntries(Object.entries(args).filter(([k]) => k !== '_')), input: args._.slice(1),
    dir, pid: process.pid, proc: (startHeartbeat(), procToken), startedAt: new Date().toISOString(), status: 'running',
    // Started through the MCP server (src/mcp.mjs): who asked for it.
    ...(process.env.AFT_MCP_USER ? { requestedBy: process.env.AFT_MCP_USER } : {}) };
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(info, null, 2));
  snapshotRunNotes(dir, args);
  log(`run folder: ${dir}`);
  return { dir, info, base };
}

/** The platform a command is about: --platform, else the tour (or run folder) it was given. */
function platformOfArgs(args) {
  if (args.platform) return { name: args.platform, from: undefined };
  let f = args._?.[1] ?? args.script ?? args.tour;
  if (!f || typeof f !== 'string' || !fs.existsSync(f)) return null;
  try {
    if (fs.statSync(f).isDirectory()) f = path.join(f, 'tour.json');
    const t = JSON.parse(fs.readFileSync(f, 'utf8'));
    return t?.platform ? { name: t.platform, from: path.dirname(path.resolve(f)) } : null;
  } catch { return null; }
}

/** notes.md: the platform's notes as they were when the run started (nothing when it has none). */
function snapshotRunNotes(dir, args) {
  try {
    const p = platformOfArgs(args);
    if (!p) return;
    const pl = loadPlatform(toolRoot, p.name, { from: p.from });
    snapshotNotes(dir, pl.dir, pl.name);
  } catch { /* a bad platform name is reported by the command itself */ }
}

function endRun(r, status, extra = {}) {
  Object.assign(r.info, { status, finishedAt: new Date().toISOString(), ...extra });
  fs.writeFileSync(path.join(r.dir, 'run.json'), JSON.stringify(r.info, null, 2));
  if (!r.dir.startsWith(r.base)) return; // --out elsewhere: no shared index
  // One short appended line per run; latest.json is written to a unique temp name and renamed over the old one.
  fs.appendFileSync(path.join(r.base, 'runs.jsonl'), JSON.stringify({ dir: path.basename(r.dir), command: r.info.command, status, at: r.info.finishedAt, ...extra }) + '\n');
  // `aft make` records into a run folder of its own (which wrote latest.json): it points at the video, not at make's.
  if (status === 'done' && r.info.command !== 'make') {
    const tmp = path.join(r.base, `.latest-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify({ dir: r.dir, command: r.info.command, at: r.info.finishedAt, ...extra }, null, 2));
    fs.renameSync(tmp, path.join(r.base, 'latest.json'));
  }
}

let currentRun = null;
/** For --json: the run folder of the command, and data to report even when the command fails (validate). */
let lastRunDir = null, lastData = null;

async function withRun(name, args, command, fn) {
  const r = startRun(name, args, command);
  currentRun = r;
  lastRunDir = r.dir;
  try {
    const result = (await fn(r.dir)) ?? {};
    // A dry run whose steps can't all be resolved is a failed run, even though the command itself finished.
    endRun(r, result.blocking ? 'failed' : 'done', result.blocking ? { ...result, class: 'script', exitCode: CLASSES.script.exit } : result);
    return { runDir: r.dir, ...result };
  } catch (e) {
    // Failures outside a recording (narration, ffmpeg, the disk, discovery, planning) still get a report and bundle.
    if (!fs.existsSync(path.join(r.dir, 'report.json')) || JSON.parse(fs.readFileSync(path.join(r.dir, 'report.json'), 'utf8')).result === 'RUNNING') {
      const report = await finalize({ outDir: r.dir, error: e, def: { name }, zip: !!args.zip }).catch(() => null);
      if (report && classify(e) !== 'error' && !(e instanceof UsageError) && !(e instanceof ConfigError)) printFailure(report, r.dir);
    }
    endRun(r, 'failed', { class: classify(e), exitCode: exitCode(e), error: e.message.split('\n')[0] });
    throw e;
  } finally {
    currentRun = null;
  }
}

/** Ctrl+C / kill: finalize the report and bundle (marked incomplete), record the run as interrupted, exit 130. */
let stopping = false;
let batchState = null;
async function onSignal(signal) {
  // A batch: the running tour handles the signal itself; the batch stops after it (a second Ctrl+C quits at once).
  if (batchState && !batchState.stop) { batchState.stop = true; console.error(`\n${signal}: the batch stops after the current tour (press Ctrl+C again to quit at once)`); return; }
  if (batchState) { for (const c of batchState.children?.size ? batchState.children : [batchState.child]) c?.kill(); process.exit(130); }
  if (stopping) { console.error('\nforced exit'); process.exit(130); }
  stopping = true;
  console.error(`\n${signal}: stopping; writing the partial report and bundle (press Ctrl+C again to quit at once)`);
  const e = new Failure('interrupted', `interrupted by ${signal}`);
  const work = (async () => {
    if (active) {
      await active.tour.saveTrace('trace-failed.zip').catch(() => {});
      // Undo what the run set up (browser steps while the browser is still there), within a time limit.
      await active.undo?.({ deadline: Date.now() + 30000 }).catch(e => console.error('cleanup failed: ' + e.message));
      const report = await active.finalize(e, { complete: false }).catch(() => null);
      if (report) printFailure(report, active.outDir);
      await active.tour.close().catch(() => {});
    } else if (currentRun) await finalize({ outDir: currentRun.dir, error: e, complete: false }).catch(() => {});
    if (currentRun) endRun(currentRun, 'interrupted', { class: 'interrupted', exitCode: 130 });
  })();
  await Promise.race([work, sleep(45000)]);
  process.exit(130);
}
/**
 * Run as the CLI (node src/cli.mjs, the aft bin, a child of the UI or MCP server), not imported for its helpers (a
 * test): only then does it take the signals and run main(). When in doubt, it is the CLI.
 */
const isMain = (() => {
  try { return !process.argv[1] || fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return true; }
})();
if (isMain) {
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  if (process.platform === 'win32') process.on('SIGBREAK', () => onSignal('SIGBREAK'));
}

// ---- Loading tours -----------------------------------------------------------------------------------------------

const envOf = args => args.target ?? args.env;
/** --bookends: true; --no-bookends: false; neither: undefined (the tour's "bookends", else its platform's). */
const bookendsOf = args => (args.noBookends || args.bookends === false || args.bookends === 'false' ? false : args.bookends ? true : undefined);

/**
 * Template problems a tour has (src/slide-templates.mjs checkTemplates): unknown fields or templates, a screenshot
 * with no image, results / how-to / captures in a tour with no browser scene. Image counts (a before-after without
 * two, a gallery of more than four) are warnings only (templateWarnings): the slide is still drawn.
 */
const templateProblems = def => (def.scenes ? checkTemplates(def.scenes, { browser: def.needsBrowser !== false }) : []);

async function loadTour(file, args, { templates = 'fail' } = {}) {
  if (!file) throw new UsageError('Give a tour file (tour.json or .tour.mjs), or --script <file>');
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new UsageError(`No such tour file: ${abs}`);
  if (abs.endsWith('.json')) {
    const def = loadTourJson(abs, { env: envOf(args), baseUrl: args.baseUrl, role: args.role, toolRoot, bookends: bookendsOf(args) });
    // validate lists them with every other problem (templates: 'report'); run and render stop here.
    const problems = templateProblems(def);
    if (problems.length && templates === 'fail') throw new ConfigError(`${abs}: ${problems.length} slide template problem(s):\n  ${problems.join('\n  ')}`);
    const warnings = def.scenes ? templateWarnings(def.scenes) : [];
    if (templates === 'fail') for (const w of warnings) log(`⚠ ${w}`);
    return { def, dir: path.dirname(abs), templateProblems: problems, templateWarnings: warnings };
  }
  // A code tour (the whole-tour escape hatch). With "platform", ctx.platformDir is that platform's folder, and its
  // platform.json supplies pronounce/voice/viewport/mask defaults.
  const def = (await import(pathToFileURL(abs).href)).default;
  def.name ??= path.basename(abs).replace(/\.tour\.mjs$|\.mjs$/, '');
  if (def.platform) {
    let p;
    try { p = loadPlatform(toolRoot, def.platform, { from: path.dirname(abs) }); } catch (e) { throw new ConfigError(e.message); }
    def.platformDir = p.dir;
    def.pronounce = { ...p.platform.pronounce, ...def.pronounce };
    for (const k of ['voice', 'rate', 'viewport', 'mask']) def[k] ??= p.platform[k];
    def.slides = { ...p.platform.slides, ...def.slides }; // the platform's slide look (a team theme), the tour's on top
    if (p.platform.video || def.video) def.video = { ...p.platform.video, ...def.video }; // size, codec, loudnorm, trimming…
  }
  return { def, dir: path.dirname(abs) };
}

const runName = (def, args) => args.name ?? (def.story?.id && !def.name.startsWith(def.story.id) ? `${def.story.id}-${def.name}` : def.name);

// ---- Audiences and speakers (src/audiences.mjs, src/tts.mjs) -----------------------------------------------------

/** The audiences --audience names ("sales,engineering"), or null without it. A bad name is a usage error. */
function audienceList(args) {
  if (args.audience === undefined) return null;
  try { return parseAudienceList(args.audience); } catch (e) { throw new UsageError(`--audience: ${e.message}`); }
}

/** The audiences of a loaded tour by name (built-in < platform < tour); an unknown name is a usage error listing them. */
function resolveAudiences(def, names) {
  if (!def.raw) throw new UsageError('--audience needs a tour.json (a code tour has no narration per audience)');
  let defs;
  try { defs = audienceDefsFor(def, { toolRoot }); } catch (e) { throw new ConfigError(e.message); }
  return names.map(n => { if (n === 'default') return null; try { return resolveAudience(n, defs); } catch (e) { throw new UsageError(e.message); } });
}

/** Applies an audience to a freshly loaded tour (narration, scenes, captions); its warnings go into def.warnings. */
function useAudience(def, name) {
  const [audience] = resolveAudiences(def, [name]);
  if (!audience) return null;
  const { warnings } = applyAudience(def, audience, { log });
  for (const w of warnings) log(`warning: ${w}`);
  def.warnings = [...(def.warnings ?? []), ...warnings];
  return audience;
}

/** The tour file as written (not composed with its platform), or null. */
function rawTourJson(def) {
  if (!def.tourFile || !/\.json$/i.test(def.tourFile)) return null;
  try { return JSON.parse(fs.readFileSync(def.tourFile, 'utf8')); } catch { return null; }
}

/** --voice-for narrator=Jenny,customer=Guy as { role: voice }; a malformed entry is a usage error. */
function cliVoiceRoles(args) {
  if (args.voiceFor === undefined) return {};
  if (args.voiceFor === true) throw new UsageError('--voice-for takes role=voice pairs: --voice-for narrator=Jenny,customer=Guy');
  try { return parseVoiceRoles(String(args.voiceFor)); } catch (e) { throw new UsageError(`--voice-for: ${e.message}`); }
}

/** def.voiceRoles: the platform's "voices" < the tour's < the audience's < --voice-for ("@role" voices look them up). */
function useSpeaker(def, args) {
  let platform;
  if (def.platform) try { platform = loadPlatform(toolRoot, def.platform, { from: def.tourFile ? path.dirname(def.tourFile) : undefined }).platform.voices; } catch { /* the loader reported a bad platform already */ }
  def.voiceRoles = voiceRoles({ platform, tour: def.tourFile ? rawTourJson(def)?.voices : def.voices, audience: def.audience, cli: cliVoiceRoles(args) });
  return def.voiceRoles;
}

/** The class and exit code of an error, as main() reports them. */
function classOf(e) {
  return e instanceof UsageError || e instanceof ConfigError ? 'error' : e.failure ?? (e instanceof StepError ? 'script' : e instanceof UnreachableError ? 'unreachable' : classify(e));
}

/**
 * Runs fn(def, dir, runName, args) once, or with --audience once per audience: the tour loaded afresh, the audience
 * applied (src/audiences.mjs), the run named <name>-<audience>. Several audiences run in turn, each even when an
 * earlier one failed; --out <dir> gives each <dir>/<audience>/. Unless --reuse, --from-stage, --from-step or
 * --until-step chose otherwise, each audience after the first takes the footage of unchanged browser scenes from this
 * command's earlier finished recordings (args.reuseFrom). One audience: fn's data plus "audience"; several:
 * { audiences: [{ audience, runDir, ok, exitCode, class, video?, seconds?, error? }] }, and the first failure is thrown.
 */
async function forAudiences(args, file, fn, loadOpts = {}) {
  const names = audienceList(args);
  if (!names) { const loaded = await loadTour(file, args, loadOpts); return fn(loaded.def, loaded.dir, runName(loaded.def, args), args, loaded); }
  if (names.length === 1) {
    const loaded = await loadTour(file, args, loadOpts);
    const { def, dir } = loaded;
    useAudience(def, names[0]);
    const r = await fn(def, dir, audienceRunName(runName(def, args), names[0]), args, loaded);
    return { ...r, audience: names[0] };
  }
  // Every name is checked before the first run starts, so a typo in the last one doesn't cost the others.
  resolveAudiences((await loadTour(file, args)).def, names);
  const own = !args.reuse && !args.fromStage && !args.fromStep && !args.untilStep;
  const results = [], finished = [];
  let first = null;
  for (const [i, name] of names.entries()) {
    log(`audience ${name} (${i + 1} of ${names.length})`);
    const a = { ...args, ...(args.out ? { out: path.join(path.resolve(String(args.out)), name) } : {}), ...(own && finished.length ? { reuseFrom: [...finished] } : {}) };
    lastRunDir = null;
    try {
      const loaded = await loadTour(file, a, loadOpts);
      const { def, dir } = loaded;
      useAudience(def, name);
      const r = await fn(def, dir, audienceRunName(runName(def, a), name), a, loaded);
      results.push({ audience: name, runDir: r.runDir ?? lastRunDir, ok: true, exitCode: 0, class: 'ok', ...(r.video ? { video: r.video, seconds: r.seconds } : {}) });
      if (r.video && a.record && r.runDir) finished.push(r.runDir);
    } catch (e) {
      const cls = classOf(e);
      log(`audience ${name}: ${cls === 'error' ? 'error' : cls.toUpperCase()}: ${e.message.split('\n')[0]}`);
      results.push({ audience: name, runDir: lastRunDir, ok: false, exitCode: CLASSES[cls]?.exit ?? 1, class: cls, error: e.message.split('\n')[0] });
      first ??= { e, runDir: lastRunDir };
    }
  }
  const data = { audiences: results };
  if (!json) for (const r of results) console.log(`${r.ok ? '✔' : '✘'} ${r.audience.padEnd(14)} ${r.video ?? r.runDir ?? ''}${r.ok ? '' : `  ${r.class}: ${r.error}`}`);
  if (first) { lastData = data; lastRunDir = first.runDir; throw Object.assign(first.e, { data }); }
  return data;
}

/** Writes each audience's narration into a generated tour (aft retell), when --audience came with --llm claude. */
async function retellGenerated(tourFile, names, outDir, args) {
  if (!names) return null;
  if (args.llm !== 'claude') {
    log(`--audience ${names.join(',')} without --llm: the default narration will be used for ${names.length > 1 ? 'them' : 'it'} (aft retell "${tourFile}" --audience ${names.join(',')} --llm claude writes variants)`);
    return null;
  }
  const def = loadTourJson(tourFile, { env: envOf(args), baseUrl: args.baseUrl, role: args.role, toolRoot });
  const audiences = resolveAudiences(def, names).filter(Boolean);
  if (!audiences.length) return null;
  log(`writing the narration for ${audiences.map(a => a.name).join(', ')} with Claude (aft retell)`);
  const r = await retellTour({ tourFile, def, audiences, force: !!args.force, outDir, model: args.model });
  return r.audiences;
}

/** --scenes 2,3 as numbers (1-based), or undefined. */
function sceneNumbers(args, count) {
  if (args.scenes === undefined) return undefined;
  const list = String(args.scenes).split(',').map(x => x.trim()).filter(Boolean);
  if (args.scenes === true || !list.length || list.some(n => !/^\d+$/.test(n) || Number(n) < 1 || (count && Number(n) > count)))
    throw new UsageError(`--scenes takes scene numbers${count ? `, 1 to ${count}` : ''}, comma-separated (got "${args.scenes}")`);
  return list.map(Number);
}

/** Writes JSON over a file atomically: a temp file in the same folder, then a rename. */
function writeJsonAtomic(file, doc) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}-${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function scenesOf(def, tourDir) {
  // written: the scene's place in the file as written (null for inserted bookends); slide: as given (templates and
  // bindings are expanded later, src/slide-templates.mjs expandSlide).
  return def.scenes
    ? def.scenes.map((s, i) => ({ number: i + 1, id: `scene-${String(i + 1).padStart(2, '0')}`, written: s.written === undefined ? i + 1 : s.written, title: s.title, narration: s.narration ?? '', cues: [], ...(s.offCamera ? { offCamera: true } : {}), ...(s.slide ? { slide: s.slide } : {}), ...(s.hold != null ? { hold: s.hold } : {}), ...(s.voice ? { voice: s.voice } : {}), ...(s.rate != null ? { rate: s.rate } : {}) }))
    : parseScript(path.resolve(tourDir, def.script));
}

const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const readJsonFile = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/**
 * The values slide bindings are filled from (src/slide-templates.mjs bindContext): the story, the tour, this run, its
 * scenes, the scene stills (screens/<id>.png) and captures (captures.json) so far, and report (report.json after the
 * run, { criteria, review, steps } after a dry run, null before). lenient: a missing value shows as ‹key›.
 */
function bindFor(def, scenes, outDir, { report = null, lenient = false } = {}) {
  const stills = {};
  for (const s of scenes) { const f = path.join(outDir, 'screens', `${s.id}.png`); if (fs.existsSync(f)) stills[s.id] = f; }
  const started = Date.parse(readJsonFile(path.join(outDir, 'run.json'))?.startedAt ?? '');
  return bindContext({
    story: def.story, tour: { name: def.name, platform: def.platform ?? null },
    run: { id: path.basename(outDir), date: localDate() },
    scenes: scenes.map(s => ({ id: s.id, number: s.number, written: s.written ?? null, title: s.title, ...(s.slide ? { slide: s.slide } : {}), ...(s.offCamera ? { offCamera: true } : {}), browser: !s.slide && !s.offCamera })),
    audience: def.raw?.audience, report, stills, captures: readCaptures(outDir),
    seconds: Number.isFinite(started) ? (Date.now() - started) / 1000 : null, lenient,
  });
}

/** Slide scenes drawn before the run ('pre') or after it, from its results ('post': src/slide-templates.mjs slidePhase). */
const phaseOf = (s, scenes) => (s.slide ? slidePhase(s, scenes) : null);

/**
 * Fills in the templates and bindings of these slide scenes, in place (title, narration, slide), and writes each
 * expanded slide to <outDir>/slides/<id>.json (image files relative to the run folder). Returns the BindErrors when
 * onBindError is 'collect'; else a BindError is a ConfigError (a tour that can't be filled in isn't ready).
 */
function expandScenes(list, ctx, { tourDir, outDir, onBindError = 'fail' } = {}) {
  const errors = [];
  for (const s of list) {
    let x;
    try { x = expandSlide(s, ctx, { dir: tourDir }); } catch (e) {
      if (!(e instanceof BindError)) throw e;
      if (onBindError === 'collect') { errors.push({ scene: s, error: e }); continue; }
      throw new ConfigError(e.message);
    }
    Object.assign(s, { title: x.title, narration: x.narration ?? '', slide: x.slide, expanded: true });
    writeExpanded(s, outDir);
  }
  return errors;
}

function writeExpanded(s, outDir) {
  const rel = f => (f && path.isAbsolute(f) ? path.relative(outDir, f).split(path.sep).join('/') : f);
  const img = i => (i && typeof i === 'object' ? { ...i, file: rel(i.file) } : typeof i === 'string' ? rel(i) : i);
  const slide = { ...s.slide, ...(s.slide.image ? { image: img(s.slide.image) } : {}), ...(Array.isArray(s.slide.images) ? { images: s.slide.images.map(img) } : {}) };
  fs.mkdirSync(path.join(outDir, 'slides'), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'slides', `${s.id}.json`), JSON.stringify({ id: s.id, number: s.number, title: s.title, narration: s.narration, slide }, null, 2) + '\n');
}

/** script.md: each scene's narration (post-run slides' once the run has filled them in). */
function writeScript(outDir, scenes) {
  fs.writeFileSync(path.join(outDir, 'script.md'), scenes.map(s => `## ${s.number}. ${s.title}\n\n${s.offCamera ? '(off camera: runs and is checked, not filmed)' : s.pending ? '(a slide filled in from the run\'s results: its narration is written after the run)' : s.narration}\n`).join('\n'));
}

/** The browser's narration plan: only the recorded scenes (slides are drawn, not recorded). */
const narrationPlan = scenes => scenes.filter(s => !s.offCamera && !s.slide).map(s => ({ id: s.id, seconds: s.recordSeconds ?? s.seconds ?? estimateSeconds(s.narration) }));

/**
 * extra.narration: the plan, or a promise of it (the voice is still being made while the app starts and signs in;
 * Tour.scene waits for it before the first paced scene).
 */
function newTour(def, outDir, scenes, args, { look = null, narration: given, ...extra } = {}) {
  // Slides are drawn, not recorded: the browser's narration plan has only the recorded scenes. Each scene's text (and,
  // once spoken, its word times) lets an "at": "word:Export" step land as the word is said; a dry run has the text only.
  const narration = s => ({ id: s.id, seconds: s.recordSeconds ?? s.seconds ?? estimateSeconds(s.narration), text: spokenText(s.narration ?? ''),
    ...(!extra.dryRun && s.words ? { words: timeWords(spokenText(s.narration ?? ''), t => spokenText(t, def.pronounce), s.words, s.narrationSeconds) } : {}) });
  const plan = () => scenes.filter(s => !s.offCamera && !s.slide).map(narration);
  // given: a promise while the voice is still being made (Tour.scene awaits it before the first paced scene).
  const planned = given === undefined ? plan() : typeof given?.then === 'function' ? given.then(() => plan()) : given;
  return new Tour({ outDir, viewport: def.viewport, mask: def.mask, headless: !args.headed,
    // The polished look draws its own cursor over headless recordings, so the page's dot is left out there.
    capture: process.env.AFT_CAPTURE, renderedCursor: !!(look?.cursor && !args.headed),
    ...extra, narration: planned });
}

/** The run in progress, so a signal handler can still finalize its report and bundle. */
let active = null;

async function recordWith(def, tourDir, outDir, scenes, args, { dryRun = false, carry = null, narration, look = null } = {}) {
  if (!def.record) throw new UsageError(`${def.name} has no record(ctx); render it without --record to use clips or title cards`);
  const tour = newTour(def, outDir, scenes, args, { dryRun, look, ...(narration ? { narration } : {}) });
  const options = Object.fromEntries(Object.entries(args).filter(([k]) => !ENGINE.has(k)));
  if (envOf(args)) options.env = envOf(args);
  const range = args.fromStep || args.untilStep ? { n: 0, from: Number(args.fromStep ?? 0), until: Number(args.untilStep ?? 0) } : null;
  const secrets = [];
  const ctx = { tour, scenes, outDir, options, toolRoot, targetDir: tourDir, platformDir: def.platformDir ?? tourDir, log, run, dryRun, report: [], range, secrets, ...(carry ? { carry } : {}) };
  ctx.progress = () => { if (!dryRun) progress(outDir, def, ctx.report, secrets); };
  const started = Date.now();
  const fromStage = carry ? [`from stage ${carry.name}: scenes 1-${carry.fromScene - 1} and the setup ran there (${carry.runDir}), not in this run; the video starts at scene ${carry.fromScene}`] : [];
  const done = async (error, extra = {}) => (dryRun ? null : finalize({ outDir, def, steps: ctx.report, tour, error, ms: Date.now() - started, zip: !!args.zip, secrets,
    fixtures: ctx.fixtures ?? ctx.ledger?.summary() ?? [], artifacts: ctx.artifacts ?? [], ...extra, warnings: [...(def.warnings ?? []), ...fromStage, ...(extra.warnings ?? [])] }));
  active = { outDir, tour, finalize: (error, extra) => done(error, extra), undo: o => ctx.undo?.(o) };
  try {
    await def.record(ctx);
    await done(null);
  } catch (e0) {
    if (e0 instanceof StopRun) {
      log(`${e0.message}; browser state kept in the trace`);
      if (args.pause && tour.page) { log('paused: the Playwright inspector is open; resume or close it to finish'); await tour.page.pause().catch(() => {}); }
      await tour.saveTrace('trace.zip');
      await done(null, { warnings: [`partial run: ${e0.message}`] });
      return Object.assign(ctx.report, { partial: e0.message });
    }
    // Name the unreachable case plainly; keep the step it happened at.
    const net = e0.message.match(/net::(ERR_[A-Z_]+) at (\S+)/);
    const e = net && classify(e0) === 'unreachable' && !e0.failure
      ? new Failure('unreachable', `Can't reach ${net[2]} (${net[1]}). Is the app running there? Set the target with --base-url, BASE_URL or --target <environment>.`, { entry: e0.entry })
      : e0;
    if (args.pause && tour.page && !tour.page.isClosed()) {
      log('paused at the failure: the Playwright inspector is open; resume or close it to finish (needs --headed)');
      await tour.page.pause().catch(() => {});
    }
    if (tour.page && !tour.page.isClosed()) await tour.screenshot('failure');
    await tour.saveTrace('trace-failed.zip');
    const report = await done(e);
    if (report) printFailure(report, outDir);
    throw e;
  } finally {
    active = null;
    // Known issues that fired and mocks that answered, for the dry run's review (a run's report has them already).
    ctx.report.firings = tour.workarounds?.firings ?? [];
    ctx.report.mocks = tour.mocks ?? [];
    ctx.report.fixtures = ctx.fixtures ?? ctx.ledger?.summary() ?? [];
    ctx.report.artifacts = ctx.artifacts ?? [];
    ctx.report.notReached ??= []; // a dry run's steps after a blocking failure (src/steps.mjs, src/declarative.mjs)
    await tour.close();
    // A failed run leaves Playwright's partial video under a random name; give it a predictable one. (A screencast's
    // footage is kept by tour.close() as recording-failed.mp4.)
    for (const f of fs.readdirSync(outDir).filter(f => /^page@.*\.webm$/.test(f))) {
      try { fs.renameSync(path.join(outDir, f), path.join(outDir, 'recording-failed.webm')); } catch { /* still being written; keep its name */ }
    }
    // The scene windows it did film, so their footage in recording-failed.mp4 / .webm can be cut and reused.
    if (['recording-failed.mp4', 'recording-failed.webm'].some(f => fs.existsSync(path.join(outDir, f))) && tour.timings?.length && !fs.existsSync(path.join(outDir, 'timings.json')))
      try { fs.writeFileSync(path.join(outDir, 'timings-failed.json'), JSON.stringify({ failed: true,
        recording: fs.existsSync(path.join(outDir, 'recording-failed.mp4')) ? 'recording-failed.mp4' : 'recording-failed.webm', scenes: tour.timings }, null, 2)); } catch { /* best effort */ }
  }
  return ctx.report;
}

function printFailure(report, outDir) {
  const trace = ['trace-failed.zip', 'trace.zip'].map(f => path.join(outDir, f)).find(f => fs.existsSync(f));
  console.error([
    '',
    `${report.result}: ${report.error}`,
    report.firstCause ? `  first cause: ${report.firstCause.kind === 'network' ? `${report.firstCause.method} ${report.firstCause.request.replace(/\?.*$/, '')} ${report.firstCause.status ?? report.firstCause.failure}${report.firstCause.body ? `: ${report.firstCause.body.slice(0, 120)}` : ''}` : report.firstCause.kind === 'workaround' ? `known issue "${report.firstCause.name}"` : report.firstCause.text?.split('\n')[0]} (during ${report.firstCause.stepKey})` : null,
    `  bundle: ${report.bundleZip ?? report.bundle}`,
    `  read:   ${path.join(outDir, 'triage', 'report.md')}`,
    trace ? `  trace:  npx playwright show-trace "${trace}"` : '  trace:  (none: the tour sets "trace": false, or the browser never started)',
    `  replay: aft run <tour> --headed --pause${report.failing ? ` --until-step <n>` : ''}`,
    '',
  ].filter(Boolean).join('\n'));
}

// ---- Validate (dry run) ------------------------------------------------------------------------------------------

/** Problems visible in the script itself, reported as blocking validation items. */
function scriptIssues(raw) {
  const out = [];
  raw.scenes.forEach((s, i) => {
    const scene = `scene-${String(i + 1).padStart(2, '0')}`;
    for (const u of s.unresolved ?? []) out.push({ scene, step: '-', action: 'script', ok: false, error: `unresolved: ${u}` });
    if (s.todo) out.push({ scene, step: '-', action: 'script', ok: false, error: `to do: ${s.todo}` });
    if (!s.steps?.length && s.criteria?.length) out.push({ scene, step: '-', action: 'script', ok: false, error: `no steps, but it should demonstrate criteria ${s.criteria.join(', ')}` });
  });
  return out;
}

async function validate(def, tourDir, outDir, args, { templateProblems = [], templateWarnings: tw = [] } = {}) {
  if (def.scenes && !def.record) throw new UsageError('Nothing to validate');
  if (!def.raw) log('note: a .tour.mjs is code; validate runs it without recording but only reports errors it throws');
  const scenes = scenesOf(def, tourDir);
  // Script problems first: they need no app (scenes with nothing to do, steps the generator couldn't ground).
  const issues = def.raw ? scriptIssues(def.raw) : [];
  // Slide template problems (checkTemplates: "scene-NN (template): …") are listed with them, as blocking lines.
  for (const p of templateProblems) issues.push({ scene: p.match(/^scene-\d+/)?.[0] ?? '-', step: '-', action: 'slide', ok: false, error: p });
  for (const i of issues) log(`script: ${i.scene}: ${i.error}`);
  // Slides are drawn (outDir/slides/), so a text that doesn't fit shows up here; the browser runs only for the rest.
  // Those filled in from the run's results (post) are drawn after the dry run, from its results.
  const filmedSlides = scenes.filter(s => s.slide && !s.offCamera);
  const post = filmedSlides.filter(s => phaseOf(s, scenes) === 'post');
  const pre = scenes.filter(s => !post.includes(s));
  expandScenes(pre.filter(s => s.slide), bindFor(def, scenes, outDir), { tourDir, outDir });
  const slides = await drawSlides(def, scenes, tourDir, outDir, { only: pre });
  // Image counts a template doesn't expect (a gallery of five): warnings, the slide is still drawn.
  slides.warnings = [...tw, ...(slides.warnings ?? [])];
  const ran = def.needsBrowser === false ? Object.assign([], { firings: [], mocks: [], fixtures: [], artifacts: [], notReached: [] })
    : await recordWith(def, tourDir, outDir, scenes, args, { dryRun: true });
  const report = [...issues, ...slides.entries, ...ran];
  // Steps after a blocking failure in their scene (and scenes with no "url" to start again from) aren't run: they
  // would only wait out their timeouts. Listed apart; never counted as checked, failed or blocking.
  const notReached = ran.notReached ?? [];
  const reviewOfReport = () => (def.raw && def.raw.style !== 'explainer' ? reviewOf({ raw: def.raw, steps: report, criteria: criteriaOf(def, report), firings: ran.firings ?? [], mocks: ran.mocks ?? [],
    passed: !report.some(r => !r.ok && !r.optional && !r.knownIssue), complete: !ran.partial, fixtures: ran.fixtures ?? [], artifacts: ran.artifacts ?? [] }) : null);
  if (post.length) {
    // The dry run's results, as the run's report would have them: a value that's missing is a blocking line (the
    // slide is still drawn, with ‹key› for it, so its fit is checked too).
    const results = { criteria: criteriaOf(def, report), review: reviewOfReport(), steps: report };
    const bad = expandScenes(post, bindFor(def, scenes, outDir, { report: results }), { tourDir, outDir, onBindError: 'collect' });
    if (bad.length) expandScenes(bad.map(b => b.scene), bindFor(def, scenes, outDir, { report: results, lenient: true }), { tourDir, outDir });
    const drawn = await drawSlides(def, scenes, tourDir, outDir, { only: post });
    for (const b of bad) report.push({ scene: b.scene.id, step: '-', action: 'slide', ok: false, error: b.error.message, spec: { slide: b.scene.slide?.heading ?? b.scene.title } });
    report.push(...drawn.entries.filter(e => !bad.some(b => b.scene.id === e.scene)));
    slides.warnings.push(...drawn.warnings);
  }
  const failed = report.filter(r => !r.ok);
  const blocking = failed.filter(r => !r.optional && !r.knownIssue);
  const lines = [`# Validation: ${def.name}`, '', `${report.length} steps checked: ${report.length - failed.length} resolved, ${failed.length} failed` +
    ` (${blocking.length} blocking, ${failed.length - blocking.length} optional).` +
    (notReached.length ? `\n${notReached.length} step(s) not reached after a blocking failure (fix the first failure; they run again then).` : ''),
    '', '| | scene | step | action | target | result |', '|---|---|---|---|---|---|'];
  const targetOf = r => {
    // A check shows its condition too (state, text, count…), not only what it looks at.
    const spec = r.spec && typeof r.spec === 'object' ? r.spec : null;
    const cond = spec && r.action === 'verify' ? ['text', 'exactText', 'value', 'count', 'state'].filter(k => k in spec).map(k => ` ${k}=${JSON.stringify(spec[k])}`).join('') : '';
    const t = spec ? (String(JSON.stringify(spec[r.action]) ?? '').slice(0, 60) + cond).slice(0, 110) : typeof r.spec === 'string' ? r.spec.slice(0, 110) : '';
    return t.replace(/\|/g, '\\|');
  };
  for (const r of report) {
    const result = r.ok ? 'ok' : `${r.error}${r.suggestions?.length ? `. Closest: ${r.suggestions.map(s => `"${s}"`).join(', ')}` : ''}`;
    lines.push(`| ${r.ok ? '✔' : r.optional ? '⚠' : '✘'} | ${r.scene} | ${r.step} | ${r.action} | \`${targetOf(r)}\` | ${result.replace(/\|/g, '\\|')} |`);
  }
  if (notReached.length) {
    lines.push('', `## Not reached (${notReached.length} steps)`, '', 'Not run: an earlier step failed and they would only have waited out their timeouts. Fix the first failure and validate again.', '',
      '| scene | step | action | target | reason |', '|---|---|---|---|---|');
    for (const r of notReached) lines.push(`| ${r.scene} | ${r.step} | ${r.action ?? ''} | \`${targetOf(r)}\` | ${String(r.reason ?? 'not reached').replace(/\|/g, '\\|')} |`);
  }
  // The same review as a run's (src/review.mjs): evidence per criterion, findings, the story's decisions.
  const review = reviewOfReport();
  const audience = audienceOf(def);
  if (review && audience) review.audience = audience.name;
  // An audience with a maxSeconds: the video's length from the narration (said at about 150 words a minute).
  const long = def.audience ? lengthWarning(def) : null;
  const warnings = [...(def.warnings ?? []), ...slides.warnings, ...(long && !(def.warnings ?? []).includes(long) ? [long] : [])];
  if (long) log(`warning: ${long}`);
  if (warnings.length) lines.splice(3, 0, '', ...warnings.map(w => '⚠ ' + w));
  if (review) lines.splice(3, 0, '', `**${review.label}**${review.open ? ` · ${review.open} finding(s) to decide` : ''}`, ...review.evidence.map(e => `- AC${e.id}: ${e.strength} (${e.reasons.join('; ')})`));
  if (audience) lines.splice(1, 0, '', `Audience: ${audience.label}`);
  fs.writeFileSync(path.join(outDir, 'validation.json'), JSON.stringify({ steps: report.length, failed: failed.length, blocking: blocking.length, audience, report, notReached, review,
    fixtures: ran.fixtures ?? [], artifacts: ran.artifacts ?? [], warnings }, null, 2));
  fs.writeFileSync(path.join(outDir, 'validation.md'), lines.join('\n') + '\n');
  console.log(lines.slice(2).join('\n'));
  return { steps: report.length, failed: failed.length, blocking: blocking.length, ...(notReached.length ? { notReached: notReached.length } : {}), report: path.join(outDir, 'validation.md') };
}

/**
 * Draws the tour's slide scenes into outDir/slides/ (src/slides.mjs). Returns { files: { <scene id>: png },
 * warnings, entries } (entries: one validation line per slide). A slide that can't be drawn is a TOOLING failure.
 */
async function drawSlides(def, scenes, tourDir, outDir, { only = null } = {}) {
  const all = scenes.filter(s => !s.offCamera);
  // only: a part of the scenes (slides before the run, or after it); numbered among all of them.
  const filmed = only ? all.filter(s => only.includes(s)) : all;
  // What a voice would misread in the narration, for every filmed scene (slides or not).
  const spoken = filmed.flatMap(s => narrationWarnings(s.narration, def.pronounce).map(w => `${s.id} narration: ${w}`));
  const todo = filmed.filter(s => s.slide);
  if (!todo.length) return { files: {}, frames: {}, warnings: spoken, entries: [] };
  let r;
  try { r = await renderSlides(todo, { outDir, dir: tourDir, style: def.slides, log, total: all.length }); } catch (e) {
    if (/slide image/.test(e.message)) throw new ConfigError(e.message);
    throw new Failure('tooling', `couldn't draw the slides: ${e.message}`);
  }
  // The deck page has every slide drawn so far in this run folder (before the run and after it).
  const drawn = Object.fromEntries(all.filter(s => s.slide).map(s => [s.id, path.join(outDir, 'slides', `${s.id}.png`)]).filter(([id, f]) => r.files[id] || fs.existsSync(f)));
  const sheet = contactSheet(outDir, all.filter(s => drawn[s.id]), { ...drawn, ...r.files });
  const entries = todo.map(s => {
    const w = r.warnings.find(x => x.startsWith(`${s.id}:`));
    return { scene: s.id, step: '-', action: 'slide', ok: true, ...(w ? { warning: w } : {}), spec: { slide: s.slide.heading ?? s.title } };
  });
  const warnings = [...r.warnings, ...spoken];
  for (const w of warnings) log(`warning: ${w}`);
  log(`slides: ${sheet}`);
  return { ...r, warnings, entries, sheet };
}

/**
 * The tour as it ran, in <run>/source/: tour.json plus its own files (slide images, the "pages" folder, upload files)
 * with paths rewritten into the copy, so `aft run <run>/source/tour.json` re-renders it later, wherever the original
 * was (a temp folder, another checkout). Platform files (fragments, fixtures) stay with the platform, by name.
 */
function keepSource(def, tourDir, outDir, args = {}) {
  if (!def.tourFile || !/\.json$/i.test(def.tourFile)) return null;
  const src = path.join(outDir, 'source');
  const assets = path.join(src, 'assets');
  let raw;
  try { raw = JSON.parse(fs.readFileSync(def.tourFile, 'utf8')); } catch { return null; }
  const taken = new Map();
  const copy = abs => {
    if (taken.has(abs)) return taken.get(abs);
    let name = path.basename(abs), n = 1;
    while ([...taken.values()].includes(`assets/${name}`)) name = `${path.parse(abs).name}-${++n}${path.extname(abs)}`;
    fs.mkdirSync(assets, { recursive: true });
    fs.copyFileSync(abs, path.join(assets, name));
    taken.set(abs, `assets/${name}`);
    return `assets/${name}`;
  };
  for (const [i, s] of (raw.scenes ?? []).entries()) {
    // A shared slide is copied in as it was used (the copy stands alone).
    // (def.scenes may have bookends inserted: its scenes say where they were written.)
    const d = def.scenes?.find(x => x.written === i + 1) ?? (def.scenes?.[i]?.written === undefined ? def.scenes?.[i] : null);
    if (s.slide?.use && d?.slide) { s.slide = { ...d.slide }; s.narration ??= d.narration; }
    // Images: a file name, or an image object with a "file" (captures and stills are made by the run).
    const own = i => {
      if (typeof i === 'string') return copy(path.resolve(tourDir, i));
      if (i && typeof i === 'object' && typeof i.file === 'string') return { ...i, file: copy(path.resolve(tourDir, i.file)) };
      return i;
    };
    if (s.slide?.image) s.slide.image = own(s.slide.image);
    if (Array.isArray(s.slide?.images)) s.slide.images = s.slide.images.map(own);
    for (const st of s.steps ?? []) if (st.upload) st.files = [st.files].flat().map(f => {
      const abs = path.resolve(tourDir, f);
      return fs.existsSync(abs) ? copy(abs) : f; // a platform fixture file: found by the platform again
    });
  }
  fs.mkdirSync(src, { recursive: true });
  // (Not when the run folder is inside the pages folder: that copy would contain itself.)
  const inside = (a, b) => { const r = path.relative(b, a); return !r.startsWith('..') && !path.isAbsolute(r); };
  if (def.pagesDir && !inside(outDir, def.pagesDir)) { fs.cpSync(def.pagesDir, path.join(src, 'pages'), { recursive: true }); raw.pages = 'pages'; }
  else if (def.pagesDir) raw.pages = path.relative(src, def.pagesDir).split(path.sep).join('/');
  // The findings document comes along, so the copy summarizes its findings too.
  if (def.findingsFile && fs.existsSync(def.findingsFile)) { fs.copyFileSync(def.findingsFile, path.join(src, 'findings.md')); raw.findings = 'findings.md'; }
  // The tour's own slide look: a logo and a font file, relative to the tour.
  for (const k of ['logo', 'font']) {
    const v = raw.slides?.[k];
    if (typeof v === 'string' && (k === 'logo' || /\.(woff2?|ttf|otf)$/i.test(v)) && fs.existsSync(path.resolve(tourDir, v))) raw.slides[k] = copy(path.resolve(tourDir, v));
  }
  // --bookends / --no-bookends: the copy says what this run did.
  const bookends = bookendsOf(args);
  if (bookends !== undefined) raw.bookends = bookends;
  raw.$schema = schemaRef(src, 'tour');
  const file = path.join(src, path.basename(def.tourFile));
  fs.writeFileSync(file, JSON.stringify(raw, null, 2) + '\n');
  return file;
}

/**
 * Runs fn (a render or a validate) and then writes <outDir>/findings/ when the tour has a findings document
 * (src/findings.mjs), passed or failed: a failure is part of what the spike found.
 */
async function withFindings(def, outDir, done, fn) {
  const note = r => { try { const f = writeFindings(def, outDir, r); if (f) log(`findings: ${f}`); } catch (e) { log(`findings: not written (${e.message})`); } };
  try {
    const r = await fn();
    note({ status: r?.blocking ? 'failed' : done, ...(r?.video ? { video: path.basename(r.video), seconds: r.seconds } : {}), ...(r?.blocking ? { error: `${r.blocking} step(s) can't be resolved` } : {}) });
    return r;
  } catch (e) {
    note({ status: 'failed', class: classify(e), error: e.message.split('\n')[0].slice(0, 300) });
    throw e;
  }
}

// ---- Render (narrate → record → cut → mux → join) ----------------------------------------------------------------

/**
 * aft run --from-stage [<name>] [--from-scene N]: record only from scene N on, starting from a live stage of the same
 * tour (aft stage --until-scene N-1). The stage did the setup and the earlier scenes once; their data stays the
 * stage's (undone at aft stage end), so iterating on later scenes never re-creates it (no "id already in use").
 * Returns what the run needs: the stage's run tag, captured {vars.x}, pins, data lookups, browser state and URL.
 */
async function carryFromStage(def, args) {
  if (!args.record) throw new UsageError('--from-stage records: use it with aft run');
  if (!def.raw) throw new UsageError("--from-stage needs a tour.json (code tours can't be staged)");
  if (args.fromStep || args.untilStep) throw new UsageError('--from-stage counts by scene: use --from-scene N, not --from-step / --until-step');
  const name = typeof args.fromStage === 'string' ? args.fromStage : stageName(def.name, def.env);
  const s = readSessions(toolRoot).find(x => x.name === name);
  if (!s?.alive || !s.port) throw new UsageError(`No live stage "${name}" (stages: ${listStages(toolRoot).filter(x => x.alive).map(x => x.name).join(', ') || 'none'}); start one: aft stage <tour> --until-scene <N-1>`);
  const c = await call(s, 'carry', {});
  if (c.error) throw new UsageError(`stage ${name}: ${c.error}`);
  if (c.state !== 'staged') throw new UsageError(`stage ${name} is ${c.state}${c.state === 'failed' ? ' (it stopped at a failure)' : ''}: --from-stage needs a staged one`);
  if (path.resolve(c.tourFile) !== path.resolve(def.tourFile)) throw new UsageError(`stage ${name} is of ${c.tourFile}, not ${def.tourFile}`);
  if ((s.env ?? null) !== (def.env ?? null)) throw new UsageError(`stage ${name} is on ${s.env ?? 'the default environment'}, this run on ${def.env ?? 'the default'}: give --target ${s.env}`);
  const p = c.point ?? {};
  const fallback = p.setupOnly ? 1 : p.untilScene && !p.step ? p.untilScene + 1 : null;
  const fromScene = args.fromScene !== undefined ? Number(args.fromScene) : fallback;
  if (!fromScene) throw new UsageError(`stage ${name} stopped ${describePoint(p)}, partway through a scene: give --from-scene N (the first scene to record)`);
  // Scenes count as written in the file (bookends have no number), as the stage, the UI and converse count them.
  const writtenCount = def.scenes ? def.scenes.filter(x => x.written != null).length : def.raw.scenes.length;
  if (!Number.isInteger(fromScene) || fromScene < 1 || fromScene > writtenCount) throw new UsageError(`--from-scene takes a scene number from 1 to ${writtenCount} (got "${args.fromScene}")`);
  if (fallback && fromScene !== fallback) log(`warning: stage ${name} stopped ${describePoint(p)}, but recording starts at scene ${fromScene}: the state may not match what that scene expects`);
  log(`from stage ${name} (${c.reached ?? describePoint(p)}): recording scenes ${fromScene}-${writtenCount}`);
  // fromNumber: that scene's position among the scenes as loaded (bookends included).
  const fromNumber = def.scenes?.find(x => x.written === fromScene)?.number ?? fromScene;
  return { ...c, name, fromScene, fromNumber };
}

/**
 * aft run --reuse [<run>]: which browser scenes' footage an earlier run (the one given, else the newest finished
 * recording of this tour) still has, unchanged (src/reuse.mjs). null: record everything.
 */
function reuseFor(def, fp, args, outDir, speech, carry, scenes = []) {
  if (!fp) throw new UsageError('--reuse needs a tour.json (a code tour has no steps to compare)');
  if (carry) throw new UsageError('--reuse and --from-stage both pick what to record: use one');
  if (args.fromStep || args.untilStep) throw new UsageError('--reuse picks where recording starts: not with --from-step / --until-step');
  const force = args.recordAgain === undefined || args.recordAgain === true ? [] : String(args.recordAgain).split(',').map(x => x.trim()).filter(Boolean);
  if (force.some(n => !/^\d+$/.test(n) || !def.raw.scenes[n - 1])) throw new UsageError(`--record-again takes scene numbers, 1 to ${def.raw.scenes.length}, comma-separated (got "${args.recordAgain}")`);
  const load = f => loadTourJson(f, { env: envOf(args), baseUrl: args.baseUrl, role: args.role, toolRoot });
  let dir, p;
  if (args.reuseFrom && !args.reuse) {
    // Several audiences in one command: of the earlier audiences' recordings, the one that shares the most footage.
    let best = null;
    try { best = bestSource(fp, args.reuseFrom, { load, speech, force }); } catch (e) { log(`reuse: the earlier audiences' runs can't be compared (${e.message.split('\n')[0]}); recording everything`); }
    if (!best) { log('reuse: no browser footage of an earlier audience fits this one (its narration or scenes differ from the start); recording everything'); return null; }
    ({ dir, plan: p } = best);
  } else {
    try { dir = findSource(args.reuse, outDir); } catch (e) { throw new UsageError(e.message); }
    if (!dir) { log('reuse: no earlier finished recording of this tour; recording everything'); return null; }
    let src;
    try { src = sourceFingerprints(dir, load, speech); }
    catch (e) { log(`reuse: ${path.basename(dir)}'s tour can't be compared (${e.message.split('\n')[0]}); recording everything`); return null; }
    if (!src) { log(`reuse: ${dir} has neither reuse.json nor a source/ tour; recording everything`); return null; }
    if (!src.exact) log(`reuse: ${path.basename(dir)} was made before reuse.json: compared with its source/ tour, using today's platform files (fragments, fixtures)`);
    p = reusePlan(fp, src.fp, dir, { force });
  }
  if (p.all) {
    // No browser: the slides' captures must come from the earlier run too, each one shot the same way (its hash).
    const planned = plannedCaptures(scenes);
    if (planned.length) {
      const old = readJsonFile(path.join(dir, 'captures.json'))?.captures ?? [];
      const used = new Set();
      const captures = [];
      for (const c of planned) {
        const hit = old.find(o => o.hash === c.hash && !used.has(o.id) && fs.existsSync(path.join(dir, o.file ?? `captures/${o.id}.png`)));
        if (!hit) { log(`reuse: ${c.sceneId}'s capture ${c.id} isn't in ${path.basename(dir)} (new, or shot differently): recording everything`); return null; }
        used.add(hit.id);
        captures.push({ from: hit, to: c });
      }
      p.captures = captures;
    }
  }
  const ids = p.scenes.map(s => s.id).join(', ');
  if (p.all) log(`reuse: no browser scene changed since ${path.basename(dir)}: footage of ${ids || 'no scene'} taken from it; the browser isn't started`);
  else if (p.scenes.length) log(`reuse: footage of ${ids} from ${path.basename(dir)}; ${p.changed}: recorded again from there`);
  else log(`reuse: nothing to reuse from ${path.basename(dir)} (${p.changed}); recording everything`);
  if (p.captures) log(`reuse: ${p.captures.length} capture(s) taken from ${path.basename(dir)}`);
  return p.all || p.scenes.length ? p : null;
}

/** The reuse-all case: the earlier run's stills of the reused scenes and its captures, under this run's ids. */
function copyReusedImages(outDir, reuse) {
  for (const r of reuse.scenes) {
    const from = path.join(reuse.dir, 'screens', `${r.from}.png`);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.join(outDir, 'screens'), { recursive: true });
    fs.copyFileSync(from, path.join(outDir, 'screens', `${r.id}.png`));
  }
  if (!reuse.captures?.length) return;
  fs.mkdirSync(path.join(outDir, 'captures'), { recursive: true });
  const captures = reuse.captures.map(({ from, to }) => {
    const file = `captures/${to.id}.png`;
    fs.copyFileSync(path.join(reuse.dir, from.file ?? `captures/${from.id}.png`), path.join(outDir, file));
    return { ...from, id: to.id, scene: to.sceneId, index: to.index, hash: to.hash, file, reusedFrom: `${path.basename(reuse.dir)}/${from.id}` };
  });
  fs.writeFileSync(path.join(outDir, 'captures.json'), JSON.stringify({ schema: 'aft-captures/1', captures }, null, 2) + '\n');
}

/** Appends a warning to report.json (and report.md) after the run wrote them. */
function noteWarning(outDir, warning) {
  try {
    const rj = path.join(outDir, 'report.json');
    if (!fs.existsSync(rj)) return;
    const r = JSON.parse(fs.readFileSync(rj, 'utf8'));
    fs.writeFileSync(rj, JSON.stringify({ ...r, warnings: [...(r.warnings ?? []), warning] }, null, 2));
    fs.appendFileSync(path.join(outDir, 'report.md'), `\n⚠ ${warning}\n`);
  } catch { /* the report is best effort here */ }
}

/** A run that reused every browser scene ran no checks: its report is the earlier run's, saying so (with this run's audience). */
function reportReuse(outDir, reuse, def = {}) {
  const note = `No browser scene changed since ${reuse.dir}: its footage was reused and the app wasn't run, so the checks below are that run's.`;
  const old = (() => { try { return JSON.parse(fs.readFileSync(path.join(reuse.dir, 'report.json'), 'utf8')); } catch { return null; } })();
  const audience = audienceOf(def);
  if (old?.review) old.review.audience = audience?.name;
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ ...(old ?? { schema: 'aft-report/1', result: 'PASSED' }), audience, reusedFrom: reuse.dir,
    reused: reuse.scenes.map(s => ({ scene: s.id, from: s.from })), warnings: [note, ...(old?.warnings ?? [])] }, null, 2));
  const md = fs.existsSync(path.join(reuse.dir, 'report.md')) ? fs.readFileSync(path.join(reuse.dir, 'report.md'), 'utf8') : '';
  fs.writeFileSync(path.join(outDir, 'report.md'), `> ${note}\n\n${md}`);
}

async function render(def, tourDir, outDir, args) {
  // --slides-only: the slides as pictures (and slides/index.html, the whole deck), in seconds: no voice, no video.
  if (args.slidesOnly) {
    const scenes = scenesOf(def, tourDir);
    // A preview: slides filled in from a run's results show ‹key› for what only the run can say.
    const post = scenes.filter(s => !s.offCamera && phaseOf(s, scenes) === 'post');
    expandScenes(scenes.filter(s => s.slide && !post.includes(s)), bindFor(def, scenes, outDir), { tourDir, outDir });
    expandScenes(post, bindFor(def, scenes, outDir, { lenient: true }), { tourDir, outDir });
    const r = await drawSlides(def, scenes, tourDir, outDir);
    if (!r.sheet) throw new UsageError('--slides-only: this tour has no slide scenes');
    console.log(`slides: ${r.sheet}`);
    return { slides: Object.values(r.files), sheet: r.sheet, warnings: r.warnings };
  }
  requireFfmpeg();
  // Voice roles ("@customer"), before any voice is resolved or fingerprinted.
  useSpeaker(def, args);
  // Checked before anything is spoken or recorded, so a bad value fails at once.
  let cap;
  try { cap = captionSettings(def.video, args); } catch (e) { throw new UsageError(e.message); }
  let tls;
  try { tls = timelineSettings(def.video, args); } catch (e) { throw new UsageError(e.message); }
  // The final file (--size, --codec over the tour's "video", over the platform's); --legacy-render: the old pipeline.
  const choice = videoChoice(args, def.video);
  const { L, look } = await lookFor(def, tourDir, args);
  // The machine's clock for timeline.json: from the run's start (run.json) through each phase of this render.
  const clockAt = { start: (() => { try { return Date.parse(JSON.parse(fs.readFileSync(path.join(outDir, 'run.json'), 'utf8')).startedAt) || Date.now(); } catch { return Date.now(); } })() };
  const tail = args.tail !== undefined ? Number(args.tail) : 0.75;
  const provider = args.speech ?? (args.voice === 'silent' ? 'silent' : defaultProvider());
  const carry = args.fromStage ? await carryFromStage(def, args) : null;
  // --from-stage: the scenes the stage already did are neither recorded nor in the video.
  const scenes = scenesOf(def, tourDir).filter(s => !carry || s.number >= (carry.fromNumber ?? carry.fromScene));
  // Off-camera scenes run (and are checked) but have no narration, clip or caption.
  const filmed = scenes.filter(s => !s.offCamera);
  // Slides filled in from the run's results (results, criteria with ticks, captures, stills, {result.*}) are spoken
  // and drawn after the browser scenes; the rest now, with their templates and bindings filled in.
  const post = filmed.filter(s => phaseOf(s, scenes) === 'post');
  for (const s of post) s.pending = true;
  expandScenes(filmed.filter(s => s.slide && !post.includes(s)), bindFor(def, scenes, outDir), { tourDir, outDir });
  writeScript(outDir, scenes);
  // Which voice says each scene (src/tts.mjs voiceFor): the scene's own "voice", else --voice, else the audience's,
  // else the tour's (or its platform's); "@role" is a voice role (def.voiceRoles); names may be short ("Zira").
  // Checked before anything is spoken, so a typo fails at once with the installed list.
  const speaker = s => ({ scene: s, cli: args.voice, audience: def.audience, tour: def.voice, roles: def.voiceRoles });
  const voiceOf = async s => {
    let v;
    try { v = voiceFor(speaker(s)); } catch (e) { throw new ConfigError(`${s.id}: ${e.message}`); }
    const fromCli = s.voice == null && args.voice != null && args.voice !== 'silent';
    try { return await resolveVoice(v, { provider }); } catch (e) {
      // A tour's or scene's voice is usually a Windows one ("Zira"): with --speech piper, Piper's default voice says it.
      if (provider === 'piper' && !fromCli) {
        const fallback = await resolveVoice(undefined, { provider });
        log(`${s.id}: voice "${v}" isn't a Piper voice; ${fallback ?? 'the default'} says it (--voice picks one)`);
        return fallback;
      }
      throw new ConfigError(`${s.voice ? `${s.id}: ` : ''}${e.message}`);
    }
  };
  const rateOf = s => rateFor({ scene: s, cli: args.rate, audience: def.audience, tour: def.rate });
  for (const s of filmed) { s.voiceName = await voiceOf(s); s.wav = path.join(outDir, `${s.id}.wav`); }
  const used = [...new Set(filmed.map(s => s.voiceName ?? '(system default)'))];
  if (provider !== 'silent') log(`voice${used.length > 1 ? 's' : ''}: ${used.join(', ')}`);
  const timed = async s => {
    s.narrationSeconds = wavSeconds(s.wav) ?? await duration(s.wav);
    s.seconds = s.narrationSeconds + Math.max(s.hold != null ? Number(s.hold) : tail, look?.transitions ? Number(look.transitions.seconds) : 0); // "hold": the pause after its narration; a transition never eats into it
  };
  // A slide filled in from the run's results is spoken after the run (below), one at a time.
  const say = async s => {
    s.words = (await speak({ text: spokenText(s.narration, def.pronounce), wav: s.wav, voice: s.voiceName, rate: rateOf(s), provider }))?.words ?? [];
    await timed(s);
  };
  const now = filmed.filter(s => !post.includes(s));
  // The narration (one voice process for every scene known now) and the slides are made while the app starts, signs in
  // and sets up its data: a recorded scene waits only for its own pacing (Tour.scene awaits the narration plan).
  const voiced = voices.speakMany(now.map(s => ({ text: spokenText(s.narration, def.pronounce), wav: s.wav, voice: s.voiceName, rate: rateOf(s) })), { provider })
    .then(async said => {
      for (const [i, s] of now.entries()) { s.words = said?.[i]?.words ?? []; await timed(s); }
      clockAt.voicedAt = Date.now();
      log(`narration (${provider}): ${now.length} scenes, ${num(now.reduce((a, s) => a + s.seconds, 0))} s${post.length ? ` (${post.length} slide(s) after the run)` : ''}`);
    }, e => { throw e.failure || e instanceof ConfigError ? e : new Failure('tooling', `the narration couldn't be made (${provider}): ${e.message}`); });
  const slidesP = drawSlides(def, scenes, tourDir, outDir, { only: scenes.filter(s => !post.includes(s)) });
  voiced.catch(() => {}); slidesP.catch(() => {}); // awaited below; a failure is reported there, not as an unhandled rejection
  const settled = () => Promise.allSettled([voiced, slidesP]);
  const source = keepSource(def, tourDir, outDir, args);
  if (source) log(`source: ${source} (re-render with aft run on it)`);

  const clipsDir = path.resolve(args.clips ?? (args.record ? path.join(outDir, 'clips') : path.join(tourDir, 'clips', def.name)));
  // What each browser scene depends on (reuse.json), so a later --reuse can tell which footage still holds.
  // (As configured: names and roles, not resolved voices; a role that doesn't resolve is fingerprinted as written.)
  const speech = (s, d) => {
    const at = { scene: s, cli: args.voice, audience: d.audience, tour: d.voice, roles: d.voiceRoles };
    let voice;
    try { voice = voiceFor(at) ?? null; } catch { voice = s.voice ?? (args.voice === 'silent' ? null : args.voice) ?? d.voice ?? null; }
    return { voice, rate: rateFor(at), tail: s.hold ?? tail };
  };
  const fp = args.record && def.raw && def.needsBrowser !== false ? fingerprints(def, speech) : null;
  const reuse = (args.reuse || args.reuseFrom) && args.record && def.needsBrowser !== false ? reuseFor(def, fp, args, outDir, speech, carry, scenesOf(def, tourDir)) : null;
  const reused = new Map((reuse?.scenes ?? []).map(r => [r.id, r]));
  const oldTimings = reuse ? JSON.parse(fs.readFileSync(path.join(reuse.dir, 'timings.json'), 'utf8')) : null;
  // A reused scene: its old footage (already trimmed: a range of the earlier run's footage.mp4, or its clips/<id>.mp4),
  // its old mock and known-issue captions.
  const takeOld = async s => {
    const r = reused.get(s.id);
    const f = reuseFiles.footageOf(reuse.dir, r.from);
    if (!f) throw new Failure('tooling', `reuse: ${reuse.dir} has no footage of ${r.from} (footage.mp4 or clips/${r.from}.mp4)`);
    s.footage = { file: f.file, start: f.start ?? 0, end: f.end ?? await duration(f.file) };
    if (choice.legacy) {
      // The old pipeline muxes clips: the reused footage as clips/<id>.mp4.
      fs.mkdirSync(clipsDir, { recursive: true });
      const clip = path.join(clipsDir, `${s.id}.mp4`);
      if (!f.start && f.end == null) fs.copyFileSync(f.file, clip);
      else await run('ffmpeg', ['-y', '-v', 'error', '-ss', num(s.footage.start), '-to', num(s.footage.end), '-i', f.file, '-an', ...x264(18), '-pix_fmt', 'yuv420p', clip]);
    }
    const t = oldTimings.scenes.find(x => x.id === r.from);
    const map = trimPlan(t ?? {}, oldTimings.trim ?? { mode: 'off' }).map;
    s.mocked = !!t?.mocked;
    s.notes = (t?.notes ?? []).map(n => ({ text: n.text, at: map(n.at) - t.start }));
    // The machine time it took is the earlier run's (this run didn't film it).
    if (t) { s.timing = { ...t, trim: trimPlan(t, oldTimings.trim ?? { mode: 'off' }) }; s.reused = true; }
    // How that footage was filmed (the polished look draws the cursor only over footage without the page's dot).
    s.viewport = oldTimings.viewport; s.renderedCursor = !!oldTimings.renderedCursor;
  };
  let recorded = false;
  // A tour of slides only has nothing to record: no browser, app or login.
  if (args.record && def.needsBrowser === false) log('slides only: nothing to record in a browser');
  else if (reuse?.all) {
    // Nothing the browser does changed: no app, login or browser; the checks are the earlier run's.
    for (const s of filmed.filter(x => reused.has(x.id))) await takeOld(s);
    // Its stills and captures too, for the slides filled in after the run.
    copyReusedImages(outDir, reuse);
    // Its timings under this run's scene ids, so this run can be reused in turn (the footage ranges are added below).
    const byId = new Map(reuse.scenes.map(r => [r.from, r.id]));
    fs.writeFileSync(path.join(outDir, 'timings.json'), JSON.stringify({ ...oldTimings, footage: undefined, reusedFrom: reuse.dir,
      scenes: oldTimings.scenes.filter(t => byId.has(t.id)).map(t => ({ ...t, id: byId.get(t.id) })) }, null, 2));
    reportReuse(outDir, reuse, def);
  } else if (args.record) {
    if (reuse) {
      // The unchanged scenes before the first changed one still run, to reach its state, but fast: their old footage
      // replaces what this run films of them.
      args.fromStep = reuse.fromStep;
      for (const s of scenes.filter(x => reused.has(x.id))) s.recordSeconds = 0.5;
      def.warnings = [...(def.warnings ?? []), `footage of ${[...reused.keys()].join(', ')} reused from ${reuse.dir} (unchanged); their steps ran again, unfilmed; recorded from ${reuse.changed}`];
    }
    const issues = def.raw && !args.allowDraft ? scriptIssues(def.raw) : [];
    if (issues.length) {
      await settled();
      throw new StepError(`the script isn't ready to record (${issues.length} issue(s)):\n  ${issues.map(i => `${i.scene}: ${i.error}`).join('\n  ')}\nFix tour.json (aft validate shows them too), or pass --allow-draft to record anyway.`);
    }
    clockAt.recordStart = Date.now();
    let done;
    try { done = await recordWith(def, tourDir, outDir, scenes, args, { carry, look, narration: voiced }); } catch (e) { await settled(); throw e; }
    clockAt.recordEnd = Date.now();
    if (done.partial) { await settled(); log(`partial run (${done.partial}): report written, no video rendered`); return { partial: true }; }
    recorded = true;
    const timingsFile = path.join(outDir, 'timings.json');
    const timingsDoc = JSON.parse(fs.readFileSync(timingsFile, 'utf8'));
    const timings = timingsDoc.scenes;
    clockAt.recording = { t0: Date.parse(timingsDoc.startedAt), scenes: timings.map(t => ({ id: t.id, start: t.start, end: t.end })) };
    // Long waits (loads, busy indicators, dismissed known issues) are cut or sped up; the narration never is.
    const v = def.video ?? {};
    const trim = args.noTrim ? { mode: 'off' } : { mode: v.trimWaits ?? 'cut', over: Number(v.trimWaitsOver ?? 1.5), speed: Number(v.speed ?? 4), leadIn: Number(v.leadIn ?? 0.3) };
    for (const t of timings) t.trim = trimPlan(t, trim);
    // The old pipeline and the polished look cut a clip per scene first; the single graph (src/compose.mjs) reads the
    // recording itself: recording.mp4 (the screencast) or recording.webm (Playwright's video), as timings.json says.
    if (choice.legacy || look) await cutClips(path.join(outDir, timingsDoc.recording ?? 'recording.webm'), timings, clipsDir);
    const trimmed = timings.map(t => ({ scene: t.id, seconds: +t.trim.saved.toFixed(2), windows: t.trim.windows.length })).filter(x => x.windows);
    fs.writeFileSync(timingsFile, JSON.stringify({ ...timingsDoc, trim: { ...trim, trimmed }, scenes: timings }, null, 2));
    if (trimmed.length) {
      log(`trimmed waits (${trim.mode}): ${trimmed.map(x => `${x.scene} ${x.seconds}s`).join(', ')}`);
      noteTrim(outDir, trim, trimmed);
    }
    for (const s of filmed) {
      if (reused.has(s.id)) { await takeOld(s); continue; }
      const t = timings.find(x => x.id === s.id);
      if (t) s.timing = t;
      s.viewport = timingsDoc.viewport; s.renderedCursor = !!timingsDoc.renderedCursor;
      s.mocked = !!t?.mocked;
      s.notes = (t?.notes ?? []).map(n => ({ text: n.text, at: t.trim.map(n.at) - t.start }));
    }
  }
  if (fp) writeFingerprints(outDir, reuse?.all ? { ...fp, reusedFrom: reuse.dir } : fp);
  // The voice and the slides were made meanwhile: their failures are TOOLING (or a bad slide image, config).
  await voiced;
  const slides = await slidesP;

  if (post.length) {
    // After the run: its report, stills and captures fill these slides in; then they're spoken and drawn.
    clockAt.postStart = Date.now();
    const report = readJsonFile(path.join(outDir, 'report.json'));
    // A preview (no recording) has no results: what only a run can say shows as ‹key›.
    if (!args.record) log(`${post.map(s => s.id).join(', ')}: filled in from a run's results; this render has none, so they show placeholders`);
    expandScenes(post, bindFor(def, scenes, outDir, { report, lenient: !args.record }), { tourDir, outDir });
    for (const s of post) { delete s.pending; await say(s); }
    log(`narration (${provider}), after the run: ${post.length} slide(s), ${num(post.reduce((a, s) => a + s.seconds, 0))} s`);
    const late = await drawSlides(def, scenes, tourDir, outDir, { only: post });
    Object.assign(slides.files, late.files);
    slides.frames = { ...(slides.frames ?? {}), ...(late.frames ?? {}) };
    slides.warnings = [...(slides.warnings ?? []), ...late.warnings];
    writeScript(outDir, scenes);
    clockAt.postEnd = Date.now();
  }

  if (look) return renderPolished({ def, tourDir, outDir, args, filmed, slides, clipsDir, cap, tls, clockAt, carry, reuse, L, look, choice });

  const final = videoName(outDir);
  const burnList = bar => [...(cap.mode === 'burn' ? ['captions.ass'] : []), ...(bar ? ['timeline.ass'] : [])];
  let segments = null, plan = null, encode = null;
  if (choice.legacy) {
    // --legacy-render: a clip + narration segment per scene, joined, then the captions and bar burned in a pass of their own.
    segments = [];
    for (const s of filmed) {
      const seg = await muxScene({ scene: s, clip: s.slide ? null : path.join(clipsDir, `${s.id}.mp4`), image: slides.files[s.id], frames: slides.frames?.[s.id], outDir });
      segments.push(seg.file);
      s.length = seg.length;
    }
  } else {
    let codec = choice.codec, av1 = false;
    if (codec === 'av1' && !(av1 = await media.hasEncoder('libsvtav1'))) { log('warning: --codec av1: this ffmpeg has no libsvtav1 (SVT-AV1), so the video is h264'); codec = 'h264'; }
    try { encode = media.encodeSettings({ size: choice.size, codec, av1 }); } catch (e) { throw new UsageError(e.message); }
    const { sceneLength } = await import('./compose.mjs');
    const recording = path.join(outDir, readJsonFile(path.join(outDir, 'timings.json'))?.recording ?? 'recording.webm');
    // What each scene shows: this run's footage (a window of the recording, its waits trimmed), an earlier run's
    // (reused, already trimmed), an existing clip (aft render), a slide, or a title card.
    const sourceOf = async s => {
      if (s.slide) {
        if (slides.frames?.[s.id]?.length) return { kind: 'frames', frames: slides.frames[s.id] };
        if (slides.files[s.id] && fs.existsSync(slides.files[s.id])) return { kind: 'image', file: slides.files[s.id] };
      } else if (s.footage) return { kind: 'footage', ...s.footage };
      else if (recorded && s.timing && fs.existsSync(recording)) {
        const t = s.timing;
        return { kind: 'footage', file: recording, start: t.start, end: t.end, trim: { mode: t.trim.mode, speed: t.trim.speed, windows: t.trim.windows } };
      } else if (!args.record) {
        const clip = path.join(clipsDir, `${s.id}.mp4`);
        if (fs.existsSync(clip)) return { kind: 'footage', file: clip, start: 0, end: await duration(clip) };
      }
      return { kind: 'card', text: `${s.number}. ${s.title}` };
    };
    plan = [];
    for (const s of filmed) {
      const scene = { id: s.id, number: s.number, title: s.title, seconds: s.seconds, narrationSeconds: s.narrationSeconds, wav: s.wav, source: await sourceOf(s) };
      s.length = sceneLength(scene); // before the captions and the bar are written: they are burned in the same encode
      plan.push(scene);
      console.log(`${s.id}  ${scene.source.kind === 'footage' ? `${s.reused ? 'reused footage' : 'footage'} + narration` : scene.source.kind === 'card' ? 'title card' : 'slide'}  ${num(s.length)}s`);
    }
  }
  // The narration's loudness (two passes: measured here, applied in the encode); a silent track is left alone.
  let loudnorm = null;
  if (!choice.legacy && choice.loudnorm !== false && provider !== 'silent' && filmed.length) {
    let measured = null;
    try { measured = await media.measureLoudness(filmed.map(s => s.wav), { cwd: outDir, target: choice.loudnorm }); }
    catch (e) { log(`loudness: couldn't measure the narration (${e.message.split('\n')[0]}); one pass`); }
    loudnorm = media.loudnormFilter(measured, { target: choice.loudnorm });
    if (loudnorm) log(`loudness: narration to ${choice.loudnorm} LUFS${measured && !measured.silent && measured.I != null ? ` (it was ${measured.I})` : ''}`);
  }
  clockAt.finalStart = Date.now();
  // The timeline (timeline.json; the bar, when asked for): only for a video with recorded browser footage.
  const timeline = filmed.some(s => s.timing) ? timelineOf({ args, outDir, filmed, clockAt, settings: tls, carry, reuse }) : null;
  const bar = !!(tls.bar && timeline);
  if (tls.bar && !timeline) log('timeline: no browser footage in this video, so no bar');
  if (bar) {
    const { labels } = writeTimelineAss(timeline, path.join(outDir, 'timeline.ass'), tls);
    log(`timeline: bar burned in (${tls.include.join(', ')}; ${labels} skip label(s))`);
  }
  const burn = burnList(bar);
  let vtt = null;
  if (cap.mode !== 'off') {
    // Shown as written, timed as said (pronounce substitutions), from the voice's word times.
    const cues = videoCues(filmed.map(s => ({ id: s.id, length: s.length, mocked: s.mocked, notes: s.notes,
      words: timeWords(spokenText(s.narration), t => spokenText(t, def.pronounce), s.words, s.narrationSeconds) })), cap);
    // Burned in: the .vtt isn't named after the video, or players would show the words twice.
    vtt = cap.mode === 'burn' ? 'captions.vtt' : videoName(outDir, 'vtt');
    writeVtt(cues, path.join(outDir, vtt));
    if (cap.mode === 'burn') {
      writeAss(cues, path.join(outDir, 'captions.ass'), cap);
      log(`captions: burned in (${cap.preset !== 'classic' ? `${cap.preset}, ` : ''}${cap.maxCharsPerLine} characters × ${cap.maxLines} lines${cap.maxWords ? `, ${cap.maxWords} words` : ''}${cap.highlight !== 'off' ? `, highlight: ${cap.highlight}` : ''})`);
    } else if (cap.mode !== 'soft' && cap.highlight !== 'off') log('captions: highlight only shows when they are burned in (--captions burn)');
  }
  let file, seconds = null;
  if (choice.legacy) {
    // Burned captions, the timeline bar and embedded captions are a last pass (or two) over the joined video.
    const joined = burn.length || cap.mode === 'soft' ? 'joined.mp4' : final;
    file = await concat(segments, outDir, joined);
    if (burn.length) await burnCaptions(joined, burn, cap.mode === 'soft' ? 'burned.mp4' : final, outDir);
    if (cap.mode === 'soft') await embedCaptions(burn.length ? 'burned.mp4' : joined, vtt, final, outDir);
    if (joined !== final) {
      for (const f of [joined, 'burned.mp4']) fs.rmSync(path.join(outDir, f), { force: true });
      file = path.join(outDir, final);
    }
  } else {
    // One ffmpeg for the whole video (src/compose.mjs): trims, scenes, captions, bar, loudness and the encode; the
    // footage it used goes to footage.mp4 in the same pass (what a later --reuse takes).
    const { compose } = await import('./compose.mjs');
    const footageOut = plan.some(p => p.source.kind === 'footage') ? 'footage.mp4' : null;
    const result = await compose({ outDir, output: final, encode, scenes: plan, overlays: burn, softSubtitles: cap.mode === 'soft' ? vtt : null, audio: { loudnorm }, footageOut }, { log });
    file = result.file;
    seconds = result.seconds ?? null;
    const timingsFile = path.join(outDir, 'timings.json');
    if (fs.existsSync(timingsFile)) {
      const doc = JSON.parse(fs.readFileSync(timingsFile, 'utf8'));
      fs.writeFileSync(timingsFile, JSON.stringify({ ...doc, footage: result.footage ?? undefined }, null, 2));
    }
  }
  if (timeline) writeTimeline(outDir, timeline, tls, { bar, finalSeconds: (Date.now() - clockAt.finalStart) / 1000 });
  seconds ??= await duration(file);
  const bytes = fs.statSync(file).size;
  const size = choice.legacy ? 'legacy' : encode.size, codec = choice.legacy ? 'h264' : encode.codec;
  // The audience's length limit, against the video as made.
  const long = def.audience?.maxSeconds && seconds > Number(def.audience.maxSeconds) ? lengthWarning(def, seconds) : null;
  if (long) { log(`warning: ${long}`); noteWarning(outDir, long); }
  console.log(`Done: ${file}  (${num(seconds)} s, ${megabytes(bytes)}, ${choice.legacy ? 'legacy render' : `${size} ${codec}`})`);
  // A finished video needs none of what made it (scene audio, the raw recording, segments; clips/ unless the old
  // pipeline made them, since its reuse takes them): --keep-intermediates keeps them. Never after a failure.
  if (!args.keepIntermediates) {
    const { pruneIntermediates } = await import('./intermediates.mjs');
    const p = pruneIntermediates(outDir, { legacy: choice.legacy, log });
    if (p?.removed?.length) log(`intermediates: removed ${p.removed.length} file(s), ${megabytes(p.bytes ?? 0)} (--keep-intermediates keeps them)`);
  }
  return { video: file, seconds: +num(seconds), bytes, size, codec };
}

// ---- The look ("video.look"; AGENTS.md, Look) ----------------------------------------------------------------------

/**
 * Which look a render uses: --look, else the tour's (or platform's) video.look, else AFT_LOOK, else plain. Read
 * here, cheaply, so a plain render never loads src/look.mjs; a bad value is a usage error before anything is spoken.
 */
function lookName(def, args) {
  const [where, v] = args.look !== undefined ? ['--look', args.look] : def.video?.look !== undefined ? ['video.look', def.video.look]
    : process.env.AFT_LOOK ? ['AFT_LOOK', process.env.AFT_LOOK] : ['', 'plain'];
  if (!['plain', 'polished'].includes(v)) throw new UsageError(`${where}: expected plain or polished, not ${JSON.stringify(v)}`);
  return v;
}

/**
 * The polished look's settings (src/look.mjs lookSettings), with video.music resolved against the tour's folder;
 * { L: null, look: null } for the plain look. Bad values are usage errors, a missing music file a config error.
 */
async function lookFor(def, tourDir, args) {
  if (lookName(def, args) !== 'polished') return { L: null, look: null };
  let L;
  try { L = await import('./look.mjs'); } catch (e) {
    // A checkout without the look's builders: the default falls back to plain; asking for polished is an error.
    if (e.code !== 'ERR_MODULE_NOT_FOUND' || !/look\.mjs/.test(e.message) || args.look !== undefined || def.video?.look !== undefined || process.env.AFT_LOOK) throw e;
    log('look: plain (src/look.mjs is not in this checkout)');
    return { L: null, look: null };
  }
  let look;
  try { look = L.lookSettings(def.video ?? {}, args); } catch (e) { throw new UsageError(e.message); }
  if (look.look !== 'polished') return { L: null, look: null };
  if (look.music) {
    const file = path.resolve(tourDir, look.music.file);
    if (!fs.existsSync(file)) throw new ConfigError(`video.music: ${file} not found (it is relative to the tour; --no-music leaves it out)`);
    look = { ...look, music: { ...look.music, file } };
  }
  const on = [look.zoom && `zoom ${look.zoom.max}×`, look.cursor && 'cursor', look.frame && 'frame',
    look.transitions && `${look.transitions.kind} ${look.transitions.seconds}s`, look.pushIn && 'push-in', look.cards && 'cards',
    look.loudness && `${look.loudness.I} LUFS`, look.music && `music ${path.basename(look.music.file)}`, look.chapters && 'chapters'].filter(Boolean);
  log(`look: polished (${on.join(', ') || 'every feature off'}; --look plain for the plain video)`);
  return { L, look };
}

/**
 * The polished video, from the narrated scenes (and, after a recording, the clips and their event logs): a title card
 * before the first scene and an end card after a recording; each browser scene's footage zoomed on its actions and
 * framed; one overlay (look.ass: the cursor, click ripples, key chips); crossfades, whose overlap moves the captions,
 * the timeline and the chapters; music and loudness in the one final encode. The executors are src/render.mjs's.
 */
async function renderPolished({ def, tourDir, outDir, args, filmed, slides, clipsDir, cap, tls, clockAt, carry, reuse, L, look, choice = {} }) {
  const R = await import('./render.mjs');
  const size = [1920, 1080];
  const recorded = !!(args.record && def.needsBrowser !== false);
  // Cards are minimal slides (slides.mjs's blocks), with silent audio: the title from the story, the end from the report.
  const reportFile = path.join(outDir, 'report.json');
  const report = recorded && fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, 'utf8')) : null;
  const made = look.cards ? L.cardScenes({ story: def.story ?? null, app: def.platform ?? null, report, cards: look.cards }) : {};
  const title = made.title ?? null, end = recorded ? made.end ?? null : null;
  const cards = [title, end].filter(Boolean);
  let drawn = { files: {}, frames: {} };
  if (cards.length) {
    try { drawn = await renderSlides(cards, { outDir, dir: tourDir, style: def.slides, log, total: filmed.length }); } catch (e) {
      throw new Failure('tooling', `couldn't draw the title and end cards: ${e.message}`);
    }
    for (const c of cards) { c.wav = path.join(outDir, `${c.id}.wav`); R.writeSilentWav(c.wav, c.seconds); c.narrationSeconds = 0; }
  }
  const all = [...(title ? [title] : []), ...filmed, ...(end ? [end] : [])];

  // Each recorded browser scene: its events in clip time and its zoom plan. The cursor is drawn only over footage
  // filmed without the page's own dot (timings.json renderedCursor; a reused scene: the earlier run's).
  const footage = new Map();
  for (const s of filmed) {
    if (s.slide || !s.timing || !fs.existsSync(path.join(clipsDir, `${s.id}.mp4`))) continue;
    const viewport = s.viewport ?? def.viewport ?? { width: 1440, height: 810 };
    const clipSeconds = s.timing.end - s.timing.start - (s.timing.trim?.saved ?? 0);
    const p = L.scenePlan({ timing: s.timing, length: Math.max(clipSeconds, s.seconds), clipSeconds, viewport, settings: look, zoom: s.zoom !== false });
    footage.set(s.id, { ...p, viewport, cursor: !!(look.cursor && s.renderedCursor) });
  }
  const layout = look.frame && footage.size ? L.frameLayout(look.frame, size, [...footage.values()][0].viewport) : null;
  const assets = layout ? await R.makeFrameAssets(layout, L.frameColors(look.frame, def.slides ?? {}), outDir, look.frame.shadow) : null;

  const segments = [];
  for (const s of all) {
    const f = footage.get(s.id);
    const seg = await R.muxPolished({ scene: s, clip: s.slide || s.card ? null : path.join(clipsDir, `${s.id}.mp4`),
      image: slides.files[s.id] ?? drawn.files[s.id], frames: slides.frames?.[s.id] ?? drawn.frames?.[s.id], outDir, size,
      ...(f ? { footage: { plan: f.plan, layout, assets, rect: L.footageRect(layout, f.viewport, size) } } : {}) });
    segments.push(seg);
  }
  // Transitions overlap the scenes: from here on every time (captions, overlay, timeline, chapters) is in the joined video.
  const x = L.xfadePlan(segments.map(g => g.length), look.transitions ? Number(look.transitions.seconds) : 0);
  all.forEach((s, k) => { s.start = x.starts[k]; s.length = x.effective[k]; });
  clockAt.finalStart = Date.now();

  const ass = [];
  const overlay = all.filter(s => footage.has(s.id)).map(s => {
    const f = footage.get(s.id);
    return { start: s.start, length: s.length, events: f.events, plan: f.plan, viewport: f.viewport, cursor: f.cursor };
  });
  // The cursor and ripples over footage filmed without the page's dot; key chips over any footage.
  const overlayText = L.overlayAss({ scenes: overlay, settings: look, layout, size, ...(def.slides?.accent ? { accent: def.slides.accent } : {}) });
  if (overlayText) {
    fs.writeFileSync(path.join(outDir, 'look.ass'), overlayText, 'utf8');
    ass.push('look.ass');
  }
  let vtt = null;
  if (cap.mode !== 'off') {
    // Cards say nothing: their empty cues are left out.
    const cues = videoCues(all.map(s => ({ id: s.id, length: s.length, mocked: s.mocked, notes: s.notes,
      words: s.card ? [] : timeWords(spokenText(s.narration), t => spokenText(t, def.pronounce), s.words, s.narrationSeconds) })), cap)
      .filter(c => c.note || c.lines.length || !String(c.id).startsWith('card-'));
    vtt = cap.mode === 'burn' ? 'captions.vtt' : videoName(outDir, 'vtt');
    writeVtt(cues, path.join(outDir, vtt));
    if (cap.mode === 'burn') {
      writeAss(cues, path.join(outDir, 'captions.ass'), cap);
      ass.push('captions.ass');
      log(`captions: burned in (${cap.preset !== 'classic' ? `${cap.preset}, ` : ''}${cap.maxCharsPerLine} characters × ${cap.maxLines} lines${cap.maxWords ? `, ${cap.maxWords} words` : ''}${cap.highlight !== 'off' ? `, highlight: ${cap.highlight}` : ''})`);
    } else if (cap.mode !== 'soft' && cap.highlight !== 'off') log('captions: highlight only shows when they are burned in (--captions burn)');
  }
  const timeline = filmed.some(s => s.timing) ? timelineOf({ args, outDir, filmed: all, clockAt, settings: tls, carry, reuse }) : null;
  const bar = !!(tls.bar && timeline);
  if (tls.bar && !timeline) log('timeline: no browser footage in this video, so no bar');
  if (bar) {
    const { labels } = writeTimelineAss(timeline, path.join(outDir, 'timeline.ass'), tls);
    ass.push('timeline.ass');
    log(`timeline: bar burned in (${tls.include.join(', ')}; ${labels} skip label(s))`);
  }
  let chaptersFile = null;
  if (look.chapters) {
    fs.writeFileSync(path.join(outDir, 'chapters.txt'), L.chaptersMetadata(all.map(s => ({ title: s.title || s.id, start: s.start, end: s.start + s.length }))), 'utf8');
    chaptersFile = 'chapters.txt';
  }
  const final = videoName(outDir), joined = cap.mode === 'soft' ? 'joined.mp4' : final;
  // The final file's size and codec (--size, --codec), as the single graph encodes it.
  let encode = null;
  try { encode = media.encodeSettings({ size: choice.size, codec: choice.codec === 'av1' && await media.hasEncoder('libsvtav1') ? 'av1' : 'h264', av1: choice.codec === 'av1' && await media.hasEncoder('libsvtav1') }); } catch (e) { throw new UsageError(e.message); }
  await R.joinPolished({ segments, outDir, output: joined, look, ass, chaptersFile, encode,
    music: look.music ? { file: look.music.file, volume: look.music.volume, duck: look.music.duck } : null });
  if (cap.mode === 'soft') {
    await embedCaptions(joined, vtt, final, outDir);
    fs.rmSync(path.join(outDir, joined), { force: true });
  }
  const file = path.join(outDir, final);
  if (timeline) writeTimeline(outDir, timeline, tls, { bar, finalSeconds: (Date.now() - clockAt.finalStart) / 1000 });
  const seconds = await duration(file);
  console.log(`Done: ${file}  (${num(seconds)} s, polished, ${encode.size} ${encode.codec})`);
  // clips/ stay: the polished look's --reuse takes them (as the legacy pipeline's).
  if (!args.keepIntermediates) { const { pruneIntermediates } = await import('./intermediates.mjs'); pruneIntermediates(outDir, { legacy: true, log }); }
  return { video: file, seconds: +num(seconds) };
}

/** Adds how much of each scene's waiting was trimmed to report.json ("trimmed") and report.md. */
function noteTrim(outDir, trim, trimmed) {
  try {
    const rj = path.join(outDir, 'report.json');
    const r = JSON.parse(fs.readFileSync(rj, 'utf8'));
    fs.writeFileSync(rj, JSON.stringify({ ...r, trimmed: { mode: trim.mode, over: trim.over, scenes: trimmed } }, null, 2));
    fs.appendFileSync(path.join(outDir, 'report.md'), `\n## Video\n\nWaits over ${trim.over}s ${trim.mode === 'speed' ? `sped up ${trim.speed}×` : 'cut'} (--no-trim keeps them):\n\n${trimmed.map(x => `- ${x.scene}: ${x.seconds}s (${x.windows} wait(s))`).join('\n')}\n`);
  } catch { /* the report is best effort here */ }
}

/**
 * The timeline of this render (src/timeline.mjs) from its clock: the script's generation and checks before this run,
 * narration and slides, the app's setup (until the first filmed scene), the filmed scenes with their cut waits, the
 * time off camera between them, the cleanup after the last one, and the video's assembly up to the final encode
 * (which the bar can't include: it is drawn in that encode; timeline.json has it).
 */
function timelineOf({ outDir, filmed, clockAt, settings, carry, reuse }) {
  const sec = (a, b) => (a && b && b > a ? (b - a) / 1000 : 0);
  let tourFile = null;
  try { tourFile = JSON.parse(fs.readFileSync(path.join(outDir, 'run.json'), 'utf8')).input?.[0] ?? null; } catch { /* no run.json */ }
  const rec = clockAt.recording, scenes = rec?.scenes ?? [];
  const at = x => rec.t0 + x * 1000;
  const before = [...earlierPhases(tourFile, outDir),
    { phase: 'render', label: 'voice & slides', seconds: sec(clockAt.start, clockAt.recordStart ?? clockAt.finalStart) },
    ...(scenes.length ? [{ phase: 'setup', label: 'setup', seconds: sec(clockAt.recordStart, at(scenes[0].start)) }] : [])];
  // Slides filled in after the run (their voice and drawing) are render time too, apart from assembling the video.
  const late = clockAt.recordEnd ? sec(clockAt.postStart, clockAt.postEnd) : 0;
  const after = [
    ...(scenes.length ? [{ phase: 'setup', label: 'cleanup', seconds: sec(at(scenes.at(-1).end), clockAt.recordEnd) }] : []),
    ...(late ? [{ phase: 'render', label: 'slides after the run', seconds: late }] : []),
    ...(clockAt.recordEnd ? [{ phase: 'render', label: 'video', seconds: Math.max(0, sec(clockAt.recordEnd, clockAt.finalStart) - late) }] : [])];
  // Off camera between two filmed scenes of this recording (off-camera scenes, a renewed sign-in).
  const gapBefore = id => { const i = scenes.findIndex(x => x.id === id); return i > 0 ? Math.max(0, scenes[i].start - scenes[i - 1].end) : 0; };
  const tl = buildTimeline({ before, after, settings,
    scenes: filmed.map(s => ({ id: s.id, title: s.title, length: s.length ?? s.seconds, gap: s.timing ? gapBefore(s.id) : 0, timing: s.timing, reused: !!s.reused })) });
  const notes = [];
  if (carry) notes.push(`from stage ${carry.name}: its setup and scenes 1-${carry.fromScene - 1} ran there and aren't counted`);
  if (reuse) notes.push(`footage of ${reuse.scenes.map(r => r.id).join(', ')} reused from ${path.basename(reuse.dir)}: those scenes' machine time is that run's`);
  return { ...tl, before, after, notes };
}

/** timeline.json (schema aft-timeline/1), plus report.json "time" and a "Time" section in report.md. */
function writeTimeline(outDir, tl, settings, { bar, finalSeconds }) {
  const doc = { schema: 'aft-timeline/1', summary: timeSummary(tl), video: +tl.video.toFixed(2), machine: +tl.machine.toFixed(2),
    ratio: tl.ratio ? +tl.ratio.toFixed(2) : null, skipped: +tl.skipped.toFixed(2),
    phases: Object.fromEntries(Object.entries(tl.phases).map(([k, v]) => [k, +v.toFixed(2)])),
    finalEncode: +finalSeconds.toFixed(2), bar, include: settings.include, notes: tl.notes,
    before: tl.before, after: tl.after, labels: skipLabels(tl, { over: settings.labelOver }),
    segments: tl.segments.map(s => ({ ...s, x: s.x.map(n => +n.toFixed(3)), v: s.v.map(n => +n.toFixed(3)) })) };
  fs.writeFileSync(path.join(outDir, 'timeline.json'), JSON.stringify(doc, null, 2));
  log(`time: ${doc.summary} (final encode ${finalSeconds.toFixed(1)} s, not on the bar)`);
  try {
    const rj = path.join(outDir, 'report.json');
    if (!fs.existsSync(rj)) return;
    const r = JSON.parse(fs.readFileSync(rj, 'utf8'));
    fs.writeFileSync(rj, JSON.stringify({ ...r, time: { summary: doc.summary, video: doc.video, machine: doc.machine, ratio: doc.ratio, skipped: doc.skipped, phases: doc.phases, finalEncode: doc.finalEncode } }, null, 2));
    fs.appendFileSync(path.join(outDir, 'report.md'), `\n## Time\n\n${doc.summary}\n\nMeasured machine time (hand edits aren't counted; details in timeline.json).${tl.notes.length ? `\n\n${tl.notes.map(n => `- ${n}`).join('\n')}` : ''}\n`);
  } catch { /* the report is best effort here */ }
}

// ---- Generate (story/prompt → editable tour.json + script.md) ----------------------------------------------------

/**
 * The app's settings without a tour to run: --platform <name> (its environment and role), or --tour <tour.json>
 * (a platform tour or a stand-alone one). null when neither is given.
 */
function appSettings(args, opts) {
  try { return appSettingsFor(toolRoot, { ...args, target: envOf(args) }, opts); } catch (e) { throw e instanceof ConfigError ? new UsageError(e.message) : e; }
}

/** The app URL for generate/all: --base-url, BASE_URL, or the platform / --tour (its environment or baseUrl). */
function targetUrl(args) {
  if (args.baseUrl || process.env.BASE_URL) return args.baseUrl ?? process.env.BASE_URL;
  const app = appSettings(args);
  return app?.cfg.baseUrl ? new URL(app.cfg.startPath ?? '', app.cfg.baseUrl.replace(/\/?$/, '/')).href : undefined;
}

function loginStepsFor(args) {
  const app = appSettings(args);
  if (!app) return {};
  const { cfg } = app;
  const common = { ready: cfg.ready, ignoreHTTPSErrors: cfg.ignoreHTTPSErrors, paths: cfg.discover?.paths ?? [], errors: cfg.errors, workarounds: cfg.workarounds, timeouts: cfg.timeouts };
  if (!cfg.login) return common;
  const state = app.authFile(cfg.login.role);
  return fs.existsSync(state) ? { ...common, storageState: state } : { ...common, loginSteps: cfg.login.steps };
}

/** Discovers (when there's a URL), plans into out, and merges login/environments/hooks/mask from --tour. */
async function generateInto(out, args, { url, story, name }) {
  const discovery = url
    ? await discover({ url, outDir: out, maxPages: Number(args.maxPages ?? 12), include: args.include, exclude: args.exclude, ...loginStepsFor(args) })
    : null;
  // What was learned about the app before (accounts, setup recipes, findings): context for the planner.
  const platformDir = appSettings(args)?.platform?.dir;
  const notes = platformDir ? notesForPrompt(readNotes(platformDir)) : [];
  if (notes.length && args.llm) log(`platform notes for the planner: ${notes.map(n => n.file).join(', ')}`);
  const tour = await plan({ discovery, outDir: out, name: safeName(name), prompt: args.prompt, story, style: args.style, llm: args.llm, model: args.model,
    maxScenes: Number(args.maxScenes ?? 6), baseUrl: url ? undefined : args.baseUrl, notes });
  const tourFile = path.join(out, 'tour.json');
  const app = appSettings(args);
  if (app?.platform) { // a platform tour names its platform and holds no app settings
    for (const k of ['baseUrl', 'environments', 'launch', 'login', 'ready', 'errors', 'mask', 'startPath', 'target']) delete tour[k];
    tour.platform = app.platform.name;
    if (envOf(args)) tour.env = envOf(args);
    if (args.role) tour.role = args.role;
    tour.needs = tour.needs?.filter(n => !n.startsWith('a target'));
    if (tour.needs && !tour.needs.length) { delete tour.needs; delete tour.draft; }
    fs.writeFileSync(tourFile, JSON.stringify(tour, null, 2));
  } else if (args.tour) { // a stand-alone tour.json's own settings: login, environments, hooks, mask, timeouts
    const base = JSON.parse(fs.readFileSync(args.tour, 'utf8'));
    for (const k of ['login', 'environments', 'hooks', 'mask', 'timeouts', 'launch', 'viewport', 'voice', 'pronounce', 'ready', 'ignoreHTTPSErrors', 'startPath', 'baseUrl', 'errors'])
      if (base[k] !== undefined) tour[k] = base[k];
    if (tour.draft && tour.baseUrl) tour.needs = tour.needs?.filter(n => !n.startsWith('a target'));
    if (tour.needs && !tour.needs.length) { delete tour.needs; delete tour.draft; }
    tour.target = base.target ?? base.name;
    fs.writeFileSync(tourFile, JSON.stringify(tour, null, 2));
  }
  // A tour made from a story opens with its title and criteria and ends with the results and a closing slide
  // (src/slide-templates.mjs bookendScenes), unless --no-bookends.
  if (story && !args.noBookends && args.bookends !== false && tour.bookends === undefined) {
    tour.bookends = true;
    fs.writeFileSync(tourFile, JSON.stringify(tour, null, 2));
  }
  log(`script: ${tour.scenes.length} scenes → ${tourFile} (narration for review: ${path.join(out, 'script.md')})`);
  if (tour.draft) log(`draft — before it can be recorded it needs:\n  - ${tour.needs?.join('\n  - ') ?? 'steps'}`);
  return { tour, tourFile, discovery };
}

const storyName = (story, url) => story?.id ? `${story.id}${url ? `-${new URL(url).hostname}` : ''}` : url ? new URL(url).hostname : 'story';

/** The definition type a file name implies (tour, platform, environments, login, fragment, fixture), or null. */
function definitionType(file) {
  const b = path.basename(file), d = path.basename(path.dirname(path.resolve(file)));
  if (/\.tour\.json$/.test(b)) return 'tour';
  if (['platform.json', 'environments.json', 'login.json'].includes(b)) return b.replace('.json', '');
  if (d === 'fragments' && b.endsWith('.json')) return 'fragment';
  if (d === 'fixtures' && b.endsWith('.json')) return 'fixture';
  if (d === 'mocks' && b.endsWith('.json')) return 'mocks';
  return b.endsWith('.json') ? 'tour' : null;
}

// ---- Sessions ----------------------------------------------------------------------------------------------------

/** The running session to use: --session <name>, else the only ready one (for --platform/--target if given). */
function pickSession(args, { required = false } = {}) {
  const live = readSessions(toolRoot).filter(s => s.alive && s.status === 'ready');
  if (args.session) {
    const s = live.find(x => x.name === args.session);
    if (!s && required) throw new UsageError(`No running session "${args.session}" (running: ${live.map(x => x.name).join(', ') || 'none'})`);
    return s ?? null;
  }
  // A stage (aft stage) is only used when named: it is someone's hand-off, not a scratch page.
  const match = live.filter(s => !s.stage && (!args.platform || s.platform === args.platform) && (!envOf(args) || s.env === envOf(args)) && (!args.role || s.role === args.role));
  if (match.length === 1) return match[0];
  if (match.length > 1) throw new UsageError(`Several sessions match (${match.map(s => s.name).join(', ')}): pick one with --session <name>`);
  if (required) throw new UsageError('No running session: aft session start --platform <name>');
  return null;
}

/** Runs fn on the matching live session, or on a one-shot session started (and stopped) just for this command. */
async function withSession(args, fn) {
  const s = args.platform || args.session || args.tour || !(args.baseUrl || process.env.BASE_URL) ? pickSession(args) : null;
  if (s) { log(`using session ${s.name}`); return fn(s, true); }
  const app = appSettings(args, { allowBareUrl: true });
  if (!app) throw new UsageError('Name the app: --platform <name> [--target <env>] (or --base-url <url>), or start a session first: aft session start --platform <name>');
  const outDir = newRunDir(path.join(path.resolve(process.env.AFT_OUT_DIR ?? path.join(toolRoot, 'out')), 'sessions', 'one-shot'));
  log(`no running session: opening a one-shot browser (${outDir})`);
  const session = new Session({ app, outDir, headed: !!args.headed, log, options: { freshLogin: args.freshLogin, env: envOf(args) } });
  try { await session.start(); return await fn(session, false); } finally { await session.stop(); }
}

// ---- Conversations (generate --converse, aft converse: src/converse.mjs) ------------------------------------------

const PRODUCTION = /^(prod|production|live)(\b|[-_])/i;

/** The conversation's one live browser: a stage (src/stage.mjs) built from the draft tour.json in its run folder. */
function conversationStage(runDir, conv, args) {
  const name = conv.stageName;
  const current = () => readSessions(toolRoot).find(s => s.name === name);
  const undoDead = async dir => commands.cleanup({ _: ['cleanup', dir] }).catch(e => ({ error: e.message.split('\n')[0] }));
  const start = async point => {
    const outDir = newRunDir(path.join(runDir, 'stages'));
    log(`stage ${name}: ${describePoint(point)} (${outDir})`);
    const s = await startStage({ toolRoot, name, outDir, echo: text => process.stderr.write(text),
      job: { file: path.join(runDir, 'tour.json'), sourceRun: runDir, point, keep: false,
        args: { target: conv.env ?? undefined, role: conv.role ?? undefined, headless: args.headed ? false : !!(args.headless || conv.headless), freshLogin: !!args.freshLogin } } });
    if (s.status === 'failed') fs.rmSync(path.join(sessionsDir(toolRoot), `${name}.json`), { force: true });
    conv.stageRuns = [...(conv.stageRuns ?? []), outDir];
    return stageView({ ...s, alive: s.status === 'ready' });
  };
  return {
    alive: () => !!current()?.alive,
    async ensure() {
      const s = current();
      if (s?.alive) return stageView(s);
      if (s) await endStage(toolRoot, s, { keep: false, undoDead });
      return start({ setupOnly: true });
    },
    async call(op, params) {
      let s = current();
      if (!s?.alive) { await this.ensure(); s = current(); }
      if (!s?.alive || !s.port) throw new Failure('error', `the conversation's stage (${name}) has no browser: it failed to start; see ${conv.stageRuns?.at(-1) ?? runDir}`);
      return call(s, op, params);
    },
    async redo(point) {
      const s = current();
      if (s) await endStage(toolRoot, s, { keep: false, undoDead });
      return start(point);
    },
    async end({ keep = false } = {}) {
      const s = current();
      return s ? endStage(toolRoot, s, { keep, undoDead }) : null;
    },
  };
}

/** What a conversation needs from outside: Claude (or a scripted agent for tests), the stage, validate. */
function conversationDeps(runDir, conv, args) {
  const fake = process.env.AFT_FAKE_AGENT;   // tests: a JSON file with the agent's replies, in order
  const ask = fake
    ? async () => {
      const replies = JSON.parse(fs.readFileSync(fake, 'utf8'));
      const n = conv.fakeTurn = (conv.fakeTurn ?? 0) + 1;
      return { output: replies[n - 1] ?? { say: '(no more scripted replies)', done: true }, sessionId: 'fake-session' };
    }
    : ({ system, input, schema, resume }) => claude({ system, input, schema, resume, cwd: runDir, model: args.model, session: true });
  const validateDraft = async file => {
    const out = newRunDir(path.join(runDir, 'validations'));
    const { spawn } = await import('node:child_process');
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), 'validate', file, '--json', '--out', out, ...(args.headed ? ['--headed'] : [])],
      { windowsHide: true, cwd: process.cwd(), env: { ...process.env, MSYS_NO_PATHCONV: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    p.stdout.on('data', d => { stdout += d; });
    p.stderr.on('data', d => process.stderr.write(d));
    await new Promise(ok => p.on('close', ok));
    let doc = null;
    try { doc = JSON.parse(stdout); } catch { /* below */ }
    const vj = path.join(out, 'validation.json');
    const v = fs.existsSync(vj) ? JSON.parse(fs.readFileSync(vj, 'utf8')) : null;
    if (!v) throw Object.assign(new Error(`validate didn't finish: ${doc?.error?.message ?? 'no validation.json'}`), { failure: doc?.class });
    return { blocking: v.blocking, report: v.report, review: v.review ?? null, runDir: out };
  };
  // suggest-fix (src/fix.mjs) for the repair loop; tests: AFT_FAKE_FIX, a JSON file with its outputs, served in order.
  const fakeFix = process.env.AFT_FAKE_FIX;
  const fixAsk = fakeFix
    ? async () => {
      const outputs = JSON.parse(fs.readFileSync(fakeFix, 'utf8'));
      const n = conv.fakeFix = (conv.fakeFix ?? 0) + 1;
      return outputs[n - 1] ?? { diagnosis: 'unsure', explanation: '(no more scripted fixes)' };
    }
    : undefined;
  const fix = ({ runDir: dir, finding, outDir }) => suggestFix({ runDir: dir, finding, outDir, model: args.model, ...(fixAsk ? { ask: fixAsk } : {}) });
  return { ask, stage: conversationStage(runDir, conv, args), validate: validateDraft, suggestFix: fix, log: text => log(text) };
}

/** Discovery for aft make: the app's screens as the platform's role sees them (null if it fails: the agent explores without). */
async function discoverApp(runDir, args) {
  const url = targetUrl(args);
  if (!url) return null;
  return discover({ url, outDir: runDir, maxPages: Number(args.maxPages ?? 8), include: args.include, exclude: args.exclude, ...loginStepsFor(args) })
    .catch(e => { log(`discovery failed (${e.message.split('\n')[0]}); the agent explores without an inventory`); return null; });
}

/** What src/make.mjs gets from the CLI. */
const makeHelpers = () => ({ withRun, conversationDeps, commands, appSettings, toolRoot, log, UsageError, Failure, PRODUCTION, json, envOf, discoverApp, platformParts });

/** One command at a time on a conversation: a lock file with the pid. */
function lockConversation(runDir) {
  const f = path.join(runDir, '.converse.lock');
  if (fs.existsSync(f)) {
    const pid = Number(fs.readFileSync(f, 'utf8'));
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
    if (alive && pid !== process.pid) throw new UsageError(`the conversation in ${runDir} is busy (aft converse, pid ${pid}): wait for it`);
  }
  fs.writeFileSync(f, String(process.pid));
  return () => fs.rmSync(f, { force: true });
}

/** Platform names a conversation can use: fragments (with parameters) and fixtures (with data keys). */
function platformParts(app) {
  const dir = app?.platform?.dir;
  const list = (sub, fn) => (dir && fs.existsSync(path.join(dir, sub)) ? fs.readdirSync(path.join(dir, sub)).filter(f => /\.(json|mjs)$/.test(f)).map(f => fn(f, path.join(dir, sub, f))) : []);
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
  return {
    fragments: list('fragments', (f, p) => ({ name: f.replace(/\.(json|mjs)$/, ''), ...(f.endsWith('.json') ? { params: read(p).params ?? {}, comment: read(p).comment } : { code: true }) })),
    fixtures: list('fixtures', (f, p) => (f.endsWith('.json') ? { name: f.replace(/\.json$/, ''), data: Object.keys(read(p).data ?? {}), comment: read(p).comment } : null)).filter(Boolean),
  };
}

const printConversation = r => {
  if (json) return;
  if (r.say) console.log(`\nagent: ${r.say}`);
  for (const s of r.scenes ?? []) console.log(`  ${String(s.index).padStart(2)}. [${s.state}] ${s.title} (${s.steps} step(s)${s.untried ? `, ${s.untried} not tried` : ''})${s.todo ? `  todo: ${s.todo.slice(0, 100)}` : ''}`);
  for (const q of r.questions ?? []) console.log(`  ? ${q.id} (${q.type}${q.scene ? `, scene ${q.scene}` : ''}): ${q.text}${q.options?.length ? `  [${q.options.map(o => o.value).join(' | ')}]` : ''}`);
  for (const p of r.proposals ?? []) console.log(`  proposal ${p.id} (${p.kind}): ${p.why}  (--accept ${p.id} / --reject ${p.id})`);
  console.log(`\nstate: ${r.state}${r.finished ? ' (finished)' : ''}  ·  ${r.tour}`);
  if (r.state === 'waiting' && r.questions?.length) console.log(`answer: aft converse "${r.runDir}" --answer ${r.questions[0].id}=<value>  (or --say "…")`);
  if (r.state === 'recording') console.log(`recording scene ${r.recording.scene}: act in the browser, then  aft converse "${r.runDir}" --stop`);
  if (r.state === 'done' && !r.finished) console.log(`next: aft converse "${r.runDir}" --finish  (validates, writes the tour, ends the stage)`);
};

async function startConversation(args, story) {
  if (args.llm !== 'claude' && !process.env.AFT_FAKE_AGENT) throw new UsageError('--converse needs --llm claude (the agent that explores the app)');
  if (!story) throw new UsageError('--converse needs a --story');
  const app = appSettings(args);
  if (!app?.platform) throw new UsageError('--converse needs --platform <name>: the conversation stages the platform\'s app to explore it');
  const env = app.env ?? envOf(args) ?? null;
  if (env && PRODUCTION.test(env)) throw new UsageError(`--converse probes the app for real (it clicks, types and creates data): not on "${env}"; use a local or test environment`);
  const name = safeName(args.name ?? storyName(story));
  return withRun(name, args, 'generate', async runDir => {
    const conv = Object.assign(newConversation({ story, platform: app.platform.name, env, role: args.role ?? null, style: args.style,
      stageName: `stage-conv-${safeName(name).slice(0, 30)}-${path.basename(runDir).slice(-4)}`, limit: Number(args.probeBudget ?? 80) }), { name, ...(args.headless ? { headless: true } : {}) });
    writeDraft(runDir, conv);
    saveConversation(runDir, conv);
    const url = targetUrl(args);
    const discovery = url && !args.noDiscover
      ? await discover({ url, outDir: runDir, maxPages: Number(args.maxPages ?? 8), include: args.include, exclude: args.exclude, ...loginStepsFor(args) }).catch(e => { log(`discovery failed (${e.message.split('\n')[0]}); the agent explores without an inventory`); return null; })
      : null;
    const deps = conversationDeps(runDir, conv, args);
    const release = lockConversation(runDir);
    try {
      const stage = await deps.stage.ensure();
      saveConversation(runDir, conv);
      if (stage.state === 'failed') log(`the stage failed (${stage.error}): the agent is told; the setup may need fixing`);
      const r = await turn(runDir, conv, { kind: 'start', story, style: args.style ?? null, platform: app.platform.name, env, role: conv.role, ...platformParts(app),
        inventory: discovery ? inventoryFor(discovery) : [], stage: { state: stage.state, reached: stage.reached, url: stage.url, error: stage.error, warnings: stage.warnings },
        ask: 'Plan one scene per acceptance criterion. Explore the live app to find each one\'s steps (snapshot, locate, tryStep), write the steps that worked, and ask the person what only they can decide.' }, deps);
      printConversation(r);
      return { ...r, conversation: true };
    } finally { release(); }
  });
}

// ---- Commands ----------------------------------------------------------------------------------------------------

const commands = {
  /** The local web UI: runs ui/server.mjs in the foreground with this command's flags, until it is stopped. */
  async ui() {
    const server = path.join(codeRoot, 'ui', 'server.mjs');
    if (!fs.existsSync(server)) throw new UsageError(`no UI in this install (${server})`);
    const raw = process.argv.slice(process.argv.indexOf('ui') + 1).filter(a => a !== '--json');
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, [server, ...raw], { windowsHide: true, stdio: 'inherit' });
    let stopping = false;   // stopped on purpose (Ctrl+C, a kill): not an error
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopping = true; child.kill(sig); });
    const code = await new Promise(ok => child.on('close', (c, sig) => ok(sig ? 0 : c)));
    if (code && !stopping && code !== 130 && code !== 143) throw new UsageError(`the UI server exited with code ${code}`);
    return null;
  },

  /** The MCP server (src/mcp.mjs): stdio, or --http for a team; runs until stopped. `aft mcp token …` manages its tokens. */
  async mcp(args) {
    const { main: mcpMain } = await import('./mcp.mjs');
    return mcpMain(args);
  },

  async setup(args) {
    try { return await setupTools(args._.slice(1), { log, force: !!args.force }); }
    catch (e) { throw e.usage ? new UsageError(e.message) : e; }
  },

  async doctor(args) {
    const r = await doctor({ toolRoot, platform: args.platform ?? args.target, quiet: !!args.json });
    if (!r.ok) { lastData = r; throw Object.assign(new UsageError(`${r.checks.filter(c => c.required && !c.ok).length} required item(s) missing`), { data: r }); }
    return r;
  },

  async generate(args) {
    if (args.from) return generateExplainer(args);
    const story = readStory(args.story);
    if (args.converse) return startConversation(args, story);
    const url = targetUrl(args);
    if (!story && !args.prompt) throw new UsageError('Usage: aft generate --story <file|text> [--base-url <url>] [--llm claude] [--style ...] [--audience a[,b]]');
    const names = audienceList(args);
    return withRun(args.name ?? storyName(story, url), args, 'generate', async out => {
      const { tour, tourFile } = await generateInto(out, args, { url, story, name: args.name ?? storyName(story, url) });
      // --audience with --llm claude: each audience's narration, written into the tour (aft retell), for review.
      const retold = await retellGenerated(tourFile, names, out, args);
      log(`next: review/edit it, then  aft validate "${tourFile}"  and  aft run "${tourFile}"${names ? ` --audience ${names.join(',')}` : ''}`);
      return { tour: tourFile, scenes: tour.scenes.length, draft: !!tour.draft, ...(names ? { audiences: retold ?? names.map(n => ({ name: n, written: [], kept: [], skipped: [] })) } : {}) };
    });
  },

  /** Continue a conversation (src/converse.mjs): say, answer, record, accept a proposal, finish, end. */
  async converse(args) {
    const runDir = args._[1] && path.resolve(args._[1]);
    if (!runDir || !fs.existsSync(path.join(runDir, 'conversation.json')))
      throw new UsageError('Usage: aft converse <conversation run folder> [--say "…"] [--answer q3=Approve ...] | --record N [--after-step J] | --steps [--drop-last] | --stop | --accept p1 | --reject p1 | --finish [--force] | --end [--keep]');
    lastRunDir = runDir;
    // The steps recorded so far: read-only, polled while recording, so it never takes the lock (a STOP must get it).
    if (args.steps) {
      const conv = readConversation(runDir);
      if (!conv.recording) return { ...conversationView(runDir, conv), recorded: [] };
      const r = await recordedSteps(conversationDeps(runDir, conv, args), { dropLast: !!args.dropLast });
      if (!json) for (const [i, s] of (r.steps ?? []).entries()) console.log(`${String(i + 1).padStart(2)}. ${JSON.stringify(s.step)}${s.weak ? '  (weak)' : ''}`);
      return { ...conversationView(runDir, conv), recorded: r.steps ?? [] };
    }
    const release = lockConversation(runDir);
    try {
      const conv = readConversation(runDir);
      const deps = conversationDeps(runDir, conv, args);
      const done = r => { saveConversation(runDir, conv); printConversation(r); return r; };
      if (args.stop) return done(await stopRecording(runDir, conv, deps));
      if (args.end) {
        if (conv.recording) await deps.stage.call('record-stop', {}).catch(() => {});
        delete conv.recording;
        const ended = await deps.stage.end({ keep: !!args.keep });
        conv.ended = true;
        if (conv.state !== 'done') conv.state = 'failed';
        conv.turns.push({ who: 'person', at: new Date().toISOString(), text: `ended the conversation${args.keep ? ' (data kept)' : ''}` });
        return done({ ...conversationView(runDir, conv), stageEnded: ended });
      }
      for (const id of [args.accept ?? []].flat().filter(x => x !== true)) decideProposal(conv, String(id), true);
      for (const id of [args.reject ?? []].flat().filter(x => x !== true)) decideProposal(conv, String(id), false);
      if (args.accept || args.reject) { writeDraft(runDir, conv); if (!args.say && !args.answer && !args.finish) return done(conversationView(runDir, conv)); }
      if (args.finish) {
        if (args.say || args.answer) throw new UsageError('--finish goes alone (say or answer first)');
        return done(await finish(runDir, conv, deps, { force: !!args.force }));
      }
      if (args.record !== undefined) {
        const scene = Number(args.record), afterStep = args.afterStep !== undefined ? Number(args.afterStep) : undefined;
        try { return done(await startRecording(runDir, conv, { scene, afterStep }, deps)); } catch (e) { if (e.failure) throw e; throw new UsageError(e.message); }
      }
      if (!args.say && !args.answer) return done(conversationView(runDir, conv));
      if (conv.recording) throw new UsageError(`recording scene ${conv.recording.scene}: --stop first`);
      let answers, effects;
      try { answers = parseAnswers(args.answer); effects = applyAnswers(conv, answers); } catch (e) { throw new UsageError(e.message); }
      const say = args.say === true ? '' : String(args.say ?? '');
      conv.turns.push({ who: 'person', at: new Date().toISOString(), text: say, ...(Object.keys(answers).length ? { answers } : {}) });
      if (effects.restage) { writeDraft(runDir, conv); await deps.stage.redo({ setupOnly: true }); }
      if (effects.record) {
        // The answers reach the agent with the recorded steps.
        conv.pending = { say, answers };
        return done(await startRecording(runDir, conv, effects.record, deps));
      }
      const earlier = conv.pending;
      delete conv.pending;
      return done(await turn(runDir, conv, { kind: 'message', say, answers, ...(earlier ? { earlier } : {}) }, deps));
    } finally { release(); }
  },

  async validate(args) {
    const file = args.script ?? args._[1];
    const type = file && definitionType(file);
    // Any definition file, schema only (no app): a tour with --schema-only, or a platform/environments/login/fragment/fixture file.
    if (type && (type !== 'tour' || args.schemaOnly)) {
      let doc;
      try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new ConfigError(`${file}: not valid JSON (${e.message})`); }
      const problems = checkSchema(type, doc);
      for (const p of problems) console.log(`✘ ${p}`);
      if (problems.length) { lastData = { file, type, problems }; throw new ConfigError(`${file} doesn't match the ${type} schema (${problems.length} problem(s))`); }
      console.log(`✔ ${file} matches schemas/${type}.schema.json`);
      return { file, type, problems: [] };
    }
    if (args.reset) {
      const { def } = await loadTour(file, args, { templates: 'report' });
      await commands.reset({ ...args, _: ['reset'], platform: def.platform, tour: file, target: envOf(args) ?? def.env, name: undefined });
    }
    // --audience a[,b]: one dry run per audience (its narration, scenes and length), each in its own run folder.
    // Template problems are listed with the rest of validate's findings (templates: 'report'), not thrown.
    return forAudiences(args, file, async (def, dir, name, a, loaded) => {
      const r = await withRun(name, a, 'validate', out => withFindings(def, out, 'validated', () => validate(def, dir, out, a, { templateProblems: loaded.templateProblems, templateWarnings: loaded.templateWarnings })));
      if (r.blocking) { lastData = r; throw new StepError(`${r.blocking} step(s) can't be resolved; see validation.md in the run folder`); }
      return r;
    }, { templates: 'report' });
  },

  async run(args) { return commands.render({ ...args, record: true }); },

  async render(args) {
    const file = args.script ?? args._[1];
    if (args.reset) {
      const { def } = await loadTour(file, args);
      await commands.reset({ ...args, _: ['reset'], platform: def.platform, tour: file, target: envOf(args) ?? def.env, name: undefined });
    }
    // --audience a[,b]: one video per audience, each in its own run folder (out/<name>-<audience>/), in turn.
    return forAudiences(args, file, (def, dir, name, a) => withRun(name, a, a.record ? 'run' : 'render',
      out => withFindings(def, out, a.slidesOnly ? 'previewed' : a.record ? 'recorded' : 'rendered', () => render(def, dir, out, a))));
  },

  async all(args) {
    const story = readStory(args.story);
    const url = targetUrl(args);
    if (!url) throw new UsageError('aft all needs the app: --base-url <url> (or BASE_URL). Example: aft all --story story.md --base-url https://qa.example.com/ --llm claude [--tour app.tour.json for login/hooks]');
    const name = args.name ?? storyName(story, url);
    const names = audienceList(args);
    let blocking = 0;
    const r = await withRun(name, args, 'all', async out => {
      const { tour, tourFile } = await generateInto(out, args, { url, story, name });
      if (tour.draft) throw new StepError(`the generated script is a draft and wasn't recorded: edit ${tourFile}, then aft validate / aft run it`);
      const retold = await retellGenerated(tourFile, names, out, args);
      const { def } = await loadTour(tourFile, args);
      const v = await validate(def, out, out, args);
      blocking = v.blocking;
      if (blocking) return { tour: tourFile, validation: v.report, blocking };
      // --audience: the videos are made below, one run folder per audience (out/<name>-<audience>/).
      if (names) return { tour: tourFile, validation: v.report, ...(retold ? { retold } : {}) };
      // The dry run used its own browser session; the recording starts fresh.
      return { tour: tourFile, ...(await render(def, out, out, { ...args, record: true })) };
    });
    if (blocking) { lastData = r; throw new StepError(`${blocking} step(s) can't be resolved; fix tour.json (see validation.md), then aft run it`); }
    if (!names) return r;
    const generated = { tour: r.tour, validation: r.validation, generateRun: r.runDir };
    lastData = generated;
    const runs = await forAudiences({ ...args, record: true, name: args.name ?? undefined }, r.tour, (def, dir, n, a) => withRun(n, a, 'run',
      out => withFindings(def, out, 'recorded', () => render(def, dir, out, a))));
    return { ...generated, ...runs };
  },

  /** Ticket → video (src/make.mjs): story, platform, sign-in, autopilot conversation, repair, record, --publish. */
  async make(args) {
    const { runMake } = await import('./make.mjs');
    try { return await runMake(args, makeHelpers()); } catch (e) { if (e.data) lastData = e.data; throw e; }
  },

  /** The targets a run healed (src/heal.mjs); --apply writes them into the tour. */
  async heal(args) {
    const { runHeal } = await import('./make.mjs');
    if (args._[1]) lastRunDir = path.resolve(args._[1]);
    return runHeal(args, makeHelpers());
  },

  async discover(args) {
    const url = args._[1] ?? args.baseUrl;
    if (!url) throw new UsageError('Usage: aft discover <url>');
    return withRun(args.name ?? new URL(url).hostname, args, 'discover', async out => {
      const d = await discover({ url, outDir: out, maxPages: Number(args.maxPages ?? 12), include: args.include, exclude: args.exclude, ...loginStepsFor(args) });
      return { pages: d.pages.length, discovery: path.join(out, 'discovery.json') };
    });
  },

  async plan(args) {
    let input = args._[1];
    if (!input) throw new UsageError('Usage: aft plan <discovery.json|run folder> [--prompt ...] [--story ...] [--llm claude]');
    if (fs.statSync(input).isDirectory()) input = path.join(input, 'discovery.json');
    const discovery = JSON.parse(fs.readFileSync(input, 'utf8'));
    const story = readStory(args.story);
    const name = args.name ?? (story?.id ?? new URL(discovery.origin).hostname);
    return withRun(name, args, 'plan', async out => {
      const tour = await plan({ discovery, outDir: out, name: safeName(name), prompt: args.prompt, story, style: args.style, llm: args.llm, model: args.model,
        maxScenes: Number(args.maxScenes ?? 6), baseUrl: args.baseUrl });
      return { tour: path.join(out, 'tour.json'), scenes: tour.scenes.length };
    });
  },

  async auto(args) {
    const url = args._[1] ?? args.baseUrl;
    if (!url) throw new UsageError('Usage: aft auto <url> [--prompt ...] [--llm claude] [--no-record]');
    const story = readStory(args.story);
    const name = args.name ?? storyName(story, url);
    return withRun(name, args, 'auto', async out => {
      const { tour, tourFile } = await generateInto(out, args, { url, story, name });
      if (tour.draft) throw new StepError(`the generated script is a draft and wasn't recorded: edit ${tourFile}, then aft validate / aft run it`);
      const { def } = await loadTour(tourFile, args);
      return { tour: tourFile, ...(await render(def, out, out, { ...args, record: !args.noRecord })) };
    });
  },

  async login(args) {
    const file = args.script ?? args._[1];
    if (!file && !args.platform) throw new UsageError('Usage: aft login --platform <name> [--target <env>] [--role <name>] [--manual]  (or aft login <tour.json>)');
    const app = appSettings({ ...args, tour: file });
    if (!app.cfg.baseUrl) throw new UsageError(`${app.name}: no baseUrl for environment ${app.env ?? '(none)'}`);
    const missing = args.manual ? [] : missingCredentials(app.cfg.login?.steps);
    if (missing.length) throw new Failure('login', `can't sign in: credentials missing: ${missing.join(', ')}`);
    // Fill {env:NAME} (credentials) as a run does; the step runner never sees placeholders.
    const { cfg } = await materialize(app.cfg);
    const state = await saveLogin({ baseUrl: cfg.baseUrl, steps: cfg.login?.steps, file: app.authFile(cfg.login?.role), manual: !!args.manual, viewport: cfg.viewport,
      timeouts: cfg.timeouts, ready: cfg.ready, ignoreHTTPSErrors: cfg.ignoreHTTPSErrors, signedIn: cfg.login?.signedIn, workarounds: cfg.workarounds });
    return { platform: app.platform?.name ?? null, env: app.env ?? null, role: cfg.login?.role ?? null, state };
  },

  async 'suggest-fix'(args) {
    const dir = args._[1];
    if (!dir || !fs.existsSync(path.join(dir, 'run.json')) || !args.finding)
      throw new UsageError('Usage: aft suggest-fix <run folder> --finding "<id>" [--llm claude] [--model <m>]  (ids: report.json / validation.json review.findings)');
    if ((args.llm ?? 'claude') !== 'claude') throw new UsageError('suggest-fix needs --llm claude');
    const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
    return withRun(run.name ?? path.basename(path.dirname(path.resolve(dir))), args, 'suggest-fix',
      out => suggestFix({ runDir: path.resolve(dir), finding: String(args.finding), outDir: out, model: args.model }));
  },

  /** Finishes the undo runs left pending (crash, Ctrl+C, a failed teardown). Without a run, --all, --platform or --tag: lists them. */
  async cleanup(args) {
    const outRoot = path.resolve(process.env.AFT_OUT_DIR ?? path.join(toolRoot, 'out'));
    const olderThanMs = args.olderThan !== undefined ? parseAge(args.olderThan) : null;
    if (args.olderThan !== undefined && !olderThanMs) throw new UsageError(`--older-than takes an age like 2d, 12h or 30m (got "${args.olderThan}")`);
    let found;
    if (args._[1]) {
      const dir = path.resolve(args._[1]);
      const file = path.join(dir, 'ledger.json');
      if (!fs.existsSync(file)) throw new UsageError(`${dir} has no ledger.json (only runs of this version record what they set up)`);
      const ledger = Ledger.read(file);
      if (runInUse(dir, ledger.doc)) throw new Failure('busy', `${dir} is still running (pid ${ledger.doc.pid}): its data is in use; it undoes it itself when it ends`);
      found = ledger.pending({ retryFailed: true }).length ? [{ dir, file, ledger }] : [];
    } else {
      // Runs still going in another process are using their data: not "left behind".
      const all = openLedgers(outRoot, { platform: args.platform, env: envOf(args), tag: args.tag, olderThanMs });
      found = all.filter(f => !runInUse(f.dir, f.ledger.doc));
      if (found.length < all.length) log(`${all.length - found.length} run(s) still running: left alone`);
    }
    const pending = found.map(f => ({ run: f.dir, tour: f.ledger.doc.tour, platform: f.ledger.doc.platform ?? null, env: f.ledger.doc.env ?? null, tag: f.ledger.doc.tag ?? null,
      startedAt: f.ledger.doc.startedAt, items: f.ledger.pending({ retryFailed: true }).map(i => ({ name: i.name, kind: i.kind, status: i.status, undo: i.undo.steps ? 'browser steps' : 'hooks' })) }));
    for (const p of pending) console.log(`${p.run}\n${p.items.map(i => `  ${i.status.padEnd(11)} ${i.name} (${i.undo})`).join('\n')}`);
    if (!pending.length) { console.log('nothing to clean up'); return { pending: [], cleaned: [] }; }
    if (args.dryRun || (!args._[1] && !args.all && !args.platform && !args.tag)) {
      console.log(`\n${pending.length} run(s) with undo pending. Run them: aft cleanup --all (or a run folder, --platform <name>, --tag <prefix>)`);
      return { pending, cleaned: [] };
    }
    // Browser steps need a signed-in browser: a one-shot session for that run's platform, environment and role.
    const openBrowser = async d => {
      const app = appSettingsFor(toolRoot, d.platform ? { platform: d.platform, target: d.env ?? undefined, role: d.role ?? undefined } : { tour: d.tourFile });
      const session = new Session({ app, outDir: newRunDir(path.join(outRoot, 'sessions', 'cleanup')), log, options: {} });
      await session.start();
      return { undoSteps: steps => runSteps(session.tour, steps, { ...session.stepOpts(null), scene: 'cleanup' }), close: () => session.stop() };
    };
    const cleaned = await finishUndo(found, { log, openBrowser });
    const failed = cleaned.reduce((n, r) => n + r.failed + r.left, 0);
    console.log(`\ncleaned ${cleaned.length} run(s): ${cleaned.reduce((n, r) => n + r.undone, 0)} undone, ${failed} still pending`);
    if (failed) throw Object.assign(new UsageError(`${failed} undo step(s) failed or couldn't run; see each run's ledger.json`), { data: { pending, cleaned } });
    return { pending, cleaned };
  },

  /** Several tours in order, one environment reset first; each tour runs through the normal run path (a child aft). */
  async batch(args) {
    if (args.out || args.name) throw new UsageError('aft batch writes to out/batch/<run>/; --out and --name are not supported');
    const files = (() => { try { return expandTours(args._.slice(1)); } catch (e) { throw e.usage ? new UsageError(e.message) : e; } })();
    if (!files.length) throw new UsageError('Usage: aft batch <tour.json | folder | glob>... [--target <env>] [--reset] [--validate-only] [--stop-on-fail]');
    const tours = [];
    for (const file of files) { const { def } = await loadTour(file, args); tours.push({ file, name: def.name ?? path.basename(file), platform: def.platform, env: envOf(args) ?? def.env, claims: def.claims ?? [] }); }
    // --parallel N: up to N tours at once; tours that would share data they can't share still go one at a time.
    const parallel = args.parallel === undefined ? 1 : Number(args.parallel);
    if (!(parallel >= 1)) throw new UsageError(`--parallel takes a number of tours at once (got "${args.parallel}")`);
    let reset = null;
    if (args.reset) {
      const keys = [...new Set(tours.map(t => `${t.platform ?? '(no platform)'} / ${t.env ?? '(default)'}`))];
      if (keys.length > 1 || !tours[0].platform) throw new UsageError(`--reset needs every tour on one platform and environment; these use ${keys.join(', ')}`);
      const r = await commands.reset({ ...args, _: ['reset'], platform: tours[0].platform, tour: files[0], target: tours[0].env, name: undefined });
      reset = { platform: tours[0].platform, env: tours[0].env ?? null, result: { runDir: r.runDir } };
    } else if (new Set(tours.map(t => t.platform)).size === 1) reset = { platform: tours[0].platform, env: tours[0].env ?? null };
    const dir = newRunDir(path.join(path.resolve(process.env.AFT_OUT_DIR ?? path.join(toolRoot, 'out')), 'batch'));
    lastRunDir = dir;
    log(`batch folder: ${dir}`);
    batchState = { stop: false, child: null, children: new Set() };
    let doc;
    try { doc = await runBatch({ tours, args, cliPath: fileURLToPath(import.meta.url), dir, reset, log, state: batchState, parallel, holders: () => currentLeases().holders }); }
    finally { batchState = null; }
    console.log(fs.readFileSync(path.join(dir, 'batch.md'), 'utf8'));
    if (doc.exitCode) {
      const first = doc.tours.find(t => t.exitCode);
      lastData = doc;
      throw Object.assign(new Error(doc.exitCode === 130 ? 'batch interrupted' : `${doc.counts.failed} of ${doc.tours.length} tour(s) failed; first: ${first.name} (${first.class}): ${first.error ?? ''}`),
        { failure: doc.exitCode === 130 ? 'interrupted' : first.class, data: doc });
    }
    return doc;
  },

  /** What every aft process on this machine holds and waits for (src/leases.mjs), and the services aft started. */
  async leases() {
    const l = currentLeases();
    console.log(`leases (${l.dir}):${l.holders.length ? '' : ' none'}`);
    for (const h of l.holders) console.log(`  ${h.waiting ? 'waits for' : 'holds'} ${h.claims.map(c => `${c.key}${c.mode === 'shared' ? ' (shared)' : ''}`).join(', ')}: ${h.what}, pid ${h.pid}${h.run ? `\n        ${h.run}` : ''}`);
    for (const s of l.services) console.log(`  service ${s.name} (pid ${s.pid}): stops when the last run using it ends`);
    return l;
  },

  /** An environment's "reset" hooks (local only; never a shared environment). */
  async reset(args) {
    const app = appSettings(args);
    if (!app?.platform) throw new UsageError('Usage: aft reset --platform <name> [--target <env>]');
    const { cfg, vars } = await materialize(app.cfg);
    // A live stage's data is someone's hand test: a reset would pull it from under them.
    const staged = listStages(toolRoot).filter(s => s.alive && s.platform === app.platform.name && (s.env ?? app.platform.defaultEnv) === app.env);
    if (staged.length) throw new Failure('busy', `${staged.map(s => s.name).join(', ')} ${staged.length > 1 ? 'are' : 'is'} live on ${app.platform.name}/${app.env ?? 'default'}: end ${staged.length > 1 ? 'them' : 'it'} first (aft stage end <name>), then reset`);
    // The whole environment's data: every run on it finishes first, and none starts until the reset is done.
    const claims = [{ key: `data:${app.platform.name}/${app.env ?? 'default'}`, mode: 'exclusive' }];
    return withRun(`${app.platform.name}-reset`, args, 'reset', out => withLease(claims, { what: 'aft reset', run: out, log },
      () => resetEnvironment(cfg, { env: app.env, dir: app.platform.dir, outDir: out, baseUrl: vars.baseUrl, log }))
      .catch(e => { throw e.failure === 'error' ? new UsageError(e.message) : e; }));
  },

  async export(args) {
    const src = args._[1] ?? args.script;
    if (!src || !fs.existsSync(src)) throw new UsageError('Usage: aft export <tour.json | run folder> [--out <folder>]  (writes <run>/<name>.aft.json)');
    const { doc, name } = exportTour(src, { toolRoot, outRoot: path.resolve(process.env.AFT_OUT_DIR ?? path.join(toolRoot, 'out')) });
    return withRun(name, args, 'export', async out => {
      const file = path.join(out, `${safeName(name)}.aft.json`);
      fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
      const last = doc.source.last;
      log(`exported ${name} from ${doc.source.platform ?? 'a stand-alone tour'}${doc.source.env ? ` (${doc.source.env})` : ''}${last ? `, last ${last.command} ${last.result ?? last.status}` : ', no run of it found'}: ${file}`);
      if (!last) log('warning: no successful run or validation of this tour was found; the import will carry no evidence that it worked here');
      if (!args.json) console.log(`${file}\n  on the other machine: aft import "${path.basename(file)}" --platform <their platform>`);
      return { file, name, source: doc.source, requires: doc.requires, files: Object.keys(doc.files), notes: doc.notes.map(n => n.file) };
    });
  },

  async import(args) {
    const file = args._[1];
    if (!file || !args.platform) throw new UsageError('Usage: aft import <file.aft.json> --platform <name> [--name <tour name>] [--force]');
    const r = importTour(path.resolve(file), { toolRoot, platform: args.platform, name: args.name, force: !!args.force });
    const rel = path.relative(process.cwd(), r.tour);
    for (const m of r.missing) log(`missing on ${args.platform}: ${m}`);
    for (const f of r.notes.written) log(`notes: ${path.relative(process.cwd(), f)}`);
    for (const f of r.notes.kept) log(`notes: kept ${path.relative(process.cwd(), f)} (an earlier import; --force replaces it)`);
    if (r.notes.newFindings.length) log(`findings ${args.platform}'s own notes don't have yet: ${r.notes.newFindings.map(f => `${f.id}${f.title ? ` (${f.title})` : ''}`).join(', ')}`);
    if (!args.json) {
      console.log(`✔ ${rel}${r.files.length ? ` (+ ${r.files.length} file(s))` : ''}`);
      if (r.missing.length) console.log(`  before it can run here, add: ${r.missing.join('; ')}`);
      console.log(`  next: aft validate ${rel}   then: aft run ${rel}`);
    }
    return { ...r, ready: !r.missing.length };
  },

  async platform(args) {
    return platformCommand(args, { toolRoot, commands, appSettings, loginStepsFor, withRun, UsageError, envOf });
  },

  /**
   * `aft scratch [<name>] [--from doc.md] [--pages] [--force]`: the official place for one-off tours (an explainer, an
   * experiment, a spike's findings): out/scratch/<name>/<name>.tour.json, beside the runs (out/ is git-ignored), kept
   * across sessions, with a working "$schema". No name: lists them. --from: slides from a document's outline (its
   * images copied into assets/; the document itself is the tour's findings, findings.md); --pages: also a pages/
   * folder of static HTML, served for each run.
   */
  async scratch(args) {
    const root = scratchRoot();
    const name = args._[1];
    if (!name) {
      const list = fs.existsSync(root) ? fs.readdirSync(root).filter(d => fs.existsSync(path.join(root, d, `${d}.tour.json`)))
        .map(d => ({ name: d, tour: path.join(root, d, `${d}.tour.json`), modified: fs.statSync(path.join(root, d, `${d}.tour.json`)).mtime.toISOString() })) : [];
      if (!json) for (const t of list) console.log(`${t.name.padEnd(32)} ${t.modified.slice(0, 16).replace('T', ' ')}  ${t.tour}`);
      if (!json && !list.length) console.log('no scratch tours yet: aft scratch <name> [--from doc.md] [--pages]');
      return { scratch: list };
    }
    if (safeName(name) !== name) throw new UsageError(`scratch names are letters, digits, - and _ (try "${safeName(name)}")`);
    const dir = path.join(root, name);
    const tourFile = path.join(dir, `${name}.tour.json`);
    if (fs.existsSync(tourFile) && !args.force && !(args.update && args.from))
      throw new UsageError(`${tourFile} exists: edit it; or --from <doc.md> --update (regenerate from the document, keeping your edits to the tour); or --force (start over)`);
    // --from-tour <scratch name | tour file>: a new version of a deck, its folder (assets, pages, slides) copied too.
    if (args.fromTour) {
      const ref = String(args.fromTour);
      const from = fs.existsSync(path.join(root, ref, `${ref}.tour.json`)) ? path.join(root, ref, `${ref}.tour.json`) : path.resolve(ref);
      if (!fs.existsSync(from)) throw new UsageError(`--from-tour ${ref}: not a scratch tour or a tour file`);
      const fromDir = path.dirname(from);
      const scratchSource = path.dirname(fromDir) === root; // a scratch folder: everything in it belongs to the deck
      fs.mkdirSync(dir, { recursive: true });
      if (scratchSource) for (const e of fs.readdirSync(fromDir)) if (e !== path.basename(from)) fs.cpSync(path.join(fromDir, e), path.join(dir, e), { recursive: true });
      const doc = JSON.parse(fs.readFileSync(from, 'utf8'));
      // Outside scratch/, files the tour names stay where they are: point at them.
      if (!scratchSource) {
        const abs = p => path.relative(dir, path.resolve(fromDir, p)).split(path.sep).join('/');
        if (doc.pages) doc.pages = abs(doc.pages);
        for (const s of doc.scenes ?? []) if (s.slide?.image) s.slide.image = abs(s.slide.image);
      }
      Object.assign(doc, { $schema: schemaRef(dir, 'tour'), name, comment: [doc.comment, `Forked from ${path.relative(toolRoot, from).split(path.sep).join('/')} on ${new Date().toISOString().slice(0, 10)}.`].filter(Boolean).join(' ') });
      fs.writeFileSync(tourFile, JSON.stringify(doc, null, 2) + '\n');
      if (!json) console.log(`wrote ${tourFile} (from ${from})`);
      return { tour: tourFile, dir, from, scenes: doc.scenes?.length ?? 0 };
    }
    fs.mkdirSync(dir, { recursive: true });
    let scenes, sceneKeys = null, deck = { slides: { theme: 'dark' }, pronounce: {} };
    if (args.from) {
      const docFile = path.resolve(String(args.from));
      if (!fs.existsSync(docFile)) throw new UsageError(`--from ${args.from}: no such file`);
      let meta, dropped;
      try { ({ scenes, meta, dropped, keys: sceneKeys } = outline(fs.readFileSync(docFile, 'utf8'), { dir: path.dirname(docFile), ...(args.maxScenes ? { maxScenes: Number(args.maxScenes) } : {}) })); }
      catch (e) { throw new UsageError(`${path.basename(docFile)}: ${e.message}`); }
      if (dropped) log(`warning: --max-scenes ${scenes.length}: the last ${dropped} section(s) of ${path.basename(docFile)} were left out`);
      // Deck settings from the document's front matter (footer, theme, accent, voice, pronounce, platform, pages).
      const { name: _n, ...settings } = deckSettings(meta);
      deck = settings;
      // "pages:" is relative to the document; the scratch folder gets its own copy.
      if (deck.pages) {
        const from = path.resolve(path.dirname(docFile), deck.pages);
        if (!fs.existsSync(from)) throw new UsageError(`${path.basename(docFile)}: pages: ${deck.pages} not found (relative to the document)`);
        if (path.resolve(from) !== path.resolve(dir, 'pages')) fs.cpSync(from, path.join(dir, 'pages'), { recursive: true });
        deck.pages = 'pages';
      }
      // The document is the spike's write-up: the deck's findings (findings.md), summarized in every run's findings/.
      if (path.resolve(docFile) !== path.resolve(dir, 'findings.md')) fs.copyFileSync(docFile, path.join(dir, 'findings.md'));
      // Shared slides ("Use: closing") beside the document come along: slides/<name>.json (the whole slides/
      // folder, so their images too), or a .json path, copied into slides/. Every --from (and --update) copies again.
      const docDir = path.dirname(docFile);
      for (const s of scenes) if (s.slide?.use) {
        const use = s.slide.use;
        if (/[\\/]|\.json$/i.test(use)) {
          const from = path.resolve(docDir, use);
          if (!fs.existsSync(from)) continue; // left for the loader to report (it may be a platform's)
          fs.mkdirSync(path.join(dir, 'slides'), { recursive: true });
          fs.copyFileSync(from, path.join(dir, 'slides', path.basename(from)));
          s.slide.use = `slides/${path.basename(from)}`;
        } else if (fs.existsSync(path.join(docDir, 'slides', `${use}.json`)) && path.resolve(docDir, 'slides') !== path.resolve(dir, 'slides'))
          fs.cpSync(path.join(docDir, 'slides'), path.join(dir, 'slides'), { recursive: true });
      }
      for (const s of scenes) if (s.slide?.image) {
        fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
        const to = path.join(dir, 'assets', path.basename(s.slide.image));
        fs.copyFileSync(s.slide.image, to);
        s.slide.image = `assets/${path.basename(to)}`;
      }
    } else scenes = [
      // A starter deck: one slide per layout, to copy from (every field is in the schema, with descriptions).
      { title: 'Title', narration: `This is ${name}. Here is what it covers.`, slide: { heading: name, subtitle: 'What this video explains, in one line' } },
      { title: 'Points', narration: 'Bullets build in, one per sentence. This one passed. This one is partly there. This one failed.',
        slide: { kicker: 'Section 1 · Points', bullets: ['✓ Something that works', '△ Something partly there', '✗ Something that failed'], reveal: true } },
      { title: 'Numbers', narration: 'Big numbers, with what they mean.', slide: { stats: [{ value: '13K', label: 'tokens in a rule set' }, { value: '1M', label: 'tokens a model accepts', tone: 'ok' }] } },
      { title: 'Comparison', narration: 'Two cards side by side, and the takeaway underneath.',
        slide: { columns: [{ heading: 'Before', tone: 'bad', bullets: ['What people assumed'] }, { heading: 'After', tone: 'ok', bullets: ['What is actually true'] }], callout: { text: 'The **takeaway** goes in a callout.', tone: 'ok' } } },
      { title: 'Results', narration: 'A table, and a flow from input to result.',
        slide: { table: { head: ['Case', 'Result'], rows: [['Sample one', '✓ pass'], ['Sample two', '✗ fail']] }, flow: ['Input', 'One call', 'Decision'], note: 'Source: where the numbers came from' } },
    ];
    // Without --from: a findings.md to start the write-up from, in the standard form (never over one that's there).
    if (!args.from && !fs.existsSync(path.join(dir, 'findings.md'))) fs.writeFileSync(path.join(dir, 'findings.md'), FINDINGS_TEMPLATE(name));
    let tour = { $schema: schemaRef(dir, 'tour'), name, style: 'explainer', ...deck, findings: 'findings.md', scenes };
    // --update: regenerated from the document, keeping what was edited in the tour since the last generation
    // (.generated.json beside it is that generation). Returns what was kept.
    const generated = path.join(dir, '.generated.json');
    let kept = null;
    if (args.from) {
      // The generation as written, each scene with the document section it came from ("$key"), so the next
      // --update pairs scenes by section, not by title.
      const next = JSON.parse(JSON.stringify(tour));
      if (sceneKeys) next.scenes.forEach((s, i) => { s.$key = sceneKeys[i]; });
      if (args.update && fs.existsSync(tourFile)) {
        const prev = fs.existsSync(generated) ? JSON.parse(fs.readFileSync(generated, 'utf8')) : null;
        if (!prev) throw new UsageError(`--update: ${generated} is missing (the tour wasn't generated by aft scratch --from), so edits can't be told apart; use --force to start over`);
        ({ tour, kept } = mergeEdits(JSON.parse(fs.readFileSync(tourFile, 'utf8')), prev, next));
        // A merge that makes a tour the loader refuses is not written: say why, change nothing.
        const probe = path.join(dir, `.update-check-${process.pid}.tour.json`);
        fs.writeFileSync(probe, JSON.stringify(tour, null, 2));
        try { loadTourJson(probe, { toolRoot }); } catch (e) {
          throw new UsageError(`--update: keeping your edits would make an invalid tour, so nothing was written:\n  ${e.message.split(probe).join(tourFile).split('\n').join('\n  ')}\n` +
            `edits it tried to keep:\n  ${kept.join('\n  ') || '(none)'}\nFix the tour (or the document) and run --update again, or --force to regenerate from the document only.`);
        } finally { fs.rmSync(probe, { force: true }); }
        for (const k of kept) log(`kept your edit: ${k}`);
      }
      fs.writeFileSync(generated, JSON.stringify(next, null, 2) + '\n');
    }
    if (args.pages) {
      fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
      const page = path.join(dir, 'pages', 'index.html');
      if (!fs.existsSync(page)) fs.writeFileSync(page, `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${name}</title></head>\n<body style="font: 32px system-ui; padding: 60px">\n  <h1>${name}</h1>\n  <p>Any static page: a mock-up, a diagram, a report. Tour steps act on it like on an app.</p>\n</body></html>\n`);
      tour.pages = 'pages';
      tour.scenes.push({ title: 'A page', narration: 'Pages are recorded in the browser, with the cursor and checks.', url: 'index.html', steps: [{ point: { role: 'heading', name } }, { verify: { role: 'heading', name } }] });
    }
    fs.writeFileSync(tourFile, JSON.stringify(tour, null, 2) + '\n');
    if (!json) console.log(`wrote ${tourFile}\nnext: edit it, then  aft render "${tourFile}" --slides-only  (preview)  or  aft run "${tourFile}"`);
    return { tour: tourFile, dir, scenes: tour.scenes.length, ...(kept ? { kept } : {}) };
  },

  /**
   * `aft findings <run folder> [--from <doc.md>]`: (re)writes <run>/findings/ for a run that is already there: after
   * the write-up changed, or for a run made before the tour named its findings. --from names the document when the
   * tour doesn't. Reads the run's source/ copy of the tour (else the tour it ran).
   */
  async findings(args) {
    const runDir = args._[1] && path.resolve(args._[1]);
    if (!runDir || !fs.existsSync(path.join(runDir, 'run.json'))) throw new UsageError('Usage: aft findings <run folder> [--from <findings.md>]');
    const info = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'));
    const src = path.join(runDir, 'source');
    const tourFile = (fs.existsSync(src) && fs.readdirSync(src).filter(f => /\.json$/.test(f)).map(f => path.join(src, f))[0])
      || (info.input ?? []).map(f => path.resolve(f)).find(f => /\.json$/.test(f) && fs.existsSync(f));
    if (!tourFile) throw new UsageError(`${runDir}: no tour to read (no source/ copy, and the tour it ran is gone)`);
    const { def } = await loadTour(tourFile, { ...args, _: ['findings', tourFile] }, { templates: 'ignore' });
    if (args.from) def.findingsFile = path.resolve(String(args.from));
    if (!def.findingsFile) throw new UsageError(`${path.basename(tourFile)} names no findings document: add "findings": "<file.md>" to the tour, or pass --from <file.md>`);
    if (!fs.existsSync(def.findingsFile)) throw new UsageError(`findings document ${def.findingsFile} not found`);
    const report = (() => { try { return JSON.parse(fs.readFileSync(path.join(runDir, 'report.json'), 'utf8')); } catch { return null; } })();
    const file = writeFindings(def, runDir, { status: info.status === 'done' ? (info.command === 'validate' ? 'validated' : 'recorded') : info.status, ...(report?.error ? { error: String(report.error).slice(0, 300) } : {}) });
    if (!json) console.log(file);
    return { findings: file, json: path.join(runDir, 'findings', 'findings.json') };
  },

  /**
   * `aft retell <tour.json> --audience a[,b] --llm claude [--scenes 2,3] [--force]`: each scene's narration for those
   * audiences, written by Claude into the tour file in place ("narrations": { "<a>": { "text", "generated": true,
   * "basedOn" } }), never touching steps, checks or criteria (src/retell.mjs). A reviewed variant (a plain string) is kept
   * unless --force. `--accept` (no LLM) marks the generated variants reviewed: plain strings.
   */
  async retell(args) {
    const file = args._[1] ?? args.script;
    const usage = 'Usage: aft retell <tour.json> --audience a[,b] --llm claude [--scenes 2,3] [--force] [--model m]  ·  aft retell <tour.json> --audience a[,b] --accept [--scenes 2,3]';
    if (!file || !/\.json$/i.test(String(file))) throw new UsageError(usage);
    const names = audienceList(args);
    if (!names) throw new UsageError(`aft retell needs --audience a[,b] (aft audiences lists them)\n${usage}`);
    if (!args.accept && args.llm !== 'claude') throw new UsageError(`aft retell writes the narration with Claude: give --llm claude (or --accept to mark generated variants reviewed)\n${usage}`);
    if (names.includes('default')) throw new UsageError('"default" is the scene\'s own narration: retell writes variants for named audiences only');
    const { def } = await loadTour(file, args);
    const audiences = resolveAudiences(def, names);
    const scenes = sceneNumbers(args, def.raw.scenes.length);
    const tourFile = path.resolve(String(file));
    return withRun(runName(def, args), args, 'retell', async out => {
      if (args.accept) {
        let tour = JSON.parse(fs.readFileSync(tourFile, 'utf8'));
        const byAudience = {};
        for (const a of audiences) { const r = acceptNarrations(tour, a.name, scenes); tour = r.tour; byAudience[a.name] = r.accepted; }
        writeJsonAtomic(tourFile, tour);
        const accepted = [...new Set(Object.values(byAudience).flat())].sort((x, y) => x - y);
        for (const [n, list] of Object.entries(byAudience)) log(`${n}: ${list.length ? `scenes ${list.join(', ')} marked reviewed` : 'no generated narration to accept'}`);
        return { tour: tourFile, accepted, byAudience };
      }
      const r = await retellTour({ tourFile, def, audiences, scenes, force: !!args.force, outDir: out, model: args.model });
      for (const a of r.audiences) log(`${a.name}: wrote scenes ${a.written.join(', ') || 'none'}${a.kept.length ? `; kept reviewed ${a.kept.join(', ')} (--force rewrites them)` : ''}${a.skipped.length ? `; skipped ${a.skipped.join(', ')}` : ''}`);
      if (!json) console.log(`${tourFile}\nreview the "narrations" (marked "generated"), then  aft retell "${tourFile}" --audience ${names.join(',')} --accept  and  aft run "${tourFile}" --audience ${names.join(',')}`);
      return r;
    });
  },

  /** `aft audiences [--platform p] [<tour.json>]`: the built-in audiences and the platform's / tour's own (src/audiences.mjs). */
  async audiences(args) {
    const file = args._[1] ?? args.script;
    let defs;
    if (file) {
      const { def } = await loadTour(file, args);
      if (!def.raw) throw new UsageError('aft audiences reads a tour.json (a code tour has no audiences)');
      try { defs = audienceDefsFor(def, { toolRoot }); } catch (e) { throw new ConfigError(e.message); }
    } else if (args.platform) {
      let p;
      try { p = loadPlatform(toolRoot, args.platform); } catch (e) { throw new UsageError(e.message); }
      defs = audienceDefs({ platform: p.platform.audiences });
    } else defs = audienceDefs();
    const list = listAudiences(defs);
    if (!json) for (const a of list) console.log(`${a.name.padEnd(14)} ${String(a.label).padEnd(14)} ${String(a.source).padEnd(22)} ${a.tone ?? ''}`);
    return { audiences: list };
  },

  /**
   * `aft voices [--try "<name>"] [--speech piper]`: the installed narrators; --try resolves a short name ("Zira") to
   * one. With --audience or --say it also speaks a sample line in that voice and rate (out/voices/<run>/sample.wav),
   * played on Windows unless --no-play or --json. `--install-piper [<voice>,…]` sets Piper up (models/piper) and
   * downloads those voices.
   */
  async voices(args) {
    if (args.installPiper) {
      const want = args.installPiper === true ? undefined : String(args.installPiper).split(',').map(s => s.trim()).filter(Boolean);
      const r = await installPiper({ voices: want, log: m => log(m) });
      if (!json) console.log(`Piper voices (${r.voices}):\n${r.installed.join('\n')}\nUse them with --speech piper [--voice <name>]. Each voice has its own licence: see its MODEL_CARD.`);
      return { provider: 'piper', voices: r.installed, python: r.python, folder: r.voices };
    }
    const provider = args.speech ?? defaultProvider();
    if (!PROVIDERS.includes(provider)) throw new UsageError(`unknown speech provider "${provider}" (${PROVIDERS.join(', ')})`);
    const voices = await listVoices({ provider });
    const sample = args.audience !== undefined || (args.say !== undefined && args.say !== true);
    if (args.try || sample) {
      // The audience's voice and rate (built-in, or the platform's with --platform): scene → --try → audience.
      let audience = null;
      if (args.audience !== undefined) {
        const names = audienceList(args);
        if (names.length > 1) throw new UsageError('voices --try speaks for one audience at a time');
        let defs;
        if (args.platform) { try { defs = audienceDefs({ platform: loadPlatform(toolRoot, args.platform).platform.audiences }); } catch (e) { throw new UsageError(e.message); } }
        else defs = audienceDefs();
        if (names[0] !== 'default') try { audience = resolveAudience(names[0], defs); } catch (e) { throw new UsageError(e.message); }
      }
      const want = typeof args.try === 'string' ? args.try : undefined;
      let voice;
      try { voice = await resolveVoice(voiceFor({ scene: {}, cli: want, audience, roles: voiceRoles({ audience, cli: cliVoiceRoles(args) }) }), { provider }); }
      catch (e) { throw new UsageError(e.message); }
      if (!sample) { if (!json) console.log(voice); return { voices, voice }; }
      const rate = rateFor({ scene: {}, cli: args.rate === true ? undefined : args.rate, audience });
      if (!Number.isFinite(rate) || rate < -10 || rate > 10) throw new UsageError(`--rate takes a number from -10 to 10 (got "${args.rate}")`);
      const text = args.say !== undefined && args.say !== true ? String(args.say)
        : audience?.sample ?? `This is ${voice ?? 'the default voice'}, speaking for ${audience?.label ?? 'everyone'}.`;
      return withRun('voices', args, 'voices', async out => {
        const wav = path.join(out, 'sample.wav');
        try { await speak({ text: spokenText(text), wav, voice, rate, provider }); }
        catch (e) { throw new Failure('tooling', `couldn't speak the sample (${provider}): ${e.message.split('\n')[0]}`); }
        log(`sample: ${wav} (${voice ?? 'the default voice'}, rate ${rate}${audience ? `, for ${audience.label}` : ''})`);
        if (process.platform === 'win32' && !args.noPlay && !json) {
          await run('powershell.exe', ['-NoProfile', '-Command', `(New-Object Media.SoundPlayer '${wav.replace(/'/g, "''")}').PlaySync()`]).catch(e => log(`couldn't play it (${e.message.split('\n')[0]}); open ${wav}`));
        }
        if (!json) console.log(wav);
        return { voice: voice ?? null, wav, audience: audience?.name ?? null, rate, text, provider };
      });
    }
    if (!json) console.log(voices.length ? voices.join('\n') : `no installed voices (speech provider: ${provider}); ${provider === 'piper' ? 'aft voices --install-piper sets them up, or ' : ''}use --speech silent`);
    return { voices, provider };
  },

  async schema(args) {
    const type = args._[1];
    if (!type) {
      const list = schemaTypes().map(t => ({ type: t, file: `${schemasDir}/${t}.schema.json`.replace(/\\/g, '/'), id: schemaFor(t).$id, title: schemaFor(t).title }));
      if (!args.json) for (const l of list) console.log(`${l.type.padEnd(13)} ${l.title}\n              ${l.file}`);
      return { schemas: list, common: schemaFor('common').$id };
    }
    let s;
    try { s = schemaFor(type); } catch (e) { throw new UsageError(e.message); }
    // --write <folder>: a copy beside files kept outside the checkout (a temp folder, another repo).
    if (args.write) {
      const dir = path.resolve(args.write === true ? '.' : String(args.write));
      const ref = writeSchemaCopy(dir, type);
      if (!args.json) console.log(`wrote ${path.join(dir, '.aft-schemas')}; in a file in ${dir}: "$schema": "${ref}"`);
      return { dir: path.join(dir, '.aft-schemas'), $schema: ref };
    }
    // The schema itself, plus the shared definitions it refers to, so one call gives the whole format.
    const out = { ...s, $defs: { ...(s.$defs ?? {}) }, 'x-common': schemaFor('common') };
    if (!args.json) console.log(JSON.stringify(out, null, 2));
    return out;
  },

  async session(args) {
    const sub = args._[1] ?? 'status';
    if (sub === 'status') {
      const list = readSessions(toolRoot).filter(s => !args.session || s.name === args.session);
      const out = [];
      for (const s of list) {
        let live = null;
        if (s.alive && s.status === 'ready') live = await call(s, 'status').catch(e => ({ error: e.message }));
        out.push({ name: s.name, status: s.alive ? s.status : 'dead', pid: s.pid, platform: s.platform, env: s.env, role: s.role, url: live?.url ?? s.url,
          services: s.services, log: s.log });
        if (!s.alive) fs.rmSync(path.join(sessionsDir(toolRoot), `${s.name}.json`), { force: true }); // stale
      }
      if (!args.json) for (const s of out) console.log(`${s.name.padEnd(28)} ${String(s.status).padEnd(8)} pid ${s.pid}  ${s.url ?? ''}`);
      if (!args.json && !out.length) console.log('no sessions');
      return { sessions: out };
    }
    if (sub === 'start') {
      const app = appSettings(args, { allowBareUrl: true });
      if (!app) throw new UsageError('Usage: aft session start --platform <name> [--target <env>] [--role <r>]  (or --base-url <url>)');
      const name = sessionName(app, args);
      const outDir = newRunDir(path.join(path.resolve(process.env.AFT_OUT_DIR ?? path.join(toolRoot, 'out')), 'sessions', name));
      log(`session ${name}: starting (log: ${path.join(outDir, 'session.log')})`);
      const s = await startDaemon({ toolRoot, name, outDir, args: { ...args, json: undefined, _: [] } });
      log(`session ${name}: ${s.reused ? 'already running' : 'ready'} (pid ${s.pid}) at ${s.url}`);
      const { token, ...shown } = s;
      return shown;
    }
    if (sub === 'stop') {
      const list = readSessions(toolRoot).filter(s => args.all || s.name === (args.session ?? pickSession(args, { required: true }).name));
      const stopped = [];
      for (const s of list) {
        const r = s.alive ? await call(s, 'stop').catch(e => ({ error: e.message })) : { note: 'was not running' };
        fs.rmSync(path.join(sessionsDir(toolRoot), `${s.name}.json`), { force: true });
        log(`session ${s.name}: stopped${r.servicesStopped?.length ? ` (and ${r.servicesStopped.join(', ')}, which it started)` : ''}`);
        stopped.push({ name: s.name, ...r });
      }
      return { stopped };
    }
    if (sub === 'wait') {
      const s = pickSession(args, { required: true });
      const id = args._[2];
      const timeoutMs = args.timeout !== undefined ? Number(args.timeout) * 1000 : undefined;
      if (timeoutMs !== undefined && !(timeoutMs >= 0)) throw new UsageError('--timeout takes seconds');
      log(`session ${s.name}: waiting for ${id ? `call ${id}` : 'the running (or last) call'}`);
      const { record, result } = await waitCall(s, id, { timeoutMs });
      log(`session ${s.name}: ${record.op} call ${record.callId} finished (${record.finishedAt})`);
      if (printers[record.op]) return printers[record.op](result, args);
      if (!args.json) console.log(JSON.stringify(result, null, 2));
      return result;
    }
    throw new UsageError(`Unknown: aft session ${sub} (start, status, stop, wait)`);
  },

  /** Do / redo until here: the tour unrecorded up to a point, handed off live (src/stage.mjs). */
  async stage(args) {
    const sub = args._[1];
    const outRoot = path.resolve(process.env.AFT_OUT_DIR ?? path.join(toolRoot, 'out'));
    const undoDead = async runDir => commands.cleanup({ _: ['cleanup', runDir] }).catch(e => ({ error: e.message.split('\n')[0] }));
    if (sub === 'list') {
      const stages = listStages(toolRoot);
      if (!args.json) {
        for (const s of stages) console.log(`${s.name.padEnd(40)} ${String(s.state).padEnd(8)} ${s.reached ?? describePoint(s.point)}  ${s.url ?? ''}`);
        if (!stages.length) console.log('no stages');
      }
      return { stages };
    }
    if (sub === 'end') {
      const name = args._[2] ?? args.session;
      const s = readSessions(toolRoot).find(x => x.name === name && x.name.startsWith('stage-'));
      if (!s) throw new UsageError(`No stage "${name ?? ''}" (stages: ${listStages(toolRoot).map(x => x.name).join(', ') || 'none'}); usage: aft stage end <name> [--keep]`);
      const r = await endStage(toolRoot, s, { keep: args.keep === undefined ? undefined : args.keep !== 'false', undoDead });
      const failed = r.undo?.failed?.length ?? 0;
      log(`stage ${s.name}: ended${r.kept ? ', data kept (aft cleanup <run> undoes it later)' : r.undo ? `: ${r.undo.undone} undone${failed ? `, ${failed} failed` : ''}` : ''}`);
      if (failed) throw Object.assign(new UsageError(`${failed} undo step(s) failed; the data is left in ${s.stage?.runDir}/ledger.json for aft cleanup`), { data: r });
      return r;
    }
    const srcArg = sub;
    if (!srcArg) throw new UsageError('Usage: aft stage <tour.json | run folder> [--target env] [--as role] [--until-scene N [--step J] | --until-step N | --setup-only] [--keep] [--redo]  ·  aft stage list  ·  aft stage end <name> [--keep]');
    const src = stageSource(srcArg);
    if (!src?.file) throw new UsageError(src ? `${src.runDir} has no tour.json (and its run.json names no tour file)` : `No such tour or run folder: ${srcArg}`);
    if (!src.file.endsWith('.json')) throw new UsageError('aft stage takes a tour.json (code tours can\'t be staged)');
    let point;
    try { point = stagePoint(args); } catch (e) { throw new UsageError(e.message); }
    const target = envOf(args) ?? src.env;
    const def = loadTourJson(src.file, { env: target, baseUrl: args.baseUrl, role: args.role, toolRoot });
    const name = stageName(def.name, def.env);
    if (args.keep && def.warnings?.length) throw new UsageError(`--keep on a shared environment needs tagged data: ${def.warnings.join('; ')}`);
    // One stage per tour and environment: --redo ends it (undoing its data) and stages again.
    const existing = readSessions(toolRoot).find(s => s.name === name);
    let replaced = null;
    if (existing?.alive && !args.redo) throw new UsageError(`${def.name} is already staged${def.env ? ` on ${def.env}` : ''} (${name}, ${existing.stage?.reached ?? existing.stage?.state ?? existing.status}): --redo to end it and stage again, or aft stage end ${name}`);
    if (existing) {
      log(`stage ${name}: ending the current one first`);
      replaced = await endStage(toolRoot, existing, { keep: false, undoDead });
      const failed = replaced.undo?.failed?.length ?? 0;
      if (failed && !args.force) throw Object.assign(new UsageError(`ending the current stage: ${failed} undo step(s) failed (${replaced.undo.failed.map(f => `${f.name}: ${f.error}`).join('; ')}); --force stages anyway (the leftover stays in its ledger for aft cleanup)`), { data: replaced });
    }
    const r = startRun(runName(def, args), args, 'stage');
    lastRunDir = r.dir;
    const s = await startStage({ toolRoot, name, outDir: r.dir, echo: text => process.stderr.write(text),
      job: { file: src.file, sourceRun: src.runDir, point, keep: !!args.keep, args: { target, role: args.role, as: args.as, headless: !!args.headless, freshLogin: !!args.freshLogin } } });
    const view = stageView({ ...s, alive: s.status === 'ready' });
    if (s.status === 'failed') fs.rmSync(path.join(sessionsDir(toolRoot), `${name}.json`), { force: true });
    if (!args.json) console.log(`${name}: ${view.state}${view.reached ? `, ${view.reached}` : ''}${view.url ? ` at ${view.url}` : ''}\n  end:  aft stage end ${name}${view.keep ? '' : ' [--keep]'}\n  redo: aft stage ${srcArg} --redo`);
    const data = { ...view, ...(replaced ? { replaced } : {}) };
    if (view.state === 'failed') throw Object.assign(new Failure(view.class ?? 'error', `stage ${name}: ${view.error}`), { data });
    return data;
  },

  /** `aft slides templates`: the standard slides (src/slide-templates.mjs), what each shows and its fields. */
  async slides(args) {
    const sub = args._[1] ?? 'templates';
    if (sub !== 'templates') throw new UsageError(`Unknown: aft slides ${sub} (templates)`);
    const templates = listTemplates();
    if (!json) {
      for (const t of templates) {
        const fields = t.fields.map(f => `${f.name}${f.required ? '*' : ''}`).join(', ');
        console.log(`${t.name.padEnd(13)} ${t.shows}${t.phase === 'post' ? ' (after the run)' : ''}\n${' '.repeat(14)}fields: ${fields || '(none)'}`);
      }
      console.log('\nadd one: aft slide add <tour.json> --template <name> [--after N]  (* required)');
    }
    return { templates };
  },

  /**
   * `aft slide add <tour.json> --template <name> [--after N]`: a template scene, filled in from the tour's story, after
   * scene N as written (default: at the end, before a closing slide there). The file is checked against the tour schema.
   */
  async slide(args) {
    const sub = args._[1];
    const usage = 'Usage: aft slide add <tour.json> --template <name> [--after N]  (aft slides templates lists them)';
    if (sub !== 'add') throw new UsageError(usage);
    const file = args._[2] && path.resolve(String(args._[2]));
    if (!file || !fs.existsSync(file)) throw new UsageError(file ? `No such tour file: ${file}` : usage);
    const names = listTemplates().map(t => t.name);
    const name = typeof args.template === 'string' ? args.template : null;
    if (!name || !names.includes(name)) throw new UsageError(`${name ? `Unknown template "${name}"` : 'Give --template <name>'}; the templates: ${names.join(', ')}`);
    let doc;
    try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new ConfigError(`${file}: not valid JSON (${e.message})`); }
    if (!Array.isArray(doc.scenes)) throw new ConfigError(`${file}: no "scenes" list (is it a tour?)`);
    const n = doc.scenes.length;
    let at;
    if (args.after !== undefined && args.after !== true) {
      const after = Number(args.after);
      if (!Number.isInteger(after) || after < 0 || after > n) throw new UsageError(`--after takes a scene number as written in the file, 0 to ${n} (got "${args.after}")`);
      at = after;
    } else at = n && doc.scenes[n - 1]?.slide?.template === 'closing' && name !== 'closing' ? n - 1 : n;
    const scene = newTemplateScene(name, { story: doc.story });
    doc.scenes.splice(at, 0, scene);
    const problems = checkSchema('tour', doc);
    if (problems.length) throw new ConfigError(`${file}: adding a ${name} slide would make the tour not match its schema:\n  ${problems.join('\n  ')}`);
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
    if (!json) console.log(`added a ${name} slide as scene ${at + 1} of ${file}\nnext: edit its fields, then  aft render "${file}" --slides-only  (preview)`);
    return { tour: file, scene: at + 1, template: name };
  },

  async snapshot(args) {
    const r = await withSession(args, (s, live) => (live ? call(s, 'snapshot', { url: args.url, screenshot: !!args.screenshot }) : s.snapshot({ url: args.url, screenshot: !!args.screenshot })));
    return printers.snapshot(r, args);
  },

  async locate(args) {
    const target = parseArg(args._.slice(1).join(' ') || args.target_, 'target (a string or JSON target)');
    const r = await withSession(args, (s, live) => (live ? call(s, 'locate', { target, url: args.url }) : s.locate(target, { url: args.url })));
    return printers.locate(r, args);
  },

  async 'try-step'(args) {
    const step = parseArg(args._.slice(1).join(' '), 'step (JSON: {"click": "Save"} or [steps])');
    if (typeof step === 'string') throw new UsageError('try-step takes a JSON step, e.g. \'{"click": "Save"}\'');
    const r = await withSession(args, (s, live) => (live ? call(s, 'try-step', { step, url: args.url }) : s.tryStep(step, { url: args.url })));
    return printers['try-step'](r, args);
  },

};

/** How snapshot, locate and try-step print their result (also aft session wait, which returns one of them). */
const printers = {
  snapshot(r, args) {
    if (!args.json) console.log(`${r.url}  "${r.title}"\n\n${r.aria}`);
    return r;
  },
  locate(r, args) {
    if (!args.json) {
      console.log(r.resolved ? `resolves: ${JSON.stringify(r.strategy)} → element ${r.uses}${r.ambiguous ? ` (ambiguous: ${r.matches.length} visible)` : ''}` : 'does not resolve');
      for (const m of r.matches) console.log(`  [${m.index}] <${m.tag}>${m.role ? ` role=${m.role}` : ''} ${m.text ?? m.name ?? ''}`);
      if (r.alternatives.length) console.log(`closest on the page: ${r.alternatives.map(a => JSON.stringify(a)).join(', ')}`);
    }
    return r;
  },
  'try-step'(r, args) {
    if (!args.json) {
      for (const e of r.steps) console.log(`${e.ok ? 'ok  ' : 'FAIL'} ${e.action} ${JSON.stringify(e.spec[e.action] ?? '').slice(0, 70)}${e.ok ? '' : `: ${e.error}`}`);
      console.log(`\n${r.ok ? 'ok' : r.class.toUpperCase()}; now at ${r.after.url}`);
    }
    if (!r.ok) throw Object.assign(new Error(r.error), { failure: r.class, data: r });
    return r;
  },

};

/** The comment block at the top of this file is the help text, so the two can't drift apart. */
function helpText() {
  const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1);
  return lines.slice(0, lines.findIndex(l => !l.startsWith('//'))).map(l => l.replace(/^\/\/ ?/, '')).join('\n');
}

/**
 * Git Bash (MSYS) turns an argument that starts with / into a Windows path under its install folder, so "#/case/1" in a
 * --url or a try-step's JSON arrives as "C:/Program Files/Git/case/1". The original can't be recovered reliably: refuse.
 */
function gitBashCheck(argv) {
  if (process.env.MSYS_NO_PATHCONV === '1') return;
  const root = (process.env.EXEPATH ? path.dirname(process.env.EXEPATH) : null) ?? null;
  const roots = [root, 'C:/Program Files/Git', 'C:/Program Files (x86)/Git', 'C:/msys64'].filter(Boolean).map(r => r.replace(/\\/g, '/').toLowerCase());
  const bad = argv.find(a => { const s = a.replace(/\\/g, '/').toLowerCase(); return roots.some(r => s.includes(`${r}/`)) && !fs.existsSync(a); });
  if (bad) throw new UsageError(`"${bad.slice(0, 120)}" looks like a path Git Bash rewrote (it turns arguments starting with / into Windows paths). Run with MSYS_NO_PATHCONV=1 (export MSYS_NO_PATHCONV=1), or use PowerShell`);
}

/** --json: stdout carries exactly one JSON document; everything else (logs, tables) is moved to stderr. */
const stdoutLog = console.log.bind(console);
let json = false;
const emit = doc => stdoutLog(JSON.stringify({ schema: 'aft-cli/1', ...doc }, null, 2));

/** Flags that take no value: in `--bookends a.tour.json b.tour.json` both tours stay positional, in order. */
const FLAGS = ['bookends'];

async function main() {
  loadDotEnv();
  useInstalledTools();   // an ffmpeg `aft setup` put in <data>/tools comes first on PATH
  trustSystemCertificates();   // a company root certificate (TLS inspection) that Windows trusts: downloads, health checks, http hooks
  const args = parseArgs(process.argv.slice(2), { flags: FLAGS });
  if (args.json) { json = true; console.log = (...a) => console.error(...a); }
  // Leases (src/leases.mjs): --no-wait fails BUSY (exit 8) instead of waiting for another aft process; --wait-timeout
  // <s> waits at most that long. Environment variables, so child processes (a stage, a batch's tours) do the same.
  if (args.noWait) process.env.AFT_NO_WAIT = '1';
  if (args.waitTimeout !== undefined) {
    if (!(Number(args.waitTimeout) > 0)) throw new UsageError(`--wait-timeout takes seconds (got "${args.waitTimeout}")`);
    process.env.AFT_LEASE_TIMEOUT = String(args.waitTimeout);
  }
  gitBashCheck(process.argv.slice(2));
  checkVideoFlags(args);
  if (args.listVoices) { console.log((await listVoices()).join('\n')); return; }
  if (args.version) { console.log(JSON.parse(fs.readFileSync(path.join(codeRoot, 'package.json'), 'utf8')).version); return; }
  const cmd = args._[0];
  if (args.help || cmd === 'help' || !cmd) { console.log(helpText()); return; }
  if (!cmd) throw new UsageError('Usage: aft generate|validate|run|all|render|discover|plan|auto|login ... (see src/cli.mjs or the README)');
  const command = commands[cmd] ? cmd : /\.(mjs|json)$/.test(cmd) ? 'render' : null;
  if (!command) throw new UsageError(`Unknown command "${cmd}"`);
  const data = await commands[command](command === cmd ? args : { ...args, _: ['render', ...args._] });
  if (json) emit({ command: ['platform', 'session', 'stage', 'slides', 'slide'].includes(command) ? `${command} ${args._[1] ?? ''}`.trim() : command, ok: true, exitCode: process.exitCode ?? 0,
    class: 'ok', ...(lastRunDir ? { runDir: lastRunDir } : {}), data: data ?? null });
}

if (isMain) main().catch(e => {
  // Exit codes come from one table (src/failures.mjs); usage/config errors and drafts are classified here.
  const cls = classOf(e);
  const code = CLASSES[cls]?.exit ?? 1;
  if (cls === 'error' && !(e instanceof UsageError) && !(e instanceof ConfigError)) console.error(e.stack ?? e);
  // Config errors (schema problems) list every problem, one per line; the rest are one line.
  else if (e instanceof ConfigError || e instanceof UsageError) console.error(`error: ${e.message}`);
  else console.error(`error: ${summaryLine(Object.assign(e, { failure: e.failure ?? cls }))}`);
  if (json) {
    const args = parseArgs(process.argv.slice(2), { flags: FLAGS });
    const report = lastRunDir && fs.existsSync(path.join(lastRunDir, 'report.json')) ? path.join(lastRunDir, 'report.json') : undefined;
    const sub = ['platform', 'session', 'stage', 'slides', 'slide'].includes(args._[0]) ? ` ${args._[1] ?? ''}` : '';
    emit({ command: args._[0] ? `${args._[0]}${sub}`.trim() : null, ok: false, exitCode: code, class: cls, ...(lastRunDir ? { runDir: lastRunDir } : {}), ...(report ? { report } : {}),
      error: { message: e.message.split('\n')[0], ...(e.message.includes('\n') ? { details: e.message.split('\n').slice(1).map(l => l.trim()).filter(Boolean) } : {}),
        ...(e.entry ? { step: e.entry } : {}) }, data: e.data ?? lastData ?? null });
  }
  process.exit(code);
});
