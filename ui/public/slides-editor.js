// The tour editor's Slides panel: the tour's scenes (slides editable, recorded scenes greyed out), reordered with ↑ ↓
// or by dragging; a gallery of slide templates (GET /api/slide-templates, a thumbnail each from POST /api/slide-preview)
// that inserts a scene after the selected one; the selected slide's fields as a form built from the tour schema
// (form.js); images dropped or picked (POST /api/slide-image, saved beside the tour under images/); annotations drawn
// on an image with the mouse (box, arrow, numbered marker: fractions of the image); and a live preview of the slide
// with its fit warnings and the narration it will say. Like form.js it edits the parsed document in place and hands
// the whole of it back through onChange(doc) after every edit; the raw text stays the source of truth.
import { mountSchemaForm } from './form.js';

const h = (s = '') => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const api = async (p, opts) => {
  const r = await fetch(p, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j;
};
const post = (p, b) => api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });

const STYLES = ['box', 'arrow', 'marker'];
const IMAGE_TYPES = /\.(png|jpe?g|gif|webp|svg)$/i;
// Templates whose image a new scene starts with (filled in during the run, or replaced by a dropped file).
const STARTER_IMAGES = { screenshot: 'image', 'before-after': 'images', gallery: 'images' };
const PREVIEW_DELAY = 600;

let templatesOnce = null;                 // GET /api/slide-templates, once per page
const thumbs = new Map();                 // `${tour path}|${template}` → Promise<data URL | null>
let thumbChain = Promise.resolve();       // thumbnails one at a time, so a Preview never waits behind all ten

const round = n => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const fileOf = spec => (typeof spec === 'string' ? spec : isObj(spec) ? spec.file ?? null : null);
const emptyCapture = spec => isObj(spec) && isObj(spec.capture) && !Object.keys(spec.capture).length && !spec.file && spec.still == null;
const kindOf = spec => (fileOf(spec) ? 'file' : isObj(spec) && spec.capture ? 'capture' : isObj(spec) && spec.still != null ? 'still' : '?');

/** A new scene for a template: { title, slide: { template, …starter fields } }, as listTemplates describes it. */
export function starterScene(t) {
  if (isObj(t.starter)) return structuredClone(t.starter);
  const slide = { template: t.name };
  const names = new Set((t.fields ?? []).filter(f => f.required).map(f => f.name));
  if (STARTER_IMAGES[t.name]) names.add(STARTER_IMAGES[t.name]);
  if (names.has('image')) slide.image = { capture: {} };
  else if (names.has('images')) slide.images = [{ capture: {} }, { capture: {} }];
  return { title: t.title ?? t.name, slide };
}

/** Mounts the panel in box. Returns { redraw(doc), destroy() }. */
export function mountSlidesEditor(box, { doc, path, schema, common, onChange }) {
  const slideSchema = schema?.properties?.scenes?.items?.properties?.slide;
  let sel = null, templates = [], form = null, timer = null, seq = 0, dead = false;

  const scenes = () => (Array.isArray(doc.scenes) ? doc.scenes : (doc.scenes = []));
  const isSlide = s => !!s?.slide;
  const takesMany = name => { const f = templates.find(t => t.name === name)?.fields ?? []; return STARTER_IMAGES[name] === 'images' || (f.some(x => x.name === 'images') && !f.some(x => x.name === 'image')); };

  box.innerHTML = `<div class="se">
    <div class="se-side">
      <h3>Scenes</h3><div class="se-scenes"></div>
      <h3>Add a slide</h3><p class="muted se-hint">Inserted after the selected scene.</p><div class="se-gallery"><span class="muted">loading templates…</span></div>
    </div>
    <div class="se-main"></div>
  </div>`;
  const $list = box.querySelector('.se-scenes'), $gallery = box.querySelector('.se-gallery'), $main = box.querySelector('.se-main');

  function changed({ list = true } = {}) {
    onChange(doc);
    if (list) drawList();
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if (sel == null) return;
    timer = setTimeout(preview, PREVIEW_DELAY);
  }

  // ---- the scene list ----
  function drawList() {
    const ss = scenes();
    $list.innerHTML = ss.map((s, i) => {
      const kind = isSlide(s) ? (s.slide?.template ?? 'slide') : s.camera === false ? 'off camera' : 'browser';
      return `<div class="se-scene ${isSlide(s) ? '' : 'se-off'} ${sel === i ? 'on' : ''}" draggable="true" data-i="${i}" title="${isSlide(s) ? 'Edit this slide' : 'A recorded scene: edit it in the raw text'}">
        <span class="se-num">${i + 1}</span><span class="se-title">${h(s.title ?? s.slide?.heading ?? s.id ?? '')}</span><span class="badge">${h(kind)}</span>
        <span class="se-acts"><button class="se-up" data-i="${i}" title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button><button class="se-down" data-i="${i}" title="Move down" ${i === ss.length - 1 ? 'disabled' : ''}>↓</button>${isSlide(s) ? `<button class="se-del" data-i="${i}" title="Remove this slide">✕</button>` : ''}</span></div>`;
    }).join('') || '<span class="muted">no scenes yet: add a slide below</span>';
    $list.querySelectorAll('.se-scene').forEach(row => {
      const i = Number(row.dataset.i);
      row.onclick = e => { if (e.target.closest('button')) return; if (isSlide(scenes()[i])) select(i); };
      row.ondragstart = e => { e.dataTransfer.setData('text/x-aft-scene', String(i)); e.dataTransfer.effectAllowed = 'move'; row.classList.add('dragging'); };
      row.ondragend = () => row.classList.remove('dragging');
      row.ondragover = e => { if ([...e.dataTransfer.types].includes('text/x-aft-scene')) { e.preventDefault(); row.classList.add('over'); } };
      row.ondragleave = () => row.classList.remove('over');
      row.ondrop = e => {
        const from = e.dataTransfer.getData('text/x-aft-scene');
        row.classList.remove('over');
        if (from === '') return;
        e.preventDefault();
        move(Number(from), i);
      };
    });
    $list.querySelectorAll('.se-up').forEach(b => (b.onclick = () => move(Number(b.dataset.i), Number(b.dataset.i) - 1)));
    $list.querySelectorAll('.se-down').forEach(b => (b.onclick = () => move(Number(b.dataset.i), Number(b.dataset.i) + 1)));
    $list.querySelectorAll('.se-del').forEach(b => (b.onclick = () => {
      const i = Number(b.dataset.i);
      scenes().splice(i, 1);
      if (sel === i) sel = null; else if (sel > i) sel--;
      changed(); drawMain();
    }));
  }
  function move(from, to) {
    const ss = scenes();
    if (from === to || from < 0 || to < 0 || from >= ss.length || to >= ss.length) return;
    const picked = sel == null ? null : ss[sel];
    const [s] = ss.splice(from, 1);
    ss.splice(to, 0, s);
    if (picked) sel = ss.indexOf(picked);
    changed(); drawMain();
  }
  function select(i) {
    sel = i;
    const s = scenes()[i];
    if (s && !isObj(s.slide)) s.slide = {};   // "slide": true is an empty slide
    drawList(); drawMain(); preview();
  }

  // ---- the template gallery ----
  async function drawGallery() {
    try { templates = (await (templatesOnce ??= api('/api/slide-templates'))).templates ?? []; }
    catch (e) { templatesOnce = null; $gallery.innerHTML = `<span class="bad">${h(e.message)}</span>`; return; }
    if (dead) return;
    $gallery.innerHTML = templates.map(t => `<button class="se-tpl" data-name="${h(t.name)}" title="${h([t.shows, t.filledFrom && `filled from ${t.filledFrom}`].filter(Boolean).join(' · '))}">
      <span class="se-thumb"><span class="muted">…</span></span><b>${h(t.title ?? t.name)}</b><span class="muted">${h(t.name)}${t.phase === 'post' ? ' · after the run' : ''}</span></button>`).join('')
      || '<span class="muted">no templates</span>';
    $gallery.querySelectorAll('.se-tpl').forEach(b => (b.onclick = () => insert(templates.find(t => t.name === b.dataset.name))));
    for (const t of templates) {
      const key = `${path}|${t.name}`;
      if (!thumbs.has(key)) {
        const next = thumbChain.then(() => post('/api/slide-preview', { path, doc: { ...doc, scenes: [starterScene(t)] }, scene: 0 }).then(r => r.image, () => null));
        thumbChain = next.catch(() => {});
        thumbs.set(key, next);
      }
      thumbs.get(key).then(src => {
        if (dead) return;
        const slot = $gallery.querySelector(`.se-tpl[data-name="${CSS.escape(t.name)}"] .se-thumb`);
        if (slot) slot.innerHTML = src ? `<img src="${src}" alt="">` : '<span class="muted">no preview</span>';
      });
    }
  }
  function insert(t) {
    if (!t) return;
    const ss = scenes(), at = sel == null ? ss.length : sel + 1;
    ss.splice(at, 0, starterScene(t));
    sel = at;
    changed(); drawMain(); preview();
  }

  // ---- the selected slide: title, narration, images, form, preview ----
  const specsOf = slide => [
    ...(slide.image != null ? [{ key: 'image', spec: slide.image }] : []),
    ...(Array.isArray(slide.images) ? slide.images.map((spec, j) => ({ key: 'images', j, spec })) : []),
  ];
  const setSpec = (slide, e, v) => {
    if (e.key === 'image') { if (v === undefined) delete slide.image; else slide.image = v; return; }
    if (v === undefined) { slide.images.splice(e.j, 1); if (!slide.images.length) delete slide.images; } else slide.images[e.j] = v;
  };

  function drawMain() {
    clearTimeout(timer);
    form = null;
    const s = sel == null ? null : scenes()[sel];
    if (!s || !isSlide(s)) { sel = null; $main.innerHTML = '<p class="muted">Pick a slide on the left, or add one from the gallery.</p>'; return; }
    $main.innerHTML = `<div class="se-edit">
      <div class="se-head"><b>Scene ${sel + 1}</b> ${s.slide.template ? `<span class="badge">${h(s.slide.template)}</span>` : ''}</div>
      <label class="se-field">title <input class="se-scene-title" value="${h(s.title ?? '')}" placeholder="${h(templates.find(t => t.name === s.slide.template)?.title ?? '')}"></label>
      <label class="se-field">narration <textarea class="se-narration" rows="3" placeholder="(the template's own words)">${h(s.narration ?? '')}</textarea></label>
      <div class="se-drop" title="Drop an image here">
        <div class="se-images"></div>
        <div class="se-addimg">Drop an image here, or <label class="se-pick">pick one <input type="file" class="se-file" accept=".png,.jpg,.jpeg,.gif,.webp,.svg,image/*"></label> <span class="se-upmsg muted"></span></div>
      </div>
      <details class="se-fields" open><summary>Slide fields</summary><div class="se-form"></div></details>
    </div>
    <div class="se-preview"><div class="toolbar"><button class="se-preview-btn primary">Preview</button><span class="muted">updates by itself as you edit</span></div><div class="se-preview-out"></div></div>`;
    $main.querySelector('.se-scene-title').oninput = e => { if (e.target.value) s.title = e.target.value; else delete s.title; changed(); };
    $main.querySelector('.se-narration').oninput = e => { if (e.target.value) s.narration = e.target.value; else delete s.narration; changed({ list: false }); };
    $main.querySelector('.se-preview-btn').onclick = () => { clearTimeout(timer); preview(); };
    const drop = $main.querySelector('.se-drop');
    drop.ondragover = e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); drop.classList.add('over'); } };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = e => { drop.classList.remove('over'); if (!e.dataTransfer.files?.length) return; e.preventDefault(); upload([...e.dataTransfer.files]); };
    $main.querySelector('.se-file').onchange = e => { upload([...e.target.files]); e.target.value = ''; };
    drawImages();
    drawForm();
  }

  function drawForm() {
    const s = scenes()[sel], $f = $main.querySelector('.se-form');
    if (!slideSchema) { $f.innerHTML = '<span class="muted">no slide schema</span>'; return; }
    // image and images are edited above (each image with its own JSON for caption, fit, crop, zoom…)
    const { image: _i, images: _is, ...props } = slideSchema.properties ?? {};
    const sch = { ...slideSchema, properties: props, $defs: schema.$defs };
    if (form) { form.redraw(s.slide); return; }
    form = mountSchemaForm($f, { schema: sch, common, doc: s.slide, onChange: () => {
      const before = $main.querySelector('.se-images')?.dataset.sig;
      changed();
      if (before !== sig(s.slide)) drawImages();
    } });
  }
  const sig = slide => JSON.stringify([slide.image ?? null, slide.images ?? null, slide.template ?? null]);

  async function upload(files) {
    const s = scenes()[sel], msg = $main.querySelector('.se-upmsg');
    for (const f of files) {
      if (!IMAGE_TYPES.test(f.name)) { msg.innerHTML = `<span class="bad">${h(f.name)}: png, jpg, gif, webp or svg images only</span>`; continue; }
      msg.textContent = `uploading ${f.name}…`;
      try {
        const data = await new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => bad(r.error); r.readAsDataURL(f); });
        const { file } = await post('/api/slide-image', { path, name: f.name, data });
        if (dead || scenes()[sel] !== s) return;
        const slide = s.slide;
        if (takesMany(slide.template) || (!slide.template && Array.isArray(slide.images))) {
          slide.images ??= [];
          const k = slide.images.findIndex(emptyCapture);
          if (k >= 0) slide.images[k] = file; else slide.images.push(file);
        } else slide.image = file;
        msg.innerHTML = `<span class="ok">saved ${h(file)}</span>`;
        changed(); drawImages(); drawForm();
      } catch (e) { msg.innerHTML = `<span class="bad">${h(f.name)}: ${h(e.message)}</span>`; }
    }
  }

  // ---- images and their annotations ----
  function drawImages() {
    const s = scenes()[sel], $imgs = $main.querySelector('.se-images');
    $imgs.dataset.sig = sig(s.slide);
    const list = specsOf(s.slide);
    $imgs.innerHTML = list.map((e, k) => {
      const kind = kindOf(e.spec), f = fileOf(e.spec);
      const what = kind === 'file' ? `<code>${h(f)}</code>` : kind === 'capture' ? `captured from the app during the run${e.spec.capture?.url ? ` (<code>${h(e.spec.capture.url)}</code>)` : ''}` : kind === 'still' ? `the still of scene ${h(e.spec.still)}` : 'an image';
      return `<div class="se-img" data-k="${k}">
        <div class="se-img-head"><b>${e.key === 'image' ? 'image' : `images[${e.j}]`}</b> ${what} <button class="se-img-del link" title="Remove this image">remove</button></div>
        ${kind === 'file' ? `<div class="se-canvas-wrap"><img class="se-src" alt="" src="/api/tour-asset?path=${encodeURIComponent(path)}&file=${encodeURIComponent(f)}"><canvas class="se-canvas"></canvas></div>
        <div class="se-tools"><span class="muted">drag on the image to mark it:</span> ${STYLES.map(st => `<label><input type="radio" name="se-style-${k}" value="${st}" ${st === 'box' ? 'checked' : ''}> ${st}</label>`).join(' ')}
          <input class="se-ann-label" placeholder="label (optional)" size="18"></div>
        <ol class="se-anns"></ol>` : '<p class="muted">Annotations are drawn on file images; a captured image gets its highlight box by itself.</p>'}
        <details class="se-more"><summary>label, caption, fit, crop, zoom… (JSON)</summary><textarea class="se-spec" rows="4" spellcheck="false">${h(JSON.stringify(e.spec, null, 2))}</textarea></details>
      </div>`;
    }).join('') || '<p class="muted">No image on this slide.</p>';
    $imgs.querySelectorAll('.se-img').forEach(el => {
      const e = list[Number(el.dataset.k)];
      el.querySelector('.se-img-del').onclick = () => { setSpec(s.slide, e, undefined); changed(); drawImages(); drawForm(); };
      const ta = el.querySelector('.se-spec');
      ta.onchange = () => {
        let v; try { v = JSON.parse(ta.value); } catch { ta.classList.add('f-bad'); return; }
        setSpec(s.slide, e, v); changed(); drawImages();
      };
      if (kindOf(e.spec) === 'file') wireCanvas(el, s.slide, e);
    });
  }

  function wireCanvas(el, slide, e) {
    const img = el.querySelector('.se-src'), cv = el.querySelector('.se-canvas'), $anns = el.querySelector('.se-anns');
    const anns = () => (isObj(e.spec) ? e.spec.annotations ?? [] : []);
    const style = () => el.querySelector('input[type=radio]:checked')?.value ?? 'box';
    let drag = null;
    const size = () => { cv.width = img.clientWidth; cv.height = img.clientHeight; cv.style.width = `${img.clientWidth}px`; cv.style.height = `${img.clientHeight}px`; paint(); };
    function paint(extra) {
      const g = cv.getContext('2d'), W = cv.width, H = cv.height;
      g.clearRect(0, 0, W, H);
      const draw = (a, n, ghost) => {
        if (!a.box) return;
        const x = a.box.x * W, y = a.box.y * H, w = a.box.w * W, hh = a.box.h * H, st = a.style ?? 'box';
        g.strokeStyle = ghost ? 'rgba(47,91,211,.7)' : a.tone === 'ok' ? '#1a7f37' : a.tone === 'bad' ? '#c62828' : a.tone === 'warn' ? '#b26a00' : '#f5a400';
        g.fillStyle = g.strokeStyle; g.lineWidth = 3; g.setLineDash(ghost ? [6, 4] : []);
        if (st === 'marker') {
          const r = Math.max(10, Math.min(w, hh) / 2, 12);
          g.beginPath(); g.arc(x + w / 2, y + hh / 2, r, 0, Math.PI * 2); g.fill();
          g.fillStyle = '#fff'; g.font = `bold ${Math.round(r)}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.fillText(String(a.n ?? n), x + w / 2, y + hh / 2);
        } else {
          g.strokeRect(x, y, w, hh);
          if (st === 'arrow') {   // from outside the box, towards its nearest corner
            const tx = x - 40 < 0 ? x + w + 50 : x - 50, ty = y - 40 < 0 ? y + hh + 50 : y - 50;
            const hx = tx < x ? x : x + w, hy = ty < y ? y : y + hh, ang = Math.atan2(hy - ty, hx - tx);
            g.beginPath(); g.moveTo(tx, ty); g.lineTo(hx, hy); g.stroke();
            g.beginPath(); g.moveTo(hx, hy); g.lineTo(hx - 14 * Math.cos(ang - 0.4), hy - 14 * Math.sin(ang - 0.4)); g.lineTo(hx - 14 * Math.cos(ang + 0.4), hy - 14 * Math.sin(ang + 0.4)); g.closePath(); g.fill();
          }
        }
        if (a.label && st !== 'marker') { g.font = 'bold 13px system-ui'; g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(a.label, x, Math.max(14, y - 3)); }
      };
      anns().forEach((a, i) => draw(a, i + 1));
      if (extra) draw(extra, anns().length + 1, true);
    }
    const at = ev => { const r = cv.getBoundingClientRect(); return { x: round((ev.clientX - r.left) / r.width), y: round((ev.clientY - r.top) / r.height) }; };
    const boxOf = (a, b) => {
      let x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(a.x - b.x), hh = Math.abs(a.y - b.y);
      if (w < 0.01 || hh < 0.01) { w = hh = 0.06; x = Math.max(0, Math.min(1 - w, a.x - w / 2)); y = Math.max(0, Math.min(1 - hh, a.y - hh / 2)); }   // a click: a small box around it
      return { x: round(x), y: round(y), w: round(Math.min(w, 1 - x)), h: round(Math.min(hh, 1 - y)) };
    };
    cv.onpointerdown = ev => { if (ev.button !== 0) return; ev.preventDefault(); cv.setPointerCapture?.(ev.pointerId); drag = at(ev); };
    cv.onpointermove = ev => { if (drag) paint({ box: boxOf(drag, at(ev)), style: style() }); };
    cv.onpointerup = ev => {
      if (!drag) return;
      const box = boxOf(drag, at(ev)); drag = null;
      const label = el.querySelector('.se-ann-label').value.trim();
      const a = { box, ...(style() !== 'box' ? { style: style() } : {}), ...(label ? { label } : {}) };
      // a plain file name becomes { file, annotations } to carry them
      const spec = isObj(e.spec) ? e.spec : { file: e.spec };
      (spec.annotations ??= []).push(a);
      e.spec = spec; setSpec(slide, e, spec);
      el.querySelector('.se-ann-label').value = '';
      changed(); drawAnns(); paint(); syncSpec();
    };
    const syncSpec = () => { el.querySelector('.se-spec').value = JSON.stringify(e.spec, null, 2); $main.querySelector('.se-images').dataset.sig = sig(slide); };
    function drawAnns() {
      $anns.innerHTML = anns().map((a, i) => `<li data-i="${i}"><span class="badge">${h(a.style ?? 'box')}</span>
        ${a.box ? `<span class="muted">${[a.box.x, a.box.y, a.box.w, a.box.h].map(v => Number(v).toFixed(2)).join(', ')}</span>` : '<span class="muted">target</span>'}
        <input class="se-ann-edit" value="${h(a.label ?? '')}" placeholder="label" size="16"> <button class="se-ann-del link" title="Remove this annotation">✕</button></li>`).join('');
      $anns.querySelectorAll('li').forEach(li => {
        const i = Number(li.dataset.i);
        li.querySelector('.se-ann-edit').oninput = ev => { const a = anns()[i]; if (ev.target.value) a.label = ev.target.value; else delete a.label; changed({ list: false }); paint(); syncSpec(); };
        li.querySelector('.se-ann-del').onclick = () => {
          e.spec.annotations.splice(i, 1);
          if (!e.spec.annotations.length) delete e.spec.annotations;
          changed(); drawAnns(); paint(); syncSpec();
        };
      });
    }
    img.onload = size;
    if (img.complete && img.naturalWidth) size();
    new ResizeObserver(() => img.naturalWidth && size()).observe(img);
    drawAnns();
  }

  // ---- preview ----
  async function preview() {
    clearTimeout(timer);
    if (sel == null) return;
    const out = $main.querySelector('.se-preview-out');
    if (!out) return;
    const n = ++seq;
    out.classList.add('busy');
    try {
      const r = await post('/api/slide-preview', { path, doc, scene: sel });
      if (n !== seq || dead) return;
      out.innerHTML = `<img class="se-preview-img" alt="Slide preview" src="${r.image}">
        ${(r.warnings ?? []).length ? `<ul class="se-warn">${r.warnings.map(w => `<li class="warn">⚠ ${h(w)}</li>`).join('')}</ul>` : '<div class="ok se-fits">✓ it fits</div>'}
        ${r.narration ? `<div class="se-narr"><span class="muted">says:</span> ${h(r.narration)}</div>` : ''}`;
    } catch (e) {
      if (n !== seq || dead) return;
      out.innerHTML = `<p class="bad se-preview-error">${h(e.message)}</p>`;
    } finally { if (n === seq) out.classList.remove('busy'); }
  }

  drawList(); drawMain(); drawGallery();
  return {
    redraw(next) { doc = next; if (sel != null && !isSlide(scenes()[sel])) sel = null; form = null; drawList(); drawMain(); if (sel != null) preview(); },
    destroy() { dead = true; clearTimeout(timer); },
  };
}
