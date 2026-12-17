// Story intake (src/stories.mjs): references, Jira issues from recorded responses (never a real Jira), platform
// resolution in a temporary platforms/ folder, and the comment posted back. Everything here runs in-process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { adfToText, commentFor, fakeFetch, fakeOrGlobalFetch, fetchStory, jiraConfig, parseRef, publish, readStoryInput, resolvePlatform, storyFromIssue } from '../src/stories.mjs';
import { inventoryFor, parseStory } from '../src/plan.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const JIRA = path.join(here, 'fixture', 'jira');
const read = f => JSON.parse(fs.readFileSync(path.join(JIRA, f), 'utf8'));
const tmps = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-stories-')); tmps.push(d); return d; };
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });

const BASE = 'https://example.atlassian.net';
const config = { baseUrl: BASE, email: 'bot@example.test', token: 'tok' };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** A fakeFetch file in a temp folder (its .posted.jsonl lands there too), from the recorded responses. */
function fixturesFile(extra = {}) {
  const file = path.join(tmp(), 'jira.json');
  fs.writeFileSync(file, JSON.stringify({
    'GET /rest/api/3/issue/DEMO-101?expand=names,renderedFields': { status: 200, body: read('issue-ac-field.json') },
    'GET /rest/api/3/issue/DEMO-101/remotelink': { status: 200, body: read('remotelinks.json') },
    'GET /rest/api/3/issue/DEMO-102?expand=names,renderedFields': { status: 200, body: read('issue-desc-list.json') },
    'GET /rest/api/3/issue/DEMO-102/remotelink': { status: 200, body: [] },
    'GET /rest/api/3/attachment/content/20001': { status: 200, bodyBase64: PNG },
    ...extra,
  }, null, 1));
  return file;
}
/** fakeFetch plus a log of every request it was asked for. */
function spy(file) {
  const f = fakeFetch(file);
  const calls = [];
  const fn = async (url, init = {}) => { const u = new URL(url); calls.push(`${init.method ?? 'GET'} ${u.pathname}${u.search}`); return f(url, init); };
  return Object.assign(fn, { calls });
}

describe('parseRef', () => {
  test('keys, Jira URLs, files, stdin and text', () => {
    assert.deepEqual(parseRef('RMS-6795'), { kind: 'jira', key: 'RMS-6795' });
    assert.deepEqual(parseRef(' DEMO-1 '), { kind: 'jira', key: 'DEMO-1' });
    assert.deepEqual(parseRef('https://example.atlassian.net/browse/DEMO-12'), { kind: 'jira', key: 'DEMO-12', url: 'https://example.atlassian.net/browse/DEMO-12' });
    const sel = 'https://example.atlassian.net/jira/software/projects/DEMO/boards/1?selectedIssue=DEMO-33';
    assert.deepEqual(parseRef(sel), { kind: 'jira', key: 'DEMO-33', url: sel });
    const file = path.join(tmp(), 'story.md');
    fs.writeFileSync(file, 'X-1 "A story"');
    assert.deepEqual(parseRef(file), { kind: 'file', file: path.resolve(file) });
    assert.deepEqual(parseRef('-'), { kind: 'stdin' });
    assert.deepEqual(parseRef('As a user I want things'), { kind: 'text', text: 'As a user I want things' });
    assert.equal(parseRef('https://example.test/other/page').kind, 'text');
    assert.equal(parseRef('rms-1').kind, 'text', 'keys are upper case');
  });
});

describe('jiraConfig', () => {
  test('names every missing variable, as a usage error', () => {
    assert.throws(() => jiraConfig({ JIRA_BASE_URL: BASE }), e => e.usage === true && /JIRA_EMAIL/.test(e.message) && /JIRA_TOKEN/.test(e.message) && !/JIRA_BASE_URL,/.test(e.message));
    assert.throws(() => jiraConfig({}), /JIRA_BASE_URL, JIRA_EMAIL, JIRA_TOKEN/);
    assert.deepEqual(jiraConfig({ JIRA_BASE_URL: `${BASE}/`, JIRA_EMAIL: 'a@b.test', JIRA_TOKEN: 't' }), { baseUrl: BASE, email: 'a@b.test', token: 't' });
  });
});

describe('adfToText', () => {
  test('paragraphs, lists (nested, ordered), code and mentions', () => {
    const doc = { type: 'doc', version: 1, content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Hello ' }, { type: 'mention', attrs: { text: '@Pat' } }, { type: 'hardBreak' }, { type: 'text', text: 'next line' }] },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] },
          { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one.a' }] }] }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] }] },
      { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'first' }] }] }] },
      { type: 'codeBlock', attrs: { language: 'sh' }, content: [{ type: 'text', text: 'npm test' }] },
      { type: 'paragraph', content: [{ type: 'mention', attrs: { text: 'Sam' } }, { type: 'text', text: ' see ' }, { type: 'inlineCard', attrs: { url: 'https://x.test/y' } }] },
    ] };
    assert.equal(adfToText(doc), [
      'Hello @Pat\nnext line', '', '- one\n  - one.a\n- two', '', '- first', '', '```sh\nnpm test\n```', '', '@Sam see https://x.test/y'].join('\n'));
    assert.equal(adfToText('plain'), 'plain');
    assert.equal(adfToText(null), '');
  });
});

describe('storyFromIssue', () => {
  test('the acceptance-criteria custom field, PRs from remote links and the description, images only', () => {
    const issue = read('issue-ac-field.json');
    const s = storyFromIssue(issue, { names: issue.names, remoteLinks: read('remotelinks.json'), baseUrl: BASE });
    assert.equal(s.id, 'DEMO-101');
    assert.equal(s.title, 'Clear completed tasks');
    assert.equal(s.project, 'DEMO');
    assert.deepEqual(s.source, { kind: 'jira', key: 'DEMO-101', url: `${BASE}/browse/DEMO-101` });
    assert.deepEqual(s.acceptanceCriteria, ['With some tasks completed, the footer shows a "Clear completed" action.',
      'Clear completed removes only the completed tasks.', 'The items-left counter is unchanged by clearing.']);
    assert.match(s.text, /^DEMO-101 "Clear completed tasks"\n/);
    assert.match(s.text, /Asked by @Pat Example/);
    assert.match(s.text, /\nAcceptance criteria:\n- With some tasks/);
    // story.md reads back to the same story through parseStory.
    const again = parseStory(s.text);
    assert.equal(again.id, 'DEMO-101');
    assert.equal(again.title, 'Clear completed tasks');
    assert.deepEqual(again.acceptanceCriteria, s.acceptanceCriteria);
    assert.deepEqual(s.links.map(l => [l.kind, l.url]), [
      ['pr', 'https://dev.azure.com/example/todo/_git/web/pullrequest/77'],
      ['link', 'https://wiki.example.test/display/DEMO/Design'],
      ['pr', 'https://github.com/example/todo/pull/42'],
      ['issue', `${BASE}/browse/DEMO-90`],
    ]);
    assert.deepEqual(s.attachments.map(a => [a.filename, a.mimeType]), [['footer before.png', 'image/png'], ['huge.jpg', 'image/jpeg']]);
  });

  test('criteria only in the description list', () => {
    const issue = read('issue-desc-list.json');
    const s = storyFromIssue(issue, { names: issue.names, baseUrl: BASE });
    assert.deepEqual(s.acceptanceCriteria, ['The Active filter hides completed tasks.', 'The All filter shows every task again.']);
    assert.equal(s.title, "Filter by 'Active'", 'quotes in a summary would end the title early');
    assert.equal(s.text, ['DEMO-102 "Filter by \'Active\'"', '', 'Show only the tasks still to do.', '', 'Acceptance criteria:',
      '- The Active filter hides completed tasks.', '- The All filter shows every task again.'].join('\n'));
    assert.deepEqual(parseStory(s.text).acceptanceCriteria, s.acceptanceCriteria);
    assert.deepEqual(s.links, []);
    assert.deepEqual(s.attachments, []);
  });

  test('a string criteria field', () => {
    const s = storyFromIssue({ key: 'DEMO-5', fields: { summary: 'Thing', customfield_1: '1. It shows the thing.\n2. It hides the other thing.' } }, { names: { customfield_1: 'Acceptance criteria' } });
    assert.deepEqual(s.acceptanceCriteria, ['It shows the thing.', 'It hides the other thing.']);
    assert.equal(s.project, 'DEMO');
  });
});

describe('fetchStory and readStoryInput (recorded responses)', () => {
  test('fetchStory asks for the issue and its remote links, and saves image attachments', async () => {
    const fetch = spy(fixturesFile());
    const dir = tmp();
    const s = await fetchStory('DEMO-101', { config, fetch, dir });
    assert.deepEqual(fetch.calls, [
      'GET /rest/api/3/issue/DEMO-101?expand=names,renderedFields',
      'GET /rest/api/3/issue/DEMO-101/remotelink',
      'GET /rest/api/3/attachment/content/20001',
    ], 'the 20 MB image is never downloaded, the PDF is no image');
    const saved = s.attachments.find(a => a.file);
    assert.equal(path.dirname(saved.file), path.join(dir, 'story', 'attachments'));
    assert.equal(path.basename(saved.file), 'footer-before.png');
    assert.ok(fs.statSync(saved.file).size > 0);
    assert.match(s.attachments.find(a => a.filename === 'huge.jpg').skipped, /10 MB/);
  });

  test('a 404 says the issue is missing', async () => {
    await assert.rejects(fetchStory('DEMO-999', { config, fetch: fakeFetch(fixturesFile()) }), e => e.status === 404 && /DEMO-999/.test(e.message));
  });

  test('readStoryInput by key through AFT_JIRA_FIXTURES writes story.json and story.md', async () => {
    const file = fixturesFile();
    const env = { JIRA_BASE_URL: BASE, JIRA_EMAIL: 'bot@example.test', JIRA_TOKEN: 'tok', AFT_JIRA_FIXTURES: file };
    assert.notEqual(fakeOrGlobalFetch(env), globalThis.fetch);
    const dir = tmp();
    const s = await readStoryInput(`${BASE}/browse/DEMO-102`, { env, dir });
    assert.equal(s.id, 'DEMO-102');
    assert.equal(s.source.url, `${BASE}/browse/DEMO-102`);
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'story.json'), 'utf8'));
    assert.equal(json.schema, 'aft-story/1');
    assert.deepEqual(json.acceptanceCriteria, s.acceptanceCriteria);
    assert.equal(fs.readFileSync(path.join(dir, 'story.md'), 'utf8'), `${s.text}\n`);
    assert.ok(!fs.existsSync(`${file}.posted.jsonl`), 'reading posts nothing');
  });

  test('a key with no Jira settings is a usage error', async () => {
    await assert.rejects(readStoryInput('DEMO-1', { env: {} }), e => e.usage && /JIRA_BASE_URL/.test(e.message));
  });

  test('a file, stdin and --text', async () => {
    const dir = tmp();
    const story = fs.readFileSync(path.join(here, '..', 'examples', 'stories', 'TODO-202.md'), 'utf8');
    const f = await readStoryInput(path.join(here, '..', 'examples', 'stories', 'TODO-202.md'), { dir });
    assert.equal(f.source.kind, 'file');
    assert.deepEqual(f.acceptanceCriteria, parseStory(story).acceptanceCriteria);
    assert.equal(f.project, 'TODO');
    assert.ok(fs.existsSync(path.join(dir, 'story.md')));
    const s = await readStoryInput('-', { stdin: Readable.from([story]) });
    assert.equal(s.source.kind, 'stdin');
    assert.equal(s.id, 'TODO-202');
    const t = await readStoryInput(undefined, { text: 'APP-7 "Export"\nSee https://github.com/x/y/pull/9\nAcceptance criteria:\n- Export makes a file.' });
    assert.deepEqual(t.source, { kind: 'text' });
    assert.deepEqual(t.links.map(l => l.kind), ['pr']);
    await assert.rejects(readStoryInput('-', { stdin: Readable.from(['  ']) }), e => e.usage);
    await assert.rejects(readStoryInput(undefined, {}), e => e.usage);
  });
});

describe('resolvePlatform', () => {
  const withPlatforms = async fn => {
    const root = path.join(tmp(), 'platforms');
    const write = (f, v) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), JSON.stringify(v)); };
    write('alpha/platform.json', { projects: ['DEMO'] });
    write('alpha/environments.json', { default: 'local', local: { baseUrl: 'http://alpha.example.test/' }, qa: { baseUrl: 'https://qa-alpha.example.test/' } });
    write('beta/platform.json', {});
    write('beta/environments.json', { default: 'dev', dev: { baseUrl: 'http://beta.example.test:8080/app/' }, staging: { baseUrl: 'https://beta-staging.example.test/' } });
    write('beta/login.json', { roles: {} });
    const old = process.env.AFT_PLATFORMS;
    process.env.AFT_PLATFORMS = root;
    try { return await fn(root); } finally { if (old === undefined) delete process.env.AFT_PLATFORMS; else process.env.AFT_PLATFORMS = old; }
  };
  const noNet = async () => null;

  test('by the story\'s project, with --app picking the environment', () => withPlatforms(async root => {
    const r = await resolvePlatform({ toolRoot: tmp(), story: { project: 'DEMO' }, probe: noNet });
    assert.deepEqual(r, { name: 'alpha', env: 'local', dir: path.join(root, 'alpha'), created: false, reason: 'project', needsLogin: false, login: false });
    const q = await resolvePlatform({ toolRoot: tmp(), story: { project: 'demo' }, app: 'https://qa-alpha.example.test/x', probe: noNet });
    assert.equal(q.env, 'qa');
  }));

  test('by the --app origin', () => withPlatforms(async () => {
    const r = await resolvePlatform({ toolRoot: tmp(), story: { project: 'OTHER' }, app: 'https://beta-staging.example.test/some/page', probe: noNet });
    assert.deepEqual([r.name, r.env, r.reason, r.created, r.login], ['beta', 'staging', 'app', false, true]);
  }));

  test('--platform given', () => withPlatforms(async () => {
    const r = await resolvePlatform({ toolRoot: tmp(), story: { project: 'DEMO' }, platform: 'beta', probe: noNet });
    assert.deepEqual([r.name, r.env, r.reason], ['beta', 'dev', 'given']);
    await assert.rejects(resolvePlatform({ toolRoot: tmp(), platform: 'nope', probe: noNet }), e => e.usage && /nope/.test(e.message));
    await assert.rejects(resolvePlatform({ toolRoot: tmp(), platform: 'beta', env: 'prod-x', probe: noNet }), /no environment "prod-x"/);
  }));

  test('scaffolds from --app, with the project, and reports a sign-in page', () => withPlatforms(async root => {
    const probes = [];
    const probe = async url => { probes.push(url); return { title: 'Shop', heading: 'Welcome', url: 'https://shop.example.test/account/login?next=/' }; };
    const r = await resolvePlatform({ toolRoot: tmp(), story: { project: 'SHOP' }, app: 'https://shop.example.test/', probe });
    assert.deepEqual([r.name, r.env, r.reason, r.created, r.needsLogin], ['shop', 'local', 'scaffold', true, true]);
    assert.deepEqual(probes, ['https://shop.example.test/'], 'probed once');
    const pj = JSON.parse(fs.readFileSync(path.join(root, 'shop', 'platform.json'), 'utf8'));
    assert.deepEqual(pj.projects, ['SHOP']);
    assert.ok(pj.$schema && Object.keys(pj)[0] === '$schema');
    assert.ok(!fs.existsSync(path.join(root, 'shop', 'login.json')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'shop', 'environments.json'), 'utf8')).local.baseUrl, 'https://shop.example.test/');
    const smoke = JSON.parse(fs.readFileSync(path.join(root, 'shop', 'tours', 'smoke.tour.json'), 'utf8'));
    assert.deepEqual(smoke.scenes[0].steps, [{ verify: { role: 'heading', name: 'Welcome' } }, { verify: { title: 'Shop' } }]);
    // Next time the project matches; another --app with no project gets the host's name.
    const again = await resolvePlatform({ toolRoot: tmp(), story: { project: 'SHOP' }, probe: async () => ({ url: 'https://shop.example.test/' }) });
    assert.deepEqual([again.name, again.reason, again.needsLogin], ['shop', 'project', false]);
    const host = await resolvePlatform({ toolRoot: tmp(), story: { project: null }, app: 'http://intranet.example.test:3000/', probe: async () => ({ url: 'https://sso.example.test/' }) });
    assert.deepEqual([host.name, host.created, host.needsLogin], ['intranet', true, true]);
  }));

  test('no match and no --app is a usage error; scaffold: false never creates', () => withPlatforms(async root => {
    await assert.rejects(resolvePlatform({ toolRoot: tmp(), story: { project: 'ZED' }, probe: noNet }), e => e.usage && /--app/.test(e.message));
    await assert.rejects(resolvePlatform({ toolRoot: tmp(), story: { project: 'ZED' }, app: 'http://zed.example.test/', scaffold: false, probe: noNet }), e => e.usage);
    assert.ok(!fs.existsSync(path.join(root, 'zed')));
  }));
});

describe('commentFor and publish', () => {
  const story = { id: 'DEMO-101', acceptanceCriteria: ['Shows the action.', 'Removes completed.'] };
  const report = { review: { label: 'PASSED', open: 0 }, criteria: [
    { id: 'setup', text: '', status: 'met' },
    { id: '1', text: 'Shows the action.', status: 'met' },
    { id: '2', text: '', status: 'NOT MET' }] };

  test('the comment: verdict line, criteria table, link', () => {
    const doc = commentFor({ story, report, link: 'https://aft.example.test/files/v.mp4?sig=x' });
    const cell = (t, h) => ({ type: h ? 'tableHeader' : 'tableCell', attrs: {}, content: [{ type: 'paragraph', content: [{ type: 'text', text: t, ...(h ? { marks: [{ type: 'strong' }] } : {}) }] }] });
    assert.deepEqual(doc, { type: 'doc', version: 1, content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'AutoFeatureTour: PASSED', marks: [{ type: 'strong' }] }, { type: 'text', text: ' · 1 of 2 acceptance criteria met' }] },
      { type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default' }, content: [
        { type: 'tableRow', content: [cell('AC', true), cell('Criterion', true), cell('Status', true)] },
        { type: 'tableRow', content: [cell('1'), cell('Shows the action.'), cell('met')] },
        { type: 'tableRow', content: [cell('2'), cell('Removes completed.'), cell('NOT MET')] }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Video: ' }, { type: 'text', text: 'https://aft.example.test/files/v.mp4?sig=x', marks: [{ type: 'link', attrs: { href: 'https://aft.example.test/files/v.mp4?sig=x' } }] }] },
    ] });
    const att = commentFor({ story, report: { review: { label: 'FAILED', summary: 'AC2 not met' } }, video: '/x/tour_a.mp4' });
    assert.deepEqual(att.content[0].content[1], { type: 'text', text: ' · AC2 not met' });
    assert.deepEqual(att.content[1].content[1].content.map(c => c.content[0].content[0].text), ['1', 'Shows the action.', 'not run']);
    assert.deepEqual(att.content.at(-1), { type: 'paragraph', content: [{ type: 'text', text: 'Video attached: ' }, { type: 'text', text: 'tour_a.mp4', marks: [{ type: 'code' }] }] });
  });

  test('publish: the attachment then the comment, both only to the fake', async () => {
    const file = fixturesFile({
      'POST /rest/api/3/issue/DEMO-101/attachments': { status: 200, body: [{ id: '30001', filename: 'tour.mp4' }] },
      'POST /rest/api/3/issue/DEMO-101/comment': { status: 201, body: { id: '40001' } },
    });
    const video = path.join(tmp(), 'tour_DEMO-101.mp4');
    fs.writeFileSync(video, Buffer.alloc(1234, 1));
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => { throw new Error('the network was touched'); };
    try {
      const r = await publish({ key: 'DEMO-101', config, fetch: fakeFetch(file), report, video, story });
      assert.deepEqual(r, { commentId: '40001', attachmentId: '30001', url: `${BASE}/browse/DEMO-101?focusedCommentId=40001` });
    } finally { globalThis.fetch = realFetch; }
    const posted = fs.readFileSync(`${file}.posted.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(posted.length, 2);
    assert.deepEqual(posted.map(p => `${p.method} ${p.path}`), ['POST /rest/api/3/issue/DEMO-101/attachments', 'POST /rest/api/3/issue/DEMO-101/comment']);
    assert.equal(posted[0].body, '<multipart 1234 bytes>');
    const body = JSON.parse(posted[1].body).body;
    assert.equal(body.type, 'doc');
    assert.deepEqual(body.content.at(-1).content[1].text, 'tour_DEMO-101.mp4');
  });

  test('a failed post is an error naming the status', async () => {
    const file = fixturesFile();
    await assert.rejects(publish({ key: 'DEMO-101', config, fetch: fakeFetch(file), report, link: 'https://x.test/v' }), e => e.status === 404 && /comment/.test(e.message));
    assert.equal(fs.readFileSync(`${file}.posted.jsonl`, 'utf8').trim().split('\n').length, 1, 'no video: only the comment was tried');
  });
});

describe('inventoryFor', () => {
  test('carries test ids, ids, the ARIA snapshot and opened tabs and menus, trimmed', () => {
    const page = { path: '/', title: 'T', headings: [{ name: 'H' }], links: [], buttons: [{ name: 'Go' }], fields: [], tabs: [{ name: 'A' }], excerpt: 'x',
      testIds: Array.from({ length: 50 }, (_, i) => ({ testId: `t${i}`, role: 'button', name: `B${i}` })),
      ids: [{ id: 'save', role: 'button', name: 'Save' }],
      aria: 'a'.repeat(7000),
      opened: [{ trigger: { role: 'tab', name: 'B' }, kind: 'tab', aria: 'b'.repeat(2000), buttons: ['Run'], fields: [], menuitems: [] },
        { trigger: { role: 'button', name: 'More' }, kind: 'menu', aria: '- menu', buttons: [], fields: [], menuitems: ['Rename', 'Delete'] }] };
    const [inv] = inventoryFor({ pages: [page] });
    assert.equal(inv.testIds.length, 40);
    assert.deepEqual(inv.testIds[0], { testId: 't0', role: 'button', name: 'B0' });
    assert.deepEqual(inv.ids, [{ id: 'save', role: 'button', name: 'Save' }]);
    assert.ok(inv.aria.length <= 3002 && inv.aria.startsWith('aaa'));
    assert.ok(inv.opened[0].aria.length <= 1502);
    assert.deepEqual(inv.opened[1], { trigger: { role: 'button', name: 'More' }, kind: 'menu', aria: '- menu', buttons: [], fields: [], menuitems: ['Rename', 'Delete'] });
    // An older discovery (no new fields) reads as before.
    const [old] = inventoryFor({ pages: [{ ...page, testIds: undefined, ids: undefined, aria: undefined, opened: undefined }] });
    assert.deepEqual(Object.keys(old), ['path', 'title', 'headings', 'nav', 'links', 'buttons', 'fields', 'tabs', 'excerpt']);
  });
});
