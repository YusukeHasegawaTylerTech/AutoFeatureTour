// This computer's setup, from `aft doctor`, in plain words: the start page's banner (only what's missing, with a link
// to the Setup page) and the Setup page (#/setup: every check, what it's for, how to fix it, INSTALL IT buttons that
// run `aft setup <item>` with their progress, and a failed install's reason and fix). The desktop app opens the Setup
// page by itself the first time something blocking is missing. Also: test data earlier runs left behind.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const post = async (p, body) => {
  const r = await fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j;
};
/** A job's log lines and its result (the aft-cli/1 document). */
function follow(job, { onLine, onDone }) {
  const es = new EventSource(`/api/jobs/${job.id}/events`);
  es.addEventListener('line', e => onLine?.(JSON.parse(e.data).replace(/^\d\d:\d\d:\d\d /, '').trim()));
  es.addEventListener('done', e => { es.close(); onDone?.(JSON.parse(e.data)); });
}
const doctorChecks = () => new Promise(res => post('/api/jobs', { args: ['doctor'] })
  .then(job => follow(job, { onDone: r => res(r.data?.checks ?? null) })).catch(() => res(null)));
let desktop = null;
const isDesktop = async () => (desktop ??= await fetch('/api/info').then(r => r.json()).then(i => !!i.desktop).catch(() => false));

/**
 * Doctor's checks, as people read them. need: blocks making videos. install: what INSTALL IT runs (aft setup <item>).
 * fix: what to do, or { desktop, other } when the desktop app and a checkout differ. hide: not worth a row.
 */
const ITEMS = [
  { key: 'node', re: /^Node\.js/, title: 'Node.js 22 or newer', need: true, what: 'Runs the tool itself.',
    fix: { desktop: 'It comes with the app: reinstall AutoFeatureTour.', other: 'Run install.cmd again (it installs Node.js 22), then reopen this window.' } },
  { key: 'npm', re: /^npm packages/, title: "The tool's own files", need: true, what: 'Playwright and the other parts the tool is made of.',
    fix: { desktop: 'Reinstall AutoFeatureTour.', other: 'Run install.cmd again.' } },
  { key: 'browser', re: /^Playwright Chromium/, title: 'Recording browser (Chromium)', need: true, install: 'browser',
    what: 'The browser that clicks through your app while it is filmed.', fix: 'Press INSTALL IT: a download of about 150 MB from Playwright.' },
  { key: 'edge', re: /^Microsoft Edge/, title: 'Microsoft Edge', need: true, what: 'This app records with the Edge on this computer.',
    fix: 'Install Microsoft Edge, then press CHECK AGAIN.' },
  { key: 'ffmpeg', re: /^ffmpeg|^ffprobe/, title: 'Video tool (ffmpeg)', need: true, install: 'ffmpeg',
    what: 'Puts the recording, the voice and the captions together into the video.',
    fix: { desktop: 'Press INSTALL IT: a download of about 120 MB (gyan.dev, else GitHub).', other: 'Press INSTALL IT (about 120 MB), or: winget install Gyan.FFmpeg' } },
  { key: 'voice', re: /^Speech: Windows SAPI|^Speech(?!: Piper)/, title: 'Narrator voice', need: false, what: 'Reads the narration aloud.',
    fix: 'Without one, videos are silent with the narration as captions. To add one: Windows Settings › Time & language › Speech.' },
  { key: 'piper', re: /^Speech: Piper/, title: 'Piper voices', need: false, optional: true, what: 'Free neural voices, only for --speech piper.',
    fix: 'Only if you want them: in a terminal, aft voices --install-piper (needs Python 3.9+).' },
  { key: 'claude', re: /^claude CLI/, title: 'AI helper (Claude Code)', need: false, what: 'Drafts scenes from a user story (GENERATE).',
    fix: 'Only needed for GENERATE: install Claude Code, then sign in.' },
  { key: 'claudeAuth', re: /^claude signed in/, title: 'AI helper signed in', need: false, what: 'GENERATE uses your Claude sign-in.',
    fix: 'Open a terminal and run  claude auth login' },
  { key: 'platforms', re: /^platforms$/, hide: true },
];

/** Checks → one row per item (ffmpeg + ffprobe are one download: one row). Only the machine's own checks. */
function rows(checks, onDesktop) {
  const out = new Map();
  for (const c of checks.filter(c => (c.group ?? 'engine') === 'engine')) {
    const it = ITEMS.find(i => i.re.test(c.name)) ?? { key: c.name, title: c.name, need: !!c.required, fix: c.fix ?? '' };
    if (it.hide) continue;
    const r = out.get(it.key) ?? { ...it, ok: true, details: [], fix: typeof it.fix === 'object' ? it.fix[onDesktop ? 'desktop' : 'other'] : it.fix };
    r.ok &&= c.ok;
    if (c.detail) r.details.push(c.detail);
    out.set(it.key, r);
  }
  return [...out.values()];
}

/** The start page's banner: what's missing, briefly, and the way to the Setup page. Cached for this tab. */
export async function setupBanner(box, { force = false } = {}) {
  let checks = null;
  try { if (!force) checks = JSON.parse(sessionStorage.getItem('aft-setup') ?? 'null'); } catch {}
  if (!checks) {
    box.innerHTML = '<p class="hint">Checking this computer…</p>';
    checks = await doctorChecks();
    if (!checks) { box.innerHTML = ''; return; }
    sessionStorage.setItem('aft-setup', JSON.stringify(checks));
  }
  if (!box.isConnected) return;
  const onDesktop = await isDesktop();
  const missing = rows(checks, onDesktop).filter(r => !r.ok && !r.optional);
  if (!missing.length) { box.innerHTML = ''; return; }
  const blocking = missing.filter(r => r.need);
  // the desktop app's first start (nothing set up yet): straight to the Setup page, once per window
  if (blocking.length && onDesktop && !sessionStorage.getItem('aft-setup-opened')) {
    sessionStorage.setItem('aft-setup-opened', '1');
    location.hash = '#/setup';
    return;
  }
  box.innerHTML = `<div class="verdict ${blocking.length ? 'bad' : 'wait'} setup">${blocking.length
    ? `✘ This computer needs ${blocking.length === 1 ? 'one more thing' : `${blocking.length} more things`} before it can make videos` : 'ℹ Good to know'}
    <ul>${missing.map(r => `<li><b>${esc(r.title)}</b>: ${esc(r.fix)}</li>`).join('')}</ul>
    <div class="actions tight"><a class="chunky small ${blocking.length ? 'c-orange' : 'c-gray'}" href="#/setup">🔧 ${blocking.length ? 'SET UP THIS COMPUTER' : 'SEE THE DETAILS'}</a></div></div>`;
}

/** #/setup: every check, with what it's for and how to fix it; INSTALL IT / INSTALL EVERYTHING run aft setup. */
export async function setupPage($app) {
  const onDesktop = await isDesktop();
  const info = await fetch('/api/info').then(r => r.json()).catch(() => ({}));
  const failures = new Map();   // item → the last failed install's { message, hint, detail, lines }
  let busy = null;

  async function check() {
    $app.innerHTML = '<div class="page-title">Set up this computer</div><div class="verdict wait">⏳ Checking this computer…<small>A few seconds: it looks for the browser, the video tool and the voices.</small></div>';
    const checks = await doctorChecks();
    if (!$app.isConnected) return;
    if (!checks) { $app.innerHTML = '<div class="page-title">Set up this computer</div><div class="verdict bad">✘ The check itself failed<small>See ☰ › Jobs for its log.</small></div>'; return; }
    sessionStorage.setItem('aft-setup', JSON.stringify(checks));
    draw(checks);
  }

  function rowHtml(r) {
    const st = r.ok ? 'ok' : r.need ? 'bad' : 'warn';
    const f = failures.get(r.install);
    return `<div class="setup-row ${st}" data-key="${esc(r.key)}">
      <div class="st">${r.ok ? '✔' : r.need ? '✘' : '△'}</div>
      <div class="body"><b>${esc(r.title)}</b> <span class="hint">${esc(r.what ?? '')}</span>
        ${r.ok ? `<div class="detail">${esc(r.details[0] ?? 'ready')}</div>` : `<div class="fix">${esc(r.fix)}</div>`}
        <div class="progress" data-progress="${esc(r.install ?? '')}"></div>
        ${f ? `<div class="setup-error"><b>The install didn't work.</b> ${esc(f.hint ?? f.message)}
          <details><summary>what happened</summary><pre>${esc([f.message, f.detail, ...f.lines.slice(-12)].filter(Boolean).join('\n'))}</pre></details></div>` : ''}
      </div>
      <div class="act">${!r.ok && r.install ? `<button class="chunky small c-orange" data-install="${esc(r.install)}" ${busy ? 'disabled' : ''}>${f ? '↻ TRY AGAIN' : '⬇ INSTALL IT'}</button>` : ''}</div></div>`;
  }

  function draw(checks) {
    const all = rows(checks, onDesktop);
    const need = all.filter(r => r.need), nice = all.filter(r => !r.need);
    const blocking = need.filter(r => !r.ok), installable = blocking.filter(r => r.install);
    $app.innerHTML = `<div class="page-title">Set up this computer</div>
      ${blocking.length
        ? `<div class="verdict bad">✘ ${blocking.length === 1 ? 'One thing' : `${blocking.length} things`} to set up before this computer can make videos
            <small>${installable.length === blocking.length ? 'Each has an INSTALL IT button: nothing is installed for the whole computer, only for this tool.' : 'The rows below say what to do.'}</small></div>`
        : '<div class="verdict ok">✔ This computer is ready to make videos<small>Anything under "Good to know" is optional.</small></div>'}
      <div class="actions tight">
        ${installable.length > 1 ? `<button class="chunky small c-green" data-all ${busy ? 'disabled' : ''}>⬇ INSTALL EVERYTHING</button>` : ''}
        <button class="chunky small c-gray" data-again ${busy ? 'disabled' : ''}>↻ CHECK AGAIN</button>
        ${blocking.length ? '' : '<a class="chunky small c-blue" href="#/">➜ TO MY SCRIPTS</a>'}</div>
      <div class="group-title">Needed to make videos</div><div class="setup-list">${need.map(rowHtml).join('')}</div>
      <div class="group-title">Good to know</div><div class="setup-list">${nice.map(rowHtml).join('')}</div>
      <details class="raw"><summary>technical details</summary>
        <p class="hint">Data folder: <code>${esc(info.root ?? '?')}</code>${info.checkout && info.checkout !== info.root ? ` · tool: <code>${esc(info.checkout)}</code>` : ''}</p>
        <table>${checks.map(c => `<tr><td>${c.ok ? '✔' : c.required ? '✘' : '△'}</td><td>${esc(c.name)}</td><td class="muted">${esc(c.detail ?? '')}${!c.ok && c.fix ? ` · fix: <code>${esc(c.fix)}</code>` : ''}</td></tr>`).join('')}</table></details>`;
    $app.querySelector('[data-again]').onclick = () => check();
    $app.querySelectorAll('[data-install]').forEach(b => (b.onclick = () => installAll([b.dataset.install], checks)));
    $app.querySelector('[data-all]')?.addEventListener('click', () => installAll(installable.map(r => r.install), checks));
  }

  function install(item) {
    return new Promise(res => {
      const lines = [];
      const show = text => { const el = $app.querySelector(`[data-progress="${item}"]`); if (el) el.textContent = text; };
      show('⏳ starting…');
      post(`/api/setup/${item}`).then(job => follow(job, {
        onLine: l => {
          if (!l) return;
          // Playwright draws a text progress bar: |■■■■      | 50% of 170.2 MiB
          const bar = /(\d+)% of ([\d.]+ \w+)/.exec(l);
          if (bar && /[■|]/.test(l)) return show(`⏳ downloading: ${bar[1]}% of ${bar[2]}`);
          lines.push(l); show(`⏳ ${l.length > 160 ? `${l.slice(0, 157)}…` : l}`);
        },
        onDone: r => {
          if (r.ok) failures.delete(item);
          else failures.set(item, { message: r.error?.message ?? `exit ${r.exitCode}`, hint: r.data?.hint, detail: r.data?.detail, lines });
          res(r.ok);
        },
      })).catch(e => { failures.set(item, { message: e.message, lines }); res(false); });
    });
  }

  async function installAll(items, checks) {
    busy = items;
    draw(checks);   // every button disabled while it runs
    for (const item of items) {
      $app.querySelectorAll('[data-install]').forEach(b => { if (b.dataset.install === item) b.textContent = '⏳ INSTALLING…'; });
      await install(item);
    }
    busy = null;
    await check();
  }

  await check();
}

/** Test data runs created and never undid (a run cut short, a failed undo): one banner, one button (aft cleanup <run>). */
export async function leftoverBanner(box, { api, runJob }) {
  const c = await api('/api/cleanup-summary').catch(() => null);
  if (!box.isConnected) return;
  if (!c?.items) { box.innerHTML = ''; return; }
  const n = c.items, runs = c.runs.length;
  box.innerHTML = `<div class="verdict wait">🧹 ${n} piece${n === 1 ? '' : 's'} of test data ${n === 1 ? 'was' : 'were'} left behind by ${runs} earlier run${runs === 1 ? '' : 's'}
    <small>A run was stopped, or its clean-up failed. CLEAN UP NOW removes what those runs created in the app.</small>
    <div class="actions tight"><button class="chunky small c-orange" data-clean>🧹 CLEAN UP NOW</button></div><small data-msg></small></div>`;
  box.querySelector('[data-clean]').onclick = async e => {
    e.target.disabled = true; e.target.textContent = '⏳ CLEANING UP…';
    let failed = 0;
    for (const r of c.runs)
      await new Promise(res => runJob(['cleanup', `out/${r.id}`], { onDone: x => { if (!x.ok) failed++; res(); } }).catch(() => { failed++; res(); }));
    if (failed) {
      const apps = [...new Set(c.runs.map(r => r.id.split('/')[0]))].join(', ');
      box.querySelector('[data-msg]').textContent = `${failed} run(s) couldn't be cleaned up; the details are under ☰ › Platforms (${apps}).`;
      e.target.disabled = false; e.target.textContent = '🧹 TRY AGAIN';
    } else leftoverBanner(box, { api, runJob });
  };
}

/** Does this address look like a live site? (not localhost, a private IP, or a name with test/qa/dev/…) */
export function looksLive(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(host) || /\.(local|localhost|test|internal)$/.test(host)) return false;
  return !/(^|[.-])(test|testing|qa|dev|develop|staging|stage|stg|uat|sandbox|demo|preprod|sit|int)\d*([.-]|$)/.test(host);
}
