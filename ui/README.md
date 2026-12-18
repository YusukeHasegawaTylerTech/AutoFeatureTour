# AutoFeatureTour UI

A local web UI over the files and the CLI. It opens on the script list, made for someone who has never used the tool:
every app with its scripts, a dashed **NEW SCRIPT** tile closing each app's row and **NEW APP** last; everything else
(runs, platforms, raw files, jobs, doctor) is in the ☰ menu.

```
aft ui                                      # or: npm run ui, or node ui/server.mjs [--port 4777] [--no-open] [--root <checkout>] [--home <data folder>]
```

`--root` is the checkout whose CLI runs; `--home` (or `AFT_HOME`) the folder whose platforms/, out/, auth/ and .env are
used (default: that checkout). The desktop app (`desktop/`) runs this server with `--pipe <name>`: a named pipe instead
of a port, no ui.json, nothing opened, and it stops when the app does.

It opens the browser with a one-time token in the URL (kept as a cookie). The server listens on 127.0.0.1 only.

`start.cmd` (double-click; or `node start.mjs [--port N] [--no-window]`) is the everyday way in: it reuses the UI server
already running for this checkout (`.sessions/ui.json`: pid, port, URL) or starts one hidden (log: `out/ui-server.log`),
then opens the UI in an Edge/Chrome app window. A server started that way (`--exit-with-ui`) stops on its own about 20 s
(`AFT_UI_GRACE_SECONDS`) after the last UI page is closed, but never while a job (a run, a check) is still going.

- **Setup** (☰ › Setup, `#/setup`, `ui/public/setup.js`): every `aft doctor` check of this computer in plain words, what
  it is for and how to fix it, split into "needed to make videos" and "good to know"; the recording browser and ffmpeg
  have INSTALL IT (and INSTALL EVERYTHING) buttons, `POST /api/setup/browser|ffmpeg` (`aft setup <item>`), with their
  progress; a failed install shows why and what to do (`data.hint`) and TRY AGAIN. The desktop app opens it by itself
  when something blocking is missing.
- **Start page help**: what's missing, briefly, from the same check (cached per tab), with 🔧 SET UP THIS COMPUTER to
  the Setup page; test data that earlier runs left behind (not a live or kept stage's) with 🧹 CLEAN UP NOW
  (`aft cleanup <run>` each); with no apps yet, a three-step welcome instead of an empty page.
- **Ticket or story → MAKE VIDEO** (the start page's box, `ui/public/make.js`): a Jira key, an issue URL or pasted
  story text, with the app's address and Publish (a comment on the issue) as options. It starts `aft make` as a job
  (`POST /api/jobs` `["make", …]`: a key or URL as the argument, story text as `--text`), reads the run folder from the
  job's `make: run folder <path>` line and follows `GET /api/make?run=<run folder under out/>` (make.json, schema
  `aft-make/1`; `GET /api/make/latest` is the newest): the phase (exploring, repair round 2/4, recording…), then the
  result card with the video, the verdict, what it assumed, the blocker and its screenshot when blocked, and the
  posted comment's link. Only folders under out/ are served.
- **NEW APP** asks how people sign in: a username and password (the sign-in page form), a company sign-in (SSO/MFA:
  OPEN THE SIGN-IN WINDOW runs `aft login --manual`, I'M SIGNED IN sends it Enter through `POST /api/jobs/<id>/enter`;
  login.json keeps no steps, so an expired sign-in shows 🔑 SIGN IN AGAIN), or none. An address that doesn't look like
  a test copy (not localhost, a private address, or a name with test/qa/dev/staging/uat/sandbox/demo…) needs a tick
  saying it is one.
- **NEW SCRIPT** (per app) / **NEW APP** ( name, web address, how its sign-in page looks, test username/password,
  TEST THE CONNECTION), name the script, then write scenes: title, narration, and steps picked from six picture buttons (🎥 on a scene or step turns it off camera; 📌 next to a field inserts a value an earlier pin step made, `{artifact.x.field}`)
  (open a page, click, type, press a key, check it shows, wait). **GENERATE** writes the scenes from a pasted story
  as a conversation (`aft generate --llm claude --converse`, `aft converse`): the AI tries steps in a live browser of
  the app and asks questions (answer with the buttons or in words); ⏺ RECORD on a scene lets you do it by hand
  (↶ drop last, ⏹ STOP: the AI writes the narration); any later message refines the scenes; ✔ USE THESE SCENES checks
  every step and puts them in the editor (then SAVE). Closing the panel keeps the conversation (💬 CONTINUE). "One go,
  no questions" is the old one-shot generate. It sends the story, the app's screens and what the live pages show to Claude.
- **Slides** (a panel in the tour editor, `ui/public/slides-editor.js`): the standard slide templates as a gallery
  (`GET /api/slide-templates`, from `src/slide-templates.mjs`), click one to insert it; each slide's fields as a form
  from the schema; images dropped in or chosen are saved under the tour's `images/`, never over a file
  (`POST /api/slide-image`: png, jpg, gif, webp or svg, at most 20 MB, platform tours and tours under `out/` only); boxes
  and arrows drawn on a file image with the mouse become its `annotations` (`GET /api/tour-asset` serves the image);
  scenes reorder with ↑ ↓ or by dragging; a live preview of one slide with its fit warnings (`POST /api/slide-preview`, about a second;
  a binding with no value yet shows as `‹story.id›`). Narration is typed by hand.
- **Script list** (the start page, also `#/browse`): every script as a tile (works / needs fixing / not tried); a script's page has CHECK IT (dry run), MAKE
  VIDEO and EDIT, and explains a failure in plain words with one next step (USE the suggested name, FIX IT, …).
- **EXPORT / IMPORT** (dev to QA): EXPORT on a script's page runs `aft export` and downloads its `.aft.json`
  (fragments inlined, the script's last passing run or check as evidence). IMPORT is a drop zone (drag the file in, or
  click to choose it): on the start page it asks which app to import into; on an app's NEW SCRIPT page it imports
  into that app. It shows where the script came from and its criteria, runs `aft import`,
  offers REPLACE IT when the app already has a script of that name, and lists missing fixtures. Dropped files are kept
  in `out/.imports/<stamp>-<id>/`; `import` only reads files from there.
- **Sign-in details**: username/password fields write the platform's `{env:…}` names into the checkout's `.env`
  (git-ignored). Values are never sent back to the page.
- **Review** (on a run's page, above the storyboard): the verdict (passed · passed with known issues · needs review ·
  failed · failed: app issue), evidence per criterion with the reasons, and every finding with buttons: ✏️ FIX THE
  SCRIPT, ✨ AI FIX (`aft suggest-fix`: a proposed step or workaround, shown before/after; USE or DISCARD), 🩹 REAL
  ISSUE: WORK AROUND IT FOR NOW (a story workaround) or EXPECT IT TO FAIL FOR NOW (a check's `knownIssue`), 🐞 REAL
  ISSUE: LEAVE IT FAILING, ✔ GOOD ENOUGH / EXPECTED HERE, ↩ UNDO; leftover test data: 🧹 CLEAN UP NOW (`aft cleanup <run>`); "pin it?": 📌 PIN IT (adds the proposed `pin` step after the step that made the record). Decisions are written into the tour that ran
  (`review.decisions`); the platform is never edited from here.
- **Runs**: every `out/<name>/<run>/run.json`; a run shows a **Scenes** storyboard (per scene: its still, title,
  narration, "open in the app ↗" for its URL, every step with ✔/✘, errors and "did you mean", ✏️ to that step in the
  editor; validation.md stays below, collapsed; a **Setup** strip before scene 1 and a **Teardown** strip after the
  last show each fixture item: already in place, set up, undone, undo failed; off-camera scenes and steps are marked 🎥;
  an **Artifacts** board lists what the run pinned: role, fields with secrets as ●●●, "created in scene 2, step 4"
  linking to that step, a cropped still, cleanup status) and the video with captions, or the failure: summary, first
  cause, steps with "did you mean", `report.md`, the ARIA tree at the failure, every file. Re-validate / re-run / replay headed.
- **Who is it for? and the voice** (`ui/public/speaker.js`, under CHECK IT / MAKE VIDEO on a script's page): a chip row
  Default · Marketing · Sales · Engineering · Training · Support · Exec · the platform's and the tour's own audiences
  (`GET /api/audiences?path=<tour>`); several can be picked, and MAKE VIDEO then starts one job per audience
  (`aft run <tour> --audience <name>`, one status line each; CHECK IT the same with `validate`); none (Default) is
  today's single run. A Voice picker (`/api/voices`, Piper's list with speech piper) with ▶, which plays a short sample
  (`POST /api/voices/try { voice, audience, rate, speech, text }` runs `aft voices --try … --no-play --json` and answers
  the wav), a rate slider (-10 to 10, "script's rate" to leave it to the script) and the speech provider. Remembered per
  script in this browser (`localStorage` `aft.speaker:<path>`). With one audience picked, the ♻ reuse plan is that
  audience's (`/api/reuse?…&audience=<name>`).
- **Narration per audience** (the editor): each scene's narration box has tabs Default | each audience that has a
  variant or is picked | + add. Typing in an audience's tab writes `scene.narrations.<name>` as plain text (reviewed);
  emptied, the scene says the default again. Text the AI wrote and nobody reviewed has a ✱ and ✔ ACCEPT (it becomes
  plain text). ✨ WRITE WITH AI runs `aft retell <tour> --audience <name> --llm claude --scenes <n>` on the saved script
  and reads it again. The timing line under the box is for the tab shown.
- **Tours**: validate, render or run any platform tour, per environment; the same speaker controls (one audience at a
  time, `tourPath` `*`).
- **Platforms**: each environment shown as shared or own, and whether it can be reset (↺ reset environment: `aft reset`); 🧹 CLEAN UP (`aft cleanup --platform`) with the runs that left test data behind; `platform init`; per platform every definition file (platform, environments, login, tours,
  fragments, fixtures, mocks, and support files) to open, create from a schema-valid template and edit; `platform check`,
  `doctor --platform`, `login` (fresh / manual), `discover` per environment and role; the `{env:…}` credentials its files
  reference and whether each is set (names only: the UI never shows values); saved sign-ins.
- **Writing scenes** (the simple editor): under each narration, how long the voice speaks vs. how long the steps take
  (and the scene's length in the last video), with a warning when the steps outlast the voice; under each step, what its
  `{data.x}` values are (from the app, the environment and the script's fixtures; credential-like keys shown as ●●●);
  🖱 PICK FROM THE PAGE opens the app at the scene's page (`aft snapshot --screenshot`) and lists every name on it:
  pick one, then Click it / Type into it / Check it shows adds the step (⚡ KEEP A BROWSER OPEN starts `aft session`, so
  looks are fast and ▶ DO THE STEPS SO FAR can run the scene first with `aft try-step`); 📌 pin steps open an editor
  (name, kind, fields from the page, the page address or a fixed value, secret fields, cleanup). After GENERATE and on
  SAVE, a `goto` that starts with "/" and so leaves the app's address is flagged (GENERATE makes ones that repeat the
  base path relative).
- **Do / redo until here** (`aft stage`): ▶ DO UNTIL HERE on every scene (and ▶ on each step row, on hover) in the
  script editor and on a run's storyboard, ▶ SETUP ONLY at the top (and ▶ DO IT ALL on a script's page). A popover asks
  for the environment, the role to hand off as and "keep the data when I end"; the script runs without a video and
  leaves the app open in a browser at that point, with its test data in place. The **stage card** (top of the page)
  says where it stopped, the run tag, what it created (secrets ●●●) and what ending will undo, with ↗ OPEN (brings the
  browser to the front), ↻ REDO UNTIL HERE (undo, then do it again), ⇢ MOVE TO… (pick ▶ elsewhere), ■ END & CLEAN UP
  and ■ END, KEEP DATA; the point reached is outlined in the page. A failed stage shows what failed and links to its run
  (review, suggest a fix); the browser stays at the failure. The start page lists **Live stages**. From a run's page it
  stages the script that ran there.
- **Videos** (a run's page and a script's page): scene markers under the player, from the run's captions (`.vtt`); click one to jump there.
- **Compare** (⇄ on a run's page): the run next to an earlier run of the same script: result, time, video length,
  findings, each criterion, and every step that got better, worse, edited, added or removed.
- **Trash** (☰ menu): everything deleted (scripts, files, apps, runs), with ↩ restore when its old place is free.
- **Editor**: platform.json and environments.json open as a form built from their schema (Form / Raw tabs); Ctrl+S saves; JSON files get Format and "schema check" (`aft validate --schema-only`); tours also a dry
  run (`aft validate`) and a scene outline.
- **Jobs**: every command the UI started, with its live log, a Stop (Ctrl+C) button and the `--json` result.

The UI never imports the engine: it runs `aft … --json` (only validate, render, run, doctor, generate, platform,
login, session, snapshot, locate, try-step, export, import, suggest-fix, cleanup, reset, stage, converse) and reads and writes files. It writes only `.env` (sign-in details, only names the platform references) and files under `platforms/<name>/`
(not dotfiles, auth state or node_modules) `out/**/tour.json` `out/.imports/`, and `out/.trash/` (delete moves things there; restore moves them back). Tests: `test/ui-server.test.mjs`.
