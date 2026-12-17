// Story intake: where a story comes from (a Jira key or URL, a file, stdin, pasted text), which platform it runs on,
// and (for `aft make --publish`) the comment that goes back on the ticket.
//
//   parseRef(arg)                 what an argument names: { kind: 'jira'|'file'|'stdin'|'text', … }
//   readStoryInput(arg, opts)     → Story, written as <dir>/story.json and <dir>/story.md (the text parseStory reads)
//   fetchStory(key, opts)         Jira REST v3 (Basic auth, JIRA_BASE_URL / JIRA_EMAIL / JIRA_TOKEN): summary,
//                                 description, acceptance criteria (the custom field named so, else the description's
//                                 list), image attachments (context for the planner) and linked PRs
//   resolvePlatform(opts)         the platform for a story: by "projects" in platform.json, by the --app origin, else a
//                                 new one scaffolded from --app (reports needsLogin; never signs in)
//   commentFor / publish          the verdict, criteria table and video, posted on the ticket (only with --publish)
//
// Tests never reach Jira: AFT_JIRA_FIXTURES=<file.json> answers every request from recorded responses (fakeFetch) and
// appends writes to <file>.posted.jsonl. Nothing in this file knows about a particular app.

import fs from 'node:fs';
import path from 'node:path';
import { parseStory } from './plan.mjs';
import { homeOf, initPlatform, listPlatforms, platformsDir } from './platform.mjs';

export const KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const PR = /\/pull\/\d+|\/pullrequest\/\d+|\/merge_requests\/\d+/;
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const SAFE = /^[A-Za-z0-9_-]+$/;

const usageError = msg => Object.assign(new Error(msg), { usage: true });

// ---- What an argument names --------------------------------------------------------------------------------------

/** A Jira key, a Jira URL (…/browse/KEY or ?selectedIssue=KEY), '-' (stdin), an existing file, else story text. */
export function parseRef(arg) {
  const s = String(arg ?? '').trim();
  if (s === '-') return { kind: 'stdin' };
  if (KEY.test(s)) return { kind: 'jira', key: s };
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const key = u.pathname.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)(?:\/|$)/)?.[1] ?? u.searchParams.get('selectedIssue');
      if (key && KEY.test(key)) return { kind: 'jira', key, url: s };
    } catch { /* not a URL: text */ }
  }
  if (s && !s.includes('\n') && s.length < 1024) {
    try { if (fs.statSync(s).isFile()) return { kind: 'file', file: path.resolve(s) }; } catch { /* not a file */ }
  }
  return { kind: 'text', text: String(arg ?? '') };
}

/** Jira settings from the environment (.env); a missing one is a usage error that names it. */
export function jiraConfig(env = process.env) {
  const missing = ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_TOKEN'].filter(k => !String(env[k] ?? '').trim());
  if (missing.length) throw usageError(`Jira needs ${missing.join(', ')} (in .env or the environment): JIRA_BASE_URL=https://<site>.atlassian.net, JIRA_EMAIL=<account email>, JIRA_TOKEN=<API token>`);
  return { baseUrl: String(env.JIRA_BASE_URL).trim().replace(/\/+$/, ''), email: String(env.JIRA_EMAIL).trim(), token: String(env.JIRA_TOKEN).trim() };
}

// ---- Atlassian Document Format → text ----------------------------------------------------------------------------

/** ADF to plain text: blocks separated by blank lines, bullet and ordered lists as "- item" lines (nested: indented). */
export function adfToText(adf) {
  if (adf == null) return '';
  if (typeof adf === 'string') return adf.trim();
  const inline = n => {
    if (!n) return '';
    switch (n.type) {
      case 'text': return n.text ?? '';
      case 'hardBreak': return '\n';
      case 'mention': return n.attrs?.text ? (String(n.attrs.text).startsWith('@') ? n.attrs.text : `@${n.attrs.text}`) : '@someone';
      case 'emoji': return n.attrs?.text ?? n.attrs?.shortName ?? '';
      case 'inlineCard': case 'blockCard': case 'embedCard': return n.attrs?.url ?? '';
      case 'status': return n.attrs?.text ?? '';
      case 'date': return n.attrs?.timestamp ? new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10) : '';
      default: return (n.content ?? []).map(inline).join('');
    }
  };
  const block = (n, depth = 0) => {
    if (!n) return [];
    switch (n.type) {
      case 'doc': return (n.content ?? []).flatMap(c => block(c, depth));
      case 'paragraph': case 'heading': { const t = inline(n).trim(); return t ? [t] : []; }
      case 'bulletList': case 'orderedList':
        return [(n.content ?? []).flatMap(li => listItem(li, depth)).join('\n')];
      case 'codeBlock': return [`\`\`\`${n.attrs?.language ?? ''}\n${inline(n).replace(/\n$/, '')}\n\`\`\``];
      case 'blockquote': return (n.content ?? []).flatMap(c => block(c, depth)).map(t => t.split('\n').map(l => `> ${l}`).join('\n'));
      case 'rule': return ['---'];
      case 'table': return [(n.content ?? []).map(row => (row.content ?? []).map(cell => (cell.content ?? []).flatMap(c => block(c, depth)).join(' ').replace(/\n+/g, ' ')).join(' | ')).join('\n')];
      case 'panel': case 'expand': case 'nestedExpand': case 'layoutSection': case 'layoutColumn':
        return [...(n.attrs?.title ? [n.attrs.title] : []), ...(n.content ?? []).flatMap(c => block(c, depth))];
      case 'mediaSingle': case 'mediaGroup': case 'media': return [];
      default: { const t = inline(n).trim(); return t ? [t] : []; }
    }
  };
  const listItem = (li, depth) => {
    const pad = '  '.repeat(depth);
    const parts = li.content ?? [];
    const own = parts.filter(c => !['bulletList', 'orderedList'].includes(c.type)).flatMap(c => block(c, depth)).join(' ').replace(/\s*\n\s*/g, ' ').trim();
    const nested = parts.filter(c => ['bulletList', 'orderedList'].includes(c.type)).flatMap(c => (c.content ?? []).flatMap(x => listItem(x, depth + 1)));
    return [...(own ? [`${pad}- ${own}`] : []), ...nested];
  };
  return block(adf.type ? adf : { type: 'doc', content: [].concat(adf) }).filter(Boolean).join('\n\n').trim();
}

// ---- A Jira issue → a Story --------------------------------------------------------------------------------------

const urlsIn = v => [...new Set((JSON.stringify(v ?? '').match(/https?:\/\/[^\s"'<>\\)\]]+/g) ?? []).map(u => u.replace(/[.,;:]+$/, '')))];
const linkKind = url => (PR.test(url) ? 'pr' : /\/browse\/[A-Z][A-Z0-9]+-\d+/.test(url) ? 'issue' : 'link');
const criteriaFromText = t => parseStory(`x\nAcceptance criteria:\n${t}`).acceptanceCriteria;

/** Links of a story's text: the PRs it names (other URLs are left to the text). */
function prLinks(text) {
  return urlsIn(text).filter(u => PR.test(u)).map(url => ({ kind: 'pr', url, title: url.replace(/^https?:\/\//, '') }));
}

/**
 * A Story from Jira's issue JSON (GET /rest/api/3/issue/KEY?expand=names). names: field id → display name (the
 * issue's "names"); the acceptance criteria are the field named /acceptance criteria/i, else the description's list.
 */
export function storyFromIssue(issue, { names = {}, remoteLinks = [], baseUrl } = {}) {
  const key = issue.key;
  const f = issue.fields ?? {};
  const summary = String(f.summary ?? '').replace(/"/g, "'").trim() || key;
  const description = adfToText(f.description);
  const acField = Object.keys(names).find(id => /acceptance criteria/i.test(names[id]) && f[id] != null && adfToText(f[id]));
  let criteria, body = description;
  criteria = acField ? criteriaFromText(adfToText(f[acField])) : parseStory(`${key} "${summary}"\n\n${description}`).acceptanceCriteria;
  // The description's own criteria section (if any) is cut: the criteria are written again below, as "- " lines, so
  // parseStory reads exactly these from story.md.
  const at = description.search(/acceptance criteria\s*:?/i);
  if (criteria.length && at >= 0) body = description.slice(0, at).trim();
  const text = [`${key} "${summary}"`, ...(body ? ['', body] : []),
    ...(criteria.length ? ['', 'Acceptance criteria:', ...criteria.map(c => `- ${c}`)] : [])].join('\n');
  const base = baseUrl ? baseUrl.replace(/\/+$/, '') : null;
  const links = [];
  const add = l => { if (l.url && !links.some(x => x.url === l.url)) links.push(l); };
  for (const r of remoteLinks ?? []) {
    const url = r.object?.url ?? r.url;
    if (url) add({ kind: linkKind(url), url, title: r.object?.title ?? r.title ?? url });
  }
  for (const il of f.issuelinks ?? []) {
    const other = il.outwardIssue ?? il.inwardIssue;
    if (other?.key && base) add({ kind: 'issue', url: `${base}/browse/${other.key}`, title: `${other.key}${other.fields?.summary ? ` ${other.fields.summary}` : ''}` });
  }
  for (const l of prLinks(f.description)) add(l);
  if (acField) for (const l of prLinks(f[acField])) add(l);
  const attachments = (f.attachment ?? []).filter(a => /^image\//i.test(a.mimeType ?? ''))
    .map(a => ({ filename: a.filename, mimeType: a.mimeType, size: a.size ?? null, file: null, url: a.content ?? null }));
  return {
    id: key, title: summary, text, acceptanceCriteria: criteria,
    project: f.project?.key ?? key.split('-')[0],
    source: { kind: 'jira', key, ...(base ? { url: `${base}/browse/${key}` } : {}) },
    attachments, links,
  };
}

// ---- Jira over HTTP ----------------------------------------------------------------------------------------------

const authHeaders = config => ({
  Authorization: `Basic ${Buffer.from(`${config.email}:${config.token}`).toString('base64')}`,
  Accept: 'application/json',
});

async function jiraError(res, what) {
  let detail = '';
  try { const j = await res.json(); detail = [...(j.errorMessages ?? []), ...Object.values(j.errors ?? {})].join('; '); } catch { /* not JSON */ }
  const hint = res.status === 401 ? ' (check JIRA_EMAIL and JIRA_TOKEN)' : res.status === 403 ? ' (the account may not see it)' : res.status === 404 ? ' (no such issue, or the account can\'t see it)' : '';
  return Object.assign(new Error(`Jira: ${what} answered ${res.status}${hint}${detail ? `: ${detail}` : ''}`), { status: res.status, usage: res.status === 401 });
}

/** A file name that is safe on every OS, unique in `taken`. */
function safeFileName(name, taken) {
  const ext = path.extname(String(name ?? '')).replace(/[^A-Za-z0-9.]/g, '').slice(0, 10);
  const stem = path.basename(String(name ?? 'attachment'), path.extname(String(name ?? ''))).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'attachment';
  let out = `${stem}${ext}`;
  for (let i = 2; taken.has(out.toLowerCase()); i++) out = `${stem}-${i}${ext}`;
  taken.add(out.toLowerCase());
  return out;
}

/** Fetches a Jira issue as a Story; image attachments go to <dir>/story/attachments/ (at most 5, 10 MB each). */
export async function fetchStory(key, { config, fetch = fakeOrGlobalFetch(), dir } = {}) {
  if (!KEY.test(String(key))) throw usageError(`Not a Jira key: "${key}" (like RMS-123)`);
  const cfg = config ?? jiraConfig();
  const headers = authHeaders(cfg);
  const api = `${cfg.baseUrl}/rest/api/3/issue/${encodeURIComponent(key)}`;
  const res = await fetch(`${api}?expand=names,renderedFields`, { headers });
  if (!res.ok) throw await jiraError(res, `GET issue ${key}`);
  const issue = await res.json();
  let remoteLinks = [];
  try {
    const r = await fetch(`${api}/remotelink`, { headers });
    if (r.ok) remoteLinks = await r.json();
  } catch { /* remote links are extra */ }
  const story = storyFromIssue(issue, { names: issue.names ?? {}, remoteLinks: Array.isArray(remoteLinks) ? remoteLinks : [], baseUrl: cfg.baseUrl });
  if (dir) {
    const out = path.join(dir, 'story', 'attachments');
    const taken = new Set();
    let n = 0;
    for (const a of story.attachments) {
      if (n >= MAX_ATTACHMENTS) { a.skipped = `more than ${MAX_ATTACHMENTS} images`; continue; }
      if (a.size != null && a.size > MAX_ATTACHMENT_BYTES) { a.skipped = 'over 10 MB'; continue; }
      if (!a.url) continue;
      try {
        const r = await fetch(a.url, { headers: { ...headers, Accept: '*/*' } });
        if (!r.ok) { a.skipped = `download answered ${r.status}`; continue; }
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > MAX_ATTACHMENT_BYTES) { a.skipped = 'over 10 MB'; continue; }
        fs.mkdirSync(out, { recursive: true });
        const file = path.join(out, safeFileName(a.filename, taken));
        fs.writeFileSync(file, buf);
        Object.assign(a, { file, size: buf.length });
        n++;
      } catch (e) { a.skipped = `download failed: ${e.message}`; }
    }
  }
  return story;
}

// ---- Any input → a Story -----------------------------------------------------------------------------------------

async function readAll(stream) {
  let s = '';
  for await (const chunk of stream) s += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  return s;
}

function storyFromText(text, source) {
  const s = parseStory(String(text));
  return { id: s.id, title: s.title, text: s.text, acceptanceCriteria: s.acceptanceCriteria, project: s.id ? s.id.split('-')[0] : null,
    source, attachments: [], links: prLinks(s.text) };
}

/**
 * The story an `aft make` argument names (or --text), written as <dir>/story.json and <dir>/story.md. A Jira key or URL
 * needs JIRA_BASE_URL / JIRA_EMAIL / JIRA_TOKEN in env.
 */
export async function readStoryInput(arg, { text, stdin = process.stdin, env = process.env, fetch, dir } = {}) {
  let story;
  if (text != null && text !== true && String(text).trim()) story = storyFromText(text, { kind: 'text' });
  else {
    if (arg == null || arg === true || !String(arg).trim()) throw usageError('Give a story: a Jira key or URL, a story file, "-" for stdin, or --text "<story>"');
    const ref = parseRef(arg);
    if (ref.kind === 'jira') {
      story = await fetchStory(ref.key, { config: jiraConfig(env), fetch: fetch ?? fakeOrGlobalFetch(env), dir });
      if (ref.url) story.source.url = ref.url;
    } else if (ref.kind === 'file') story = storyFromText(fs.readFileSync(ref.file, 'utf8'), { kind: 'file', file: ref.file });
    else if (ref.kind === 'stdin') {
      const t = await readAll(stdin);
      if (!t.trim()) throw usageError('Nothing came on stdin: pipe the story in, or give --text "<story>"');
      story = storyFromText(t, { kind: 'stdin' });
    } else story = storyFromText(ref.text, { kind: 'text' });
  }
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'story.json'), JSON.stringify({ schema: 'aft-story/1', ...story }, null, 2));
    fs.writeFileSync(path.join(dir, 'story.md'), story.text.trimEnd() + '\n');
  }
  return story;
}

// ---- Which platform ------------------------------------------------------------------------------------------------

const readRaw = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const originOf = u => { try { return new URL(u).origin; } catch { return null; } };

/** The default probe: what the start page shows (homeOf) and where a GET of it lands after redirects. */
async function defaultProbe(url) {
  const landed = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'follow' })
    .then(r => { r.body?.cancel?.().catch?.(() => {}); return r.url || url; }, () => null);
  if (!landed) return null;
  const home = await homeOf(url);
  return { ...(home ?? {}), url: landed };
}

/** True when the probe ended on another origin, or on a sign-in path. */
function loginNeeded(result, app) {
  if (!result?.url || !app) return false;
  try {
    const u = new URL(result.url);
    return u.origin !== new URL(app).origin || /login|signin|sso|auth/i.test(u.pathname + u.hash);
  } catch { return false; }
}

/**
 * The platform a story runs on, from platformsDir(toolRoot) (AFT_PLATFORMS honoured). Reads platform.json and
 * environments.json as raw JSON. Order: --platform given; story.project in platform.json "projects"; an environment whose
 * baseUrl has the --app origin; else (scaffold) a new platform from --app, with "projects": [story.project].
 * → { name, env, dir, created, reason: 'given'|'project'|'app'|'scaffold', needsLogin, login }
 */
export async function resolvePlatform({ toolRoot, story, app, platform, env, scaffold = true, probe = defaultProbe } = {}) {
  const root = platformsDir(toolRoot);
  const project = story?.project ? String(story.project) : null;
  const appOrigin = app ? originOf(app) : null;
  if (app && !appOrigin) throw usageError(`--app must be a URL (got "${app}")`);
  const info = name => {
    const dir = path.join(root, name);
    const environments = readRaw(path.join(dir, 'environments.json')) ?? {};
    const envs = Object.keys(environments).filter(k => k !== 'default' && k !== '$schema' && environments[k] && typeof environments[k] === 'object');
    return { dir, platform: readRaw(path.join(dir, 'platform.json')) ?? {}, environments, envs, login: fs.existsSync(path.join(dir, 'login.json')) };
  };
  const pickEnv = (p, name) => {
    if (env) {
      if (!p.envs.includes(env)) throw usageError(`Platform ${name} has no environment "${env}" (has: ${p.envs.join(', ') || 'none'})`);
      return env;
    }
    const byApp = appOrigin ? p.envs.find(e => originOf(p.environments[e].baseUrl) === appOrigin) : null;
    return byApp ?? p.environments.default ?? p.envs[0] ?? null;
  };
  const finish = async (name, p, envName, reason, created, probed) => {
    const url = app ?? (envName ? p.environments[envName]?.baseUrl : null);
    const result = probed !== undefined ? probed : url ? await probe(url).catch(() => null) : null;
    return { name, env: envName, dir: p.dir, created, reason, needsLogin: loginNeeded(result, url), login: p.login };
  };

  if (platform) {
    if (!SAFE.test(String(platform)) || !fs.existsSync(path.join(root, platform))) throw usageError(`No platform "${platform}" in ${root} (has: ${listPlatforms(root).join(', ') || 'none'})`);
    const p = info(platform);
    return finish(platform, p, pickEnv(p, platform), 'given', false);
  }
  const names = listPlatforms(root);
  if (project) {
    const hit = names.find(n => [].concat(info(n).platform.projects ?? []).some(k => String(k).toUpperCase() === project.toUpperCase()));
    if (hit) { const p = info(hit); return finish(hit, p, pickEnv(p, hit), 'project', false); }
  }
  if (appOrigin) {
    for (const n of names) {
      const p = info(n);
      const e = p.envs.find(k => originOf(p.environments[k].baseUrl) === appOrigin);
      if (e && (!env || env === e)) return finish(n, p, e, 'app', false);
    }
  }
  if (!scaffold || !app) {
    throw usageError(`No platform for ${project ? `project ${project}` : 'this story'} in ${root}${names.length ? ` (has: ${names.join(', ')})` : ''}: give --app <url> to make one, or --platform <name>${project ? `, or add "projects": ["${project}"] to a platform.json` : ''}`);
  }
  const base = (project ? project.toLowerCase() : new URL(app).hostname.split('.')[0].toLowerCase()).replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
  let name = base;
  for (let i = 2; fs.existsSync(path.join(root, name)); i++) name = `${base}-${i}`;
  const probed = await probe(app).catch(() => null);
  const home = probed && (probed.title || probed.heading) ? { title: probed.title ?? null, heading: probed.heading ?? null } : null;
  fs.mkdirSync(root, { recursive: true });
  const dir = initPlatform(root, name, { baseUrl: app, login: false, home });
  if (project) {
    const file = path.join(dir, 'platform.json');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { $schema, ...rest } = doc;
    fs.writeFileSync(file, JSON.stringify({ ...($schema ? { $schema } : {}), projects: [project], ...rest }, null, 2) + '\n');
  }
  const p = info(name);
  return finish(name, p, pickEnv(p, name), 'scaffold', true, probed);
}

// ---- Back to the ticket ------------------------------------------------------------------------------------------

const text = (t, marks) => ({ type: 'text', text: String(t), ...(marks ? { marks } : {}) });
const para = (...content) => ({ type: 'paragraph', content: content.filter(Boolean) });
const cell = (t, header = false) => ({ type: header ? 'tableHeader' : 'tableCell', attrs: {}, content: [para(text(t || ' ', header ? [{ type: 'strong' }] : undefined))] });

/** The verdict line's summary: the report's own, else criteria met and findings to decide. */
function summaryOf(report) {
  if (report?.review?.summary) return report.review.summary;
  if (report?.summary && typeof report.summary === 'string') return report.summary;
  const c = (report?.criteria ?? []).filter(x => x.id !== 'setup');
  const met = c.filter(x => /^met/.test(x.status ?? '')).length;
  const parts = [];
  if (c.length) parts.push(`${met} of ${c.length} acceptance criteria met`);
  if (report?.review?.open) parts.push(`${report.review.open} finding(s) to review`);
  return parts.join(', ');
}

/** The comment for a ticket (ADF): the verdict line, the criteria table, and the video's link or attachment name. */
export function commentFor({ story, report, video, link } = {}) {
  const label = report?.review?.label ?? (report?.status ? String(report.status).toUpperCase() : 'RESULT');
  const summary = summaryOf(report);
  const content = [para(text(`AutoFeatureTour: ${label}`, [{ type: 'strong' }]), summary ? text(` · ${summary}`) : null)];
  const storyCriteria = story?.acceptanceCriteria ?? [];
  const rows = (report?.criteria ?? []).filter(c => c.id !== 'setup')
    .map(c => [String(c.id), c.text || storyCriteria[Number(c.id) - 1] || '', c.status ?? '']);
  if (!rows.length) storyCriteria.forEach((c, i) => rows.push([String(i + 1), c, 'not run']));
  if (rows.length) {
    content.push({ type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default' }, content: [
      { type: 'tableRow', content: ['AC', 'Criterion', 'Status'].map(h => cell(h, true)) },
      ...rows.map(r => ({ type: 'tableRow', content: r.map(x => cell(x)) })),
    ] });
  }
  if (link) content.push(para(text('Video: '), text(link, [{ type: 'link', attrs: { href: link } }])));
  else if (video) content.push(para(text('Video attached: '), text(path.basename(video), [{ type: 'code' }])));
  return { type: 'doc', version: 1, content };
}

/**
 * Posts the result on the ticket: the video as an attachment (unless over 100 MB: then the link only), then the comment.
 * → { commentId, attachmentId|null, url }
 */
export async function publish({ key, config, fetch = fakeOrGlobalFetch(), report, video, link, story } = {}) {
  if (!KEY.test(String(key))) throw usageError(`Not a Jira key: "${key}"`);
  const cfg = config ?? jiraConfig();
  const headers = authHeaders(cfg);
  const api = `${cfg.baseUrl}/rest/api/3/issue/${encodeURIComponent(key)}`;
  let attachmentId = null, attached = null;
  if (video && fs.existsSync(video) && fs.statSync(video).size <= MAX_VIDEO_BYTES) {
    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(video)], { type: 'video/mp4' }), path.basename(video));
    const res = await fetch(`${api}/attachments`, { method: 'POST', headers: { ...headers, 'X-Atlassian-Token': 'no-check' }, body: form });
    if (!res.ok) throw await jiraError(res, `POST attachment on ${key}`);
    const j = await res.json().catch(() => null);
    attachmentId = (Array.isArray(j) ? j[0]?.id : j?.id) ?? null;
    attached = video;
  }
  const body = commentFor({ story, report, video: attached, link });
  if (!attached && !link && video) body.content.push(para(text(`The video (${path.basename(video)}) is too large to attach here.`)));
  const res = await fetch(`${api}/comment`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) });
  if (!res.ok) throw await jiraError(res, `POST comment on ${key}`);
  const j = await res.json().catch(() => ({}));
  const commentId = j?.id ?? null;
  return { commentId, attachmentId, url: `${cfg.baseUrl}/browse/${key}${commentId ? `?focusedCommentId=${commentId}` : ''}` };
}

// ---- Recorded responses for tests ----------------------------------------------------------------------------------

async function bodySummary(body) {
  if (body == null) return null;
  if (typeof body === 'string') return body;
  if (body instanceof FormData) {
    let n = 0;
    for (const [, v] of body.entries()) n += typeof v === 'string' ? Buffer.byteLength(v) : v.size;
    return `<multipart ${n} bytes>`;
  }
  if (body instanceof Blob) return `<${body.size} bytes>`;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return `<${body.byteLength} bytes>`;
  return String(body);
}

/**
 * A fetch that answers from a JSON file of recorded responses and never touches the network:
 * { "<METHOD> <path?query>": { status, body, headers?, bodyBase64? } }. Writes are appended to <file>.posted.jsonl.
 * An unknown request is answered 404.
 */
export function fakeFetch(file) {
  const fixtures = JSON.parse(fs.readFileSync(file, 'utf8'));
  return async (input, init = {}) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    const method = String(init.method ?? 'GET').toUpperCase();
    const key = `${method} ${u.pathname}${u.search}`;
    if (method === 'POST' || method === 'PUT') {
      fs.appendFileSync(`${file}.posted.jsonl`, JSON.stringify({ method, path: `${u.pathname}${u.search}`, body: await bodySummary(init.body) }) + '\n');
    }
    const hit = fixtures[key];
    if (!hit) return new Response(JSON.stringify({ errorMessages: [`fake Jira: nothing recorded for ${key}`] }), { status: 404, headers: { 'content-type': 'application/json' } });
    const status = hit.status ?? 200;
    const noBody = status === 204 || status === 304;
    const payload = noBody ? null : hit.bodyBase64 != null ? Buffer.from(hit.bodyBase64, 'base64') : typeof hit.body === 'string' ? hit.body : JSON.stringify(hit.body ?? null);
    const type = hit.bodyBase64 != null ? 'application/octet-stream' : typeof hit.body === 'string' ? 'text/plain' : 'application/json';
    const res = new Response(payload, { status, headers: { 'content-type': type, ...(hit.headers ?? {}) } });
    Object.defineProperty(res, 'url', { value: u.href });
    return res;
  };
}

/** fakeFetch(AFT_JIRA_FIXTURES) when it is set, else the real fetch. */
export function fakeOrGlobalFetch(env = process.env) {
  return env.AFT_JIRA_FIXTURES ? fakeFetch(path.resolve(env.AFT_JIRA_FIXTURES)) : globalThis.fetch.bind(globalThis);
}
