// aft heal: writes the targets a run healed (src/locators.mjs) into the tour, so the next run finds them first time.
//
//   aft heal <run folder> [--apply]
//
// Reads the run's report.json steps (else validation.json's report), takes every entry with "healed": { from, to, via }
// and finds its step in the tour the run ran (run.json "input", else <run>/tour.json, as src/fix.mjs does). Without
// --apply it only says what it would change. With it, the tour is edited in place, and only the step's target changes:
// a check keeps its expected text, value, count or state. A step that came from a fragment is skipped, naming the
// fragment (its file is shared by other tours: edit it by hand). Deterministic: no LLM.

import fs from 'node:fs';
import path from 'node:path';
import { targetKey } from './locators.mjs';
import { actionOf } from './steps.mjs';

const readMaybe = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const sceneId = s => String(s ?? '').replace(/\s.*$/, '');

/** The tour file a run ran, as fix.mjs finds it. */
function tourFileOf(runDir) {
  const run = readMaybe(path.join(runDir, 'run.json')) ?? {};
  return [...(run.input ?? []).map(p => path.resolve(String(p))), path.join(runDir, 'tour.json')].find(p => /\.json$/i.test(p) && fs.existsSync(p)) ?? null;
}

/** The keys of a step that hold a target: its action's, and a drag's "to" or a press's "on". */
const TARGET_KEYS = step => [actionOf(step), 'to', 'on'].filter(k => k in step);

/** What `aft heal` would change: { tourFile, heals: [{ scene, step, scriptStep, from, to, via, fragment, applicable, reason, key? }] }. */
export function healPlan(runDir) {
  const dir = path.resolve(runDir);
  const report = readMaybe(path.join(dir, 'report.json'));
  const steps = report?.steps ?? readMaybe(path.join(dir, 'validation.json'))?.report ?? null;
  if (!steps) throw new Error(`${dir}: no report.json or validation.json (is it a run folder?)`);
  const tourFile = tourFileOf(dir);
  const tour = tourFile ? readMaybe(tourFile) : null;
  const heals = [];
  const seen = new Set();
  for (const s of steps) {
    if (!s?.healed) continue;
    const scene = sceneId(s.scene);
    const scriptStep = s.scriptStep ?? s.step;
    const key = `${scene}|${scriptStep}|${targetKey(s.healed.from)}`;
    if (seen.has(key)) continue; // a retried step healed twice
    seen.add(key);
    const h = { scene, step: s.step, scriptStep, from: s.healed.from, to: s.healed.to, via: s.healed.via, fragment: s.from ?? null, applicable: false, reason: '' };
    heals.push(h);
    const m = scene.match(/^scene-(\d+)$/);
    const st = m ? tour?.scenes?.[Number(m[1]) - 1]?.steps?.[Number(scriptStep) - 1] : null;
    if (h.fragment) h.reason = `the step comes from fragment "${h.fragment}": edit that fragment's step instead (other tours use it too)`;
    else if (!tour) h.reason = tourFile ? `${tourFile} isn't readable JSON` : 'no tour file for this run (run.json "input" or tour.json)';
    else if (!m) h.reason = `not a scene step (${s.scene}): edit it where it is defined (a fixture or login.json)`;
    else if (!st || typeof st !== 'object') h.reason = `${scene} has no step ${scriptStep} in ${tourFile} (the tour changed since the run?)`;
    else {
      let k = null;
      try { k = TARGET_KEYS(st).find(x => targetKey(st[x]) === targetKey(h.from)) ?? null; } catch { k = null; }
      if (!k && TARGET_KEYS(st).some(x => /\{(vars|data|artifact|run|args)[.[]/.test(JSON.stringify(st[x])))) h.reason = `${scene} step ${scriptStep}'s target has {…} values filled in at run time: edit it by hand`;
      else if (!k) h.reason = `${scene} step ${scriptStep} no longer has the target ${JSON.stringify(h.from)} (the tour changed since the run?)`;
      else Object.assign(h, { applicable: true, key: k, reason: `${scene} step ${scriptStep}: "${k}" ${JSON.stringify(h.from)} → ${JSON.stringify(h.to)}` });
    }
  }
  return { tourFile, heals };
}

/**
 * Writes the healed targets into the tour (write: true), only the target key of each step. Returns
 * { tourFile, applied, skipped, heals }; without write, applied is what would change and nothing is written.
 */
export function applyHeals(runDir, { write = false } = {}) {
  const { tourFile, heals } = healPlan(runDir);
  const applied = heals.filter(h => h.applicable);
  const skipped = heals.filter(h => !h.applicable);
  if (write && applied.length) {
    const text = fs.readFileSync(tourFile, 'utf8');
    const tour = JSON.parse(text);
    for (const h of applied) tour.scenes[Number(h.scene.slice(6)) - 1].steps[h.scriptStep - 1][h.key] = h.to;
    const indent = text.match(/^\{\r?\n([ \t]+)"/)?.[1] ?? 2;
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    fs.writeFileSync(tourFile, JSON.stringify(tour, null, indent).replace(/\n/g, eol) + eol);
  }
  return { tourFile, applied, skipped, heals, written: !!(write && applied.length) };
}
