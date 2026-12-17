// Discovery (src/discover.mjs) against two static pages served from test/fixture/discover/: test ids, stable ids, the
// ARIA snapshot, and tabs and menus opened one level deep, without ever clicking a destructive name or a menu's items.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { discover } from '../src/discover.mjs';
import { inventoryFor } from '../src/plan.mjs';
import { e2e } from './tier.mjs';

const pagesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixture', 'discover');

describe('discover: richer inventory', e2e({ timeout: 120000 }), () => {
  let server, base, out;
  const hits = [];
  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/hit') { hits.push(u.searchParams.get('what')); res.writeHead(204).end(); return; }
      const name = u.pathname === '/' ? 'index.html' : path.basename(u.pathname);
      const file = path.join(pagesDir, name);
      if (!fs.existsSync(file)) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(fs.readFileSync(file));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}/`;
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-discover-'));
  });
  after(() => { server?.close(); if (out) fs.rmSync(out, { recursive: true, force: true }); });

  test('test ids, ids, aria and opened tabs and menus; nothing destructive clicked', async () => {
    const d = await discover({ url: base, outDir: out, maxPages: 4 });
    assert.equal(d.pages.length, 2);
    const [home, settings] = d.pages;
    assert.equal(home.title, 'Discover fixture');

    const ids = home.testIds.map(t => t.testId);
    assert.ok(ids.includes('new-project') && ids.includes('search-box'), ids.join(', '));
    assert.deepEqual(home.testIds.find(t => t.testId === 'new-project'), { testId: 'new-project', role: 'button', name: 'New project' });
    assert.deepEqual(home.testIds.find(t => t.testId === 'search-box'), { testId: 'search-box', role: 'textbox', name: 'Search projects' });
    const plain = home.ids.map(i => i.id);
    assert.ok(plain.includes('more') && plain.includes('new-project'), plain.join(', '));
    assert.ok(!plain.includes(':r1:') && !plain.includes('mat-input-12'), 'generated ids are left out');

    assert.match(home.aria, /heading "Projects"/);
    assert.match(home.aria, /tab "Activity"/);
    assert.ok(home.aria.length <= 6002);

    const tab = home.opened.find(o => o.kind === 'tab');
    assert.deepEqual(tab.trigger, { role: 'tab', name: 'Activity' });
    assert.ok(tab.buttons.includes('Refresh feed'), JSON.stringify(tab));
    assert.match(tab.aria, /Refresh feed/);
    assert.ok(!home.opened.some(o => /Remove/.test(o.trigger.name)), 'a destructive tab name is never clicked');
    const menu = home.opened.find(o => o.kind === 'menu');
    assert.deepEqual(menu.trigger, { role: 'button', name: 'More actions' });
    assert.deepEqual(menu.menuitems, ['Rename', 'Delete']);
    assert.match(menu.aria, /menuitem "Delete"/);
    assert.ok(!home.opened.some(o => /Delete/.test(o.trigger.name)));
    assert.deepEqual(hits, [], `nothing destructive (or any menu item) was clicked: ${hits.join(', ')}`);

    assert.deepEqual(settings.testIds.map(t => t.testId), ['display-name', 'save-settings']);
    assert.deepEqual(settings.opened, [], 'a page with no tabs or menus');
    assert.equal(settings.testIds[0].name, 'Display name');

    const inv = inventoryFor(d);
    assert.ok(inv[0].testIds.length && inv[0].aria && inv[0].opened.length === 2);
    assert.ok(fs.existsSync(path.join(out, 'discovery.json')));
  });

  test('open: false clicks nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-discover-'));
    try {
      const d = await discover({ url: base, outDir: dir, maxPages: 1, open: false });
      assert.deepEqual(d.pages[0].opened, []);
      assert.ok(d.pages[0].testIds.length);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
