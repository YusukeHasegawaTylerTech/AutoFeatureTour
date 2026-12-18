// Recording primitives shared by every target: a Tour (browser session paced to the narration, with a visible
// cursor and per-scene timings), a static web server with an API proxy, and child-process helpers.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
// Playwright loads when a browser is launched, so commands that need none start faster.
import { launchChromium } from './browser.mjs';
import { log, sleep } from './util.mjs';

/** A red dot that follows the mouse and pulses on click (Playwright's video doesn't show the real cursor). */
function cursorScript() {
  const add = () => {
    if (document.getElementById('tour-cursor')) return;
    const c = document.createElement('div');
    c.id = 'tour-cursor';
    Object.assign(c.style, { position: 'fixed', left: '-40px', top: '-40px', width: '22px', height: '22px', margin: '-11px 0 0 -11px',
      borderRadius: '50%', background: 'rgba(229,57,53,.55)', border: '2px solid #fff', boxShadow: '0 0 6px rgba(0,0,0,.5)',
      pointerEvents: 'none', zIndex: 2147483647, transition: 'transform .12s' });
    document.documentElement.appendChild(c);
    addEventListener('mousemove', e => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => { c.style.transform = 'scale(.6)'; }, true);
    addEventListener('mouseup', () => { c.style.transform = ''; }, true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', add); else add();
}

/**
 * Blurs sensitive data on screen before it's ever recorded (the video, screenshots and trace all see the blurred page).
 * mask.selectors: CSS for whole elements (e.g. ".ssn", "[data-pii]"); mask.patterns: regex sources matched in text
 * (e.g. "\b\d{3}-\d{2}-\d{4}\b"), wrapped in blurred spans as the page changes. A hook point, not a guarantee:
 * use demo data, and check the output.
 */
function maskScript(mask) {
  const blur = 'filter: blur(7px) !important;';
  const apply = () => {
    if (mask.selectors?.length && !document.getElementById('tour-mask-css')) {
      const st = document.createElement('style');
      st.id = 'tour-mask-css';
      st.textContent = mask.selectors.map(s => `${s} { ${blur} }`).join('\n');
      document.documentElement.appendChild(st);
    }
    if (!mask.patterns?.length) return;
    const re = new RegExp(mask.patterns.map(p => `(?:${p})`).join('|'), 'g');
    const walk = root => {
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n =>
        n.parentElement && !n.parentElement.closest('script, style, [data-tour-mask]') && re.test(n.data) ? 1 : 2 });
      const nodes = [];
      for (let n = tw.nextNode(); n; n = tw.nextNode()) nodes.push(n);
      for (const n of nodes) {
        re.lastIndex = 0;
        const frag = document.createDocumentFragment();
        let last = 0;
        for (const m of n.data.matchAll(re)) {
          frag.append(n.data.slice(last, m.index));
          const span = document.createElement('span');
          span.dataset.tourMask = '';
          span.style.cssText = blur;
          span.textContent = m[0];
          frag.append(span);
          last = m.index + m[0].length;
        }
        frag.append(n.data.slice(last));
        n.replaceWith(frag);
      }
      // Field values aren't text nodes: blur inputs whose value matches.
      for (const f of root.querySelectorAll?.('input, textarea') ?? []) { re.lastIndex = 0; f.style.filter = re.test(f.value) ? 'blur(7px)' : ''; }
    };
    walk(document.body);
    new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 || n.nodeType === 3) walk(n.nodeType === 3 ? n.parentElement ?? document.body : n); })
      .observe(document.body, { childList: true, subtree: true, characterData: true });
    for (const type of ['input', 'keyup', 'change']) document.addEventListener(type, e => { const f = e.target; if (f.matches?.('input, textarea')) { re.lastIndex = 0; f.style.filter = re.test(f.value) ? 'blur(7px)' : ''; } }, true); // keyup: Enter clears a field without an input event
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', apply); else apply();
}

/** easeInOutCubic: the easing of every cursor move, live (moveTo) and replayed (look.mjs). */
export function easeInOutCubic(p) {
  const x = Math.min(1, Math.max(0, p));
  return x < 0.5 ? 4 * x * x * x : 1 - ((-2 * x + 2) ** 3) / 2;
}

/** n points from `from` (excluded) to `to` (the last point), eased: the path a live mouse move takes. */
export function easedPath(from, to, n) {
  const k = Math.max(1, Math.round(n));
  return Array.from({ length: k }, (_, i) => {
    const e = easeInOutCubic((i + 1) / k);
    return { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
  });
}

/**
 * How many frames to write now so that frame n sits at recording time n/fps: frames 0..floor(elapsed·fps) are due,
 * `written` of them are out. A clock that fell behind catches up with copies of the latest frame.
 */
export function framesDue(elapsedSeconds, written, fps = 30) {
  if (!(elapsedSeconds >= 0)) return 0;
  return Math.max(0, Math.floor(elapsedSeconds * fps + 1e-9) + 1 - written);
}

const norm = w => String(w).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Seconds into a scene's narration where a word (or phrase) is said: spec "word:<word or phrase>[#n]" (n-th
 * occurrence, from 1). Matching ignores case and punctuation. words: captions.timeWords() output ({ text, start });
 * without them the time is estimated from the word's position in the text. A word that isn't there throws.
 */
export function wordAnchor(spec, { text = '', words = [], seconds = 0, scene = 'this scene' } = {}) {
  const m = String(spec).match(/^word:(.+?)(?:#(\d+))?$/s);
  if (!m) throw new Error(`"${spec}" isn't a word anchor (write "word:<word>" or "word:<phrase>#2")`);
  const want = m[1].trim().split(/\s+/).map(norm).filter(Boolean);
  const nth = m[2] ? Math.max(1, Number(m[2])) : 1;
  const missing = () => new Error(`no word "${m[1].trim()}"${nth > 1 ? ` (occurrence ${nth})` : ''} in the narration of ${scene}`);
  if (!want.length) throw missing();
  // Tokens: { key, at } where at is seconds (timed words) or a character index (text only).
  const tokens = words?.length
    ? words.map(w => ({ key: norm(w.text), at: Number(w.start) || 0 })).filter(w => w.key)
    : [...String(text).matchAll(/\S+/g)].map(x => ({ key: norm(x[0]), at: x.index })).filter(w => w.key);
  let seen = 0;
  for (let i = 0; i + want.length <= tokens.length; i++) {
    if (!want.every((w, j) => tokens[i + j].key === w)) continue;
    if (++seen < nth) continue;
    if (words?.length) return tokens[i].at;
    const len = String(text).length || 1;
    return (tokens[i].at / len) * seconds;
  }
  throw missing();
}

const round3 = v => +Number(v).toFixed(3);
const round1 = v => +Number(v).toFixed(1);
const boxOf = b => (b ? { x: round1(b.x), y: round1(b.y), width: round1(b.width), height: round1(b.height) } : undefined);
const point = p => ({ x: round1(p.x), y: round1(p.y) });

/**
 * One recorded browser session. Wrap each narrated scene in scene(id, fn) and pace actions with at(fraction of the
 * narration). Anything between scenes (seeding, waiting for jobs) is off camera and gets cut.
 */
export class Tour {
  /**
   * dryRun: no video and no pacing; steps still run (later steps depend on earlier ones), so every target is checked.
   * headless: false shows the browser (debugging a tour). mask: PII to blur on screen; see maskScript.
   */
  constructor({ outDir, narration, viewport = { width: 1440, height: 810 }, dryRun = false, headless = true, mask,
    capture = process.env.AFT_CAPTURE || 'screencast', renderedCursor = false } = {}) {
    if (!['screencast', 'playwright'].includes(capture)) throw new Error(`capture: "${capture}" isn't screencast or playwright (AFT_CAPTURE)`);
    this.dryRun = dryRun;
    this.capture = capture; // what was asked for; this.captureKind is what started (screencast falls back to playwright)
    this.renderedCursor = renderedCursor;
    this.headless = headless;
    this.mask = mask;
    this.outDir = outDir;
    this.narration = narration; // [{ id, seconds }], or a Promise of them (voices still being made): awaited by scene()
    this.viewport = viewport;
    this.timings = [];
    this.current = null;
    this.t0 = 0;
    this.waits = []; // { start, end, reason } in recording seconds: ready / waitFor / waitForResponse / workaround
    this.notes = []; // { at, text }: on-screen known issues, shown as a caption
    this.events = []; // { t, kind, … } in recording seconds: moves, clicks, typing, keys, scrolls (look.mjs replays them)
    this.mouse = null; // where the mouse is ({ x, y } CSS px), so moves start from there
  }

  /**
   * An action on screen, for the look (zoom, rendered cursor, ripples, key chips): { t, kind, …fields } in recording
   * seconds. fields.t / fields.t1 may be given (a drag that started earlier). Never in a dry run or outside a scene.
   */
  logEvent(kind, fields = {}) {
    if (this.dryRun || !this.current) return null;
    const e = { t: round3(fields.t ?? this.now()), ...(fields.t1 !== undefined ? { t1: round3(fields.t1) } : {}), kind };
    for (const [k, v] of Object.entries(fields)) {
      if (k === 't' || k === 't1' || v === undefined || v === null) continue;
      if (k === 'box') e.box = boxOf(v);
      else if (k === 'from' || k === 'to') e[k] = point(v);
      else if ((k === 'x' || k === 'y') && typeof v === 'number') e[k] = round1(v);
      else if (k === 'text') e.text = String(v).slice(0, 40);
      else e[k] = v;
    }
    if (this.stepZoom === false) e.noZoom = true;
    this.events.push(e);
    if (kind === 'drag' && e.to) this.mouse = { x: e.to.x, y: e.to.y };
    return e;
  }

  /** A wait the viewer sat through (inside a scene); long ones can be trimmed from the video (render.mjs). */
  markWait(reason, start, end) {
    if (!this.current || this.dryRun || !(end > start)) return;
    this.waits.push({ reason, start: +start.toFixed(3), end: +end.toFixed(3) });
  }

  /** A caption-worthy note at the current moment (a tolerated known issue on camera). */
  note(text) {
    if (!this.current || this.dryRun || this.notes.some(n => n.text === text && n.scene === this.current.id)) return;
    this.notes.push({ scene: this.current.id, at: +this.now().toFixed(3), text });
  }

  /** Launches the browser and starts recording. initScripts: functions or [fn, arg] pairs run in every page. */
  async start({ initScripts = [], cursor = true, headless = this.headless, storageState, trace = true, ignoreHTTPSErrors = false } = {}) {
    fs.mkdirSync(this.outDir, { recursive: true });
    this.browser = await launchChromium({ headless });
    // The DOM dot stays for headed runs and dry runs (stages, sessions); a headless recording draws its cursor later.
    this.cursorRendered = !!(this.renderedCursor && !this.dryRun && headless);
    const open = async kind => {
      this.context = await this.browser.newContext({
        viewport: this.viewport,
        // screencast: frames at 2× (deviceScaleFactor), piped to ffmpeg. playwright: recordVideo's frames are CSS
        // pixels (deviceScaleFactor isn't applied), so record at the viewport size and scale later.
        ...(kind === 'screencast' ? { deviceScaleFactor: 2 } : kind === 'playwright' ? { recordVideo: { dir: this.outDir, size: this.viewport } } : {}),
        ...(storageState ? { storageState } : {}), // a saved login (aft login), so tours never type credentials on camera
        ignoreHTTPSErrors, // dev/test servers with self-signed certificates
      });
      // trace: true / 'on-failure' traces every run but keeps it only when the run fails (trace-failed.zip, opened with
      // `npx playwright show-trace <run>/trace-failed.zip`); 'always' keeps trace.zip from every run; false: no trace.
      this.traceMode = trace === true ? 'on-failure' : trace || null;
      if (this.traceMode) { await this.context.tracing.start({ screenshots: true, snapshots: true, sources: false }); this.tracing = true; }
      for (const s of initScripts) await (Array.isArray(s) ? this.context.addInitScript(s[0], s[1]) : this.context.addInitScript(s));
      if (cursor && !this.cursorRendered) await this.context.addInitScript(cursorScript);
      if (this.mask?.selectors?.length || this.mask?.patterns?.length) await this.context.addInitScript(maskScript, this.mask);
      this.page = await this.context.newPage();
    };
    this.captureKind = this.dryRun ? null : this.capture;
    await open(this.captureKind);
    if (this.captureKind === 'screencast') {
      try { this.cast = await startScreencast(this); }
      catch (e) {
        log(`screencast capture didn't start (${e.message.split('\n')[0]}); recording with Playwright's video instead`);
        this.tracing = false;
        await this.context.close().catch(() => {});
        this.captureKind = 'playwright';
        await open('playwright');
      }
    }
    // Dialogs: accepted unless a "dialog" step planned otherwise (popups' dialogs too).
    this.page.on('dialog', d => this.handleDialog(d));
    this.context.on('page', p => { if (p !== this.page) p.on('dialog', d => this.handleDialog(d)); });
    // Browser-side evidence for the triage bundle (bounded, so a chatty app can't grow it without limit).
    this.consoleErrors = [];
    this.networkFailures = [];
    // Each entry records the step that was running (attribution); entries matching the tour's appErrors.ignore are
    // kept but marked "ignored", so known noisy endpoints don't count as causes.
    const ignore = (this.policy?.ignore ?? []).map(r => new RegExp(r, 'i'));
    const keep = (list, item) => {
      if (list.length >= 500) return {};
      const text = `${item.request ?? ''} ${item.text ?? ''}`;
      const entry = { at: +this.now().toFixed(2), url: this.page.url(), stepKey: this.stepKey ?? 'setup', step: this.stepLabel ?? null, ...item,
        ...(ignore.some(r => r.test(text)) ? { ignored: true } : {}) };
      list.push(entry);
      return entry;
    };
    this.page.on('crash', () => { this.crashed = true; keep(this.consoleErrors, { type: 'crash', text: 'the browser page crashed' }); });
    this.page.on('console', m => { if (['error', 'warning'].includes(m.type())) keep(this.consoleErrors, { type: m.type(), text: m.text().slice(0, 2000) }); });
    this.page.on('pageerror', e => keep(this.consoleErrors, { type: 'pageerror', text: String(e.stack ?? e).slice(0, 2000) }));
    this.page.on('requestfailed', r => keep(this.networkFailures, { method: r.method(), request: r.url(), failure: r.failure()?.errorText }));
    // An error response keeps the start of its body (redacted when written): a business-logic status such as 450 says
    // little without it.
    this.page.on('response', r => {
      if (r.status() < 400) return;
      const entry = keep(this.networkFailures, { method: r.request().method(), request: r.url(), status: r.status() });
      r.text().then(b => { if (b) entry.body = b.replace(/\s+/g, ' ').trim().slice(0, 500); }).catch(() => {});
    });
    this.t0 = Date.now();
    this.cast?.begin(this.t0);
    return this.page;
  }

  /** True once a scene has been filmed: from then on the context (and its video) must not be replaced. */
  get filmed() { return this.timings.length > 0; }

  /** A fresh browser context (e.g. after re-login), before any scene: the old one and its video are discarded. */
  async restart(opts) {
    // Discarding the context after a scene would delete its footage (and the timings say nothing was filmed).
    if (this.filmed) throw new Error(`restart after ${this.timings.length} filmed scene(s) would discard their video: use loadSession`);
    const old = this.page?.video();
    await this.cast?.stop({ discard: true });
    this.cast = null;
    await this.context?.close().catch(() => {});
    await old?.delete().catch(() => {});
    await this.browser?.close().catch(() => {});
    this.timings = [];
    this.waits = [];
    this.notes = [];
    this.events = [];
    this.mouse = null;
    return this.start(opts);
  }

  /**
   * Loads a saved login (Playwright storage state: cookies, local storage per origin) into the running context, so
   * the recording carries on: e.g. a platform's session renewed partway through a tour. Other cookies and origins are
   * left as they are (another platform's session stays signed in). Local storage is written through a short-lived
   * page that serves a blank document for each origin (the app never loads there); its video is deleted.
   */
  async loadSession(state) {
    if (state.cookies?.length) await this.context.addCookies(state.cookies);
    const origins = (state.origins ?? []).filter(o => o.origin);
    if (!origins.length) return;
    const p = await this.context.newPage();
    try {
      await p.route('**/*', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>session</title>' }));
      for (const o of origins) {
        await p.goto(new URL('/', o.origin).href);
        await p.evaluate(items => { localStorage.clear(); for (const { name, value } of items) localStorage.setItem(name, value); }, o.localStorage ?? []);
      }
    } finally {
      const v = p.video();
      await p.close().catch(() => {});
      await v?.delete().catch(() => {});
    }
  }

  now() { return (Date.now() - this.t0) / 1000; }

  /**
   * Waits until this point of the current scene's narration has played: a fraction (0..1), or "word:<word>[#n]",
   * when that word is said (wordAnchor). A word that isn't in the narration throws, in a dry run too.
   */
  async at(x) {
    let seconds = null;
    if (typeof x === 'string') {
      if (!this.current) return; // no scene (a session's try-step): nothing to anchor to
      const n = this.narration?.find(e => e.id === this.current.id) ?? {};
      if (n.text === undefined && !n.words?.length) {
        if (this.dryRun) return; // no narration text to check against (a stage's placeholder narration)
        throw new Error(`${x}: the narration text of ${this.current.id} isn't known, so a word can't be found in it`);
      }
      seconds = wordAnchor(x, { text: n.text ?? '', words: n.words ?? [], seconds: n.seconds ?? this.current.seconds, scene: this.current.id });
    }
    if (this.dryRun) return;
    seconds ??= Number(x) * this.current.seconds;
    // shift: time spent in off-camera steps, which the video cuts: pacing carries on as if it hadn't passed.
    const wait = (this.current.start + (this.current.shift ?? 0) + seconds - this.now()) * 1000;
    if (wait > 0) await sleep(wait);
  }

  /** The narration's scene lengths, once they are known (the constructor may have been given a Promise). */
  async narrationReady() {
    this.narration = await this.narration;
    return this.narration;
  }

  async scene(id, fn) {
    await this.narrationReady(); // a rejection (a voice that failed) is this scene's error: the run fails and cleans up
    const seconds = this.narration?.find(n => n.id === id)?.seconds;
    if (!seconds) throw new Error(`No narration for ${id}`);
    await sleep(300); // let the page settle before the cut
    this.current = { id, seconds, start: this.now() };
    log(`${id} start (${seconds.toFixed(1)} s)`);
    await fn(this);
    await this.at(1);
    const end = this.now();
    const start = this.current.start;
    const inScene = x => x.start >= start && x.start < end;
    const events = this.events.filter(e => e.t >= round3(start) && e.t <= round3(end));
    this.timings.push({ id, start: +start.toFixed(3), end: +end.toFixed(3),
      ...(events.length && !this.dryRun ? { events } : {}),
      ...(this.waits.some(inScene) ? { waits: this.waits.filter(inScene) } : {}),
      ...(this.notes.some(n => n.scene === id) ? { notes: this.notes.filter(n => n.scene === id).map(({ at, text }) => ({ at, text })) } : {}),
      ...(this.mockedScenes?.has(id) ? { mocked: true } : {}) });
    log(`${id} end (${(end - this.current.start).toFixed(1)} s)`);
    await this.screenshot(id);
  }

  /** Moves the mouse to an element (scrolled into view first): { x, y, box } in CSS px. */
  async moveTo(target, { dx = 0.5, dy = 0.5, steps = 25 } = {}) {
    await target.scrollIntoViewIfNeeded();
    const b = await target.boundingBox();
    if (!b) throw new Error('Element not visible');
    const x = b.x + b.width * dx, y = b.y + b.height * dy;
    await this.movePoint({ x, y }, { steps, box: b });
    return { x, y, box: b };
  }

  /**
   * Moves the mouse to a point. Filmed: along an eased path from where it is (0.25 to 0.7 s, longer for longer
   * moves), so the page and the cursor drawn later agree; logged as a "move" event. A dry run, an unpaced step
   * (t.fastMoves) or no scene: at once.
   */
  async movePoint(to, { steps = 25, box } = {}) {
    const from = this.mouse ?? { x: this.viewport.width / 2, y: this.viewport.height / 2 };
    const t = this.now();
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    if (this.dryRun || this.fastMoves || !this.current) await this.page.mouse.move(to.x, to.y, { steps });
    else if (dist < 1 && this.mouse) return this.mouse; // already there
    else {
      if (!this.mouse) await this.page.mouse.move(from.x, from.y);
      const seconds = 0.25 + 0.45 * Math.min(1, dist / 1200);
      const n = Math.max(2, Math.round(seconds * 60));
      const began = Date.now();
      const path = easedPath(from, to, n);
      for (let i = 0; i < path.length; i++) {
        await this.page.mouse.move(path[i].x, path[i].y);
        const due = began + ((i + 1) / n) * seconds * 1000 - Date.now();
        if (due > 1) await sleep(due);
      }
    }
    this.mouse = { x: to.x, y: to.y };
    this.logEvent('move', { t, t1: this.now(), from, to, box });
    return this.mouse;
  }

  /** Answers a dialog as the last "dialog" step said (default accept); a message that doesn't match "expect" fails the step. */
  async handleDialog(d) {
    const plan = this.dialogPlan;
    this.dialogPlan = null;
    if (plan?.expect !== undefined) {
      const re = String(plan.expect).match(/^\/(.+)\/([dgimsuy]*)$/);
      const ok = re ? new RegExp(re[1], re[2]).test(d.message()) : d.message().includes(plan.expect);
      if (!ok) this.dialogFailure = `the ${d.type()} said "${d.message().slice(0, 200)}", expected "${plan.expect}"`;
    }
    await (plan?.action === 'dismiss' ? d.dismiss() : d.accept(plan?.text)).catch(() => {});
  }

  async click(target, opts = {}) {
    const { button, clickCount, modifiers = [], ...move } = opts;
    let { x, y, box } = await this.moveTo(target, move);
    await sleep(250);
    // The click goes to a screen position (so the cursor is filmed), so check first that the element would get it:
    // not disabled, and not covered by an overlay, a dialog or a spinner.
    if (!(await target.isEnabled().catch(() => true))) throw new Error('action blocked: the element is disabled');
    let cover = await coveredBy(target, x, y);
    // Scrolling "into view" stops at the viewport's edge, where a fixed or sticky header/footer can sit on top of
    // the element. Then bring it to the middle of the screen and look again; a real overlay still blocks.
    if (cover?.pinned) {
      await target.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' })).catch(() => {});
      await sleep(300);
      ({ x, y, box } = await this.moveTo(target, move));
      cover = await coveredBy(target, x, y);
    }
    // Covered by a known issue (a workaround's popup): dismiss it and look again. A tolerated one that really covers
    // the target still blocks.
    if (cover && !cover.detached && this.workarounds?.any && await this.workarounds.checkpoint(this)) {
      ({ x, y, box } = await this.moveTo(target, move));
      cover = await coveredBy(target, x, y);
    }
    if (cover) throw new Error(`action blocked: ${cover.detached ? '(element detached from the page)' : `the element is covered by ${cover.by}`}`);
    for (const m of modifiers) await this.page.keyboard.down(m);
    await this.page.mouse.click(x, y, { button, clickCount });
    this.logEvent('click', { x, y, box, ...(button && button !== 'left' ? { button } : {}), ...(clickCount > 1 ? { count: clickCount } : {}) });
    for (const m of [...modifiers].reverse()) await this.page.keyboard.up(m);
    await sleep(300);
    return { x, y, box };
  }

  /** Clicks a field, clears it and types into it; secret: logged as "•••" (the value is typed all the same). */
  async typeInto(target, text, { delay = 45, secret = false } = {}) {
    const at = await this.click(target);
    await target.fill('');
    const t = this.now();
    await target.pressSequentially(text, { delay });
    this.logEvent('type', { t, t1: this.now(), x: at?.x, y: at?.y, box: at?.box, text: secret ? '•••' : text });
  }

  /** Mouse drag in page coordinates. */
  async drag(from, to, { steps = 30 } = {}) {
    await this.movePoint(from, { steps: 25 });
    const t = this.now();
    await this.page.mouse.down();
    await this.page.mouse.move(to.x, to.y, { steps });
    await this.page.mouse.up();
    this.logEvent('drag', { t, t1: this.now(), from, to });
  }

  /** Opens a helper page and waits for it to set window.tourReady = true. */
  async helper(url, timeout = 60000) {
    await this.page.goto(url);
    await this.page.waitForFunction(() => window.tourReady === true, null, { timeout });
  }

  /** Stops recording and writes recording.webm and timings.json (plus any extra fields) to outDir. */
  async finish(extra = {}) {
    if (this.dryRun) {
      await this.endTrace();
      await this.context.close();
      fs.writeFileSync(path.join(this.outDir, 'timings.json'), JSON.stringify({ ...extra, dryRun: true, scenes: this.timings }, null, 2));
      return null;
    }
    await sleep(500);
    let recording;
    if (this.cast) {
      await this.cast.stop();
      this.cast = null;
      await this.endTrace();
      await this.context.close();
      recording = path.join(this.outDir, 'recording.mp4');
    } else {
      const video = this.page.video();
      await this.endTrace();
      await this.context.close();
      recording = path.join(this.outDir, 'recording.webm');
      fs.rmSync(recording, { force: true });
      await video.saveAs(recording);
      await video.delete();
    }
    const cast = this.captureKind === 'screencast';
    fs.writeFileSync(path.join(this.outDir, 'timings.json'), JSON.stringify({ ...extra, startedAt: new Date(this.t0).toISOString(),
      viewport: { width: this.viewport.width, height: this.viewport.height },
      capture: { kind: this.captureKind, scale: cast ? 2 : 1, size: cast ? [2 * this.viewport.width, 2 * this.viewport.height] : [this.viewport.width, this.viewport.height], fps: cast ? FPS : 25 },
      recording: path.basename(recording), renderedCursor: !!this.cursorRendered, scenes: this.timings }, null, 2));
    log(`recording: ${recording}`);
    return recording;
  }

  /** Saves a still of the current page (screens/<name>.png in outDir); handy for reviewing a run. */
  async screenshot(name) {
    const dir = path.join(this.outDir, 'screens');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}.png`);
    const mask = (this.mask?.selectors ?? []).map(s => this.page.locator(s)); // PII also masked by Playwright, on top of the in-page blur
    await this.page.screenshot({ path: file, mask, scale: 'css', timeout: 10000 }).catch(e => log(`screenshot ${name} failed: ${e.message}`));
    return file;
  }

  /** The trace at the end of a run: kept per traceMode, or for a run that failed (keepTrace), else discarded. */
  async endTrace() {
    if (!this.tracing) return null;
    if (this.traceMode === 'always') return this.saveTrace('trace.zip');
    if (this.keepTrace) return this.saveTrace('trace-failed.zip');
    this.tracing = false;
    await this.context.tracing.stop().catch(e => log(`trace not stopped: ${e.message}`));
    log('trace: discarded (the run passed; "trace": "always" keeps it)');
    return null;
  }

  /** Stops tracing into outDir/name (once). Called by finish(), and by the CLI when a run fails. */
  async saveTrace(name = 'trace.zip') {
    if (!this.tracing) return null;
    this.tracing = false;
    const file = path.join(this.outDir, name);
    await this.context.tracing.stop({ path: file }).catch(e => log(`trace not saved: ${e.message}`));
    log(`trace: ${file}  (npx playwright show-trace "${file}")`);
    return file;
  }

  /** Closes the browser. Without finish() (a failed run), screencast footage so far is kept as recording-failed.mp4. */
  async close() {
    if (this.cast) {
      const cast = this.cast;
      this.cast = null;
      await cast.stop({ failed: true });
    }
    await this.browser?.close();
  }
}

const FPS = 30;

/**
 * Screencast capture: CDP Page.startScreencast on the tour's main page (JPEG frames at the 2× device scale), every
 * frame acknowledged; a clock aligned to t0 writes the latest frame into ffmpeg as many times as framesDue() says, so
 * frame n is recording time n/30 and the scene timings stay valid. Popups and other tabs aren't filmed (as before).
 * Resolves once ffmpeg and the screencast run; throws (the caller falls back to recordVideo) if either can't start.
 */
async function startScreencast(tour) {
  const { width: vw, height: vh } = tour.viewport;
  const W = 2 * vw, H = 2 * vh;
  const file = path.join(tour.outDir, 'recording.mp4');
  fs.rmSync(file, { force: true });
  const threads = Number(process.env.AFT_FFMPEG_THREADS) > 0 ? ['-threads', String(Number(process.env.AFT_FFMPEG_THREADS))] : [];
  const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-',
    '-vf', `scale=${W}:${H}:flags=lanczos,setsar=1`, '-c:v', 'libx264', '-preset', process.env.AFT_CAPTURE_PRESET || 'ultrafast', '-crf', '16', ...threads,
    '-pix_fmt', 'yuv420p', '-r', String(FPS), file], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  ff.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
  ff.stdin.on('error', () => {}); // a broken pipe is reported by the exit code
  const exited = new Promise(r => ff.once('close', code => r(code)));
  await new Promise((resolve, reject) => { ff.once('spawn', resolve); ff.once('error', reject); });
  let cdp;
  let latest = null, written = 0, t0 = null, timer = null, stopped = false, queue = [], draining = false;
  const kill = () => { try { ff.kill(); } catch { /* gone */ } };
  try {
    cdp = await tour.context.newCDPSession(tour.page);
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      latest = Buffer.from(data, 'base64');
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  } catch (e) { kill(); await exited; fs.rmSync(file, { force: true }); throw e; }
  if (ff.exitCode !== null) throw new Error(`ffmpeg exited at once: ${stderr.trim().split('\n').pop() ?? ''}`);
  // Backpressure: frames wait in memory (copies share the same Buffer) until ffmpeg takes them.
  const write = buf => {
    if (draining) { queue.push(buf); return; }
    if (!ff.stdin.write(buf)) { draining = true; ff.stdin.once('drain', flush); }
  };
  const flush = () => {
    draining = false;
    while (queue.length) { if (!ff.stdin.write(queue.shift())) { draining = true; ff.stdin.once('drain', flush); return; } }
  };
  const tick = () => {
    if (!latest || t0 === null || ff.exitCode !== null) return;
    const n = framesDue((Date.now() - t0) / 1000, written, FPS);
    for (let i = 0; i < n; i++) write(latest);
    written += n;
  };
  return {
    file,
    /** Starts the clock: recording time 0 is the tour's t0, as recordVideo's first frame is. */
    begin(at) { t0 = at; timer = setInterval(tick, 1000 / FPS / 2); },
    /** Stops capture and waits for ffmpeg. failed: keep the footage as recording-failed.mp4; discard: delete it. */
    async stop({ failed = false, discard = false } = {}) {
      if (stopped) return;
      stopped = true;
      tick();
      clearInterval(timer);
      // A page stuck in a navigation that never ends (the failure being recorded) never answers: don't wait on it.
      const within = (p, ms) => Promise.race([p.catch(() => {}), new Promise(r => setTimeout(r, ms))]);
      await within(cdp.send('Page.stopScreencast'), 3000);
      await within(cdp.detach(), 2000);
      if (discard) { kill(); await exited; fs.rmSync(file, { force: true }); return; }
      if (!written) { kill(); await exited; fs.rmSync(file, { force: true }); if (failed) return; throw new Error('screencast capture: no frame arrived from the browser'); }
      // What still waits in memory goes to the pipe's own buffer, then the end of input lets ffmpeg finish the file.
      if (ff.exitCode === null) { for (const b of queue.splice(0)) ff.stdin.write(b); ff.stdin.end(); }
      const guard = setTimeout(kill, failed ? 30000 : 600000);
      // ffmpeg finishes the file once its input ends; if it doesn't within a minute, it is stopped.
      const code = await Promise.race([exited, new Promise(r => setTimeout(() => { kill(); r(exited); }, 60000))]);
      clearTimeout(guard);
      if (failed) {
        const kept = path.join(tour.outDir, 'recording-failed.mp4');
        try { if (fs.existsSync(file)) fs.renameSync(file, kept); } catch { /* best effort */ }
        return;
      }
      if (code !== 0) throw new Error(`ffmpeg (screencast capture) failed with code ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
    },
  };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.map': 'application/json' };

/** Resolves a URL path under root, or null if it escapes root or doesn't exist. */
function under(root, urlPath) {
  const base = path.resolve(root);
  const file = path.resolve(base, '.' + decodeURIComponent(urlPath));
  return (file === base || file.startsWith(base + path.sep)) && fs.existsSync(file) && fs.statSync(file).isFile() ? file : null;
}

/**
 * Serves a built SPA plus tour helper files, proxying an API prefix to another port.
 *   routes: [{ prefix: '/tour/', dir }] or [{ path: '/tour/scan.pdf', file }], matched in order
 *   spa:    dist folder; unknown paths fall back to its index.html
 *   proxy:  { prefix: '/api/', port }
 */
export function startStaticServer({ port, routes = [], spa, proxy }) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (proxy && url.pathname.startsWith(proxy.prefix)) {
      const up = http.request({ host: 'localhost', port: proxy.port, path: req.url, method: req.method, headers: req.headers }, r => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      up.on('error', e => { res.writeHead(502); res.end(String(e)); });
      req.pipe(up);
      return;
    }
    let file;
    const route = routes.find(r => (r.path ? url.pathname === r.path : url.pathname.startsWith(r.prefix)));
    if (route) file = route.file ?? under(route.dir, url.pathname.slice(route.prefix.length - 1));
    else if (spa) file = under(spa, url.pathname) ?? path.join(spa, 'index.html');
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(r => server.listen(port, () => r(server)));
}

/**
 * Starts a long-running process (an API, a dev server) with its output in logFile. With shell: true, exe is a whole
 * command line (for tour.json "launch" commands written by the app's own team). With detach: true (a service left
 * running afterwards) it gets its own process group and writes straight to logFile, with no pipes back to this process,
 * so the CLI can exit while it keeps running.
 */
export function startProcess(exe, args = [], { env, cwd, logFile, shell = false, detach = false, toFile = false }) {
  // toFile: output straight to logFile too, but not detached: a service another run may still use when this one ends
  // (its pipes would break with this process), stopped by whoever lets go of it last (src/leases.mjs).
  if (detach || toFile) {
    const fd = fs.openSync(logFile, 'a');
    const proc = spawn(exe, args, { windowsHide: true, env: { ...process.env, ...env }, cwd, shell, detached: detach, stdio: ['ignore', fd, fd] });
    fs.closeSync(fd);
    proc.on('exit', code => { if (code) log(`${shell ? 'launch command' : path.basename(exe)} exited with ${code}; see ${logFile}`); });
    if (detach) proc.unref();
    return proc;
  }
  const proc = spawn(exe, args, { windowsHide: true, env: { ...process.env, ...env }, cwd, shell, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = fs.createWriteStream(logFile);
  proc.stdout.pipe(out);
  proc.stderr.pipe(out);
  proc.on('exit', code => { if (code) log(`${shell ? 'launch command' : path.basename(exe)} exited with ${code}; see ${logFile}`); });
  return proc;
}

/**
 * What would get a click at (x, y) instead of the element: null if the element would, else { by, pinned } (pinned: the
 * covering element or one of its ancestors is position fixed/sticky, i.e. a header, footer or toolbar that scrolling can
 * move the element out from under), or { detached } if the element left the page.
 */
async function coveredBy(target, x, y) {
  // (x, y) is a point on the top-level page (where the cursor clicks), but the check runs in the element's own
  // document: inside an iframe, take each enclosing frame's position (and border) off, or the point names whatever
  // sits at that offset in the frame.
  const { dx, dy } = await frameOffset(target);
  return target.evaluate((el, [px, py]) => {
    const hit = document.elementFromPoint(px, py);
    if (!hit || el === hit || el.contains(hit) || hit.contains(el) || (el.getRootNode?.() !== document && el.getRootNode().host?.contains(hit))) return null;
    const d = n => `<${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ''}${n.className && typeof n.className === 'string' ? `.${n.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''}>`;
    let pinned = false;
    for (let n = hit; n && n !== document.body; n = n.parentElement) if (/fixed|sticky/.test(getComputedStyle(n).position)) { pinned = true; break; }
    // A modal backdrop is fixed too, but covers the whole screen: scrolling can't help, so it isn't "pinned".
    if (pinned) { const r = hit.getBoundingClientRect(); if (r.width * r.height > 0.6 * innerWidth * innerHeight) pinned = false; }
    return { by: d(hit), pinned };
  }, [x - dx, y - dy]).catch(e => (/detached|not attached/i.test(e.message) ? { detached: true } : null));
}

/** Where the element's document starts on the top-level page: the sum of its enclosing frames' content origins. */
async function frameOffset(target) {
  let dx = 0, dy = 0;
  const handle = await target.elementHandle({ timeout: 2000 }).catch(() => null);
  let frame = handle ? await handle.ownerFrame().catch(() => null) : null;
  await handle?.dispose().catch(() => {});
  while (frame?.parentFrame()) {
    const element = await frame.frameElement().catch(() => null);
    const box = element ? await element.boundingBox().catch(() => null) : null;
    if (!box) break;
    const [left, top] = await element.evaluate(e => [e.clientLeft, e.clientTop]).catch(() => [0, 0]);
    dx += box.x + left;
    dy += box.y + top;
    await element.dispose().catch(() => {});
    frame = frame.parentFrame();
  }
  return { dx, dy };
}

/** The last lines of a log, indented for an error message ('' if there's no log). */
export function logTail(file, lines = 12) {
  if (!file || !fs.existsSync(file)) return '';
  const tail = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim()).slice(-lines);
  return tail.length ? `\n  last lines of the log:\n${tail.map(l => `    ${l.slice(0, 300)}`).join('\n')}` : '';
}

/** Stops a process and its children (a shell's dev server, say). */
export function stopProcess(proc) {
  if (!proc || proc.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  else proc.kill();
}

/**
 * True if url answers. any: any HTTP status counts (a 401/404 still means the server is up); otherwise 2xx/3xx.
 * Self-signed certificates are accepted: this only checks a dev or test server is listening.
 */
export function probe(url, { any = false, timeout = 3000 } = {}) {
  return new Promise(resolve => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method: 'GET', timeout, rejectUnauthorized: false }, res => {
      res.resume();
      resolve(any ? true : res.statusCode < 400);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.end();
  });
}

/**
 * Waits until url answers. With proc (a launched process), stops waiting as soon as it exits
 * with an error code, and quotes the last lines of its logFile, instead of waiting out the timeout for a server that already crashed.
 */
export async function waitForHttp(url, { ms = 60000, hint = '', any = false, proc, logFile, label = 'launch command' } = {}) {
  let until = Date.now() + ms;
  const hardStop = Date.now() + ms * 3;
  const size = () => { try { return fs.statSync(logFile).size; } catch { return -1; } };
  let lastSize = logFile ? size() : -1, grewAt = Date.now(), extended = false;
  for (;;) {
    // A service still writing to its log is still starting (a dev server compiling): keep waiting, up to 3× the
    // timeout, instead of failing while it works.
    if (logFile) { const s = size(); if (s !== lastSize) { lastSize = s; grewAt = Date.now(); } }
    if (Date.now() >= until) {
      if (logFile && Date.now() - grewAt < 60000 && Date.now() < hardStop) {
        if (!extended) log(`${label}: not answering after ${Math.round(ms / 1000)}s, but its log is still growing; waiting longer`);
        extended = true;
        until = Date.now() + 30000;
      } else break;
    }
    if (await probe(url, { any })) return;
    // Exit code 0 can be a launcher that started the server in the background (docker compose up -d): keep waiting.
    if (proc && proc.exitCode !== null && proc.exitCode !== 0) {
      await sleep(300); // let the log stream flush
      throw new Error(`${url} didn't come up: ${label} exited with code ${proc.exitCode} before it answered${logFile ? `; see ${logFile}` : ''}${logTail(logFile)}`);
    }
    await sleep(1000);
  }
  const still = extended && Date.now() - grewAt < 60000;
  throw new Error(`${url} didn't come up${still ? ` (${label} is still starting: its log is still growing; raise the launch's "timeoutSeconds", now ${Math.round(ms / 1000)})` : ''}${hint ? `; ${hint}` : ''}`);
}
