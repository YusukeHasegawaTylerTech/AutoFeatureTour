// The start page's "ticket or story → video" box (aft make): one field for a ticket key, a link or the story's text,
// an optional app address, MAKE VIDEO; then the phase in plain words (from <run>/make.json, polled every 2 s) and a
// result card: the video, the verdict, what it assumed, or what stopped it. No CLI words and no JSON on screen.

const PHASE = {
  intake: () => 'Reading the ticket',
  platform: () => 'Finding the app',
  login: () => 'Signing in',
  exploring: m => (m.turn ? `Exploring the app: look ${m.turn}` : 'Exploring the app'),
  repairing: m => (m.round ? `Fixing steps: round ${m.round} of ${m.rounds ?? m.round}` : 'Fixing steps'),
  recording: () => 'Recording',
  publishing: () => 'Posting to the ticket',
  done: () => 'Done',
  blocked: () => 'Stopped',
  failed: () => 'Stopped',
};
const VERDICT = {
  passed: ['ok', '✔ Every check passed'],
  'passed-with-issues': ['warn', '✔ Passed, with known issues worked around'],
  'needs-review': ['warn', '△ Made: some results need a look'],
  failed: ['bad', '✘ A check failed'],
  'failed-app-issue': ['bad', '✘ Failed: a known app issue'],
};
const CLASS = {
  criterion: 'The app didn’t do what the story asks',
  app: 'The app showed an error',
  script: 'A step couldn’t be done, even after trying to fix it',
  blocked: 'It needs a person to decide something',
};

// Kept across re-renders of the start page: a job keeps running while the page redraws.
const S = { ref: '', app: '', publish: false, job: null, es: null, runDir: null, run: null, make: null, lines: [], done: null, error: null, timer: null, logOpen: false };
let el = null;

/** A ticket key or a link stays a ref; anything with a line break (or long prose) is the story's text. */
export function makeArgs({ ref, app, publish }) {
  const t = String(ref ?? '').trim();
  const single = !/\r?\n/.test(t) && (/^[A-Z][A-Z0-9]+-\d+$/.test(t) || /^https?:\/\/\S+$/.test(t) || !/\s/.test(t));
  const args = ['make', ...(single ? [t] : ['--text', t])];
  if (String(app ?? '').trim()) args.push('--app', String(app).trim());
  if (publish) args.push('--publish');
  return args;
}

/** "out/<name>/<run>/x/y.mp4" (or an absolute path inside out/) → its /api/file URL; null outside out/. */
const outUrl = (fileUrl, p) => {
  const m = /(?:^|\/)out\/([^/]+\/[^/]+)\/(.+)$/.exec(String(p ?? '').replace(/\\/g, '/'));
  return m ? fileUrl(m[1], m[2]) : null;
};

export function makeBox({ h, api, send, fileUrl, render }) {
  el = document.createElement('div');
  el.className = 'make-box';
  draw({ h, fileUrl });
  wire({ h, api, send, fileUrl, render });
  return el;
}

function phaseText(m) {
  const f = PHASE[m?.phase];
  return f ? f(m) : 'Getting started';
}

function draw({ h, fileUrl }) {
  if (!el) return;
  const busy = S.job && !S.done;
  const m = S.make;
  const res = m?.result ?? null;
  let body = '';
  if (busy) body = `<div class="verdict wait">⏳ ${h(phaseText(m))}…<small>${h(m?.message ?? (m?.story?.title ? `“${m.story.title}”` : 'This takes a few minutes. You can leave this page open.'))}</small></div>
      <button class="chunky small c-gray" id="make-stop">■ STOP</button>`;
  else if (S.error) body = `<div class="verdict bad">✘ ${h(S.error)}</div>`;
  if (res) body += resultCard({ h, fileUrl }, m, res);
  else if (S.done && !busy && !S.error) body += `<div class="verdict bad">✘ It stopped before making a video.<small>${h(plainError(S.done))}</small></div>`;
  const log = S.lines.length ? `<details class="make-log" ${S.logOpen ? 'open' : ''}><summary>Details</summary><pre>${h(S.lines.slice(-200).join('\n'))}</pre></details>` : '';
  el.innerHTML = `<div class="make-card">
      <div class="make-title">🎬 Make a video from a ticket or a story</div>
      <label class="make-field">Ticket or story
        <textarea id="make-ref" rows="2" placeholder="A ticket number (ABC-123), a link to it, or paste the story" ${busy ? 'disabled' : ''}>${h(S.ref)}</textarea></label>
      <label class="make-field">App address <span class="hint">(optional)</span>
        <input id="make-app" type="url" placeholder="http://localhost:3000/" value="${h(S.app)}" ${busy ? 'disabled' : ''}></label>
      <label class="make-check"><input id="make-publish" type="checkbox" ${S.publish ? 'checked' : ''} ${busy ? 'disabled' : ''}> Post the result to the ticket</label>
      <div class="actions tight"><button class="chunky mid c-green" id="make-go" ${busy ? 'disabled' : ''}><span class="icon">🎬</span>MAKE VIDEO</button></div>
      <div id="make-status">${body}</div>${log}</div>`;
}

function plainError(r) {
  const msg = String(r?.error?.message ?? r?.error ?? '');
  return msg.replace(/^[A-Z]+( failure)?:\s*/, '').split('\n')[0].slice(0, 300) || 'See the run page for what happened.';
}

function resultCard({ h, fileUrl }, m, res) {
  const runLink = m.run ? `<a class="chunky small c-blue" href="#/run/${m.run.split('/').map(encodeURIComponent).join('/')}">OPEN THE RUN</a>` : '';
  const video = outUrl(fileUrl, res.video);
  const verdict = typeof res.verdict === 'string' ? res.verdict : res.verdict?.verdict;
  const [tone, label] = VERDICT[verdict] ?? (res.state === 'passed' ? VERDICT.passed : ['bad', '✘ Stopped']);
  const vlabel = typeof res.verdict === 'object' && res.verdict?.label ? res.verdict.label : label;
  const assumptions = (res.assumptions ?? []).filter(a => a?.text);
  const assumed = assumptions.length ? `<div class="make-sub">What it assumed</div><ul class="make-assumed">
      ${assumptions.map(a => `<li>${h(a.text)} <span class="arrow">→</span> <b>${h(typeof a.answer === 'string' ? a.answer : String(a.answer ?? ''))}</b></li>`).join('')}</ul>` : '';
  const b = res.blocker;
  const shot = b ? outUrl(fileUrl, b.screenshot) : null;
  const blocker = b ? `<div class="verdict bad">✘ ${h(CLASS[b.class] ?? 'It couldn’t finish')}
      <small>${[b.scene ? `Scene ${String(b.scene).replace(/^scene-0*/, '')}` : '', b.step && b.step !== '-' ? `step ${b.step}` : ''].filter(Boolean).map(h).join(', ')}${b.scene ? ': ' : ''}${h(String(b.error ?? b.reason ?? '').split('\n')[0].slice(0, 300))}</small></div>
      ${shot ? `<img class="make-shot" src="${shot}" alt="The screen when it stopped" onerror="this.remove()">` : ''}` : '';
  const published = res.published?.url ? `<p class="hint">Posted to the ticket: <a href="${h(res.published.url)}" target="_blank" rel="noopener">see the comment</a></p>` : '';
  return `<div class="make-result">
      ${res.state === 'passed' || !b ? `<div class="verdict ${tone === 'warn' ? 'wait' : tone}">${h(vlabel)}${m.story?.title ? `<small>${h(m.story.id ? `${m.story.id}: ` : '')}${h(m.story.title)}</small>` : ''}</div>` : ''}
      ${blocker}
      ${video ? `<video controls preload="metadata" src="${video}"></video>` : ''}
      ${assumed}${published}
      <div class="actions tight">${runLink}</div></div>`;
}

function wire(deps) {
  const { send } = deps;
  const $ = s => el.querySelector(s);
  $('#make-ref').oninput = e => (S.ref = e.target.value);
  $('#make-app').oninput = e => (S.app = e.target.value);
  $('#make-publish').onchange = e => (S.publish = e.target.checked);
  const stop = $('#make-stop');
  if (stop) stop.onclick = () => { if (S.job) send('POST', `/api/jobs/${S.job}/stop`, {}).catch(() => {}); stop.disabled = true; };
  $('#make-go').onclick = async () => {
    if (!S.ref.trim()) { S.error = 'Type a ticket number, paste a link to it, or paste the story.'; redraw(deps); return; }
    Object.assign(S, { job: null, runDir: null, run: null, make: null, lines: [], done: null, error: null });
    S.es?.close(); clearInterval(S.timer);
    let job;
    try { job = await send('POST', '/api/jobs', { args: makeArgs(S) }); }
    catch (e) { S.error = e.message; redraw(deps); return; }
    S.job = job.id;
    redraw(deps);
    const es = S.es = new EventSource(`/api/jobs/${job.id}/events`);
    es.addEventListener('line', e => {
      const line = JSON.parse(e.data).replace(/^\d\d:\d\d:\d\d /, '');
      S.lines.push(line);
      const rf = /make: run folder (.+?)\s*$/.exec(line);
      if (rf && !S.runDir) { S.runDir = rf[1]; poll(deps); S.timer = setInterval(() => poll(deps), 2000); }
      const log = el?.querySelector('.make-log pre');
      if (log) log.textContent = S.lines.slice(-200).join('\n');
      else if (S.lines.length === 1) redraw(deps);
    });
    es.addEventListener('done', async e => {
      es.close();
      S.done = JSON.parse(e.data);
      clearInterval(S.timer);
      if (S.runDir) await poll(deps);
      redraw(deps);
    });
  };
  const log = $('.make-log');
  if (log) log.ontoggle = () => (S.logOpen = log.open);
}

async function poll(deps) {
  if (!S.runDir) return;
  try {
    const m = await deps.api(`/api/make?run=${encodeURIComponent(S.runDir)}`);
    const changed = JSON.stringify(m) !== JSON.stringify(S.make);
    S.make = m;
    if (changed) redraw(deps);
  } catch { /* not written yet */ }
}

function redraw(deps) {
  if (!el?.isConnected && el) return;   // the page moved on; the state stays for the next visit
  draw(deps);
  wire(deps);
}
