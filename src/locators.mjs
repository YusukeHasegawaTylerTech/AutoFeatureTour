// Self-healing locators. Every target a run resolves leaves a fingerprint of the element it found (role, name, testId,
// id, label, text, nearby text) in <tour>.locators.json beside the tour. When a later run can't find the target (a
// label changed, a role moved), heal() tries what the fingerprint says the element also was, then the closest name of
// the same role on the page, and reports what it used: the run carries on with a warning and a review finding, and
// `aft heal <run> --apply` (src/heal.mjs) writes the new target into the tour. Checks heal their target, never their
// expected value (src/steps.mjs decides which checks may heal at all).
//
// Deterministic: no LLM. The file is shared by every run of the tour, so save() re-reads and merges before it writes
// (tmp + rename), and never throws: a run never fails because its locator memory couldn't be written.

import fs from 'node:fs';
import path from 'node:path';
import { suggest } from './steps.mjs';
import { log, sleep } from './util.mjs';

export const LOCATORS_SCHEMA = 'aft-locators/1';

/** The locator memory of a tour: x.tour.json → x.locators.json; any other x.json → x.locators.json. */
export function locatorsFile(tourFile) {
  const f = String(tourFile);
  if (/\.tour\.json$/i.test(f)) return f.replace(/\.tour\.json$/i, '.locators.json');
  return f.replace(/\.json$/i, '') + '.locators.json';
}

const sorted = v => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : Array.isArray(v) ? v.map(sorted) : v);

/** A target's key in the store: its JSON with sorted keys (so key order in the tour doesn't matter). */
export const targetKey = target => JSON.stringify(sorted(target));

const empty = () => ({ schema: LOCATORS_SCHEMA, updatedAt: null, targets: {} });
const read = file => {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    return d && typeof d === 'object' && d.targets && typeof d.targets === 'object' ? d : empty();
  } catch { return empty(); }
};

/** The fingerprints of one tour's targets, as a run sees them; save() merges with what other runs wrote meanwhile. */
export class LocatorStore {
  constructor(file, { readOnly = false } = {}) {
    this.file = file;
    this.readOnly = readOnly;
    this.data = read(file);
    this.changes = new Map(); // key → { target, fingerprint, url, seen (this run's count), lastSeen }
  }

  get(target) { return this.data.targets[targetKey(target)]?.fingerprint ?? null; }

  record(target, fingerprint, { url = null } = {}) {
    if (!fingerprint) return;
    const key = targetKey(target);
    const now = new Date().toISOString();
    const prev = this.data.targets[key];
    this.data.targets[key] = { target, fingerprint, seen: (prev?.seen ?? 0) + 1, lastSeen: now, url };
    const c = this.changes.get(key);
    this.changes.set(key, { target, fingerprint, url, seen: (c?.seen ?? 0) + 1, lastSeen: now });
  }

  /** Writes this run's fingerprints, merged into the file as it is now (another run may have written it). */
  save() {
    if (this.readOnly || !this.changes.size) return false;
    try {
      const disk = read(this.file);
      for (const [key, c] of this.changes) {
        const prev = disk.targets[key];
        disk.targets[key] = { target: c.target, fingerprint: c.fingerprint, seen: (prev?.seen ?? 0) + c.seen, lastSeen: c.lastSeen, url: c.url };
      }
      disk.schema = LOCATORS_SCHEMA;
      disk.updatedAt = new Date().toISOString();
      const tmp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(disk, null, 2) + '\n');
      // Windows refuses a rename over a file another process has open for a moment: try again briefly.
      for (let i = 0; ; i++) {
        try { fs.renameSync(tmp, this.file); break; } catch (e) {
          if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
          const until = Date.now() + 50 * (i + 1); while (Date.now() < until) { /* brief wait */ }
        }
      }
      this.data = disk;
      this.changes.clear();
      return true;
    } catch (e) {
      log(`locators: couldn't write ${this.file} (${e.code ?? e.message.split('\n')[0]}); heals in later runs won't know this run's targets`);
      return false;
    }
  }
}

/** What an element is, in every way a later run could find it again. */
export async function fingerprint(locator) {
  return locator.evaluate(el => {
    const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || null;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    const implicit = () => {
      if (tag === 'button') return 'button';
      if (tag === 'a' && el.hasAttribute('href')) return 'link';
      if (tag === 'input') return ['button', 'submit', 'reset', 'image'].includes(type) ? 'button' : type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio'
        : type === 'range' ? 'slider' : ['search'].includes(type) ? 'searchbox' : type === 'hidden' ? null : 'textbox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
      if (/^h[1-6]$/.test(tag)) return 'heading';
      return { li: 'listitem', th: 'columnheader', td: 'cell', tr: 'row', img: el.getAttribute('alt') ? 'img' : null, nav: 'navigation', dialog: 'dialog', table: 'table', option: 'option' }[tag] ?? null;
    };
    const role = el.getAttribute('role') || implicit();
    const labelled = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(id => id && document.getElementById(id)?.innerText).filter(Boolean).join(' ');
    const labels = el.labels ? [...el.labels].map(l => l.innerText).join(' ') : '';
    const label = clean(el.getAttribute('aria-label') || labelled || labels);
    const text = clean(el.innerText ?? el.textContent);
    const name = clean(label || (tag === 'input' && ['button', 'submit', 'reset'].includes(type) ? el.value : null) || (['textbox', 'searchbox', 'combobox'].includes(role) ? el.getAttribute('placeholder') : null)
      || el.getAttribute('alt') || el.getAttribute('title') || text);
    // An id that looks generated (React's :r1:, long numbers, hashes) won't be the same next time.
    const id = el.id && !/^:|\d{3,}|[0-9a-f]{8,}|^(ember|ext-gen|yui_|mui-|radix-)/i.test(el.id) ? el.id : null;
    // Nearby text: the closest heading or legend before it, else its parent's own text.
    let near = null;
    for (let p = el.parentElement, i = 0; p && i < 5 && !near; p = p.parentElement, i++) {
      const h = p.querySelector('h1, h2, h3, h4, legend, label, caption');
      if (h && h !== el && !el.contains(h)) near = clean(h.innerText);
    }
    const parts = [];
    for (let e = el, i = 0; e && e.nodeType === 1 && i < 4 && e !== document.body; e = e.parentElement, i++) {
      const sib = e.parentElement ? [...e.parentElement.children].filter(c => c.tagName === e.tagName) : [];
      parts.unshift(`${e.tagName.toLowerCase()}${sib.length > 1 ? `:nth-of-type(${sib.indexOf(e) + 1})` : ''}`);
    }
    return { role: role || null, name, testId: el.getAttribute('data-testid') || null, id, label, text, near, tag, path: parts.join(' > ') };
  });
}

/** Targets that would find the fingerprinted element again, in the order heal tries them. */
export function alternatives(fp) {
  if (!fp) return [];
  const out = [];
  if (fp.testId) out.push({ testId: fp.testId });
  if (fp.id) out.push({ css: `#${fp.id.replace(/([^\w-])/g, '\\$1')}` });
  if (fp.role && fp.name) out.push({ role: fp.role, name: fp.name });
  if (fp.label) out.push({ label: fp.label });
  if (fp.text) out.push({ text: fp.text });
  return out;
}

const VIA = { testId: 'fingerprint:testId', css: 'fingerprint:id', role: 'fingerprint:role', label: 'fingerprint:label', text: 'fingerprint:text' };

/** The locator for one simple target, the way steps.mjs's candidates() builds it (no cycle at load time). */
function locatorFor(root, t) {
  if (t.testId) return root.getByTestId(t.testId);
  if (t.css) return root.locator(t.css);
  if (t.role) return root.getByRole(t.role, { name: t.name, exact: t.exact ?? false });
  if (t.label) return root.getByLabel(t.label, { exact: t.exact ?? false });
  if (t.text) return root.getByText(t.text, { exact: t.exact ?? false });
  return null;
}

/** The locator, if it matches exactly one visible element. */
async function unique(root, t) {
  const loc = locatorFor(root, t);
  if (!loc) return null;
  const n = await loc.count().catch(() => 0);
  if (!n) return null;
  let found = null;
  for (let i = 0; i < Math.min(n, 20); i++) {
    if (!(await loc.nth(i).isVisible().catch(() => false))) continue;
    if (found) return null; // ambiguous: a heal must not guess
    found = loc.nth(i);
  }
  return found;
}

const strip = t => (t && typeof t === 'object' ? Object.fromEntries(Object.entries(t).filter(([k]) => !['within', 'frame', 'nth'].includes(k))) : t);

/**
 * Finds a target that no longer resolves through what was known about it. root: where the target is searched (the page,
 * or its within/frame scope); target: without within/frame. Returns { locator, to, via } or null.
 * role: the role to look for a renamed element in (else the target's, else the fingerprint's); without one, no
 * suggest() heal (a closest name of any role is a guess).
 */
export async function heal(root, target, { store, timeout = 1500, role, suggest: names = suggest } = {}) {
  const fp = store?.get(target) ?? null;
  const own = targetKey(strip(target));
  const alts = alternatives(fp).filter(a => targetKey(a) !== own);
  const r = role ?? (target && typeof target === 'object' ? target.role : undefined) ?? fp?.role ?? null;
  const end = Date.now() + timeout;
  for (;;) {
    for (const a of alts) {
      const loc = await unique(root, a);
      if (loc) return { locator: loc, to: a, via: VIA[Object.keys(a)[0]] };
    }
    // The closest name of the same role, only for a target that was found before (a fingerprint): its label changed.
    // A target never found (a typo, a step that never worked) fails with its "did you mean" instead of passing.
    if (r && fp) {
      // The target's own name first, else the one the fingerprint saw.
      const want = typeof target === 'string' || target?.name || target?.label || target?.text ? target : fp?.name ? { name: fp.name } : target;
      const found = await Promise.resolve().then(() => names(root, want, { role: r })).catch(() => []);
      for (const name of found ?? []) {
        const to = { role: r, name, exact: true };
        if (targetKey(to) === own) continue;
        const loc = await unique(root, to);
        if (loc) return { locator: loc, to, via: 'suggest' };
      }
    }
    if (Date.now() >= end) return null;
    await sleep(250);
  }
}
