// Autopilot (aft make): "generate as a conversation" (src/converse.mjs) with the person replaced by fixed rules, then a
// repair loop that validates the draft and fixes what fails until it passes, or stops with a blocker.
//
//   explore(dir, conv, deps)   the agent explores the live stage (snapshot, locate, try-step) as in --converse; its
//                              questions are answered by autoAnswer(), each answer a decision { by: "autopilot", rule }
//                              and a turn { who: "autopilot" }; what it assumed is conv.assumptions (the review shows it)
//   repair(dir, conv, deps)    each round: validate → apply healed targets → for each failing script step, suggest-fix,
//                              never weakening a check, tried on the stage before it is applied → one agent turn for the
//                              rest (scene todo, unresolved, fragments). CRITERION / APP failures and an "app" diagnosis
//                              stop it at once as a blocker. <dir>/repair.json (aft-repair/1) after every round.
//   autopilot(dir, conv, deps) explore, repair, then converse.finish() with the last passing validation (no second run)
//   blockedTour(result, …)     a slides-only tour that shows why it stopped (rendered without an LLM)
//
// Everything outside is injected (deps, as in converse.mjs): ask, stage, validate, log, plus suggestFix and progress.
// The rules are deterministic; only the agent's replies and suggest-fix proposals come from a model, and both are files
// a person can review (conversation.json, repair.json, the tour). Nothing here is on the run/render path.

import fs from 'node:fs';
import path from 'node:path';
import { AUTOPILOT_RULES, applyAnswers, finish, markTried, newConversation, openQuestions, saveConversation, turn, writeDraft } from './converse.mjs';
import { schemaRef } from './schema.mjs';
import { actionOf } from './steps.mjs';

export { AUTOPILOT_RULES };
export const REPAIR_SCHEMA = 'aft-repair/1';
export const AUTOPILOT_SCHEMA = 'aft-autopilot/1';

/** A conversation nobody answers: answered by rules, its assumptions recorded. */
export function newAutopilotConversation(opts) {
  return { ...newConversation(opts), autopilot: true, assumptions: [] };
}

const stable = v => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v));
const firstLine = e => String(e?.message ?? e ?? '').split('\n')[0];
const sceneNo = s => Number(String(s ?? '').replace(/\s.*$/, '').replace(/^scene-/, '')) || null;
const sceneKey = n => `scene-${String(n).padStart(2, '0')}`;
const optionValue = o => (o && typeof o === 'object' ? String(o.value ?? o.label ?? '') : o == null ? '' : String(o));
const OWN_DATA = /\{artifact[.[]|\{run\.tag\}|\{vars\./;
const CREATES = /create|new|setup|tag/i;

// ---- Answers by rule ------------------------------------------------------------------------------------------------

/**
 * The answer to one question, by rule: { id, value, rule, block?, assumption? }. block: no rule allows an answer, so
 * the run stops there (destructive steps on data the run didn't create, data nobody can create, a blocked app).
 */
export function autoAnswer(conv, question, { defaultRole, roles = [] } = {}) {
  const q = question;
  const options = (q.options ?? []).map(optionValue).filter(Boolean);
  const scene = Number.isInteger(q.scene) ? conv.scenes?.[q.scene - 1] : null;
  const out = (value, rule, extra = {}) => {
    const assumption = { id: `a${(conv.assumptions?.length ?? 0) + 1}`, kind: q.type, text: q.text, answer: value, rule,
      ...(extra.criterion != null ? { criterion: extra.criterion } : {}), ...(Number.isInteger(q.scene) ? { scene: q.scene } : {}), by: 'autopilot' };
    return { id: q.id, value, rule, assumption };
  };
  const block = (reason, rule) => ({ id: q.id, value: null, rule, block: reason });
  switch (q.type) {
    case 'choose-target':
      return out(options[0] ?? 'no person: use the best-ranked match you found', 'choose-target: the first option (the agent ranks them)');
    case 'role': {
      const role = conv.role ?? defaultRole ?? options[0] ?? roles[0];
      return role ? out(role, conv.role ? 'role: the tour\'s role' : defaultRole ? 'role: the platform\'s default role' : 'role: the first option')
        : block(`no role to choose for "${q.text}" (no tour or platform default, no options)`, 'role: none known');
    }
    case 'missing-data': {
      const create = (q.options ?? []).find(o => CREATES.test(`${optionValue(o)} ${o?.label ?? ''}`));
      return create ? out(`${optionValue(create)}: create it with {run.tag} in its name and pin it`, 'missing-data: create it, tagged and pinned')
        : block(`missing data nobody can create: ${q.text}`, 'missing-data: no option creates it');
    }
    case 'confirm-destructive': {
      const seen = [q.text, q.evidence, JSON.stringify(scene?.steps ?? [])].filter(Boolean).join(' ');
      return OWN_DATA.test(seen) ? out('yes', 'confirm-destructive: only data this run created (pinned, tagged or captured)')
        : block(`a destructive step on data this run didn't create: ${q.text}`, 'confirm-destructive: not this run\'s data');
    }
    case 'criterion-ambiguous':
      return out(options[0] ?? 'the literal reading of the criterion', 'criterion-ambiguous: the first option (the literal reading)', { criterion: scene?.criteria?.[0] });
    case 'blocked': {
      const why = `${q.text}${q.request ? ` (${[q.request, q.status].filter(x => x != null).join(' ')})` : q.status ? ` (${q.status})` : ''}`;
      return block(why, 'blocked: stop and report');
    }
    case 'record-this':
      return out('no person: build it with probes', 'record-this: no person to record');
    case 'free-text':
    default:
      return out('no person: take the most conservative option and say so in the scene todo', 'free-text: no person to answer');
  }
}

// ---- Driving turns --------------------------------------------------------------------------------------------------

const withRules = deps => (deps.rules ? deps : { ...deps, rules: AUTOPILOT_RULES });
const progress = (deps, p) => { try { deps.progress?.(p); } catch { /* a progress sink never stops the run */ } };
const blockedBy = (q, reason) => ({ class: 'blocked', scene: Number.isInteger(q?.scene) ? q.scene : null, step: null, error: reason, finding: q ? `question|${q.id}` : null, validation: null, screenshot: null, reason });

/** Answers every open question by rule; a question no rule answers is the blocker. */
async function answerOpen(dir, conv, deps, opts) {
  const answers = {}, plain = {}, lines = [];
  for (const q of openQuestions(conv)) {
    const a = autoAnswer(conv, q, opts);
    if (a.block) {
      conv.turns.push({ who: 'autopilot', at: new Date().toISOString(), text: `stopped: ${q.id} (${q.type}) has no answer by rule: ${a.block}` });
      saveConversation(dir, conv);
      return { blocker: blockedBy(q, a.block) };
    }
    answers[q.id] = { value: a.value, by: 'autopilot', rule: a.rule };
    plain[q.id] = a.value;
    lines.push(`${q.id}: ${a.value} (${a.rule})`);
    if (a.assumption) (conv.assumptions ??= []).push({ ...a.assumption, id: `a${conv.assumptions.length + 1}` });
  }
  const effects = applyAnswers(conv, answers);
  conv.turns.push({ who: 'autopilot', at: new Date().toISOString(), text: `answered by rule: ${lines.join('; ')}`, answers: plain });
  saveConversation(dir, conv);
  if (effects.restage) { writeDraft(dir, conv); await deps.stage.redo({ setupOnly: true }); }
  return { answers: plain };
}

const CARRY_ON = { kind: 'message', say: 'No person here (autopilot): carry on until every acceptance criterion has a scene with tried steps and a check, then set done.' };

/** Turns until the agent is done, a question blocks, or maxTurns: { state: done | blocked | failed, blocker?, turns }. */
async function drive(dir, conv, deps, input, { maxTurns, phase, round, rounds, defaultRole, roles }) {
  let msg = input;
  for (let n = 1; ; n++) {
    progress(deps, { phase, turn: n, maxTurns, ...(round ? { round, rounds } : {}), message: `${phase === 'exploring' ? 'exploring the app' : 'the agent is fixing the draft'} (turn ${n}/${maxTurns})` });
    try { await turn(dir, conv, msg, deps); } catch (e) { return { state: 'failed', error: firstLine(e), turns: n }; }
    if (openQuestions(conv).length) {
      const r = await answerOpen(dir, conv, deps, { defaultRole, roles });
      if (r.blocker) return { state: 'blocked', blocker: r.blocker, turns: n };
      if (n >= maxTurns) return { state: 'done', turns: n, outOfTurns: true };
      msg = { kind: 'message', say: 'No person here: these answers come from the autopilot rules (see the system prompt).', answers: r.answers };
      continue;
    }
    if (conv.state === 'done') return { state: 'done', turns: n };
    if (n >= maxTurns) return { state: 'done', turns: n, outOfTurns: true };
    msg = CARRY_ON;
  }
}

/**
 * The agent explores the stage and writes the draft; its questions are answered by rule. done: the agent says so, or
 * its turns ran out (the repair loop takes over from the draft); blocked: a question no rule answers; failed: an error.
 */
export async function explore(dir, conv, deps, { maxTurns = 6, start, defaultRole, roles = [] } = {}) {
  const d = withRules(deps);
  conv.autopilot = true;
  conv.assumptions ??= [];
  progress(d, { phase: 'exploring', turn: 0, maxTurns, message: 'starting the stage' });
  if (d.stage?.alive && !(await d.stage.alive())) await d.stage.ensure?.();
  const begun = conv.turns.some(t => t.who === 'agent');
  const input = start ?? (begun ? CARRY_ON : { kind: 'start', story: conv.story, platform: conv.platform, env: conv.env, role: conv.role,
    ask: 'Plan one scene per acceptance criterion. Explore the live app to find each one\'s steps (snapshot, locate, tryStep) and write the steps that worked. No person is here: questions are answered by the autopilot rules.' });
  const r = await drive(dir, conv, d, input, { maxTurns, phase: 'exploring', defaultRole, roles });
  writeDraft(dir, conv);
  saveConversation(dir, conv);
  return { state: r.state, ...(r.blocker ? { blocker: r.blocker } : {}), ...(r.error ? { error: r.error } : {}), turns: r.turns, ...(r.outOfTurns ? { outOfTurns: true } : {}) };
}

// ---- Checks that must not get weaker ----------------------------------------------------------------------------------

const CONDITIONS = ['text', 'exactText', 'value', 'count', 'state', 'url', 'title'];
const actionSafe = s => { try { return actionOf(s); } catch { return null; } };
/** A verify target that is itself the expected text: a plain string, or a { text } locator. */
const textTarget = t => (typeof t === 'string' ? t : t && typeof t === 'object' && !t.role && !t.label && !t.testId && !t.css && !t.placeholder && !t.alt && 'text' in t ? t.text : undefined);

/**
 * Whether a proposed step checks less than the step it replaces: a verify becomes another action; a condition (text,
 * exactText, value, count, state, url, title) is changed or removed, also a verify's url / title / expected text in its
 * target; "optional" or "knownIssue" is added. A changed target (another locator for the same element) is allowed.
 */
export function weakens(before, after) {
  if (!before || typeof before !== 'object') return false;
  if (!after || typeof after !== 'object') return true;
  const a = actionSafe(before), b = actionSafe(after);
  if (a === 'verify' && b !== 'verify') return true;
  for (const k of CONDITIONS) if (k in before && stable(before[k]) !== stable(after[k])) return true;
  if (a === 'verify') {
    const t0 = before.verify, t1 = after.verify;
    if (t0 && typeof t0 === 'object') for (const k of ['url', 'title']) if (k in t0 && stable(t0[k]) !== stable(t1?.[k])) return true;
    const x0 = textTarget(t0);
    if (x0 !== undefined && stable(x0) !== stable(textTarget(t1))) return true;
  }
  if (!before.optional && after.optional) return true;
  if (!before.knownIssue && after.knownIssue) return true;
  return false;
}

// ---- The repair loop --------------------------------------------------------------------------------------------------

const failureClass = r => r.failure ?? (r.kind === 'check' ? 'criterion' : 'script');
const blockerClass = c => (c === 'criterion' || c === 'app' || c === 'script' ? c : 'blocked');
const actionKey = r => r.action ?? (r.spec && typeof r.spec === 'object' ? actionSafe(r.spec) : null);

/** The review finding of a report entry (validation.json review), else the id review.mjs would give it. */
function findingOf(v, r) {
  const scene = String(r.scene ?? '').replace(/\s.*$/, '');
  const f = (v.review?.findings ?? []).find(x => x.kind === 'failure' && x.scene === scene && (x.step === r.step || (x.scriptStep != null && x.scriptStep === r.scriptStep)));
  if (f) return f.id;
  const a = actionKey(r);
  return `fail|${scene}|${a}|${JSON.stringify(r.spec && a ? r.spec[a] : r.error, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x))}`;
}

function blockerOf(r, cls, v, reason) {
  const shot = v?.runDir ? path.join(v.runDir, 'screens', 'failure.png') : null;
  return { class: blockerClass(cls), scene: sceneNo(r?.scene), step: r ? (r.scriptStep ?? r.step ?? null) : null, error: r?.error ?? reason, finding: r && v ? findingOf(v, r) : null,
    validation: v?.runDir ?? null, screenshot: shot && fs.existsSync(shot) ? shot : null, reason };
}

const writeJson = (f, doc) => { const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(doc, null, 2)); fs.renameSync(tmp, f); };
const allSteps = conv => conv.scenes.flatMap(s => s.steps ?? []);

/** Puts the stage just before script step idx of scene n: where a proposed step would run. */
function pointBefore(n, idx) {
  if (idx > 1) return { untilScene: n, step: idx - 1 };
  return n > 1 ? { untilScene: n - 1 } : { setupOnly: true };
}

/** A healed target (entry.healed) into the script step: the target only, never the condition. */
function applyHeal(conv, r) {
  const n = sceneNo(r.scene), idx = r.scriptStep ?? r.step;
  const fx = { finding: null, scene: n, step: idx, class: 'script', diagnosis: 'heal', before: null, after: null, tried: { ok: true, error: null, via: r.healed.via ?? null }, applied: false, reason: '' };
  if (r.from) return { ...fx, reason: `the step is in fragment "${r.from}": edit the fragment (aft heal shows the target)` };
  const step = conv.scenes[n - 1]?.steps?.[idx - 1];
  if (!step) return { ...fx, reason: 'no such step in the draft' };
  const a = actionSafe(step);
  fx.before = structuredClone(step);
  if (!a || stable(step[a]) !== stable(r.healed.from)) return { ...fx, reason: 'the step no longer has the target that was healed' };
  const after = { ...structuredClone(step), [a]: structuredClone(r.healed.to) };
  conv.scenes[n - 1].steps[idx - 1] = after;
  markTried(conv, [after]);
  return { ...fx, after, applied: true, reason: `healed during validation (${r.healed.via ?? 'heal'})` };
}

/**
 * Validates the draft and fixes it, round after round: { ok, result: passed | blocked | exhausted, rounds, blocker,
 * validation }. A round is one validation; the fixes it applies are checked by the next one, so the last round fixes
 * nothing (its failures are the blocker). Never weakens a check: such a proposal is recorded and rejected.
 */
export async function repair(dir, conv, deps, { rounds = 4, maxTurns = 6, agentTurns = rounds, defaultRole, roles = [] } = {}) {
  const d = withRules(deps);
  const file = path.join(dir, 'repair.json');
  const doc = { schema: REPAIR_SCHEMA, startedAt: new Date().toISOString(), rounds: [], result: null, blocker: null };
  const write = () => { doc.updatedAt = new Date().toISOString(); writeJson(file, doc); };
  const end = (result, blocker = null, validation = null) => {
    doc.result = result;
    doc.blocker = blocker;
    write();
    return { ok: result === 'passed', result, rounds: doc.rounds.length, blocker, validation, file };
  };
  let turnsLeft = agentTurns;
  for (let round = 1; round <= rounds; round++) {
    progress(d, { phase: 'repairing', round, rounds, message: `validating the draft (round ${round}/${rounds})` });
    // What would be written: every step counted as tried (validate is what checks them now).
    markTried(conv, allSteps(conv));
    writeDraft(dir, conv);
    saveConversation(dir, conv);
    const v = await d.validate(path.join(dir, 'tour.json'));
    const report = v.report ?? [];
    const bad = report.filter(r => r.ok === false && !r.optional && !r.knownIssue);
    const entry = { round, validation: v.runDir ?? null, blocking: v.blocking ?? bad.length, fixes: [], agentTurn: false, blockers: [] };
    doc.rounds.push(entry);
    conv.validations = [...(conv.validations ?? []), { at: new Date().toISOString(), runDir: v.runDir ?? null, blocking: entry.blocking, failures: bad.length, by: 'autopilot' }];

    // What the app did (a failed check, its error UI, it didn't answer): a blocker, nothing is changed.
    const hard = bad.filter(r => failureClass(r) !== 'script');
    if (hard.length) {
      entry.blockers = hard.map(r => blockerOf(r, failureClass(r), v, failureClass(r) === 'criterion' ? 'a check failed: the app does not show what the criterion needs' : failureClass(r) === 'app' ? 'the app showed an error' : `the run could not go on (${failureClass(r)})`));
      d.log?.(`repair: stopped by ${entry.blockers[0].class}: ${entry.blockers[0].error}`);
      return end('blocked', entry.blockers[0], v);
    }

    for (const r of report.filter(x => x.healed)) {
      const fx = applyHeal(conv, r);
      fx.finding = `heal|${sceneKey(fx.scene)}|${fx.step}`;
      entry.fixes.push(fx);
    }
    if (entry.fixes.some(f => f.applied)) { writeDraft(dir, conv); saveConversation(dir, conv); }
    if (!entry.blocking && !bad.length) { write(); return end('passed', null, v); }
    if (round === rounds) {
      write();
      return end('exhausted', blockerOf(bad[0], 'script', v, `the repair budget (${rounds} rounds) ran out with ${bad.length} failing step(s)`), v);
    }

    const forAgent = [];
    let applied = entry.fixes.filter(f => f.applied).length;
    const scriptBad = [...bad].sort((a, b) => (sceneNo(a.scene) ?? 0) - (sceneNo(b.scene) ?? 0) || (Number(a.scriptStep ?? a.step) || 0) - (Number(b.scriptStep ?? b.step) || 0));
    for (const r of scriptBad) {
      const n = sceneNo(r.scene), idx = r.scriptStep ?? r.step;
      if (r.step === '-' || !Number.isInteger(idx) || !n) { forAgent.push(r); continue; }
      if (r.from) { forAgent.push({ ...r, note: `in fragment "${r.from}"` }); continue; }
      const finding = findingOf(v, r);
      const current = conv.scenes[n - 1]?.steps?.[idx - 1] ?? null;
      const fx = { finding, scene: n, step: idx, class: 'script', diagnosis: 'unsure', before: current ? structuredClone(current) : null, after: null, tried: null, applied: false, reason: '' };
      entry.fixes.push(fx);
      const outDir = path.join(dir, 'repair', `round-${round}`, `${sceneKey(n)}-step-${idx}`);
      fs.mkdirSync(outDir, { recursive: true });
      progress(d, { phase: 'repairing', round, rounds, message: `proposing a fix for scene ${n} step ${idx}` });
      let s;
      try { s = await d.suggestFix({ runDir: v.runDir, finding, outDir }); }
      catch (e) { fx.reason = `suggest-fix failed: ${firstLine(e)}`; forAgent.push(r); write(); continue; }
      fx.diagnosis = ['script', 'app', 'unsure'].includes(s?.diagnosis) ? s.diagnosis : 'unsure';
      if (s?.explanation) fx.explanation = s.explanation;
      if (fx.diagnosis === 'app') {
        fx.reason = 'diagnosed as an app issue';
        const b = blockerOf(r, 'app', v, `suggest-fix: ${s.explanation ?? 'the app does not do what the step needs'}`);
        entry.blockers.push(b);
        return end('blocked', b, v);
      }
      if (!s?.step) { fx.reason = 'no step proposed'; forAgent.push(r); write(); continue; }
      fx.after = s.step;
      if (!current) { fx.reason = 'no such step in the draft'; forAgent.push(r); write(); continue; }
      if (weakens(current, s.step)) { fx.reason = 'would weaken a check'; forAgent.push({ ...r, note: 'a proposed fix would have weakened the check: find the right target instead' }); write(); continue; }
      // Tried on the stage first, from where the step runs.
      writeDraft(dir, conv);
      try {
        const st = await d.stage.redo(pointBefore(n, idx));
        if (st?.state === 'failed') fx.tried = { ok: false, error: `couldn't stage up to it: ${st.error ?? 'failed'}` };
        else {
          const url = idx === 1 ? conv.scenes[n - 1]?.url : undefined;
          const t = await d.stage.call('try-step', { step: [s.step], ...(url ? { url } : {}) });
          fx.tried = { ok: !!t?.ok, error: t?.ok ? null : (t?.error ?? 'failed') };
        }
      } catch (e) { fx.tried = { ok: false, error: firstLine(e) }; }
      if (fx.tried.ok) {
        conv.scenes[n - 1].steps[idx - 1] = structuredClone(s.step);
        markTried(conv, [s.step]);
        fx.applied = true;
        fx.reason = 'tried on the stage';
        applied++;
        writeDraft(dir, conv);
        saveConversation(dir, conv);
      } else { fx.reason = 'failed on the stage'; forAgent.push(r); }
      write();
    }

    if (forAgent.length && turnsLeft > 0) {
      turnsLeft--;
      entry.agentTurn = true;
      write();
      const failures = forAgent.map(r => ({ scene: sceneNo(r.scene), step: r.scriptStep ?? r.step, action: r.action, error: r.error, ...(r.from ? { fragment: r.from } : {}), ...(r.note ? { note: r.note } : {}), ...(r.suggestions?.length ? { suggestions: r.suggestions } : {}) }));
      const t = await drive(dir, conv, d, { kind: 'validation', failures, ask: 'Validation of the draft failed for these (no person here). Fix them: probe first, write steps that passed a try, clear a scene\'s todo once it is done. Never weaken a check.' },
        { maxTurns: Math.max(1, Math.min(maxTurns, 3)), phase: 'repairing', round, rounds, defaultRole, roles });
      if (t.state === 'blocked') { entry.blockers.push(t.blocker); return end('blocked', t.blocker, v); }
      if (t.state === 'failed') { write(); throw new Error(`the agent's repair turn failed: ${t.error}`); }
    }
    write();
    if (!applied && !entry.agentTurn)
      return end('exhausted', blockerOf(bad[0], 'script', v, 'no fix could be applied and no agent turn is left'), v);
  }
  return end('exhausted', null, null);
}

// ---- The whole autopilot ----------------------------------------------------------------------------------------------

/** explore → repair → finish: { schema: aft-autopilot/1, state: passed | blocked | failed, tour, repair, rounds, assumptions, blocker }. */
export async function autopilot(dir, conv, deps, { rounds = 4, maxTurns = 6, start, defaultRole, roles = [] } = {}) {
  const d = withRules(deps);
  const repairFile = path.join(dir, 'repair.json');
  const result = (state, extra = {}) => ({ schema: AUTOPILOT_SCHEMA, state, tour: path.join(dir, 'tour.json'), repair: repairFile, rounds: 0, assumptions: conv.assumptions ?? [], blocker: null, ...extra });
  const stop = async (state, extra) => {
    // Nobody is going to use the live stage: undo what probing created.
    const ended = await d.stage?.end?.({ keep: false }).catch(e => ({ error: firstLine(e) }));
    saveConversation(dir, conv);
    return result(state, { ...extra, stageEnded: ended ?? null });
  };
  let rep = null;
  try {
    const e = await explore(dir, conv, d, { maxTurns, start, defaultRole, roles });
    if (e.state !== 'done') {
      if (!fs.existsSync(repairFile)) writeJson(repairFile, { schema: REPAIR_SCHEMA, startedAt: new Date().toISOString(), rounds: [], result: e.state === 'blocked' ? 'blocked' : null, blocker: e.blocker ?? null });
      return await stop(e.state === 'blocked' ? 'blocked' : 'failed', { blocker: e.blocker ?? null, ...(e.error ? { error: e.error } : {}) });
    }
    rep = await repair(dir, conv, d, { rounds, maxTurns, defaultRole, roles });
    if (!rep.ok) return await stop('blocked', { rounds: rep.rounds, blocker: rep.blocker ?? { class: 'script', scene: null, step: null, error: 'the repair loop ran out', finding: null, validation: null, screenshot: null, reason: rep.result } });
    progress(d, { phase: 'finishing', round: rep.rounds, rounds, message: 'writing the tour' });
    const f = await finish(dir, conv, d, { validation: rep.validation });
    return result(f.finished ? 'passed' : 'failed', { rounds: rep.rounds, ...(f.finished ? {} : { error: 'the last validation did not pass when finishing' }) });
  } catch (e) {
    d.log?.(`autopilot failed: ${firstLine(e)}`);
    return stop('failed', { rounds: rep?.rounds ?? 0, error: firstLine(e) });
  }
}

// ---- The blocked tour -------------------------------------------------------------------------------------------------

const readMaybe = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const short = (s, n = 160) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const CLASS_TEXT = { criterion: 'a check failed (CRITERION)', app: 'the app showed an error (APP)', script: 'the script could not be fixed in time (SCRIPT)', blocked: 'a question no rule could answer' };
const SAY_CLASS = { criterion: 'a check of an acceptance criterion failed', app: 'the app showed an error', script: 'a step could not be fixed within the repair budget', blocked: 'a question came up that no rule could answer' };

function firstCauseText(fc) {
  if (!fc) return null;
  if (fc.kind === 'network') return `${fc.method ?? ''} ${String(fc.request ?? '').replace(/\?.*$/, '')} ${fc.status ?? fc.failure ?? ''}`.trim();
  if (fc.kind === 'workaround') return `known issue "${fc.name}"`;
  return String(fc.text ?? '').split('\n')[0] || null;
}

/**
 * A slides-only tour showing why autopilot stopped: the title, what failed, the failure screenshot when the validation
 * run has one (copied to <dir>/blocked/failure.png), the criteria and what to look at next. No LLM; the caller writes
 * it as <dir>/blocked.tour.json and renders it.
 */
export function blockedTour(result, { story = {}, platform, dir } = {}) {
  const b = result?.blocker ?? { class: 'script', reason: result?.error ?? 'it did not finish' };
  const cls = blockerClass(b.class);
  const id = story.id ?? 'Story';
  const v = b.validation ? readMaybe(path.join(b.validation, 'validation.json')) ?? readMaybe(path.join(b.validation, 'report.json')) : null;
  const cause = firstCauseText(v?.firstCause);
  const criteria = story.acceptanceCriteria ?? [];
  const scenes = [];
  scenes.push({ title: `${id}: blocked`, narration: `${id}${story.title ? `, ${story.title}` : ''}. The video could not be made, because ${SAY_CLASS[cls]}. Here is what stopped it.`,
    slide: { kicker: 'aft make · blocked', heading: `${id}: blocked`, ...(story.title ? { subtitle: short(story.title, 120) } : {}), callout: { text: CLASS_TEXT[cls], tone: cls === 'script' ? 'warn' : 'bad' } } });
  const where = [b.scene ? `scene ${b.scene}` : null, b.step != null && b.step !== '-' ? `step ${b.step}` : null].filter(Boolean).join(', ');
  scenes.push({ title: 'What failed', narration: `It stopped ${where ? `at ${where}` : 'before recording'}: ${SAY_CLASS[cls]}.${cause ? ' The first cause is shown on the slide.' : ''}`,
    slide: { kicker: cls.toUpperCase(), heading: 'What failed', bullets: [
      { text: `Class: ${CLASS_TEXT[cls]}`, tone: cls === 'script' ? 'warn' : 'bad' },
      ...(where ? [`Where: ${where}`] : []),
      ...(b.error ? [{ text: `Error: ${short(b.error)}`, tone: 'bad' }] : []),
      ...(cause ? [`First cause: ${short(cause)}`] : []),
      ...(b.reason && b.reason !== b.error ? [`Why it stopped: ${short(b.reason)}`] : []),
    ].slice(0, 8) } });
  const shot = b.screenshot ?? (b.validation ? path.join(b.validation, 'screens', 'failure.png') : null);
  if (dir && shot && fs.existsSync(shot)) {
    fs.mkdirSync(path.join(dir, 'blocked'), { recursive: true });
    fs.copyFileSync(shot, path.join(dir, 'blocked', 'failure.png'));
    scenes.push({ title: 'The page when it failed', narration: 'This is the page at the moment it failed.',
      slide: { heading: 'The page when it failed', image: 'blocked/failure.png', caption: short(where ? `At ${where}` : 'At the failure', 100), imageSide: false } });
  }
  if (criteria.length) {
    const ev = new Map((v?.review?.evidence ?? []).map(e => [String(e.id), e.strength]));
    const row = (text, i) => {
      const strength = ev.get(String(i + 1));
      const cell = strength === 'failed' ? { status: '✗ not met', tone: 'bad' }
        : strength === 'strong' || strength === 'moderate' ? { status: '✓ checked', tone: 'ok' }
          : strength === 'weak' ? { status: '△ weak evidence', tone: 'warn' }
            : strength === 'none' ? { status: 'not checked', tone: 'warn' } : { status: 'not reached', tone: 'info' };
      return { cells: [`AC${i + 1}`, short(text, 90), cell.status], tone: cell.tone };
    };
    scenes.push({ title: 'Acceptance criteria', narration: `The story has ${criteria.length} acceptance ${criteria.length === 1 ? 'criterion' : 'criteria'}. The table shows how far each one got.`,
      slide: { heading: 'Acceptance criteria', table: { head: ['', 'Criterion', 'Status'], rows: criteria.slice(0, 12).map(row) } } });
  }
  const next = {
    criterion: ['The app does not show what the criterion needs: report it to the app\'s owners with the validation run folder', 'If the check itself is wrong, correct it in tour.json and validate again'],
    app: ['The app showed an error during the step: the first cause names the failing request or message', 'Report it to the app\'s owners with the validation run folder'],
    script: ['Every fix that was tried is in repair.json', 'Carry on by hand with aft converse on this run folder, or raise --rounds'],
    blocked: [`The question: ${short(b.reason ?? b.error, 120)}`, 'Answer it by hand with aft converse on this run folder'],
  }[cls];
  scenes.push({ title: 'Look next', narration: 'What to look at next is on the slide.',
    slide: { heading: 'Look next', bullets: next, ...(b.validation || platform ? { note: short([platform ? `Platform ${platform}` : null, b.validation ? `Validation run: ${path.basename(b.validation)}` : null].filter(Boolean).join(' · '), 120) } : {}) } });
  return {
    ...(dir ? { $schema: schemaRef(dir, 'tour') } : {}),
    name: `${id}-blocked`,
    story: Object.fromEntries(Object.entries({ id: story.id, title: story.title, acceptanceCriteria: criteria.length ? criteria : undefined }).filter(([, x]) => x != null)),
    style: 'explainer', generatedBy: 'aft make (blocked)', plannedAt: new Date().toISOString(),
    scenes,
  };
}
