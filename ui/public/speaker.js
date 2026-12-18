// The speaker and the audience of a video: a "Who is it for?" chip row (aft … --audience), a voice picker with a ▶
// sample (POST /api/voices/try), a speaking-rate slider and the speech provider. Used on a script's page (CHECK IT /
// MAKE VIDEO, several audiences: one video each) and in ☰ › Tours (one at a time). Remembered per tour in this browser.
// Nothing here touches the DOM until mountSpeaker is called, so speakerArgs can be imported in a Node test.

const h = (s = '') => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The built-in audiences, in chip order, with the short chip label (src/audiences.mjs has the full presets). */
export const BUILTIN_CHIPS = [['marketing', 'Marketing'], ['sales', 'Sales'], ['engineering', 'Engineering'], ['training', 'Training'], ['support', 'Support'], ['exec', 'Exec']];

/** The CLI arguments for a speaker state: --voice, --rate, --speech, each only when set. The audience is not one of them. */
export function speakerArgs(state = {}) {
  const { voice, rate, speech } = state ?? {};
  return [...(voice ? ['--voice', String(voice)] : []), ...(rate != null && rate !== '' && Number.isFinite(Number(rate)) ? ['--rate', String(Number(rate))] : []),
    ...(speech ? ['--speech', String(speech)] : [])];
}

/** localStorage key of a tour's speaker choices (`*` for no tour: the ☰ › Tours toolbar). */
export const speakerKey = tourPath => `aft.speaker:${tourPath || '*'}`;

/** A stored state, cleaned up: { audiences: string[], voice: string, rate: number|null, speech: string }. */
export function normalizeState(s) {
  const o = s && typeof s === 'object' ? s : {};
  const rate = o.rate == null || o.rate === '' || !Number.isFinite(Number(o.rate)) ? null : Math.max(-10, Math.min(10, Math.round(Number(o.rate))));
  return { audiences: Array.isArray(o.audiences) ? [...new Set(o.audiences.filter(a => typeof a === 'string' && /^[a-z][a-z0-9-]*$/.test(a) && a !== 'default'))] : [],
    voice: typeof o.voice === 'string' ? o.voice : '', rate, speech: ['sapi', 'piper', 'silent'].includes(o.speech) ? o.speech : '' };
}

const loadState = key => { try { return normalizeState(JSON.parse(localStorage.getItem(key))); } catch { return normalizeState(null); } };
const saveState = (key, s) => { try { localStorage.setItem(key, JSON.stringify(s)); } catch { /* private mode: not remembered */ } };

/**
 * Mounts the speaker controls in el. tourPath: the tour (its platform's and its own audiences, and where the choices
 * are remembered); api: the page's JSON fetch helper; multi: several audiences at once (one video each); compact: one
 * toolbar line. onChange(state) after every change. Returns { args(), audiences(), label(name), state() }.
 */
export async function mountSpeaker(el, { tourPath = null, api, multi = true, compact = false, onChange } = {}) {
  const key = speakerKey(tourPath);
  const state = loadState(key);
  const [aud, vs] = await Promise.all([
    (tourPath ? api(`/api/audiences?path=${encodeURIComponent(tourPath)}`).catch(() => null) : Promise.resolve(null))
      .then(r => r ?? api('/api/audiences').catch(() => ({ audiences: [] }))),
    api('/api/voices').catch(() => ({ voices: [], piper: [] }))]);
  const known = aud?.audiences ?? [];
  const builtinNames = new Set(BUILTIN_CHIPS.map(c => c[0]));
  const chips = [...BUILTIN_CHIPS, ...known.filter(a => !builtinNames.has(a.name)).map(a => [a.name, a.label ?? a.name])];
  const info = name => known.find(a => a.name === name);
  const label = name => chips.find(c => c[0] === name)?.[1] ?? name;
  // forget audiences this tour no longer has
  state.audiences = state.audiences.filter(a => chips.some(c => c[0] === a));
  if (!multi) state.audiences = state.audiences.slice(0, 1);
  let note = '';
  let player = null;

  const voiceList = () => (state.speech === 'piper' ? vs.piper : vs.voices) ?? [];
  const changed = () => { saveState(key, state); draw(); onChange?.({ ...state, audiences: [...state.audiences] }); };

  function draw() {
    const list = voiceList();
    const voices = state.voice && !list.includes(state.voice) ? [state.voice, ...list] : list;
    const picked = state.audiences;
    const tone = picked.length === 1 ? info(picked[0])?.tone : null;
    el.innerHTML = `<div class="speaker ${compact ? 'compact' : 'card'}">
      <div class="speaker-row"><span class="speaker-q">Who is it for?</span>
        <span class="chips" role="group" aria-label="Who is it for?">
          <button type="button" class="chip ${picked.length ? '' : 'on'}" data-aud="default" aria-pressed="${!picked.length}" title="The script's own narration">Default</button>
          ${chips.map(([n, l]) => `<button type="button" class="chip ${picked.includes(n) ? 'on' : ''}" data-aud="${h(n)}" aria-pressed="${picked.includes(n)}"
            title="${h(info(n)?.tone ?? '')}">${h(l)}</button>`).join('')}</span>
        ${multi && picked.length > 1 ? `<span class="hint">${picked.length} videos, one for each</span>` : ''}</div>
      ${tone && !compact ? `<div class="hint speaker-tone">${h(label(picked[0]))}: ${h(tone)}</div>` : ''}
      <div class="speaker-row">
        <label>Voice <select data-sp="voice"><option value="">${state.speech === 'piper' ? 'default Piper voice' : "the script's voice"}</option>
          ${voices.map(v => `<option ${v === state.voice ? 'selected' : ''}>${h(v)}</option>`).join('')}</select></label>
        <button type="button" class="play" data-sp="play" title="Hear a sample of this voice${picked.length ? ` for ${h(label(picked[0]))}` : ''}" aria-label="Play a sample">▶</button>
        <label title="Speaking rate, -10 (slow) to 10 (fast)">Rate <input type="range" min="-10" max="10" step="1" data-sp="rate" value="${state.rate ?? 0}" class="${state.rate == null ? 'unset' : ''}">
          <span class="rate-val">${state.rate == null ? "script's rate" : state.rate > 0 ? `+${state.rate}` : state.rate}</span></label>
        ${state.rate != null ? '<button type="button" class="linkish" data-sp="rate-reset" title="Use the script\'s own rate">script\'s rate</button>' : ''}
        <label>Speech <select data-sp="speech"><option value="">default</option>${vs.piper?.length || state.speech === 'piper' ? `<option ${state.speech === 'piper' ? 'selected' : ''}>piper</option>` : ''}
          <option ${state.speech === 'silent' ? 'selected' : ''}>silent</option></select></label>
        <span class="speaker-note">${h(note)}</span></div></div>`;
    el.querySelectorAll('[data-aud]').forEach(b => (b.onclick = () => {
      const n = b.dataset.aud;
      if (n === 'default') state.audiences = [];
      else if (!multi) state.audiences = state.audiences[0] === n ? [] : [n];
      else state.audiences = state.audiences.includes(n) ? state.audiences.filter(a => a !== n) : [...state.audiences, n];
      changed();
    }));
    const $ = k => el.querySelector(`[data-sp="${k}"]`);
    $('voice').onchange = e => { state.voice = e.target.value; changed(); };
    $('rate').oninput = e => { state.rate = Number(e.target.value); el.querySelector('.rate-val').textContent = state.rate > 0 ? `+${state.rate}` : String(state.rate); e.target.classList.remove('unset'); };
    $('rate').onchange = () => changed();
    $('rate-reset')?.addEventListener('click', () => { state.rate = null; changed(); });
    $('speech').onchange = e => { state.speech = e.target.value; if (state.voice && !voiceList().includes(state.voice)) state.voice = ''; changed(); };
    $('play').onclick = play;
  }

  async function play() {
    const btn = el.querySelector('[data-sp="play"]');
    player?.pause();
    btn.disabled = true; note = 'making a sample…'; el.querySelector('.speaker-note').textContent = note;
    try {
      const r = await fetch('/api/voices/try', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        ...(state.voice ? { voice: state.voice } : {}), ...(state.rate != null ? { rate: state.rate } : {}), ...(state.speech ? { speech: state.speech } : {}),
        ...(state.audiences[0] ? { audience: state.audiences[0] } : {}) }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText);
      const url = URL.createObjectURL(await r.blob());
      player = new Audio(url);
      player.onended = () => URL.revokeObjectURL(url);
      await player.play();
      note = '';
    } catch (e) { note = `✘ ${e.message}`; }
    const n = el.querySelector('.speaker-note'); if (n) n.textContent = note;
    const b = el.querySelector('[data-sp="play"]'); if (b) b.disabled = false;
  }

  draw();
  return {
    args: () => speakerArgs(state),
    audiences: () => [...state.audiences],
    label,
    state: () => ({ ...state, audiences: [...state.audiences] }),
  };
}
