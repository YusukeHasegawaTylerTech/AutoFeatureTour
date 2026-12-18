# AGENTS.md

Guide for AI coding agents (and humans) setting up, running and extending AutoFeatureTour. Keep it in step with
the CLI: `node src/cli.mjs --help` prints the authoritative usage (it's the comment block at the top of
`src/cli.mjs`).

## What it is

A CLI that makes narrated feature-tour videos of web apps. A user story (or a brief, or nothing but a URL) becomes
an editable script; the script is dry-run against the live app, then recorded with Playwright, paced to its spoken
narration, and post-processed into a video with captions.

```
story ─generate─► tour.json + script.md ─validate─► all steps resolve ─run─► recording ─► tour_<name>-<run id>.mp4 + .vtt
```

Every command writes to its own folder, `out/<story-or-tour>/<YYYYMMDD-HHMMSS>-<id>/`, and never touches another run.

## Setup

```
install.cmd                                   # Windows, double-click; or: powershell -ExecutionPolicy Bypass -File install.ps1 -Link
node src/cli.mjs doctor                       # or `aft doctor` after -Link / npm link
```

`install.ps1` is idempotent: winget installs Node 22+ and ffmpeg if missing, `npm ci` when node_modules is out of
date, `npx playwright install chromium`, `npm link` with `-Link`, then `doctor`. Elsewhere: Node 22+, ffmpeg, then
`npm ci && npx playwright install chromium --with-deps`. `aft setup [browser|ffmpeg]` downloads what doctor says is
missing without winget: Playwright's Chromium, and (Windows) ffmpeg into `<data>/tools/ffmpeg/` (gyan.dev's essentials
build, else BtbN's GitHub build, SHA-256 checked; `AFT_FFMPEG_URL` for a mirror), which the CLI puts first on PATH. A
failed download says why (`data.problem`: certificate, busy, offline, blocked, proxy, checksum) and what to do.

**Desktop app** (`desktop/`, see `desktop/README.md`): the same UI as `aft ui` as a Windows app (Electron), with the
engine inside; `npm run dist` there makes a per-user installer. Its data lives in `%LOCALAPPDATA%\AutoFeatureTour`:
`AFT_HOME` moves the data (platforms/, out/, auth/, .sessions/, .locks/, models/, tools/, .env) away from the code
(`src/home.mjs`; unset, it is the checkout, as always). `AFT_BROWSER_CHANNEL=chromium` runs headless with the full
Chromium (no headless shell); `=msedge` records with the machine's Edge (`src/browser.mjs`). The CLI trusts the
Windows certificate store as well as Node's own (networks that inspect TLS).

| doctor says | fix |
|---|---|
| Node.js 22+ missing | `winget install OpenJS.NodeJS.LTS` |
| ffmpeg / ffprobe missing | `winget install Gyan.FFmpeg`, then open a new terminal |
| npm packages / Playwright Chromium | `npm ci`, `npx playwright install chromium` |
| no SAPI voices (warn) | add a voice in Windows Settings > Speech, or run with `--speech silent` |
| Speech: Piper (warn) | only for `--speech piper`: `aft voices --install-piper` (needs Python 3.9+) |
| claude CLI (warn) | only for `--llm claude`; install Claude Code |
| claude signed in (warn) | `claude auth login` (or run `claude` once); only for `--llm claude`, checked with `claude auth status` |
| ffmpeg / browser missing, no winget | `aft setup ffmpeg` / `aft setup browser` (the UI's ☰ › Setup page has buttons for both) |
| platforms | informational: the platforms found, or none yet (`platforms/` is git-ignored, so a fresh clone has none: `aft platform init <name>`) |
| `<platform>: …` | that platform's own requirements; see `platforms/<name>/README.md` (`aft doctor --platform <name>` makes them required) |

## Running

```
aft validate platforms/todomvc/tours/track-and-filter.tour.json             # dry run: every step, no video → validation.md
aft render   platforms/todomvc/tours/track-and-filter.tour.json             # preview: narration over title cards, no browser
aft run      platforms/todomvc/tours/track-and-filter.tour.json             # record (the platform's default environment)
aft run      my.tour.json --target qa                                       # another environment of the tour's platform
aft run      my.tour.json --base-url http://localhost:3000/                 # a one-off URL (or BASE_URL=...)
aft run      my.tour.json --from-stage                          # record from scene N+1 of a live `aft stage --until-scene N` (see Staging)
aft run      my.tour.json --reuse                               # footage of unchanged browser scenes from the last run (see Reusing footage)
aft run      my.tour.json --speech silent                        # headless/CI: silent audio, captions carry the narration
aft run      my.tour.json --voice zira --rate 1                  # another narrator for this run; aft voices lists them
aft run      my.tour.json --audience sales,engineering           # one video per audience (see Audiences and speakers)
aft retell   my.tour.json --audience sales --llm claude          # write the sales narration into the tour, for review
aft run      my.tour.json --captions burn --highlight            # captions drawn into the video, the spoken word highlighted (see Captions)
aft run      my.tour.json --timeline                            # a thin bar of machine time vs video time along the top (see Timeline)
aft run      my.tour.json --bookends                            # title + criteria slides before, results + closing after, from the story (see Standard slides)
aft run      my.tour.json --size small                          # a 720p file for chat and email (see Size and codec); --codec av1: smaller still
aft run      my.tour.json --look polished                        # the default; --look polished: zoom, drawn cursor, frame, cards, crossfades (see Look)
aft all      --story story.md --platform todomvc --llm claude                # story → script → dry run → video
aft make     RMS-6795 [--app https://qa.example.com/] [--publish]            # ticket → passing video, nobody at the keyboard (see Ticket to video)
aft batch    platforms/todomvc/tours/ --reset --speech silent                # several tours in order, one reset first
aft ui                                                                       # the local web UI (ui/README.md); Ctrl+C stops it
aft mcp                                                                      # the commands as MCP tools for an agent (stdio); --http for a team (see MCP server)
start.cmd                                                                    # or `node start.mjs`: the UI in its own window, reusing a running server; a server it started stops when the last UI window closes
```

Add `--json` to any command for one JSON result on stdout (see "Agent primitives"). Exit codes: 0 ok · 1 usage/config · 2 SCRIPT failure · 3 app unreachable · 4 CRITERION failure · 5 APP error · 8 BUSY (see
"When a run fails"). Several commands at once are safe: they wait for each other where they share an app's data, or
see "Running several at once". Nothing prompts unless you ask (`login --manual`, `--headed --pause`).

Run folder contents: `tour_<name>-<run id>.mp4` (the video, named after the run folder, e.g. `tour_TODO-202-clear-completed-20261110-115734-qqsn.mp4`, so a copy still says which run made it; runs made before have `tour.mp4`), `tour_<name>-<run id>.vtt` (captions, same name), `recording.mp4` (the raw screencast, removed after a passing run; `recording.webm` with `AFT_CAPTURE=playwright`, see Look),
`footage.mp4` (the browser scenes' footage as it is in the video, trimmed, no audio: what `--reuse` takes), `timings.json` (scene windows in the recording, how it was captured, each scene's action `events`, and `footage`: each scene's range in footage.mp4), `timeline.json` (machine time against video time; see Timeline), `compose.filter` (the ffmpeg graph that made the video), `screens/`
(a still per scene, discovery pages), `tour.json` / `script.md` (generated
scripts), `validation.md`, `notes.md` (the platform's notes as they were when the run started, if it has any), `discovery.json`, `run.json` (command, args, status; a dry run with blocking steps is `failed`), `ledger.json` (what was set up and
undone), `artifacts.json` + `artifacts/` (what the run pinned), `slides/` (each slide scene's still, the polished look's title and end cards; `slides/<id>.json` the expanded template slide), `chapters.txt`, `look.ass` and the `.mkv` segments (polished look), `captures/` + `captures.json` (screenshots for slide images, shot off camera during the run), `source/` (the
tour as it ran, with its slide images, upload files and `pages` folder, so `aft run <run>/source/<tour>.json` renders
it again wherever the original was). On failure: `screens/failure.png`,
`trace-failed.zip`, `recording-failed.mp4` (`.webm` with `AFT_CAPTURE=playwright`) and `timings-failed.json` (the scene windows it did film). `out/<name>/latest.json` points at the newest successful run.

**What a run keeps.** Once its video is made, a run removes what made it (`src/intermediates.mjs`): `scene-NN.wav`
(narration), `recording.webm` (the raw browser recording), segments and lists (`scene-NN.mp4`, `concat.txt`,
`joined.mp4`…) and, unless it was a `--legacy-render`, `clips/`. `--keep-intermediates` keeps them all. A failed,
partial (`--until-step`) or interrupted run keeps everything. The **Playwright trace** is kept only when a run fails
(`trace-failed.zip`): `"trace": "always"` on the tour or platform (or `--trace always`) writes `trace.zip` on every run
(a dry run too), `false` (or `--trace off`) none; `true` / `"on-failure"` is the default. So a run folder is a few MB,
most of it the video.

**Voices:** `aft voices` lists the installed narrators (Windows SAPI; Settings > Time & language > Speech adds more).
Which one speaks a scene, first match wins: the scene's `"voice"`, `--voice`, the audience's `"voice"` (see
Audiences and speakers), the tour's `"voice"`, the platform's `"voice"`, the system default. Speaking rate (`-10` slow
to `10` fast) follows the same order with `"rate"` / `--rate`. A voice written `"@customer"` is a voice role (below). Short names work (`"Zira"`, `"david"`; `aft voices --try zira` shows the match); a name that matches no
installed voice, or several, stops the run before anything is spoken, listing the installed ones. A per-scene voice
gives a second narrator (a dialogue, a quoted user). The UI has voice and rate pickers (with a ▶ sample) and the audience chips on a script's page (CHECK IT / MAKE VIDEO) and on ☰ › Tours (ui/README.md).

**Piper (free local neural voices, any OS):** `aft voices --install-piper [<voice>,…]` sets up `models/piper/`
(git-ignored): a Python venv with `piper-tts` and `onnx`, and voices from rhasspy/piper-voices (default
`en_US-ljspeech-high`). Then `--speech piper` (render, run, the UI's speech picker) and `--voice <model name>` (short
names work; `aft voices --speech piper` lists them). A tour's or scene's Windows voice ("Zira") isn't a Piper voice:
Piper's default voice says it, and the log says so; a `--voice` that names none is an error. `rate` becomes Piper's
speed (about 3× either way at ±10). One helper process (`src/tts-piper.py`) serves the run, so a model loads once.
Word times come from the model's phoneme durations (patched in memory); a sentence said in more words than written
("80%", "RMS-4923") has its words spread over its own time. `AFT_PIPER_PYTHON` / `AFT_PIPER_VOICES` point elsewhere.
Piper is GPL-3.0 (run as a separate program, never bundled), and each voice has its own licence (lessac and the voices
fine-tuned from it: non-commercial only): read the voice's MODEL_CARD before using it outside a demo.

**Video trimming:** long waits (page loads and busy indicators, `waitFor`, `waitForResponse`, dismissed known issues)
are recorded in `timings.json` (`scenes[].waits`) and cut from the video, keeping a 0.3 s lead-in; the narration is
never cut. `"video": { "trimWaits": "cut" | "speed" | "off", "trimWaitsOver": 1.5, "speed": 4, "leadIn": 0.3 }` on the
platform or tour; `--no-trim` keeps the raw pacing for one run. report.json `trimmed` (and report.md "Video") says how
much each scene lost. Captions add "Simulated data" over scenes a mock answered in, and a short note when a tolerated
known issue is on screen.

**Size and codec:** the video is made in **one ffmpeg encode** (`src/compose.mjs`: one graph for the trims, the scenes,
slides and title cards, burned captions and the timeline bar, the narration and the encode), straight from
`recording.webm`, and writes `footage.mp4` in the same pass. `"video": { "size": "small" | "balanced" | "archive",
"codec": "h264" | "av1", "loudnorm": -16 }` on the platform or tour (the tour's win), or `--size` / `--codec` for one
run (the flag wins):

| size | picture | x264 CRF | narration | repeated frames |
|---|---|---|---|---|
| `small` | 1280×720 | 26 | 48 kbps | dropped (variable frame rate) |
| `balanced` (default) | 1920×1080 | 23 | 64 kbps | dropped |
| `archive` | 1920×1080 | 18 | 128 kbps | kept |

x264 runs with `-tune stillimage` and long keyframe intervals (screen content), so a still page or a slide under its
narration costs almost nothing. The narration is mono AAC at 48 kHz, normalised to `loudnorm` LUFS (default -16, EBU
R128, measured in a first pass; `false` leaves it as the voice made it; silent narration is never touched).
`--codec av1` encodes with SVT-AV1 (about 40% smaller) when ffmpeg has `libsvtav1`; without it a warning and h264.
The Done line says what came out: `Done: <file> (41.6 s, 4.1 MB, balanced h264)`, and `--json` data has `bytes`,
`size` and `codec`. `--legacy-render` runs the old pipeline instead (a clip per scene in `clips/`, a segment per
scene, joined, then one more encode for burned captions and the bar), for one release.
`AFT_X264_PRESET` (default `medium`) and `AFT_FFMPEG_THREADS` apply to both. `node test/bench/perf.bench.mjs [tour]`
measures both ways on the same tour (sizes, render seconds, loudness, VMAF).

**Timeline:** every recording writes `timeline.json` (schema `aft-timeline/1`): the machine time behind the video,
measured, per phase (`generate`: the generate run whose folder the tour is in; `validate`: checks of the same tour
file since its last video; `setup`: app, sign-in and test data before the first scene, cleanup after the last;
`run`: the filmed scenes, their cut waits and the time off camera between them; `render`: voice, slides and
assembling the video, up to the final encode, whose time is in the file but not on the bar), each segment with its
place on the bar and in the video. report.md "Time" and report.json `time` give the line
`0:42 video · 1:36 machine time (setup 0:13 · run 0:42 · render 0:41) · 2.3×`. Hand edits and reused footage aren't
this run's work (reused scenes count the earlier run's time; `--from-stage` leaves out the stage's). `"video": {
"timeline": true }` (or `{ "bar", "include": [phases], "slowOver": 3, "labelOver": 2, "height": 6, "position": "top" }`) on the platform
or tour, or `--timeline [top|bottom]` / `--no-timeline` / `--timeline-include setup,render` for one run, burns a thin bar along
the top of the video (`"position": "bottom"` or `--timeline bottom` for the other edge; players cover the bottom with
their controls) in the video's one encode: its length is the machine time, solid where
the video plays in real time, faint where a wait was skipped, amber where a skipped page load / `waitFor` /
`waitForResponse` took over `slowOver` seconds; a playhead jumps across each skip, with "skipped 0:18" (and what:
setup, off camera, slow wait) over it for a moment, and the summary line in the last seconds. The UI's tour page has a
⏱ toggle and the phases for it. Presentation only: never makes `--reuse` record again.

**Captions:** the narration is split into cues of at most `maxLines` lines (default 2) of at most `maxCharsPerLine`
characters (default 42), lines balanced, never two sentences in one cue, timed from the voice's own word times (SAPI
reports when each word starts; `--speech silent` estimates them). Words are shown as written and timed as said, so a
`pronounce` entry doesn't throw them off. A long sentence breaks at phrase boundaries: after a comma if it can, never
right after "the", "to", "because"… `"video": { "captions": { "preset", "mode": "file" | "soft" | "burn" | "off",
"maxCharsPerLine", "maxLines", "maxWords", "minSeconds", "maxSeconds", "highlight": "off" | "word" | "karaoke" | "box",
"highlightColor", "boxTextColor", "activeScale", "popIn", "popOut", "color", "fontSize", "font", "bold", "uppercase",
"spacing", "outline", "outlineColor", "shadow", "position": "bottom" | "top", "margin", "background" } }` on the
platform or tour (merged key by key, the tour's win); for one run: `--captions burn`, `--caption-style bold`,
`--highlight [word|karaoke|box]`, `--chars-per-line 32`, `--caption-lines 1`, `--caption-words 6`, `--no-captions`.
`file` (default): the `.vtt` beside the video. `soft`: also a subtitle track inside the mp4. `burn`: drawn into the
picture with ffmpeg's libass (`captions.ass`, in the video's one encode); `highlight` colours the word being said, with
`karaoke` every word so far, with `box` puts a box of `highlightColor` behind it; `activeScale` (e.g. 1.15) makes it
pop (it grows over `popIn` ms and shrinks back over `popOut` ms). `outline` > 0 outlines the letters instead of the box
behind the caption. **Presets** set a whole look (keys beside them win): `classic` (default), `bold` (burned in,
2–6 words a cue on at most 2 lines of 22 characters, 0.8–2.5 s each, upper case, Segoe UI Black 72 px, white with a
black outline, the spoken word yellow at 1.15×), `outline` (the same, heavier outline, no shadow), `box` (a yellow
box behind the spoken word, black text, 1.25×). The video is 1920×1080, so sizes are on that picture. A burned run's `.vtt` is `captions.vtt`, not named after the video, so players don't
show the words twice. The first cue of each scene is named `scene-NN` (the UI's scene markers use it). Captions are
presentation: changing them never makes `--reuse` record a scene again.

**Look:** `--look plain|polished` (or `"video": { "look" }` on the platform or tour; `AFT_LOOK` for every run; the
order is flag, tour/platform, `AFT_LOOK`, then `plain`). **plain** (the default) is the video as one encode (hard cuts,
the sharp screencast scaled to the chosen size; see Size and codec); **polished** makes a video people want to watch, in
a segment-per-scene pipeline of its own for now (its final encode takes `--size` / `--codec`; moving it onto the single
encode, src/compose.mjs's look hooks, is open). The polished look, each part a key
under `"video"` (`false` turns it off, an object sets it, merged over the defaults):
- `zoom` (`{ max: 1.8, hold: 1.2, padding: 0.18, easeIn: 0.6, easeOut: 0.8, cluster: 2.5 }`; `--no-zoom`): eased
  zoom and pan onto clusters of actions (clicks, typing), held, then eased out. `"zoom": false` on a scene or a step
  leaves it out.
- `cursor` (`{ size: 36, ripples: true, keys: true }`): a drawn cursor on eased paths, a ripple at each click, a chip
  with the keys pressed or the text typed (`•••` for secret steps). Headless recordings then leave out the page's own
  cursor dot; headed runs and stages keep it.
- `frame` (`{ scale: 0.9, radius: 24, shadow: 0.45, background }`; `--no-frame`): the footage at 90% on a background
  (`"#rrggbb"` or `["#from", "#to"]`; default the slides theme's colours) with rounded corners and a shadow.
- `transitions` (`{ seconds: 0.4, kind: "fade" | "fadeblack" | "dissolve" | "smoothleft" }`; `--no-transitions`):
  between scenes. Each scene's pause after its narration is at least the transition, so it never eats into the words.
  Captions, the timeline bar and the chapters move with the overlaps.
- `pushIn` (`{ to: 1.06 }`): a slow push-in while a scene holds after its last action, instead of a frozen frame.
- `cards` (`true` / `false` / `{ title, end, seconds: 3 }`; `--no-cards`): a **title card** (the story's id and title,
  the platform) before the first scene, only with a `story`; an **end card** (the verdict, each criterion ✓ ✗ △) after
  a recording. Minimal slides, silent; no caption cues.
- `loudness` (`-16`, LUFS, `false`): two-pass loudness normalisation of the audio, in the final encode.
- `music` (`"m.mp3"` or `{ file, volume: 0.12, duck: true }`, relative to the tour; `--music <file>`, `--no-music`):
  background music, lowered while the voice speaks. A file that isn't there is a config error.
- `chapters` (`true`): chapters in the mp4, one per card and scene, named after their titles (`chapters.txt` is the
  ffmetadata).

A slides-only tour gets the transitions, chapters and loudness, no frame, and a title card only with a story. The log
says which parts are on (`look: polished (zoom 1.8×, cursor, frame, fade 0.4s, …)`); a bad value stops the run before
anything is spoken. **Sharp capture:** a recording is a CDP screencast at twice the viewport (`recording.mp4`,
`timings.json` `capture: { kind: "screencast", scale: 2, size, fps }`); `AFT_CAPTURE=playwright` records with
Playwright's own video instead (`recording.webm`, `capture.kind: "playwright"`), and a screencast that can't start
falls back to it. `timings.json` `recording` names the file; each scene has `events` (recording seconds, CSS pixels of
the viewport: `move`, `click`, `type`, `press`, `scroll`, `drag`, each with the element's `box`; `noZoom` from
`"zoom": false`), which the look replays through the trim plan. **Word anchors:** `{ "at": "word:Export" }` (`#2` for
the second time it is said) waits until the voice says that word (from the voice's word times), so the click lands as
it is said; a word the narration doesn't have is a SCRIPT failure, in `validate` too. Run folder: the segments
`card-title.mkv`, `scene-NN.mkv`, `card-end.mkv`, `look.ass` (cursor, ripples, key chips), `chapters.txt`,
`frame-bg.png` / `frame-mask.png`. The look is presentation only: changing it (or a `"zoom": false`) never makes
`--reuse` record again. The end-to-end tests run with `AFT_LOOK=plain` (test/run.mjs) unless the test asks.

**Reusing footage:** `aft run <tour> --reuse [<run folder>]` takes the footage of browser scenes that haven't changed
from an earlier recording (the folder given, else the newest finished `aft run` of the tour), so editing slides or a
later scene doesn't mean recording everything again. Every recording writes `reuse.json` (schema `aft-reuse/1`): a
fingerprint per browser scene (its expanded steps, so a changed fragment counts, plus url, platform, narration as spoken,
voice, rate and hold) and one for what the whole run depends on (the tour's composed app settings: environment,
fixtures, mocks, known issues; the `pages` folder's contents). Browser state carries from scene to scene, so only the
unchanged browser scenes at the start are reused, in order; from the first changed one on, everything is recorded.
Scenes are paired by position among browser scenes, so adding, removing or editing slides never forces a recording.
- No browser scene changed: the browser, app and login aren't started; slides are drawn and every scene is narrated
  afresh over the old footage. The app wasn't run, so report.json is the earlier run's, with `reusedFrom` and a warning.
- Some changed: the unchanged ones before it run again (fast, unfilmed: their steps and checks still count) to reach
  the app's state, then recording starts at the first changed scene; the old footage replaces the fast footage.
- The footage is the earlier run's `footage.mp4` (its range per scene in that run's `timings.json` `footage`), else
  its `clips/<scene>.mp4` (runs made before, and `--legacy-render` runs). Every run writes a `footage.mp4` of its own,
  reused scenes included, so it can be reused in turn.
- A run made before reuse.json existed is compared through its `source/` tour, with today's platform files (logged).
`--record-again 3,5` records those scenes (and, as always, everything after the first of them) even though they
are unchanged. The UI's tour page (MAKE VIDEO) shows the plan per browser scene (♻ reuse / 🎬 record) from
`GET /api/reuse?path=<tour>&force=3,5` and has a RECORD AGAIN toggle on each; reuse is on by default there once a
video exists. Not with `--from-stage`, `--from-step` or `--until-step`. Put `--reuse` after the tour file.

**Git Bash:** it rewrites arguments that start with `/` (`--url "#/case/1"`, a try-step's JSON) into Windows paths
(`C:/Program Files/Git/case/1`). aft refuses such arguments; `export MSYS_NO_PATHCONV=1`, or use PowerShell.

### Audiences and speakers

An **audience** is a named preset for who a video is for (`src/audiences.mjs`): the tone of the narration, a voice and
rate, which scenes to show, the captions and a length limit. The same tour makes a sales video and an engineering
video; the steps and checks never change between them.

| audience | tone (for the narration) | voice / rate | scenes | captions, length |
|---|---|---|---|---|
| `marketing` | benefit-led and upbeat; no internals, ids or test talk | rate 0 | skips `"style": "verification"` | `bold`, 90 s |
| `sales` | benefits and outcomes, in the customer's words | rate 1 | skips verification | `bold`, 90 s |
| `engineering` | precise: what changed, which screens, edge cases, the checks | rate 0 | all, plus a "Checks that ran" slide | as the tour's |
| `training` | second person, step by step, slower | rate -1 | all | the spoken word highlighted |
| `support` | calm and practical: how to do it, what to check when it fails | rate 0 | all | as the tour's |
| `exec` | brief: the outcome, why it matters, each criterion's status | rate 1 | skips verification | 60 s |

Built-ins never name a voice (installed voices differ per machine). **Custom or refined:** `"audiences"` in
platform.json or a tour, merged key by key (built-in < platform < tour; `captions` and `voices` key by key too); a
new name is a custom audience, `"default"` is reserved (no audience):

```json
"audiences": {
  "sales":    { "voice": "Jenny", "maxSeconds": 75, "captions": { "highlight": "box" } },
  "partners": { "label": "Partners", "tone": "friendly and short; what resellers can offer", "rate": 1 }
}
```

Keys: `label`, `description`, `tone`, `voice`, `rate`, `voices`, `captions` (the same keys as `video.captions`),
`maxSeconds`, `showChecks`, `skipStyles`, `sample`. `look` (`plain` | `polished`), `intro`, `outro` and `bookends`
(slide template names) are carried as data for the video look and the slide templates; the engine doesn't use them yet.

- **Narration per audience**, written ahead of time and reviewable (rendering never asks an LLM): a scene keeps
  `"narration"` (the default) and may carry `"narrations": { "sales": "…", "engineering": "…" }`. A variant written
  by a model is `{ "text", "generated": true, "basedOn": "<hash of the default>" }` until a person edits it into a
  plain string or accepts it. A run warns about scenes with no variant (the default is used), generated variants not
  yet reviewed, and variants written for an older default narration.
- **`aft retell <tour> --audience sales[,exec] --llm claude [--scenes 2,3] [--force]`** writes the variants into the
  tour file in place (`src/retell.mjs`): Claude gets the story, the steps and checks of each scene that audience
  sees (all named ones with `--scenes`) and the audience's tone, and only `scenes[*].narrations` changes. A reviewed (string) variant is kept unless `--force`. `aft retell
  <tour> --audience sales --accept [--scenes …]` marks generated ones reviewed (no LLM). `aft generate` / `aft all`
  with `--audience` and `--llm claude` retell the generated tour too; without `--llm` the default narration is used.
- **Scenes per audience:** `"audiences": ["engineering"]` on a scene shows it only to those; `"skipFor": ["sales"]`
  hides it from them; an audience's `skipStyles` hides scenes of that `"style"` (`"verification"`: a detail scene)
  unless the scene's `audiences` names it. A hidden scene still runs and is checked, off camera (a slide is left out).
  `showChecks` (engineering) ends the video with a "Checks that ran" slide listing every `verify`.
- **Length:** with `maxSeconds`, `validate` warns when the narration would make the video longer, and `run` warns
  (in report.json `warnings` too) when the video it made is.
- **Voice order:** the scene's `"voice"` → `--voice` → the audience's → the tour's → the platform's → the system's
  (rate the same way). **Voice roles:** `"voices": { "narrator": "Jenny", "customer": "Guy" }` in platform.json or a
  tour, an audience's `voices`, or `--voice-for narrator=Jenny,customer=Guy` (later ones win); a scene with `"voice":
  "@customer"` uses that role, and a role no one defines stops the run before anything is spoken.
- **Several at once:** `aft run <tour> --audience sales,engineering,exec` makes one run folder and video per audience,
  in turn, each even when an earlier one failed: `out/<name>-sales/<run>/tour_<name>-sales-<run>.mp4` (`--out <dir>`:
  `<dir>/sales/`). `--json` data is `{ audiences: [{ audience, runDir, ok, exitCode, class, video, seconds, error }] }`,
  the exit code the first failure's. Each audience after the first takes the footage of unchanged browser scenes from
  the earlier ones (as `--reuse` does: scenes with the same steps and narration as spoken), unless `--reuse`,
  `--from-stage`, `--from-step` or `--until-step` is given. `validate` and `render` take `--audience` the same way.
  report.json has `audience: { name, label }` (and `review.audience`), report.md an `Audience: Sales` line.
- **`aft audiences [--platform p] [<tour>]`** lists the built-in and custom audiences (with their source:
  builtin, platform, tour or a mix). **`aft voices --try [<voice>] --audience sales [--rate n] [--say "…"]
  [--no-play]`** speaks the audience's sample line (or `--say`) in that voice and rate into `out/voices/<run>/sample.wav`,
  played on Windows unless `--no-play` or `--json`.

## When a run fails

A tour video never silently shows an error: a failed run behaves like a failed test. Detection, classification and
reporting are deterministic (no LLM on the run path). Classes describe what was observed, not why.

| exit | class | observed |
|---|---|---|
| 0 | ok | every step and check passed; the video written |
| 1 | error | a usage or config problem, or an unexpected error in the tool |
| 2 | SCRIPT | an action step couldn't be performed: target not found, covered by another element, disabled, or detached; or the script isn't ready (unresolved or empty scenes) |
| 3 | UNREACHABLE | nothing answered at the app's URL |
| 4 | CRITERION | a `verify` ran and its check failed ("AC2 NOT MET") |
| 5 | APP | during a step the app showed its error UI (`"errors"`), returned an HTTP error or threw an uncaught exception (per `"appErrors"`), or a page didn't finish loading |
| 6 | LOGIN | signing in didn't reach a signed-in page (also: an expired session with no credentials to sign in again) |
| 7 | TOOLING | a local tool failed: ffmpeg, the voice, the browser, or the disk |
| 8 | BUSY | another aft process holds what the command needs (the app's data, a login being renewed), and it was told not to wait (`--no-wait`, or `--wait-timeout` ran out); see "Running several at once" |
| 130 | INTERRUPTED | Ctrl+C or a kill signal; the partial report and bundle are written and marked incomplete |

Every run writes `report.json` (schema `aft-report/1`, written after each scene too, so a crash leaves it current) and
`report.md`, which starts with five lines: **what failed**, **why we think so** (the rule above), **first cause** (the
failing request or browser error during that step, e.g. `GET /internal/DynamicReports/Modules 500`, kept apart from
earlier unrelated ones), **look next**, **criteria so far**. Then the failing step, the warnings (ambiguous targets,
pages that never settled, app errors that didn't fail the step) and every step. Actions that time out are retried
(`"retries"`, default 1); checks never are. A dry run (`aft validate`) fails fast: after a blocking failure the rest of
that scene isn't run, and a following scene without a `url` (it would start from a broken state) isn't either; the next
scene with a `url` starts again from it. Those steps are listed as **not reached** (validation.json `notReached`,
validation.md "Not reached (N steps)", each with its reason), never counted as failed; fix the first failure and they
run again. After a lookup in a scene misses, later actions in it look for at most `timeouts.afterMiss` (default 3 s);
checks keep their own timeout. A failed run writes **no** video. It keeps
`recording-failed.mp4` (or `.webm`), `screens/failure.png`, `trace-failed.zip` and a **triage bundle**:

```
<run>/triage/            (--zip: also <run>/triage.zip; "INCOMPLETE" present if the run was cut short)
  report.md / report.json   the same report; report.json "failing", "firstCause", "criteria", "steps"
  script.json               the script that ran, failing step marked "__FAILED__"
  page/aria.yml             accessibility snapshot at the failure · page/page.json (URL, title) · page/text.txt · page/dom.html
  screenshot.png            (PII mask applied) · login-failure.png for LOGIN failures
  console.json  network.json  every console error / failed request, with the step that was running ("stepKey")
  trace.zip                 Playwright trace, from trace-failed.zip (full network traffic, cookies, DOM: sensitive; "trace": false turns it off)
  PROMPT.md                 a brief for any AI assistant, about triaging the run
  notes.md                  the platform's notes at the start of the run (PROMPT.md includes them)
```

**App errors policy** (per target): `"appErrors": { "network": "fail"|"warn", "pageErrors": "fail"|"warn",
"console": "fail"|"warn", "ignore": ["<regex>"] }`. Default: warn (listed in the report, the step passes). Ignored
entries (known noisy endpoints or messages) stay in network.json/console.json marked `"ignored"`. `"errors"` names
the app's error UI (a selector plus text regex); it always fails the step.

### Known issues (workarounds)

A known app or environment issue (a service that isn't there locally, so a popup, an inline error panel, a toast or a
failing request) is declared once per platform as a **workaround**: what it looks like (`when`), what to do about it
(`do`), and how to report it (`as`). Tours don't need to mention it; when the issue isn't there, nothing happens. Mocking the
service instead would hide a real problem.

```json
"workarounds": [
  { "name": "TCM unavailable popup", "when": { "role": "dialog", "hasText": "/TCM|service unavailable/i" },
    "do": [ { "click": { "role": "button", "name": "OK" } } ], "as": "warn" },
  { "name": "TCM status panel", "when": { "css": ".error-panel", "hasText": "TCM" }, "do": "tolerate" },
  { "name": "TCM lookup 503", "when": { "request": "/api/tcm/", "status": "5xx" } }
]
```

- `when`: a locator, a failing request (`request` + `status`: 503, "5xx", a list; + `method`), or `{ "console": "/regex/" }`
  (console errors and uncaught exceptions); `paths` limits it to pages whose URL contains / matches one of them.
- `do`: steps that dismiss it (run off narration, scoped to the matched element unless `"scoped": false`; its UI must be
  gone afterwards unless `"noWaitAfter": true`; a failing one is a SCRIPT failure naming the workaround); `"tolerate"`
  (default: left on screen, it doesn't fail the step through `errors` / `appErrors`, and it still blocks a click it
  really covers); `"hide"` (CSS `display: none`: fakes the app's state, reported as such).
- `as`: `warn` (default: named in the warnings and report, the run passes), `fail` (APP, exit 5, first cause = the
  known issue: "this must not happen here"), `silent` (report.json only). `times`: at most n firings, then a normal error.
- **Per environment**: `environments.json` entries take `workarounds` too, merged by `name`: the same name refines the
  platform's rule for that environment (partial entries merge over it; `"off": true` disables it), a new name adds one
  there only. A `--base-url` one-off gets the platform's rules only. Typical: `"as": "fail"` in platform.json, `"as":
  "warn"` in `local`.
- **Per story**: a tour may list its own `workarounds` too, applied after the platform's and environment's (same name
  refines one, `"off": true` turns it off for that story; source `story`). Mark a real app issue being worked around
  for now with `"issue": { "note", "ticket" }`: the run then reads "passed with known issues" (see Review).
- Checked before every step, on each poll while a step looks for its target or waits on a check, after each step
  (before the error UI), and when a click finds its target covered; in runs, validate, sessions (try-step, snapshot),
  login and discovery. Stacked known dialogs are closed newest first. Playwright's `addLocatorHandler` isn't used: it
  only fires inside Playwright's own actionability checks, which the paced recorder bypasses.
- Reported in report.json `workarounds` (each firing: name, source `platform` | `env:<name>`, what matched, action, the
  step) and `workaroundRules`, report.md "Known issues", the warnings and PROMPT.md. Matched requests and messages stay in
  network.json / console.json marked `"workaround": "<name>"`.

### Review: true and false results

A run's outcome says what was observed; the **review** (`src/review.mjs`, in report.json and validation.json
`review`, and report.md "Review") says how far to trust it, and records the person's calls about it, per story:

- **Evidence per criterion** (fixed rules about how easily its checks could pass while the app is wrong):
  `strong` (a required check of a specific condition, text, value, count, state or URL, on a target found by its name,
  no mock or known issue in that scene) · `moderate` (only "it's visible", CSS targets, an ambiguous match, or a known
  issue fired there) · `weak` (only "hidden"/absent checks, only optional ones, a mock answered, or a known issue was
  hidden) · `none` (shown, not checked) · `failed`. Each has its reasons.
- **Findings**, each with a stable `id`: failures (`fail|scene|action|target`), weak or missing evidence, known issues
  that fired, mocks, and story workarounds / known-issue steps that no longer fire ("may be fixed").
- **Decisions** live in the tour: `"review": { "decisions": [ { "finding", "decision": "script" | "workaround" |
  "app-issue" | "accept", "note", "ticket" } ] }`. They never change how a run executes, only how its result reads.
- **A failing check that is a real app issue, for now**: `"knownIssue": { "note", "ticket" }` on the step. It still runs;
  failing is expected (the run carries on, the criterion reads "known issue"); passing says the issue looks fixed.
- **Verdict**: `passed` · `passed-with-issues` (a known issue worked around; never plain green) · `needs-review`
  (an undecided finding) · `failed` · `failed-app-issue` (every failure marked a real app issue). Exit codes are unchanged.
- **AI fix**: `aft suggest-fix <run> --finding "<id>" --llm claude` proposes a corrected step (the script is wrong), a
  story workaround (something unrelated got in the way), or says it's the app; it never edits the tour. It is told not
  to change a check's expected value to match what the app shows. The UI's review card (run page) offers all of this as
  buttons.

**Redaction:** every text file in the report and bundle has the tour's secret values (`"secret": true` steps and
credential-like env vars), auth headers, cookies, bearer tokens, JWTs and token-like URL parameters replaced with
`***`. Screenshots get the `mask` applied. The trace can't be scrubbed: set `"trace": false` for targets where
that matters.

**Your job as the agent: get the run to pass, or report a blocker.** SCRIPT: fix the step (the "did you mean"
matches and `triage/page/aria.yml` show the names on the page) and re-run. CRITERION, APP, UNREACHABLE: if the
step itself is wrong, fix it; otherwise stop and report the blocker (the failing step, what was observed: request and
status, error text, screenshot). App defects go to the app's owners with the bundle; finding their root cause is not
part of this job.

To replay by hand: `aft run <tour> --headed --pause` (stops at the failure with the Playwright inspector),
`--until-step N` (stop after step N, counted across the tour as in report.md; exit 0, no video), `--from-step N`
(steps before N run fast, unpaced).

## File types

Every definition file is JSON with a published schema (JSON Schema 2020-12, `schemas/`, versioned `…/v1/…` in
`$id`). **The schemas are authoritative**: the loader, `aft validate` and editors all check against the same files,
and where this guide and a schema disagree, the schema wins. Each file starts with `"$schema": "<relative path>"`, so
VS Code validates and autocompletes it with no setup (`.vscode/settings.json` also maps the file names).

| file | purpose | schema |
|---|---|---|
| `*.tour.json` | a tour: scenes of narration and steps (official suffix) | `schemas/tour.schema.json` |
| `platforms/<p>/platform.json` | how the app behaves everywhere | `schemas/platform.schema.json` |
| `platforms/<p>/environments.json` | where it runs (baseUrl, launch / attach) | `schemas/environments.schema.json` |
| `platforms/<p>/login.json` | sign-in steps per role | `schemas/login.schema.json` |
| `platforms/<p>/fragments/<f>.json` | reusable steps with parameters | `schemas/fragment.schema.json` |
| `platforms/<p>/fixtures/<f>.json` | test data, hooks, off-camera steps | `schemas/fixture.schema.json` |
| `platforms/<p>/mocks/<m>.json` | canned responses a tour opts into (`"mocks": ["<m>"]`) | `schemas/mocks.schema.json` |
| (shared) | locators and steps, used by all of the above | `schemas/common.schema.json` |

`aft schema [type] --json` prints a schema (with the shared definitions), so an agent can fetch the exact format.
`aft validate <file>` checks any definition file against its schema (a tour also gets a dry run; add `--schema-only`
to skip it). A file that doesn't match is a config error (exit 1) listing every problem by path:

```
error: my.tour.json doesn't match the tour schema (schemas/tour.schema.json):
  scenes[2].steps[0].click: unknown key "nmae" (a locator has role, name, exact, label, …)
  scenes[2].steps[1]: missing "text"
  scenes[3].steps[4].state: expected one of "visible", "hidden", "enabled", …
```

The schemas are generated from `src/schema-defs.mjs` (`npm run schemas`; a test fails if they're stale). YAML isn't
accepted yet; `.tour.json` is the format.

## Steps

One action key per step (the schema's `$defs/action_<name>` has every option, with descriptions).

| step | does | options |
|---|---|---|
| `{ "goto": "/path" }` | open a path under the environment's baseUrl; the URL already open is reloaded (a hash route wouldn't navigate, leaving old UI state) | `reload` (always load afresh after navigating) |
| `{ "click": L }` | move the cursor there and click | `button` (left/right/middle), `modifiers`, `clickCount`, `opensPopup` |
| `{ "dblclick": L }` / `{ "rightClick": L }` | double / right click | |
| `{ "hover": L }` / `{ "point": L }` | move the cursor (point: just to draw the eye) | |
| `{ "fill": L, "text": "…" }` | clear and type | `secret` |
| `{ "type": L, "text": "…" }` | type key by key, without clearing | `delay`, `secret` |
| `{ "clear": L }` / `{ "focus": L }` | empty a field / focus it | |
| `{ "press": "Enter" }` | a key or chord | `on`: an element to press it on |
| `{ "check": L }` / `{ "uncheck": L }` | checkbox, radio, switch | |
| `{ "select": L, "option": … }` | a `<select>` option: label/value, list, or `{ label \| value \| index }` | |
| `{ "upload": L, "files": "a.pdf" }` | file input or upload button (relative to the tour, then the platform's fixtures/) | |
| `{ "drag": L, "to": L }` | drag and drop with a visible cursor path | |
| `{ "scroll": 400 }` / `{ "scroll": L }` | wheel by pixels / bring an element into view | |
| `{ "waitFor": L }` | wait off pace | `state`: visible, hidden, attached, detached |
| `{ "verify": L }` | a check (CRITERION on failure); without a condition: visible. `text` / `exactText` compare the element's rendered text (innerText, whitespace collapsed, child elements included: `<strong>2</strong> items left` is "2 items left") or its source text, so a label CSS shows in capitals still matches as written ("Paused" for "PAUSED"); a check that fails only on case says so | `text` (contains or /regex/), `exactText`, `value`, `count` (visible matches), `state` (visible, hidden, enabled, disabled, checked, unchecked, selected, unselected, editable, focused; `selected` is aria-selected, for tabs and options; `checked` on a non-checkbox reads aria-selected / aria-checked / aria-pressed), `near` (`true` or n: compare the text of the element's parent / n-th parent, for a label and its value in separate elements) |
| `{ "verify": { "url": "…" } }` / `{ "verify": { "title": "…" } }` | the page's URL / title contains (or /regex/) | |
| `{ "capture": L, "as": "code" }` / `{ "capture": { "url": true }, "as": "u" }` | remember a value from the page (a generated id or code, a link) for later steps as `"{vars.code}"`: an element's attribute, else a field's value, else its text; or the page URL. Using a value that was never captured is a SCRIPT failure | `attribute` (e.g. `href`), `pattern` (regex: keeps its first group, or the whole match) |
| `{ "dialog": "accept" \| "dismiss" }` | how to answer the next alert/confirm/prompt (default accept) | `text` (prompt answer), `expect` (message; CRITERION if different) |
| `{ "signInAs": "<role>" }` | switch to another login role partway through, in the same browser: cookies and the page's storage cleared, the role's saved login loaded (every role a tour switches to is signed in off camera before the run), its `checkPath` opened until `signedIn` shows; later steps are reported with `"account"` | `url` (open this instead), `keepCookies` (domains to keep, e.g. another site) |
| `{ "switchTo": "main" \| "popup" \| "last" }` | continue on another tab (see `opensPopup`); only the main tab is filmed | |
| `{ "download": L }` | click and save the download to `<run>/downloads/` | `saveAs`, `expect` (file name; CRITERION if different) |
| `{ "waitForResponse": "/api/x" }` | wait for a response; better as an option on the step that triggers it | `status` (else APP), `method` |
| `{ "mock": "/api/x", "json": … }` | canned responses for the rest of the run; needs `"allowMocks": true` on the tour (refused for `"style": "verification"`), and every mock is in report.json `mocks`, the warnings and a "Simulated data" caption; reusable sets: `platforms/<p>/mocks/<name>.json`, `"mocks": ["<name>"]` on the tour | `status`, `body`, `contentType`, `method`, `times` |
| `{ "wait": 1.5 }` / `{ "at": 0.5 }` / `{ "at": "word:Export" }` | pause seconds / wait until that fraction of the narration / until the voice says that word (`#2`: its second time; see Look) | |
| `{ "use": "frag", "with": {…} }` / `{ "code": "x.mjs", "with": {…} }` | a fragment / a code step (see Platforms) | |

`{ "pin": "name", "fields": {…} }` pins an artifact (see Fixtures). **Off camera**: `"camera": false` on a scene
means it runs and is checked (its criteria count) but has no narration, clip or caption. On a step, it runs unpaced and
its time is always cut from the video. Off-camera entries are marked `offCamera` in the report.

On any step: `optional`, `timeout`, `retries`, `criterion`, `comment`, `knownIssue` (see Review), `camera`, and `waitForResponse` + `status` + `method`
(listen before acting, so the response can't be missed). Steps that may already have had their effect (code, mock,
download, dialog, a waited-for response, a popup) are never retried. URL and text patterns are substrings, or
`/regex/flags`. A click whose target sits under a fixed or sticky header, footer or toolbar is scrolled to the middle
of the screen and tried again before it counts as blocked; a modal or full-page overlay still blocks it.

Values that change every run (a new record's id, a share code) go through `capture`; `{vars.<name>}` works in any
string of a later step, across scenes, and in code steps as `ctx.vars`:

```json
{ "capture": { "role": "strong", "within": { "label": "Line panel" } }, "as": "code" }
{ "fill": "Line code", "text": "{vars.code}" }
{ "capture": { "url": true }, "pattern": "/orders/(\\d+)", "as": "order" }
```

**Locators** (`L`): a string (tried as button/link/tab/… by exact name, label, placeholder, the same roles by partial
name, text, a `name=` attribute, a custom-element tag; `#`, `.`, `[` or `css=` mean CSS), or an object with exactly
one of `role` (+`name`), `label`, `placeholder`, `text`, `testId`, `alt`, `css` (+`exact`), narrowed by `has` /
`hasNot` (a locator inside it), `hasText` / `hasNotText`, `nth` (0-based: `"nth": 1` is the second match; `name`, `label`, `text`, `alt` and `hasText` also take `/regex/flags`, e.g. `{ "role": "tab", "name": "/^Review \(/" }` for a name with a count), and scoped by `within` (search inside the element
another locator finds; nest them to chain) and `frame` (iframe selector, or a list for nested frames):

```json
{ "click": { "role": "button", "name": "Edit", "within": { "role": "row", "hasText": "Beta" } } }
{ "verify": { "role": "row", "has": { "role": "button", "name": "Edit" } }, "count": 2 }
{ "click": { "role": "button", "name": "Pay", "frame": "iframe[title=checkout]" } }
```

## Platforms

**`platforms/` is local and git-ignored**: each machine keeps its own platforms, and none are committed (shared examples
may get their own home later). The `todomvc` and `agenticfoia` examples below exist only where someone has
set them up; `aft platform init <name>` creates a new one.

A **platform** is everything about one app that isn't a particular tour. Tours name a platform and only describe
what to show; they never contain a base URL, credentials, launch commands or app-wide selectors (the loader refuses
those keys, and absolute URLs, in a platform tour). Platforms today: `todomvc` (the reference), `agenticfoia` (code tours that build and start their own app). `aft platform list` shows them.

```
platforms/<name>/
  platform.json       how the app behaves everywhere: ready (busy indicators, stable page), errors (its error UI),
                      appErrors, ignore (noisy requests/messages, regex), mask, pronounce, viewport, voice,
                      ignoreHTTPSErrors, startPath, discover.paths, timeouts, retries, trace, video (trimming waits),
                      workarounds (known issues: see "Known issues")
  environments.json   where it runs: { "default": "local", "local": { "baseUrl", "launch" | "attach", "timeouts", "workarounds" }, "qa": {...} }
                      launch: start it if nothing answers (attaches if it's already up; "stop": false leaves it running);
                      if the command exits with an error before it answers, the run stops then (UNREACHABLE) and quotes its log;
                      past "timeoutSeconds" it keeps waiting (up to 3×) while the service's log is still growing
                      attach: [{ "name", "healthUrl" }]: never start anything; down = UNREACHABLE (exit 3)
  login.json          { "default": "<role>", "signedIn": "<css>", "checkPath", "maxAgeMinutes", "roles": { "<role>": { "steps": [...] } } }
                      credentials as "{data.username}" / "{data.password}" (or "{env:NAME}"); saved state: auth/<platform>/<env>/<role>.json (git-ignored)
  "data"              in platform.json and in each environment: values for {data.<key>} in login steps, fixtures and
                      tours, e.g. the account to sign in as; strings may be "{env:NAME}" (keep passwords in .env).
                      The more specific wins: platform < environment < the tour's fixtures. Another account:
                      another environment, a fixture, or a copy of the platform
  fragments/          reusable steps: <name>.json { "params": {...}, "steps": [...] } or <name>.mjs (a code step)
  fixtures/           test data: <name>.json { "data": {...}, "setup": [hooks], "teardown": [hooks], "steps": [...] }
  mocks/              opt-in canned responses: <name>.json { "mocks": [mock steps] }
  notes/              what was learned about the app: <name>.md (optional frontmatter "schema: aft-platform-notes/1");
                      findings are "### <ID> · <title>" + "- area/type/status/seen/evidence/suggested: …" lines;
                      notes/imported/<platform>/ holds notes that came with imported tours
  requirements.mjs    extra `aft doctor --platform <name>` checks       README.md   what it is, data rules
  tours/              its tours; smoke.tour.json is what `aft platform check` runs
```

A platform tour:

```json
{ "name": "clear-completed", "platform": "todomvc", "fixtures": ["three-tasks"],
  "story": { "id": "TODO-202", "acceptanceCriteria": ["…"] },
  "scenes": [ { "title": "…", "narration": "…", "url": "#/", "criteria": [1],
                "steps": [ { "use": "add-todo", "with": { "text": "{data.first}" } }, { "verify": { "text": "{data.first}" } } ] } ] }
```

Optional `"env"` and `"role"` pick an environment and a login role (todomvc has no login, so no role); they are defaults: `--target <env>` and `--role <name>` override them, and `--base-url` / `BASE_URL`
override the environment's URL. A tour without `platform` (with its own `baseUrl`, `login`, …) still works for
quick experiments and tests, but anything that will be kept belongs in a platform.

**Fragments** are called from any step list (scenes, login, fixtures, other fragments) as
`{ "use": "<name>", "with": { … } }`. A JSON fragment declares `params` (`{ "required": true }` or
`{ "default": v }`; an unknown or missing parameter is a config error) and uses `"{args.<p>}"` in its steps; a string
that is exactly `"{args.p}"` passes the value as is, so a target object can be a parameter. Extra keys on the call
(`"optional"`, `"timeout"`) apply to each of its steps. Fragments are expanded when the tour loads: reports show the
real steps, each with `"from": "<fragment>"`, and a failure says `(fragment <name>)`. Cycles are refused.

**Code steps** are fragments too: `fragments/<name>.mjs`, called with `{ "use": "<name>", "with": {…} }` or
`{ "code": "<name>.mjs", "with": {…} }`:

```js
// platforms/todomvc/fragments/todo-count.mjs
export default async function ({ page, context, args, ctx }) {
  const n = await page.getByTestId('todo-item').count();
  ctx.check(n === Number(args.count), `expected ${args.count} tasks, found ${n}`);   // CRITERION (exit 4) if false
}
```

`ctx`: `check(ok, msg)` (fails as CRITERION, for the step's `"criterion"` or the scene's criteria), `appError(msg)`
(APP), `resolve(target)` (the same target rules as JSON steps), `tour` (paced `click`, `typeInto`, `moveTo`),
`url(path)`, `baseUrl`, `timeouts`, `log`. Any other throw is a SCRIPT failure. Code steps must be deterministic (no
LLM, nothing random on screen) and are never retried. Use them for what steps can't say; a `.tour.mjs` code tour
(`export default { platform, name, script, async record(ctx) }`, with `ctx.platformDir`) remains the escape hatch for
a whole tour, like `platforms/agenticfoia/tours/`.

**Fixtures** hold the data a tour needs. `setup`/`teardown` hooks (`{ "run" }`, `{ "node" }`, `{ "http" }`; run from
`fixtures/` with `BASE_URL` and `RUN_DIR`) run before the browser starts and after it closes; `steps` run in the
signed-in browser off camera before the first scene. Their `data` is `"{data.<key>}"` in the tour's steps, so
narration-visible values live in one place. A setup hook can **look data up** instead of the tour hard-coding a record
id: `{ "run": "sqlcmd … -h -1 -Q \"SELECT TOP 1 Id …\"", "output": "text", "as": "caseId" }` (or `"output": "json"`, an
object merged into data; works for `node` and `http` hooks too) makes `{data.caseId}` available to steps and scene
`url`s at run time. A `{data.x}` that nothing provided is a SCRIPT failure.

**Repeatable runs.** Prefer paired **items** to the `setup`/`teardown` lists (which still work):
`"items": [{ "name", "check": hook, "setup": hook | [hooks], "teardown": hook | [hooks], "readOnly" }]`. Items run in
order and are undone in reverse, and only the ones that ran. A `check` that succeeds means the data is already there:
setup is skipped ("already in place") and nothing is undone. A check that still fails after setup is a SCRIPT failure
(`SETUP: …`). Browser data: `checkSteps` (all pass: `steps` skipped), `steps`, and `cleanupSteps`. Cleanup steps run off
camera after the last scene, in a page of their own, even when a scene failed. Everything is written to
`<run>/ledger.json` before it runs (pending → done → undone / undo-failed), so a crash or a kill leaves a record.
Ctrl+C runs the pending undo, with a 30 s limit. **`aft cleanup`** finishes it later:
`aft cleanup [<run>] [--platform p] [--target env] [--tag <prefix>] [--older-than 2d] [--all] [--dry-run]`. Without a
run, `--all`, `--platform` or `--tag` it only lists what is pending. Browser undo runs in a one-shot signed-in session.
The start of a run does this for earlier runs of the same tour. report.json `fixtures` (and report.md "Test data")
show each item. A failed undo is a review finding, `leftover|<item>`.

**Artifacts.** `{ "pin": "newOrder", "role": "order", "fields": { "id": { "capture": { "url": true }, "pattern":
"/orders/(\\d+)" }, "customer": "#customer", "code": { "value": "…" } }, "secret": ["code"], "cleanup": [steps] | hook }`
pins what the run just created. A field is a locator (its value or text), a capture spec, or `{ "value" }`. Later steps,
scenes, teardowns and cleanups use `{artifact.newOrder.id}`, or `{artifact[order].id}` for the latest of a role. An
unknown artifact or field is a SCRIPT failure. The cleanup joins the ledger the moment the pin is made. Secret fields
are `***` in every report and in `artifacts.json`. That file records each artifact's fields, where it was made, a
cropped still (`artifacts/<name>.png`) and its cleanup status. A setup hook with `"output"` can pin what it printed
(`"pin": "account", "role", "secret"`). The review suggests a pin (`pin?|scene|step`, with the step to add) when a
step's URL shows a new record id and nothing is pinned. `generate --llm` proposes pin steps. Nothing is pinned
automatically.

**Run tags and shared environments.** `{run.tag}` (`aft-MMDD-<run id>`, also `RUN_TAG` for hooks) works in any string.
Tag what a tour creates, so parallel runs don't collide and `aft cleanup --tag aft-1105` finds them. `"shared": true` on
an environment (QA): `validate` and runs warn about fixture items, fixture steps or pins that create data without
`{run.tag}` (mark lookups `"readOnly"`). `"reset": [hooks]` on a local environment restores a known state. It runs with
`aft reset --platform p [--target env]`, `--reset` on run/validate, or once at the start of a batch, and is refused on a shared environment.

**Batches.** `aft batch <tour.json | folder | glob>... [--target env] [--reset] [--validate-only] [--stop-on-fail]` runs
several tours in order, each through the normal `aft run` (or `aft validate` with `--validate-only`) in its own run
folder; other flags (`--speech`, `--no-trim`…) are passed on. With `--reset`, every tour must be on one platform and
environment (else exit 1), and the reset runs once before the first tour. The batch writes
`out/batch/<YYYYMMDD-HHMMSS>-<id>/batch.json` (schema `aft-batch/1`: each tour's run folder, exit code, class, verdict
and status passed | failed | interrupted | skipped) and `batch.md`. Exit code: 0 if every tour passed, else the first
failure's. `--stop-on-fail` skips the rest after a failure; Ctrl+C stops the current tour (exit 130) and marks the rest
skipped.

### Running several at once: leases

Any number of terminals, scripts (`&`) and checkouts may run aft at the same time: each command waits for what it
needs and carries on when it's free, so everything gets done eventually. Runs are isolated by their folders, browsers
and ports; the app, its data and the saved logins are shared. So every aft process takes **leases** on what it uses
(`src/leases.mjs`), all in one file inside the tool's folder, `.locks/leases.json` (git-ignored), so every terminal
using this checkout sees the same leases. Another checkout (a clone, a git worktree) has its own `.locks/` and doesn't
see them: give both the same `AFT_LOCK_DIR` if they drive the same app. There is no daemon: each process reads and
changes the file itself.

| lease | taken by | rule |
|---|---|---|
| `data:<platform>/<env>` | run, validate, stage (while staging, and its undo at `stage end`), reset | exclusive by default; shared per the policy below; `aft reset` always exclusive (and refused while a stage is live there) |
| `runs:<platform>/<env>` | the same, with `maxRuns` | at most `maxRuns` at once in that environment |
| `slots` | run, validate, a stage while it builds (anything driving a browser) | at most `AFT_MAX_RUNS` (default 3; `0`: no limit) on the machine, so ten terminals don't make every run slow and flaky |
| `app:<health url>` | anything that attaches to or launches a service (runs, sessions, stages) | shared; a service aft started stops when the **last** holder lets go, not when the run that started it ends |
| `start:<health url>` | probe-then-launch, for a moment | two runs never both start the app |
| `login:<auth file>` | signing in and saving a login | one renewal at a time; a run that waited uses the login another run just saved instead of signing in again |

A command that needs a lease another process holds **waits**, as long as it takes ("lease: waiting for data:myapp/local,
held by aft run (…), pid 1234"), in order per key: a waiting exclusive claim is not overtaken by later shared ones, and
a command waiting for one key takes no slot meanwhile. `--no-wait` makes it exit 8 (**BUSY**) instead; `--wait-timeout
<s>` waits at most that long. `aft leases` lists every holder and waiter on the machine, and the services aft started.

**Crashes.** Each process holding a lease touches a heartbeat file (`beats/` beside leases.json) every 3 s, from a
worker thread, so it keeps beating while aft is busy in ffmpeg. The next reader drops a holder whose process is gone at
once, and one whose heartbeat stopped for 30 s (a crash whose pid Windows gave to another program) once it has seen it
stopped for another 15 s, so a sleeping laptop doesn't drop live holders when it wakes up. A service aft started is
stopped only if its pid still belongs to it (the process's start time). A run's startup cleanup ("earlier runs left data
behind") and `aft cleanup` skip runs that are still running in another process (run.json `running` and the same
heartbeat check).

Per platform or environment (the environment's keys win):

```json
"concurrency": { "data": "exclusive" | "tagged" | "shared", "maxRuns": 2 }
```

`exclusive` (default): one run at a time on that environment's data. `tagged` (default when `"shared": true`): side by
side when the tour tags what it creates with `{run.tag}` (the same checks as the shared-environment warnings), else
exclusive. `shared`: always side by side (tours that never touch the same records). Tours without a platform take no
data lease. Leases are per machine: people on **other machines** using the same shared environment (QA) aren't seen,
which is what `tagged` data is for. Ctrl+C in the terminal of the run that started a service also signals the service
(the terminal's whole process group).

`aft batch <tours> --parallel N` runs up to N tours of one batch at once, starting each as soon as its leases are free
beside what any aft process holds, in the order given.

### Lifecycle

What happens when, and whether it can be skipped:

| when | what | skippable? |
|---|---|---|
| once per machine | `install.cmd` / `install.ps1`, then `aft doctor` | mandatory (doctor is idempotent; re-run after changes) |
| once per platform | `aft platform init <name>`, platform.json, environments.json, login.json, requirements.mjs, a smoke tour | mandatory |
| per environment | `aft platform check <name> --target <env>` | mandatory before the first real tour there; re-run when the app or environment changes |
| per env + role, until it expires | sign-in → `auth/<platform>/<env>/<role>.json` (`aft login`, or automatically on the first run) | skipped while the saved state works; renewed automatically on expiry when login steps and credentials exist; `--fresh-login` forces it |
| per session (one command) | launch or attach to the app; browser start | attach is skipped if the app is up; launch never restarts a running service |
| per run | earlier runs' pending undo → fixture items (check → setup) → browser → session check → fixture steps (off camera) → scenes → browser cleanup → hook undo (reverse) | fixtures only if the tour lists them; only what ran is undone; ledger.json throughout |
| per stage (`aft stage`) | the run's pipeline up to the point, unrecorded → hand-off (headed browser, data in place) → `stage end`: browser undo, hook undo (reverse), services stopped | `--keep` / End, keep data leaves the ledger pending (`aft cleanup <run>` later); one stage per tour + env, `--redo` replaces it |
| per step | the action, settle (`ready`), the app's error UI and `appErrors` policy, rule-based retry (actions only) | `"optional": true` steps may fail without failing the run; checks never |

### Onboarding a platform

```
aft platform init myapp --base-url http://localhost:3000/   # scaffold platforms/myapp/ (never overwrites); --no-login: no login.json
#  if the app answers at --base-url, the smoke tour checks its start page's heading and title; else any heading
aft doctor --platform myapp                                 # machine + requirements.mjs
#  edit environments.json (baseUrl, launch or attach) and login.json (roles, {env:…} credentials in .env)
aft login --platform myapp [--target local] [--role user]   # or --manual for SSO/MFA
aft platform discover myapp                                 # screens, names and fields as that role sees them → discovery.json
#  write fragments/ for repeated flows (sign-in, open a record, search); fixtures/ for the data tours need
#  set ready / errors / ignore in platform.json from what discovery and the smoke run show
aft platform check myapp [--target qa]                      # doctor → settings → reachable → smoke tour (signs in, every step)
```

`aft platform check` passing in an environment means the platform is ready there. It stops at the first failing
stage; a failing smoke tour exits with its own class (LOGIN 6, UNREACHABLE 3, SCRIPT 2…).

## Agent primitives and the iteration loop

The tool doesn't decide anything; it answers questions about the run and the page. Every command takes `--json`:
stdout is then exactly one JSON document and every log line goes to stderr.

```json
{ "schema": "aft-cli/1", "command": "run", "ok": false, "exitCode": 2, "class": "script",
  "runDir": "…/out/todomvc/20261104-125141-5xma", "report": "…/report.json",
  "error": { "message": "SCRIPT failure: scene-02 step 3 …: Target not found: \"Svae\" (did you mean \"Save\"?)" }, "data": null }
```

`ok`, `exitCode` and `class` follow the exit-code table above; `data` is the command's result (`validate`:
`{ steps, failed, blocking, notReached, report }`; `run`: `{ video, seconds, bytes, size, codec }`; `doctor`: `{ ok, checks }`; `platform list`:
`{ platforms }`…) and is kept on failure when there is one (a failing `validate` still returns its table).
Nested documents have their own `schema`: `aft-snapshot/1`, `aft-locate/1`, `aft-try-step/1`, `aft-session/1`,
`aft-doctor/1`, `aft-report/1`.

| command | answers |
|---|---|
| `aft session start --platform <p> [--target <env>] [--role <r>]` | opens a warm, signed-in browser (launching or attaching to the app as a run does) and keeps it; `status`, `stop` (stops only what it started; `--all`) |
| `aft snapshot [--url <path>] [--screenshot]` | `{ url, title, aria, text }`: the ARIA tree is the names steps can target |
| `aft locate "<target>"` | `{ resolved, strategy, uses, ambiguous, matches[], strategies[], alternatives[] }`: what a step with this target would act on, without acting (the same rules as a step: `within`, `frame`, `nth`) |
| `aft try-step '<step or [steps]>' [--url <path>]` | performs them live (fragments and code steps too) and returns each step's report entry, network/console errors during them and the ARIA tree after; exit code = the class |
| `aft session wait [<call id>] [--session <name>] [--timeout <s>]` | waits for a session (or stage) call the CLI stopped waiting for, by id (none: the running one, else the last finished) and prints that call's own result document and exit code/class; `--timeout` running out: exit 1, `data.running: true` |

They use the running session (`--session <name>`, where the name is `<platform>-<env>-<role or anon>` and is in `session start`'s output, or the only one for `--platform`); without one they open a one-shot
browser for that call (slower: start, sign in, close). A session is one page: state carries over between calls, and
calls run one at a time: a second call while one is running is refused (busy) rather than interleaved. try-step and
snapshot handle known issues (workarounds) as a run does and list them under `workarounds`.

Every snapshot, locate and try-step call on a session has a call id (`callId` in its result). A long call outlives the
CLI's wait (a long try-step batch: "fetch failed", or `AFT_CALL_TIMEOUT=<s>`) without stopping: the CLI exits 1 with
`data: { callId, running: true, hint }`, and `aft session wait <callId> --session <name> --json` returns the call's
normal result when it finishes (the last 10 results are kept, so this works after it finished too). A busy refusal names
the running call. Stages answer the same way (`--session stage-<tour>-<env>`).

The loop, for writing or fixing a tour:

```
aft session start --platform todomvc --json                      # once; data: { name: "todomvc-demo-anon", status: "ready", url, port, services }
aft snapshot --url "#/" --json                                   # read data.aria for the real names
aft locate "What needs to be done?" --json                       # {"resolved": true, "strategy": {"role": "textbox", "name": …}}
aft try-step '{"use": "add-todo", "with": {"text": "Buy milk"}}' --json
aft try-step '{"verify": {"text": "Buy milk"}}' --json             # {"ok": true, …}; on false: data.steps[n].suggestions
#  … write the steps that worked into the tour …
aft validate <tour.json> --json                                  # every step, in its own fresh browser (never a session)
aft run <tour.json> --json                                       # the video; on failure read data / report.json / triage/
aft session stop
```

`try-step` output (shortened):

```json
{ "schema": "aft-try-step/1", "ok": false, "class": "script", "error": "SCRIPT failure: try-step step 1 {\"click\":\"Svae\"}: Target not found: \"Svae\" (did you mean \"Save\"?)",
  "steps": [ { "step": 1, "action": "click", "ok": false, "failure": "script", "error": "Target not found: \"Svae\"", "suggestions": ["Save"] } ],
  "network": [], "console": [], "after": { "url": "http://localhost:3000/ok", "title": "OK", "aria": "- heading \"Fixture\" [level=1]\n- textbox \"Name\"\n- button \"Save\"" } }
```

`try-step` really performs the steps (it can change data, like `validate`). Sessions write `<tool>/.sessions/<name>.json`
(git-ignored; it holds the local control token) and log to `out/sessions/<name>/<run>/session.log`.

### Staging: do / redo until here

A person reviewing a tour wants the app *live* at a point of it (after setup, after scene 2, after a step): the
story's records created, signed in as the right role, then test by hand from there. `aft stage` runs the tour's
pipeline without recording (no video, TTS or trace; every step unpaced) up to that point, and leaves the browser open
(headed), the services running and the data in place. Checks still run, so a broken state fails loudly (same classes
and report as a run; the browser stays open at the failure).

```
aft stage <tour.json | run folder> [--target env] [--as role] [--until-scene N [--step J] | --until-step N | --setup-only] [--keep] [--redo [--force]] [--headless] --json
aft stage list --json
aft stage end <name> [--keep] --json
```

- Points: `--setup-only` (fixtures and fixture steps, no scene), `--until-scene N` (scenes 1..N), `--until-scene N --step J`
  (scene N up to its script step J; a fragment counts as one, as in the editor), `--until-step N` (steps counted across
  the tour, as for `run`); none: the whole tour. A run folder stages the script that ran there (its `tour.json`, else the
  tour file in run.json), on that run's environment unless `--target`.
- One stage per tour and environment, named `stage-<tour>-<env>`: a second `aft stage` is refused; `--redo` ends the
  current one (undoing its data, newest first) and stages again with a new run tag. If that undo fails, `--redo` stops
  unless `--force` (the leftover stays in the old ledger for `aft cleanup`).
- `--as <role>` (or the tour's `"stage": { "role" }`) hands off in a second window signed in with that role's saved
  login (`aft login --role <r>` first). `"stage": { "note" }` is shown on the UI's stage card (what to try).
- The undo is deferred: ledger.json items stay `done` with `"stage": { "live": true }`; runs of the same tour don't undo a
  live stage's data (or one ended with `--keep`, `"kept": true`), only `stage end` or an explicit `aft cleanup <run>` does.
  `--keep` on a shared environment needs tagged data (`{run.tag}`).
- **Record from a stage: `aft run <tour> --from-stage [<name>] [--from-scene N]`.** Why: a tour that creates data (a
  record with a fixed id, a submitted request) re-creates it on every `aft run`, and `--from-step` still runs the
  earlier steps (unpaced), so iterating on scene 5 means creating the record again each time, or failing because its
  id is in use. Stage the part that works once (`aft stage <tour> --until-scene 4`), then `--from-stage` records
  scenes 5.. as often as needed, each run in a new browser that starts from the stage's: its cookies and storage, its
  page (unless the scene has a `url`), its `{run.tag}`, captured `{vars.x}` (also from `try-step` calls on the
  stage), pins and data lookups. Fixture setup, fixture steps and the earlier scenes don't run, and the run never undoes
  the stage's data (`stage end` does); pins made in the recorded scenes are the run's and undone after it. The stage
  must be `staged`, of the same tour file and environment; the name defaults to `stage-<tour>-<env>` and `--from-scene`
  to the scene after the stage's `--until-scene` (scene 1 after `--setup-only`; give it for a stage stopped partway
  through a scene, `--step J` or `--until-step N`). The video and report cover only the recorded scenes (a warning in the
  report says so), so the full video is a plain `aft run` at the end. Not with `--from-step` / `--until-step`.
- A stage is a detached process (`src/stage-daemon.mjs`, log `<run>/stage.log`) with a session's control port:
  `aft snapshot` / `locate` / `try-step --session stage-<tour>-<env>` (and `aft run --from-stage`) work on it (it's only used when named).
- Run folder: run.json (`"command": "stage"`, status staging → staged | failed → ended), report.json, ledger.json,
  artifacts.json, `screens/stage.png`; `latest.json` is never touched. `aft stage list` and the UI's `GET /api/stages`
  read `.sessions/stage-*.json` (never the control token).

### MCP server: the same tools for any agent

`aft mcp` serves these commands as MCP tools (`src/mcp.mjs`), so an agent (Claude Code, Claude Desktop, VS Code,
Cursor, anything that speaks the Model Context Protocol) calls them directly: structured arguments instead of shell
quoting, one JSON result per call, failure screenshots as images, and on a team server nothing to install on each laptop.
Each tool that does work runs `aft <command> … --json` as a child process (as the UI does), so a crash in a run never
takes the server down and leases, run folders, redaction and exit classes are exactly the CLI's.

| tool | does |
|---|---|
| `aft_help`, `aft_schema`, `aft_doctor` | this guide by section (or the CLI usage), a definition file's schema, the machine's checks |
| `aft_list` | `tours`, `runs` (newest first), `platforms`, `sessions`, `stages`, `jobs`, `leases`, `audiences` |
| `aft_read`, `aft_write` | a file on the server (images come back as images); write a tour, deck, story or notes (schema-checked) |
| `aft_session`, `aft_snapshot`, `aft_locate`, `aft_try_step` | the iteration loop above |
| `aft_validate`, `aft_run`, `aft_render`, `aft_generate`, `aft_batch`, `aft_stage` | the long commands, as jobs; `aft_validate`, `aft_run`, `aft_render` and `aft_generate` take `audience` (`"sales,engineering"` or a list), `aft_run` and `aft_render` also `voiceFor` (`{ "customer": "Guy" }`) |
| `aft_retell` | narration variants per audience written into a tour (`llm: "claude"`), or `accept`; on HTTP only tours `aft_write` may write |
| `aft_make` | ticket → video as a job: `story` is a key, an issue URL or the story's text (sent as `--text`); `app`, `platform`, `target`, `role`, `publish`, `rounds`, `look`, `audience`, `size` |
| `aft_heal` | the targets a run healed; `apply` writes them into the tour (HTTP: only with `--allow-code`) |
| `aft_job` | wait for a job again, its log, or `cancel` |
| `aft_report` | a run folder's status, verdict, failing step, first cause, criteria, findings and files |
| `aft_cleanup`, `aft_reset`, `aft_login`, `aft_suggest_fix`, `aft_export`, `aft_import` | as the commands |

**Long commands are jobs.** A call waits up to `wait` seconds (default 45, at most 600), sending progress notifications
when the client asked for them, then returns `{ job, status: "running", runDir, log }`; `aft_job { job, wait }` picks it
up. A job keeps running when the client disconnects; the server keeps the last 200 in memory (a restart forgets them,
but their run folders stay: `aft_report`). Not offered: `login --manual`, `--headed --pause`, `converse` (the
calling agent does the conversation itself, with the probes) and `ui`.

**On one machine (stdio):**

```
claude mcp add aft -- node C:/path/to/AutoFeatureTour/src/cli.mjs mcp        # Claude Code
{ "mcpServers": { "aft": { "command": "node", "args": ["C:/path/to/AutoFeatureTour/src/cli.mjs", "mcp"] } } }   # other clients
```

**For a team (Streamable HTTP, trusted network):** run it on one machine that reaches the apps' QA environments
(a Windows VM for SAPI voices, or any OS with `--speech piper` / `silent`), from a checkout with its `platforms/`,
`.env` and saved logins in place:

```
aft mcp token add alice                          # one token per person, shown once (tokens.json keeps only its SHA-256)
aft mcp --http --host 0.0.0.0 --port 4778 [--public-url http://aft-vm:4778] [--tls-cert cert.pem --tls-key key.pem]
claude mcp add --transport http aft http://aft-vm:4778/mcp --header "Authorization: Bearer <token>"   # each person
aft mcp token list | revoke alice
```

`POST /mcp` takes JSON-RPC (MCP 2025-06-18, 2025-03-26 and 2024-11-05); a `tools/call` from a client that accepts
`text/event-stream` is answered as a stream (progress, keep-alives every 15 s, then the result), so a long wait isn't cut
by a proxy. Sessions (`Mcp-Session-Id`) live 24 h idle; after a restart a client gets 404 and initializes again.
`GET /health` needs no token. Results name a run's files by path and, under `out/`, by a **signed link**
(`/files/…?exp=&sig=`, valid `AFT_MCP_LINK_DAYS`, default 14; ranges, so videos play in a browser): share it with
anyone on the network; delete `.mcp-server/link-secret` to revoke every link. On loopback with no tokens yet, the
server makes one for the OS user and prints it. Keep it running with a scheduled task at startup (`Register-ScheduledTask`
with `node src/cli.mjs mcp --http --host 0.0.0.0`, run as the account whose logins and voices it uses) or a service
wrapper; `.mcp-server/server.json` says where it listens.

What the HTTP server enforces (stdio: the person's own machine, none of it but production):

- **Paths** stay inside the checkout and never reach `.env`, `auth/`, `.sessions/`, `.locks/`, `.mcp-server/`, `.git/`.
- **Writes**: tours, notes and shared slides under `platforms/<p>/tours|notes|slides/`, decks in `out/scratch/`, stories
  in `examples/stories/`. Without `--allow-code` no code files, no other platform files, and no tour, try-step or
  import that carries `hooks`, `launch` or code steps: what runs commands on the server is written on the server.
- **Production**: an environment named prod / production / live is refused by every tool that drives an app.
- **Sessions** are named `<user>-<platform>-<env>-<role>`, so two people never share a page; probes use the session the
  caller started last. Stages are per tour and environment (shared), and stage headless unless `headed`.
- **Audit**: `.mcp-server/audit.jsonl`, one line per call (user, tool, arguments with secrets as `***`, outcome, job,
  run folder); run.json has `"requestedBy"`. `--llm claude` uses the server's Claude sign-in.

## Ticket to video (aft make)

One command from a ticket to a finished video, with nobody at the keyboard:

```
aft make RMS-6795 [--app https://qa.example.com/] [--publish]      # a Jira key, an issue URL, a story file, or "-" (stdin)
aft make --text "APP-12 \"Export\" … Acceptance criteria: …"       # the story's text (what aft_make sends for an agent that has it)
aft make <ref> --platform p --target qa --role user --rounds 4 --max-turns 6 --speech silent [--look …] [--audience …] [--size …]
aft heal <run folder> [--apply]                                    # targets a run healed, written into its tour
```

**Intake** (`src/stories.mjs`). A key (`RMS-6795`) or URL (`…/browse/RMS-6795`, `?selectedIssue=RMS-6795`) is read
over Jira REST with `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_TOKEN` (an API token; in `.env`, never committed): summary,
description, the acceptance criteria (a field named "Acceptance criteria", else the description's list), image
attachments (at most 5, 10 MB each, into `story/attachments/`: context for the planner) and linked PRs. A file, stdin or
`--text` goes through the same `parseStory` as `generate --story`. The story is kept as `story.json` and `story.md`.

**Platform.** The issue's project key names it: `"projects": ["RMS"]` in `platforms/<p>/platform.json`; else the
platform with an environment whose `baseUrl` is on `--app`'s origin (that environment is used); else one is made from
`--app` (`aft platform init <project key, lowercased>`, `"projects"` filled in). `--platform` / `--target` pick one
outright. An environment named prod / production / live is refused, given or found. If the app's start page lands on a
sign-in (another origin, or a path like `/login`, `/signin`, `/sso`, `/auth`) and there is no saved login, `aft login
--manual` opens a headed window **once** (the only interactive moment; a platform with no `login.json` gets one with a
role and no steps, so runs load the login saved by hand). With no terminal to sign in from (the MCP server, a script),
it stops with LOGIN (exit 6) and the exact command to run once.

**Autopilot** (`src/autopilot.mjs`): `generate --converse` with the person replaced by rules. The agent explores a stage
of the platform with snapshot / locate / try-step as in a conversation; every question it asks is answered by rule,
recorded in `conversation.json` (`decisions`, `by: "autopilot"`, the rule) and, as an assumption, in the tour's
`review.assumptions`:

| question | answered |
|---|---|
| `choose-target` | the first option (the agent ranks them) |
| `role` | the conversation's role, else the platform's default, else the first option |
| `missing-data` | an option that creates it: made with `{run.tag}` in its name and pinned; else blocked |
| `confirm-destructive` | yes only for what the run made itself (a pinned `{artifact.…}`, `{run.tag}`, `{vars.…}`); else blocked |
| `criterion-ambiguous` | the first (literal) reading, kept as an open assumption for a person to confirm |
| `blocked` | stops: the reason (the question, the failing request and status) is the blocker |
| `record-this`, `free-text` | no person: build it with probes / take the most conservative option, said in the scene's todo |

**Repair** (`repair.json`, schema `aft-repair/1`): up to `--rounds` (4) rounds of `aft validate` (each in
`validations/`) → targets the run healed are applied → each blocking SCRIPT failure goes to `suggest-fix`; its step is
applied only if it doesn't weaken a check (a `verify` stays a verify; its text, exactText, value, count, state, url
and title stay; no `optional` or `knownIssue` added; a different target is fine) and it passes `try-step` on the stage,
staged up to just before it → validate again. A CRITERION or APP failure, or an "app" diagnosis, is a **blocker**:
the loop stops; checks are never edited to match the app. Scene problems (todo, unresolved, no steps) and failures
inside fragments go back to the agent for one turn. The last passing validation is the final gate (no second one).

**Recording.** Passed: `aft run <make run>/tour.json` records into a run folder of its own (`--look`, `--audience`,
`--size`, `--speech`, `--voice` passed on only when given). Blocked: `blocked.tour.json`, slides only and no LLM (what
failed: class, scene, step, error, first cause; the failure screenshot as `blocked/failure.png`; the criteria; look
next), is recorded the same way, and the exit code is the blocker's: CRITERION 4, APP 5, SCRIPT 2 (steps it could not
fix within the budget, or a question it had to block on).

The make run folder, `out/<story id>/<YYYYMMDD-HHMMSS>-<id>/` (stderr says `make: run folder <path>` first): `story.json`,
`story.md`, `story/attachments/`, `conversation.json`, `tour.json`, `stages/`, `validations/`, `repair.json`,
`blocked.tour.json` (when blocked) and **`make.json`** (schema `aft-make/1`, rewritten at every phase change, so the UI
and an agent can follow it): `{ schema, ref, story: { id, title, criteria }, platform, env, phase, round, rounds, turn,
message, startedAt, updatedAt, result }`, phase one of intake, platform, login, exploring, repairing, recording,
publishing, done, blocked, failed; `result: { state: passed | blocked | failed, verdict, video, recordRun, tour, repair,
assumptions, blocker, published }`, which is also `--json`'s `data`. The video is in `result.recordRun`, and
`out/<story id>/latest.json` points at that recording, never at the make folder.

**Discovery for the planner** (`src/discover.mjs`, used by `aft make`, `generate` and `platform discover`): each page's
`discovery.json` entry also has its `testIds` and hand-written `ids` (framework-made ones such as `:r1:` or
`mat-input-3` are left out), each with its role and name, its ARIA snapshot (`aria`, cut at 6000 characters) and
`opened`: what each tab and menu button (`aria-haspopup`) reveals, one level deep, at most 5 of each. It never clicks a
menu's items or a name that looks destructive (log out, delete, remove, reset…), and undoes each click (Escape, a
reload). So the first draft names real targets, and needs fewer repair rounds.

**UI.** The start page has one box, "Ticket or story → MAKE VIDEO": a key, an issue URL or story text (and the app's
URL, and Publish). It runs `aft make` as a job, follows `make.json` (`GET /api/make?run=<run>`, `GET /api/make/latest`)
with the phase (exploring turn n, repair round 2/4, recording), then shows the result card: the video, the verdict,
what it assumed, the blocker and its screenshot when blocked, and the posted comment's link.

**Publishing** happens **only with `--publish`**, never otherwise, and never in tests (they answer every Jira request from a recorded
file, `AFT_JIRA_FIXTURES=<file.json>`, and append writes to `<file>.posted.jsonl`). It posts one comment on the issue:
the verdict line, the criteria table (id, text, status), and the video attached (a video over 100 MB: the link only).
Through the MCP HTTP server the comment carries the video's signed link (`/files/…`). A story without an issue key
can't be published (refused before anything runs). The MCP server's audit log marks every call with `publish`.

**Self-healing locators.** Every target a run resolves leaves a fingerprint (role, name, testId, id, label, text,
nearby text, tag, path) in `<tour>.locators.json` beside the tour (`x.tour.json` → `x.locators.json`; schema
`aft-locators/1`; safe to delete, never listed as a tour). When a target isn't found, the stored alternatives are tried
in order (testId, `#id`, role + name, label, text), each only if it matches exactly one visible element, then the closest
same-role name on the page. A heal is a warning (`healed target <from> → <to> (<via>): aft heal <run folder> --apply
writes it into the tour`), the step's report entry `healed`, and a review finding `heal|<scene-NN>|<step>`, left open.
A check (`verify`) heals only its **target**, never its expected value, and only when it has an explicit condition
(text, exactText, value, count, a state other than visible / hidden / detached) on a target that isn't a bare string or
`{ text }`. `aft heal <run>` lists the heals (from report.json, else validation.json); `--apply` replaces only the
target of each step's action in the tour, never inside a fragment (it names the fragment to edit).

**Review findings it adds:** `heal|<scene-NN>|<step>` (kind `heal`: a target that healed, until applied or decided) and
`assume|<id>` (kind `assumption`: what the autopilot assumed). `criterion-ambiguous` assumptions stay open (a person
confirms the reading); the others carry an implied `accept` by the autopilot. An explicit `review.decisions` entry in
the tour always wins.

The benchmark (`AFT_BENCH=1 node --test test/bench/make.bench.mjs`, needs a todomvc platform and the machine's Claude)
runs `aft make` on every `examples/stories/*.md` and writes `out/bench/<run>/bench.json` (`aft-bench/1`: per story
state, exit code, machine seconds and repair rounds; `passRate`, `medianSeconds`): the share that passes with no person
is the number to improve.

## Story to video (for agents)

1. Save the story as a file (id like `TODO-202`, title, description, `Acceptance criteria:` list); see
   `examples/stories/`.
2. `aft generate --story story.md --platform <name> [--target <env>] --llm claude [--style verification|demo|training]`
   (the tour it writes names the platform). Without
   `--llm` you get a per-criterion draft to fill in by hand. The style is a generation hint only. With a platform, `--llm claude` also sends the
   platform's notes (accounts, setup recipes, findings) as context.
3. Review and edit the run folder's `tour.json`:
   - one scene per acceptance criterion (`"criteria": [n]`), narration saying which criterion it shows;
   - targets as visible names: `{ "role": "button", "name": "Clear completed" }`, `{ "label": "Toggle All" }`,
     `{ "text": "items left" }`; CSS only as a last resort. `npx playwright codegen <url>` shows the role/name;
   - `verify` for whatever a criterion requires to be visible; no destructive actions unless the story needs them;
   - anything listed under `unresolved` needs a person or a discovery of the right screen.
4. `aft validate <run>/tour.json`; fix each ✘ in `validation.md` (it suggests the closest names on the page), repeat.
5. `aft run <run>/tour.json` (records into a new run folder). On failure, read `triage/report.md`: SCRIPT means fix
   the step (match a name from `triage/page/aria.yml`); CRITERION or APP means the app, so report it, don't edit the
   check away.
6. Flows you write twice become fragments; data the story needs becomes a fixture (see Platforms).

### Generate as a conversation

Instead of one shot, `--converse` makes generating a conversation: the agent explores the live app (on a stage of the
platform, `stage-conv-…`), writes steps it has tried, and comes back with questions; you answer, record steps by hand,
or ask for changes, and it picks up there. The run folder holds it all: `conversation.json` (schema
`aft-conversation/1`, `schemas/conversation.schema.json`: turns, questions, answers, per-scene state planned |
explored | recorded | verified), `tour.json` (the draft, always a valid tour: unfinished work is in scene `todo`
and `unresolved`, which block recording), `stages/` (the stage runs; their ledgers hold what probing created).

```
aft generate --story story.md --platform todomvc --llm claude --converse --json   # data.state: waiting, data.questions
aft converse <run> --answer q1=Approve --answer q2=yes --json                      # or --say "scene 3 is too long"
aft converse <run> --record 2 [--after-step 1]     # do scene 2 by hand in the stage's browser…
aft converse <run> --steps [--drop-last]           # …the steps so far…
aft converse <run> --stop                          # …then the agent narrates them and proposes checks
aft converse <run> --accept p1 | --reject p1       # proposals (a story workaround, a review decision) apply only if accepted
aft converse <run> --finish [--force]              # validate the draft; all scenes pass: final tour.json, stage ended (data undone)
aft converse <run> --end [--keep]                  # stop without finishing
```

- Waiting on the person is **exit 0** with `data.state: "waiting"` (and `data.questions`, each `{ id, type, text,
  options }`); the agent having nothing left is `"done"` (then `--finish`); `--finish` sets `data.finished`.
  Failures keep their exit codes. Question types: choose-target, criterion-ambiguous, missing-data, role, blocked,
  confirm-destructive, record-this, free-text.
- The engine drives Claude (`claude -p`, no tools, a JSON schema; the session is resumed each turn): it can only ask
  for probes (snapshot, locate, try-step, stage-to a point), and each turn has a probe budget. Steps that look
  destructive (delete, remove…) are refused until a confirm-destructive question is answered yes. A step it didn't try
  stays marked "not tried" in the scene's todo; `--finish` is the real gate (`aft validate`). Checks are never weakened
  to match what the app shows.
- Not on a production environment (an env named prod/production/live is refused): probing does real actions, like
  validate. On a shared environment the agent is told to tag data with `{run.tag}` and pin what it creates.
- Recording also works on a session started with `aft session start --headed` (daemon ops `record-start`,
  `record-steps`, `record-stop`; src/capture.mjs): password fields become `"secret": true` steps with `{data.<name>}`,
  never the value.

### Dev to QA: export and import

A tour is best written where the code and the data are (a dev's local platform), then run where the change is
deployed (QA). The two are separate platforms of the same app (QA's: a copy with its own environments, account and
known-issue policy).

```
aft export platforms/myapp-dev/tours/APP-123.tour.json       # or a run folder: out/APP-123/<run>
#  → out/APP-123/<run>/APP-123.aft.json: send it to QA
aft import APP-123.aft.json --platform myapp-qa               # → platforms/myapp-qa/tours/APP-123.tour.json (--name, --force)
aft validate platforms/myapp-qa/tours/APP-123.tour.json       # then aft run
```

The export (`"schema": "aft-export/1"`) is one file: the tour with its fragments inlined (each step's `comment` says
which fragment it came from, so the target's fragments can't change what was checked), code steps and upload files
embedded, and `source`: platform, environment and the dev's last result for it (run or validate, PASSED/FAILED, each
criterion). It holds no URLs, credentials or platform settings; the target platform supplies them. Fixtures and mock
sets travel by name (data lookups differ per environment): import lists any the target doesn't have, and `{data.x}`
stays for its fixtures to fill. Import never overwrites a tour unless `--force`. If the tour fails on QA where it
passed on dev, the report says what differs: a SCRIPT failure is usually a label that differs between versions
(fix the step, or match it more loosely); CRITERION or APP is what the deployed version does, so report it.

The export also carries the source platform's notes (`notes`: each file with its frontmatter, findings and text; notes
it had itself imported are left out). Import writes them to `platforms/<target>/notes/imported/<source-platform>/`, never
over the target's own notes (an earlier imported copy is kept unless `--force`), and lists the finding ids the target's
own notes don't have yet.

## Explainers: slides, pages and scratch tours

Not every video is a tour of an app: findings, a spike write-up, a design review, release notes. A scene with
**`"slide"`** instead of steps is a still drawn by a headless browser (no app, login or network) and narrated like any
scene. Slides are designed by hand in the tour file (the schema describes every field), or come from a template (see
"Standard slides: templates" below):

- `kicker` (a small label above), `heading` (default: the scene title), `subtitle`;
- content blocks, **drawn in the order they are written**: `body` (paragraphs), `bullets`, `code`, `table`
  (`{ head, rows }`), `columns` (side-by-side cards `{ heading, body, bullets, tone }`), `stats` (big numbers
  `{ value, label, tone }`, shrunk to fit their tile), `flow` (boxes left to right; write `"+"`, `"="`, `"&"`, `"or"`
  or `"vs"` as an item between two boxes for that connector, else an arrow), `callout` (the takeaway, in a coloured
  box), `image` (beside the rest when written last); comments in `code` (`// …`, `# …`) are dimmed;
- `note`: small print in the footer (a source, a date), never a takeaway;
- tones `ok` / `warn` / `bad` / `info` on bullets, cells, whole rows (`{ "cells", "tone" }`), cards, stats, flow
  boxes and callouts, as `{ "text", "tone" }` or a leading (or trailing) ✓ △ ✗ ℹ;
- `reveal`: the slide builds in, each bullet, row, card (then each bullet in it), stat or box in turn: `true` (one per
  narration sentence) or fractions of the narration (`[0, 0.3, 0.6]`); `"dim": true` fades the earlier ones;
- `theme`, `accent` per slide; `"slides": { "theme", "accent", "footer", "logo", "font" }` on the tour, or in platform.json for a
  team's look (the tour's win). Text accepts `**bold**`, `*italic*` and `` `code` ``;
- **shared slides**: `"slide": { "use": "closing" }` takes `platforms/<p>/slides/closing.json`, else
  `slides/closing.json` beside the tour, or a `.json` path (`{ "title", "narration", "slide" }` or a slide alone); the
  slide's other keys and the scene's narration win. A run's `source/` copy has it filled in;
- on the scene: `"hold": 2` keeps it on screen 2 s after its narration, instead of the default pause (0.75 s,
  `--tail`); a shared-slide scene needs no `title` (the shared file's, else its name).

A tour of slides only needs no platform or baseUrl; `render` and `run` both make the video. `aft render <tour>
--slides-only` draws the slides in seconds (no voice, no video) with `slides/index.html`, the whole deck on one page,
for a fast layout loop. `validate` draws them too, and warns when content doesn't fit, when a footer note wraps, and when
a narration has what a voice misreads ("13K", ticket ids, symbols, "a/b", parentheses, "e.g."; add `pronounce`
entries or write it as said). Ranges ("60–80") and arrows ("→") are said as "to". Slides can sit between recorded scenes
of a platform tour (a title, a summary, context before a demo): only the recorded scenes use the browser. `"style":
"explainer"` turns off the review (there are no criteria to weigh).

**From a document, no AI:** `generate --from` / `scratch --from` turn markdown into slides. The first heading is the
title slide; each section is a slide. Lists become bullets, tables become tables, `>` quotes become callouts, prose
becomes body and code blocks become code, in document order. Write each slide's spoken words in the document, under its heading, as
`Say: …` lines (or `<!-- say: … -->`). They are the narration and never appear on the slide. Without them, the narration is the
section's text and the generated tour's comment says so. A heading "Topic: claim" (the first one too) becomes
kicker "Topic" and heading "Claim" (capitalised; the scene title is the topic, "Overview" for the title slide). A list
whose every item is `**Label:** text` (2 to 4) becomes `columns`, and one whose every item starts with a bold number
(`**80 MB** a day`) becomes `stats`. A paragraph like `Rules + Form → Decision ✓` becomes a `flow`. A ✓ △ ✗ ℹ at
the start or end of a bullet, cell, card text, stat or quote sets its tone (in a table, the whole row's) and is taken
off the text (the colour says it). `Layout: bullets` keeps a `**Label:**` or bold-number list as bullets.
`![caption](shot.png)` is an image with its caption. A ```` ```chart ```` block is a bar chart: `label | value` lines
(a unit after the number, or `unit: ms`; a currency sign before it, `$6.77`, or `unit: $`, is shown before the number; a third column or a glyph for the tone; `max: 100` for the scale). A
```` ```steps ```` block makes the section a **recorded scene** instead of a slide, on the platform's app or the
deck's `pages`: one step per line, JSON or shorthand (`goto index.html`, `click Review with AI`, `fill Request text:
…`, `select Status: Open`, `check`, `hover`, `press Enter`, `wait 1`, `verify Saved`, `verify url /done`), with
`Url: <path>` to open first. `reveal: auto` builds in any slide with two or more blocks, or one block of two or more
items (bullets, cards, stats, flow boxes, table rows, chart bars).

The markdown can be the whole design, so the tour never needs editing:

```
---
footer: APP-4923 · spike/request-validation
theme: dark                      # accent, voice, name, max-scenes too
reveal: auto                     # build in (see above), or: dim, off
pronounce: SQL=sequel, API=A P I
pages: pages                     # static pages for ```steps scenes (relative to the document); or platform:, env:, role:
---
# APP-4923 · Request validation: Research on context limits

## Agents: they don't retain the rules
- **Misconception:** an agent holds the rules ✗
- **Reality:** instructions go to the model every run ✓
> △ One agent per agency still helps usage tracking.
Say: Agents don't save tokens.
Reveal: dim                      # per slide: yes | dim | no | 0, 0.3, 0.6
Hold: 2
Note: Measured on the spike branch
                                 # also: Use: closing (a shared slide), Theme: light, Accent: #c53030,
                                 # Voice: David, Rate: -2 (this section's narrator; voice:/rate: in front matter for all)
```

Edited the tour by hand anyway? `aft scratch <name> --from doc.md --update` regenerates from the document and keeps
every field changed since the last generation (`.generated.json` beside the tour records it, with the section each scene came from: scenes pair by section, so renamed titles or an inserted section do not shift edits onto the wrong scene), and lists what it kept; a merge that would make an invalid tour is refused and nothing is written;
scenes added by hand stay where they were. Each `--from` (and `--update`) copies the document's images, `pages:` folder and shared slides (`slides/` beside it) again. `--force` starts over. Short titles that repeat ("Foundry: …" five times) become the whole heading. No section is left out unless `--max-scenes` (or
`max-scenes:`) says so, and then it warns.

```
aft scratch spike-findings --from findings.md    # in out/scratch/spike-findings/ (beside the runs, kept, "$schema" works)
aft scratch demo                                 # a starter deck: one slide per layout, to copy from
aft scratch demo --pages                         # plus out/scratch/demo/pages/index.html, recorded in the browser
aft scratch demo-v2 --from-tour demo             # a new version of a deck (its folder copied: assets, shared slides, pages)
aft render out/scratch/demo/demo.tour.json --slides-only # the deck as pictures: slides/index.html
aft generate --from findings.md [--llm claude]   # the same into a run folder (Claude: sends the document)
aft scratch                                      # the list
```

A tour with a `story` id names its run folder `<id>-<name>`: add the story before the first run, or `latest.json` and
`runs.jsonl` start again under the new name.

**`"pages": "<folder>"`** (stand-alone tours only) serves the tour's own static pages on a free local port for each run,
as its baseUrl: `goto` paths and scene `url`s are files in it (`"index.html?s=2"`), and steps and checks work on them as
on an app. Use it for content slides can't hold (a mock-up, a diagram with a cursor); use slides for the rest.

**Where one-off tours go:** `out/scratch/<name>/` (beside the runs; decks in an older `scratch/` move there the first time), never a temp folder: a temp folder goes when the session does, and the
run's `source/` copy is the only way back. Outside the checkout, `aft schema tour --write <folder>` writes
`<folder>/.aft-schemas/` and prints the `"$schema"` to use. `aft export` embeds slide images; a tour with `pages` is
stand-alone and can't be imported into a platform (share its run's `source/` folder).

### Standard slides: templates

`"slide": { "template": "<name>", … }` gives a slide the same look on every tour with no hand design: the template
supplies the layout, reveal and tone rules and default text, filled in from the story, the platform and the run, so a
template scene needs only the fields it uses (no `title` or `narration`: the template's title and narration are the
defaults). `aft slides templates [--json]` lists them with their fields (`data.templates`). The common keys (`kicker`,
`heading`, `subtitle`, `body`, `bullets`, `callout`, `note`, `reveal`, `dim`, `theme`, `accent`) work on any template.

| template | shows | filled from |
|---|---|---|
| `title` | ticket id, title, app, date, audience | `story`, platform, run |
| `problem` | the problem, who it affects, the goal | `body` (default: the story description), `who`, `goal` |
| `criteria` | the acceptance criteria, numbered; with ✓ met / ✗ not met / △ known issue per criterion after the run | `story.acceptanceCriteria` + the run's criteria; `marks`: `"auto"` (default: ticks when the scene comes after the last browser scene), `true`, `false` |
| `screenshot` | one image, large, with annotations and an optional zoom | `image`: a file, a capture or a still |
| `before-after` | two images side by side, with labels | `images[0]`, `images[1]` |
| `gallery` | 2 to 4 images in a grid, with captions | `images` |
| `how-to` | numbered steps, each with a thumbnail | the tour's scenes (titles and stills); `scenes`: numbers as written in the file or titles (default: every filmed browser scene) |
| `section` | a divider between parts | `heading` |
| `results` | the verdict, the criteria table, stats (scenes, checks, time) | report.json, after the run |
| `closing` | the takeaway, a call to action, a contact | `callout`, `cta`, `contact`, the audience's `outro` |

**Bindings.** Every slide text, the narration and a template's default text can use `{story.id}`, `{story.title}`,
`{story.description}`, `{criteria}`, `{criteria.count}`, `{criteria.countWords}` ("three"), `{result.verdict}` (the
review's label, else the result), `{result.status}`, `{result.criteria}`, `{result.met}`, `{result.total}`,
`{result.scenes}`, `{result.checks}`, `{result.time}` (m:ss), `{run.date}` (YYYY-MM-DD), `{run.id}`, `{platform}`,
`{tour.name}` and `{audience}`. Only these are bound: any other `{…}` (`{data.x}`, `{vars.x}`) is left for the steps,
and `{{` is a literal `{`. A `bullets` item that is exactly `"{criteria}"` or `"{result.criteria}"` becomes one item
per acceptance criterion, the result ones with ✓ (met), ✗ (NOT MET), △ (known issue) or ℹ (anything else). A value
that isn't there stops the run with the scene, the field and the key: `scene-03 slide.heading: {story.id} has no value
(the tour has no story.id)` (`{audience}` may be empty). The UI's slide preview shows it as `‹story.id›` instead.

**Images.** `image` is a file (relative to the tour) or an object; `images` holds several (1 to 6; `gallery` is for 2
to 4: validate, run and render warn about an overfull gallery or a before-after without two, and draw it). An image object has exactly one of
`file`, `capture` or `still`, plus `label` (over it: "Before"), `caption` (under it), `fit` (`contain`, the default:
all of it, letterboxed; `cover`: fills its frame), `crop` (show only this part) and `zoom` (an inset magnified view
of a part; `true`: of the highlight, else the first annotation box). Boxes are `{ "x", "y", "w", "h" }`, fractions
(0 to 1) of the source image before any crop.

**Annotations:** `"annotations": [{ "box" | "target", "label", "style", "tone", "n" }]` (at most 12 an image, each
with exactly one of `box` or `target`). `style`: `box` (default, an outline), `arrow`, `marker` (a numbered dot; `n`,
default its position) or `blur` (hides what is there, for PII). `target` is a locator, for capture images only: the
element's box is measured when the capture is taken (not found: a SCRIPT failure, collected by a dry run), so nothing
is placed by hand. Annotations build in with the slide's `reveal`, one by one.

```json
{ "slide": { "template": "screenshot", "image": { "capture": { "url": "/orders/1", "highlight": { "role": "button", "name": "Approve" }, "label": "New", "crop": "viewport" },
  "zoom": true, "annotations": [{ "target": { "label": "Customer" }, "style": "blur" }] } } }
{ "slide": { "template": "before-after", "images": [{ "file": "images/old.png", "label": "Before" }, { "still": 3, "label": "After" }] } }
```

**Captures:** `{ "capture": { "url", "highlight", "label", "style", "crop", "pad", "waitFor" } }` is a screenshot of
the app shot **off camera during the run**, after the scene before it: `url` (a path under the baseUrl) opens in a
new page of the run's browser, else it is the main page as the previous scene left it. The `highlight` element's box
becomes the image's first annotation (`label`, `style`); `"crop": "element"` keeps only that element and `pad` pixels
around it (default 24; the default `viewport` keeps the visible page); `waitFor` waits for an element first. The
platform's `mask` is applied, as it is to the video, and the recorder's cursor dot is left out. Captures are written to `<run>/captures/<id>.png` (`<id>`:
`scene-NN-<k>`, the k-th image of the scene) and listed in `<run>/captures.json` (schema `aft-captures/1`: each
capture's id, scene, index, hash, url, file, size, crop, highlight box and target boxes). `--reuse` takes a reused
scene's captures from the earlier run while they are unchanged. `{ "still": 3 }` (or a scene title) uses the run's
own still of that scene (`screens/`), counted as written in the file, bookends not counted.

**Slides drawn after the run.** `results`, `how-to`, a `criteria` slide with ticks (`marks: true`, or `"auto"` after
the last browser scene), any slide with a capture or still image, and any slide whose text uses `{result.*}` are drawn
after the browser scenes, before the video is assembled, from that run's report, stills and captures; their
narration is voiced then too (its words are known in advance: "2 of 3 criteria met" comes from the results). The rest
are drawn first, as always. Each expanded slide is written to `<run>/slides/<id>.json` (image paths relative to the
run folder). `validate` draws post-run slides from its dry run's results.

**Bookends.** `"bookends": true` on the tour or in platform.json (or `--bookends` on run, render and validate;
`--no-bookends` turns them off; the option wins, then the tour, then the platform) adds `title` and `criteria` before
the first scene and `results` and `closing` after the last, with their default narration ("This video shows RMS-6795:
… It covers three acceptance criteria."); `criteria` and `results` are left out when the story has no acceptance
criteria. `"bookends": { "start": ["title", "problem"], "end": ["closing"] }` picks the templates for each end. Bookend
scenes don't count in scene numbers as written (`still`, `how-to`). `generate` turns bookends on for a story.

**Brand theme.** `"slides": { "theme", "accent", "footer", "logo", "font" }` in platform.json gives every tour of a
team one look (a tour's own `slides` keys win): `logo` is an image path, `font` a CSS font-family list or a
`.woff2` / `.woff` / `.ttf` / `.otf` file, both relative to the file that sets them. The title and closing slides use
the logo.

**The builder.**

```
aft slides templates [--json]                                  # the templates and their fields
aft slide add <tour.json> --template criteria [--after N] [--json]   # inserts a filled-in scene (default: at the end); data { tour, scene, template }
aft render <tour.json> --slides-only                           # every slide as a picture in seconds
```

`slide add` writes the tour file (schema-checked) with the template's starter fields (images as `{ "capture": {} }`
to fill in). In markdown, a `Template: before-after` line under a heading sets the section's template, and a line of
two or more images, `![Before](old.png) ![After](new.png)`, becomes `images` with those labels. The UI's tour editor
has a **Slides** panel: a template gallery to insert from, each slide's fields as a form from the schema, images
dropped in (saved under the tour's `images/`), annotation boxes and arrows drawn with the mouse, and a live preview of
one slide (`POST /api/slide-preview`, with its fit warnings).

## Findings: what a spike concluded, with the run that showed it

When a tour (often an explainer) reports an investigation, its write-up is the tour's **findings document**:
`"findings": "findings.md"` (relative to the tour). `aft scratch <name>` starts one from a template;
`aft scratch <name> --from doc.md` makes the deck from the document and keeps it as the deck's `findings.md`. Every
`run`, `render` and `validate` of the tour, passed or failed, writes:

```
<run>/findings/
  findings.md     the summary: question, run result, a findings table, each finding, evidence links (video, captions,
                  slides, screens, report, the tour as it ran), the scenes, then the write-up (deck directives and
                  ```steps blocks left out; Say: lines shown as narration)
  findings.json   the same as data (schema aft-findings/1): title, question, run { status, verdict }, summary
                  (counts by status), findings[], runFindings[] (the run's own review findings), scenes[], artifacts
  source.md       the document exactly as it was when the run started
```

Findings use the platform-notes format, so the same lines work in `platforms/<p>/notes/`:

```
---
title: APP-4923 context limits
question: Are the context-limit concerns real?
---
### F-1 · A 20-page rule set fits easily
- status: confirmed            # confirmed | refuted | partial | open | fixed | wontfix
- severity: info               # high | medium | low | info
- area: Foundry agent prompt
- evidence: scene 3; report.md
- suggested: send the full rules on every call
```

In a deck, a section's `### F-1 · …` headings are drawn as a findings table (id, finding, status ✓ ✗ △ ℹ); their
`- key:` lines go to the summary, not the slide. `aft findings <run> [--from doc.md]` writes `findings/` again for a
run (after the write-up changed, or for a run made before the tour named its findings).

## Tours across platforms

A story can cross apps: a request made in one app, then the Foundry agent it calls. Each app stays its own platform (its
environments, its `login.json` and saved login, its known issues, fragments and data); a scene names the platform it
runs on, and the tour picks that platform's environment and role:

```json
{ "platform": "myapp", "platforms": { "foundry": { "env": "dev", "role": "user" } },
  "scenes": [
    { "title": "The request form", "narration": "…", "url": "#/requests/new", "steps": [ … ] },
    { "title": "The agent in Foundry", "narration": "…", "platform": "foundry", "url": "{data.project}", "steps": [ … ] } ] }
```

- Each visited platform signs in like the tour's own: its saved login (`auth/<platform>/<env>/<role>.json`), renewed
  off camera when it has login steps and credentials. SSO/MFA (Foundry): `aft login --platform foundry --manual` once.
  All saved logins are loaded into the one browser, so a scene can move between apps without signing in on camera.
- A scene on another platform uses that platform's baseUrl, `ready`, `errors`, `appErrors`, known issues,
  fragments and `{data.x}`; its services are attached or launched like the tour's. The tour's own settings apply
  again from the next scene.
- In markdown: `platforms: foundry=dev/user` in the front matter, `Platform: foundry` under a ```` ```steps ````
  section. A tour whose browser scenes are all on other platforms needs no baseUrl of its own.

## Rules

- **Synthetic or test data only.** Local or dedicated QA/test environments are fine; never production or real
  records. `validate` performs the steps for real, so it changes data like a run does.
- **The engine is app-agnostic.** Nothing in `src/` may know about a particular app; app specifics live only in
  `platforms/<name>/`. Tours hold no URLs, credentials, launch commands or app-wide selectors.
- **Never overwrite a previous run.** Use `newRunDir`; no fixed output paths, no shared temp files, free ports.
- **Rendering never depends on an LLM.** LLMs may write scripts; scripts are files a person can review.
- `--llm claude` sends the discovery inventory, story text and the platform's notes to Claude; with `--converse` it also sends the live
  page's ARIA tree, text and errors from the probes (masked and redacted as reports are). Only use it where that's allowed.
- `aft make` sends what `--converse` sends, plus the Jira issue's text and image attachments; it posts to the issue only
  with `--publish`.
- Never commit `out/`, `auth/`, `.sessions/`, `.locks/`, `.mcp-server/` or `.env`.

## Troubleshooting

| symptom | cause / fix |
|---|---|
| `ffmpeg not found` | install it (see Setup) and open a new terminal |
| `The sapi speech provider needs Windows` / no voices | `--speech silent` |
| `SCRIPT failure … Target not found` (exit 2) | the name differs on the page; see the "did you mean" suggestion, or `aft validate` for all of them; check with `npx playwright codegen <url>` |
| `CRITERION … not met` (exit 4) | the page didn't show what the check expects; if it's just slow, raise `timeouts.verify`; else report it |
| `APP error` (exit 5) | the report's "first cause" names the failing request or error during that step; report it as a blocker |
| `saved login expired; signed in again` | normal: an expired session is renewed automatically, off camera, when the tour has login steps and its credentials are set. `--fresh-login` forces it; `login.maxAgeMinutes` renews old sessions early |
| `LOGIN: … can't sign in by itself` (exit 6) | set the credentials it names, or (SSO/MFA, no login steps) run `aft login --platform <name> --manual` |
| exit 3, `didn't come up` / `attach-only` | app not running at the environment's `baseUrl`, or `launch.healthUrl` wrong; see `<service>.log` |
| exit 3, `<service> exited with code N before it answered` | the launch command crashed (the error quotes the end of its log): fix the app's startup (config, database), or the command |
| `action blocked: the element is covered by <…>` | a dialog, overlay or spinner is over it: close or wait for it first (a fixed header/footer is handled by itself) |
| `"baseUrl" belongs in the platform` | move it (and login, launch, ready, errors…) to `platforms/<name>/`; the tour keeps `platform`, `env`, `role`, `fixtures`, scenes |
| `Fragment "x" needs "with"` / `no parameter` | match the fragment's `params` |
| `known issue "…"` in the warnings | a platform workaround fired: expected in that environment; `"as": "fail"` there makes it a blocker |
| `workaround "…" step N … failed` / `its UI is still visible` (exit 2) | the workaround's own steps are wrong for that UI; fix them in platform.json (they're scoped to the matched element) |
| `didn't come up (… is still starting …)` | a slow service (a dev server compiling): raise the launch's `timeoutSeconds` |
| `looks like a path Git Bash rewrote` | `export MSYS_NO_PATHCONV=1`, or run from PowerShell |
| `session … is busy` | another call is still running on that session; wait, or start a second one with `--session <name>` |
| `stopped waiting for the try-step call c-…` | the call is still running on the session: `aft session wait <id> --session <name>` |
| `lease: waiting for data:<p>/<env>: …` | another aft process (named, with its pid and run folder) is using that environment's data: it carries on when that one ends. `aft leases` lists every holder; `"concurrency"` in the platform lets runs share it |
| `lease: waiting for slots (limit 3)` | that many runs are using a browser on this machine already: it starts when one ends; `AFT_MAX_RUNS` changes the limit |
| `BUSY: … needs …, held by …` (exit 8) | the same, with `--no-wait` / `--wait-timeout`; run it later, or without `--no-wait` |
| the log says the screencast couldn't start (recording.webm instead of recording.mp4) | the CDP screencast or its ffmpeg couldn't start: the run records with Playwright's video instead; `AFT_CAPTURE=playwright` asks for that from the start |
| `no word "X" in the narration of scene-NN` (exit 2) | an `"at": "word:X"` names a word the scene's narration doesn't say: fix the word, or the narration |
| the video should look as it used to | `--look plain` (or `AFT_LOOK=plain`, or `"video": { "look": "plain" }`) |
| scene overruns its narration | a step waited for its timeout; mark it `"optional": true` (3 s limit) or fix the target |

Reading a trace: `npx playwright show-trace out/<name>/<run>/trace-failed.zip` shows every action with DOM
snapshots, the console and network; find the last red action.

## Code map

`src/cli.mjs` commands and run folders · `home.mjs` code root vs data root (AFT_HOME) · `browser.mjs` the browser (AFT_BROWSER_CHANNEL) · `setup-tools.mjs` `aft setup` · `exchange.mjs` export/import between platforms · `schema-defs.mjs` the schemas' source, `schema.mjs` validation and messages · `steps.mjs` step runner, locators, suggestions, code steps · `declarative.mjs`
tour.json → a run (platform composition, launch/attach, login, hooks, fixtures) · `platform.mjs` platforms, fragments,
fixtures, init · `platform-cli.mjs` `aft platform` · `session.mjs` / `session-daemon.mjs` sessions, snapshot, locate,
try-step · `stage.mjs` / `stage-daemon.mjs` do / redo until here · `cli-app.mjs` the app a command targets · `recorder.mjs` Tour (paced recording, cursor, trace, mask) · `discover.mjs` crawl ·
`plan.mjs` heuristic and Claude planners, stories · `converse.mjs` generate as a conversation · `capture.mjs` recording by hand ·
`narrate-timing.mjs` scene timing · `timeline.mjs` machine time vs video time, the bar · `render.mjs` ffmpeg helpers, encode settings (sizes, codecs, loudness), the legacy pipeline · `compose.mjs` the video as one ffmpeg graph (footage.mp4; look hooks) · `intermediates.mjs` what a finished run removes · `captions.mjs` caption cues, .vtt / .ass · `look.mjs` the polished look's pure builders (zoom plans, cursor overlay, frame, crossfades, cards, chapters, loudness, music) · `slides.mjs` slide scenes, pages, document outlines, slide previews · `slide-templates.mjs` standard slides: the template registry, bindings, bookends · `slide-capture.mjs` slide images captured off camera during the run (captures.json) · `tts.mjs` speech (SAPI `tts-sapi.ps1`, Piper `tts-piper.py`) · `auth.mjs` saved logins ·
`doctor.mjs` checks · `leases.mjs` leases between aft processes (heartbeats, run slots) · `workarounds.mjs` known issues (merge, checkpoint, matching) · `review.mjs` evidence, findings,
decisions, verdict · `fix.mjs` AI fix proposals (`suggest-fix`) · `make.mjs` `aft make` (ticket → video) and `aft heal` · `stories.mjs` story intake, Jira REST, publishing · `autopilot.mjs` rule answers, the repair loop, the blocked deck · `locators.mjs` fingerprints, `<tour>.locators.json`, healing · `heal.mjs` `aft heal`'s plan and apply · `audiences.mjs` audiences (built-ins, merging, narration and scene choice, the checks slide) · `retell.mjs` `aft retell`: narration per audience · `ledger.mjs` ledger.json, run tags · `fixtures.mjs`
hooks, fixture items, browser fixtures, artifacts, `aft cleanup` / `aft reset` · `batch.mjs` `aft batch` · `findings.mjs` a run's findings summary · `notes.mjs` platform notes · `daemon-calls.mjs` call ids, kept results · `mcp.mjs` the MCP server: tools, jobs, policy, stdio · `mcp-http.mjs` its HTTP transport, tokens, signed links, audit. Tests: see "Tests" below.

## Tests

```
npm test                 # unit tier: in-process tests only, under a minute; run it after every change
npm run test:e2e         # every tier: the real CLI, browser, ffmpeg and voice too; before merging
node test/run.mjs e2e test/failures.test.mjs     # one file, end-to-end
node test/run.mjs e2e test/make.test.mjs         # aft make on the fixture app: scripted agent (AFT_FAKE_AGENT), fixes (AFT_FAKE_FIX), recorded Jira (AFT_JIRA_FIXTURES)
AFT_BENCH=1 node --test test/bench/make.bench.mjs  # the autopilot benchmark (opt in; not run by either tier)
```

Tests that start the real CLI, a browser, ffmpeg or a voice are marked end-to-end with `e2e()` from `test/tier.mjs`
(`describe('…', e2e({ concurrency: 3 }), …)`, `test('…', e2e(), …)`); `npm test` skips them. A new test that runs a
tour, a session or a stage gets `e2e()`; a test of a function stays in the unit tier. Running a file directly
(`node --test test/x.test.mjs`) runs both tiers.

`AFT_CLAUDE_STUB=<file.mjs>` (tests only) runs that Node script instead of the `claude` CLI wherever `--llm claude` would
call it: it reads the prompt's input on stdin and prints Claude's JSON answer (`test/stubs/claude-retell.mjs` answers
`aft retell`), so the retell path is tested without Claude.

`test/run.mjs` keeps the e2e tier from taking over the machine: every test process, and the browsers and encoders it
starts, runs at below-normal priority; at most `AFT_TEST_FILES` files (default 2) and `AFT_TEST_RUNS` tests per file
(default 2, capping each describe's `concurrency`) run at once; encodes use `AFT_X264_PRESET=ultrafast` and
`AFT_FFMPEG_THREADS=2`. Each variable can be set to override it. The last two work for any run (a quick draft video:
`AFT_X264_PRESET=ultrafast aft run …`); the default encode is x264 `medium` on every core.

Starting a process can take a second or more on some Windows machines, so the run path
avoids launches it doesn't need: WAV lengths are read from their headers, silent narration is written directly, and
Playwright loads only when a browser starts. Lease timings can be shortened for tests with `AFT_LEASE_BEAT_MS`,
`AFT_LEASE_STALE_MS` and `AFT_LEASE_CONFIRM_MS` (default 3000, 30000, 15000; keep stale well above beat).
