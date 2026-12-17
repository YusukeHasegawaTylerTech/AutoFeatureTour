// Discovery: crawls an app from a start URL (same origin, breadth first) and records what each screen offers:
// title, headings, navigation, buttons, form fields, tabs, test ids, stable element ids, the ARIA snapshot and a text
// excerpt, plus a screenshot. `aft plan` turns this into a tour. It navigates and reads; the only clicks are on tabs and
// menu buttons (aria-haspopup), one level deep, to list what they reveal ("opened"; open: false turns it off): never on
// a name that looks destructive (SKIP), never on a menu's items, and each is undone (Escape for a menu, a reload after
// the tabs). Point it at a demo or test instance all the same: some apps change state on GET.

import fs from 'node:fs';
import path from 'node:path';
// Playwright loads when a browser is launched, so commands that need none start faster.
import { launchChromium } from './browser.mjs';
import { appError, plainActor, runSteps, settle } from './steps.mjs';
import { Workarounds } from './workarounds.mjs';
import { log } from './util.mjs';

export const SKIP = /log ?out|sign ?out|delete|remove|destroy|unsubscribe|reset|\.(pdf|zip|csv|xlsx?|docx?|png|jpe?g|mp[34]|exe)(\?|$)/i;

const MAX_TABS = 5, MAX_MENUS = 5, ARIA_CHARS = 6000, OPENED_ARIA_CHARS = 3000;

/** Page key for "already seen": origin + path + hash route, without query noise. */
const keyOf = u => { const x = new URL(u); return x.origin + x.pathname.replace(/\/$/, '') + (x.hash.startsWith('#/') ? x.hash : ''); };

function inventory() {
  const vis = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const name = el => (el.getAttribute('aria-label') || el.innerText || el.value || el.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const labelOf = el => {
    if (el.getAttribute('aria-label')) return el.getAttribute('aria-label');
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return l.innerText.trim(); }
    const wrap = el.closest('label'); if (wrap) return wrap.innerText.trim();
    return el.placeholder || el.name || '';
  };
  // The role a { role, name } target would use: the explicit one, else the tag's implicit one.
  const roleOf = el => {
    const r = el.getAttribute('role');
    if (r) return r.split(/\s+/)[0];
    const t = el.tagName.toLowerCase();
    if (t === 'a') return el.hasAttribute('href') ? 'link' : null;
    if (t === 'button') return 'button';
    if (/^h[1-6]$/.test(t)) return 'heading';
    if (t === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (t === 'textarea') return 'textbox';
    if (t === 'input') {
      const ty = (el.type || 'text').toLowerCase();
      return { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', image: 'button', range: 'slider', number: 'spinbutton', search: 'searchbox' }[ty] ?? 'textbox';
    }
    return { nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo', aside: 'complementary', form: 'form', dialog: 'dialog', img: 'img', ul: 'list', ol: 'list', li: 'listitem', table: 'table', tr: 'row', section: null }[t] ?? null;
  };
  const accName = el => {
    const t = el.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t)) return labelOf(el).replace(/\s+/g, ' ').trim().slice(0, 80);
    const by = el.getAttribute('aria-labelledby');
    if (by) { const n = by.split(/\s+/).map(id => document.getElementById(id)?.innerText ?? '').join(' ').replace(/\s+/g, ' ').trim(); if (n) return n.slice(0, 80); }
    return name(el);
  };
  // Ids a framework made up (":r1:", "ember123", "mat-input-3", uuids) change between builds; only hand-written ones help.
  const generated = id => id.length > 40 || !/^[A-Za-z][\w-]*$/.test(id) || /\d{3,}/.test(id) || /[0-9a-f]{8,}/i.test(id) || /[-_]\d+$/.test(id)
    || /^(ember|react|ng|mat|mui|radix|headlessui|rc|el|vue|svelte|yui|ext|gwt|j_id|uid|id)[-_]?\d/i.test(id);
  const uniq = a => [...new Map(a.filter(x => x.name || x.label).map(x => [JSON.stringify(x), x])).values()];
  const all = sel => [...document.querySelectorAll(sel)].filter(vis);
  const navRoots = all('nav, header, aside, [role=navigation], [role=menubar], [role=tablist]');
  const inNav = el => navRoots.some(n => n.contains(el));
  const INTERACTIVE = 'a[href], button, input, select, textarea, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=switch], [role=combobox], [role=textbox], [tabindex]';
  return {
    title: document.title,
    headings: all('h1, h2, h3, [role=heading]').map(h => ({ level: h.tagName, name: name(h) })).filter(h => h.name).slice(0, 12),
    links: uniq(all('a[href]').map(a => ({ name: name(a), href: a.href, nav: inNav(a) }))).slice(0, 60),
    buttons: uniq(all('button, [role=button], input[type=submit], input[type=button]').map(b => ({ name: name(b) }))).slice(0, 30),
    fields: uniq(all('input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select')
      .map(f => ({ label: labelOf(f).replace(/\s+/g, ' ').slice(0, 80), type: f.tagName === 'INPUT' ? f.type : f.tagName.toLowerCase(), placeholder: f.placeholder || undefined }))).slice(0, 25),
    tabs: uniq(all('[role=tab]').map(t => ({ name: name(t) }))).slice(0, 15),
    menuitems: uniq(all('[role=menuitem], [role=menuitemcheckbox], [role=menuitemradio]').map(m => ({ name: name(m), role: m.getAttribute('role') }))).slice(0, 30),
    testIds: [...new Map(all('[data-testid]').map(el => [el.getAttribute('data-testid'), { testId: el.getAttribute('data-testid'), role: roleOf(el), name: accName(el) }])).values()]
      .filter(x => x.testId).slice(0, 40),
    ids: [...new Map(all('[id]').filter(el => !generated(el.id) && !['HTML', 'BODY'].includes(el.tagName))
      .sort((a, b) => Number(b.matches(INTERACTIVE)) - Number(a.matches(INTERACTIVE)))
      .map(el => [el.id, { id: el.id, role: roleOf(el), name: accName(el) }])).values()].slice(0, 40),
    excerpt: (document.querySelector('main, [role=main]') ?? document.body).innerText.replace(/\s+/g, ' ').trim().slice(0, 600),
  };
}

const cut = (s, n) => (s && s.length > n ? `${s.slice(0, n)}\n…` : s ?? '');
const newOnly = (now, before, keyFn) => { const seen = new Set(before.map(keyFn)); return now.filter(x => !seen.has(keyFn(x))); };

async function ariaOf(locator) {
  try { return await locator.ariaSnapshot({ timeout: 3000 }); } catch { return ''; }
}

/** What a click revealed: the new buttons, fields and menu items (against the page as crawled), and an ARIA snapshot. */
async function revealed(page, base, scope) {
  const inv = await page.evaluate(inventory);
  const box = scope ? page.locator(scope).filter({ visible: true }).first() : null;
  const aria = box && await box.count().catch(() => 0) ? await ariaOf(box) : await ariaOf(page.locator('body'));
  return {
    aria: cut(aria, OPENED_ARIA_CHARS),
    buttons: newOnly(inv.buttons, base.buttons, b => b.name).map(b => b.name),
    fields: newOnly(inv.fields, base.fields, f => JSON.stringify(f)),
    menuitems: inv.menuitems.map(m => m.name),
  };
}

/** The accessible name a trigger shows, for the record and the SKIP check. */
const triggerName = loc => loc.evaluate(el => (el.getAttribute('aria-label') || el.innerText || el.title || '').replace(/\s+/g, ' ').trim().slice(0, 80)).catch(() => '');

/**
 * Tabs and menu buttons opened one level deep, each undone: at most 5 of each, destructive names never clicked, a menu's
 * own items never clicked. → [{ trigger: { role, name }, kind: 'tab'|'menu', aria, buttons, fields, menuitems }]
 */
async function openOneLevel(page, base, { ready, url }) {
  const opened = [];
  const back = async () => {
    if (page.url() !== url) await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    else await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await settle(page, ready);
  };
  // Tabs: the ones not already showing.
  const tabs = page.locator('[role=tab]').filter({ visible: true });
  const tabCount = Math.min(await tabs.count().catch(() => 0), 15);
  let clickedTab = false;
  for (let i = 0, n = 0; i < tabCount && n < MAX_TABS; i++) {
    const tab = tabs.nth(i);
    const name = await triggerName(tab);
    if (!name || SKIP.test(name)) continue;
    if (await tab.getAttribute('aria-selected').catch(() => null) === 'true') continue;
    try {
      await tab.click({ timeout: 3000 });
      clickedTab = true;
      await settle(page, ready);
      await page.waitForTimeout(250);
      opened.push({ trigger: { role: 'tab', name }, kind: 'tab', ...(await revealed(page, base, '[role=tabpanel]')) });
      n++;
      if (page.url() !== url) await back();
    } catch (e) { log(`  tab "${name}": ${e.message.split('\n')[0]}`); }
  }
  if (clickedTab) await back().catch(e => log(`  reload after tabs: ${e.message.split('\n')[0]}`));
  // Menu buttons: anything that says it opens a popup (not a combobox's list).
  const triggers = page.locator('[aria-haspopup]:not([aria-haspopup="false"]):not([role=combobox]):not(input):not(select)').filter({ visible: true });
  const menuCount = Math.min(await triggers.count().catch(() => 0), 15);
  for (let i = 0, n = 0; i < menuCount && n < MAX_MENUS; i++) {
    const t = triggers.nth(i);
    const name = await triggerName(t);
    if (!name || SKIP.test(name)) continue;
    const role = await t.getAttribute('role').catch(() => null) === 'menuitem' ? 'menuitem' : 'button';
    try {
      await t.click({ timeout: 3000 });
      await page.waitForTimeout(300);
      opened.push({ trigger: { role, name }, kind: 'menu', ...(await revealed(page, base, '[role=menu], [role=listbox], [role=dialog]')) });
      n++;
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      const still = await page.locator('[role=menu]').filter({ visible: true }).count().catch(() => 0);
      if (still || page.url() !== url) await back();
    } catch (e) { log(`  menu "${name}": ${e.message.split('\n')[0]}`); await back().catch(() => {}); }
  }
  return opened;
}

export async function discover({ url, outDir, maxPages = 12, viewport = { width: 1440, height: 810 }, loginSteps, storageState, include, exclude, ready, ignoreHTTPSErrors, paths = [], errors, workarounds, timeouts, open = true }) {
  const start = new URL(url);
  const browser = await launchChromium();
  const pages = [];
  try {
    const context = await browser.newContext({ viewport, ignoreHTTPSErrors, ...(storageState ? { storageState } : {}) });
    const page = await context.newPage();
    page.on('dialog', d => d.dismiss());
    // Known issues (platform workarounds) are dealt with as in a run, so the inventory shows the screen, not the popup.
    const actor = plainActor(page, { workarounds: workarounds?.length ? new Workarounds(workarounds, { baseUrl: start.href, timeouts, ready, log }) : undefined });
    if (loginSteps?.length) {
      await page.goto(start.href);
      log('logging in for discovery');
      await runSteps(actor, loginSteps, { baseUrl: start.href, unpaced: true, ready, timeouts });
    }
    // Extra start points (screens the story names, which nav links may not reach) are crawled first.
    const queue = [start.href, ...paths.map(p => new URL(p, start.href).href)];
    const seen = new Set();
    fs.mkdirSync(path.join(outDir, 'screens'), { recursive: true });
    while (queue.length && pages.length < maxPages) {
      const next = queue.shift();
      const key = keyOf(next);
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        await page.goto(next, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await settle(page, ready);
        await page.waitForTimeout(400);
      } catch (e) { log(`skip ${next}: ${e.message.split('\n')[0]}`); continue; }
      const landed = page.url();
      if (new URL(landed).origin !== start.origin) { log(`skip ${next}: left the app (${landed})`); continue; }
      if (keyOf(landed) !== key) { if (seen.has(keyOf(landed))) continue; seen.add(keyOf(landed)); }
      await actor.workarounds?.checkpoint(actor, { warnings: [] }).catch(e => log(`known issue on ${landed}: ${e.message.split('\n')[0]}`));
      const { menuitems: _m, ...inv } = await page.evaluate(inventory);
      inv.error = await appError(page, errors);
      if (inv.error) log(`page shows an app error: ${inv.error}`);
      inv.aria = cut(await ariaOf(page.locator('body')), ARIA_CHARS);
      const n = String(pages.length + 1).padStart(2, '0');
      const screenshot = path.join('screens', `page-${n}.png`);
      await page.screenshot({ path: path.join(outDir, screenshot) });
      inv.opened = open ? await openOneLevel(page, inv, { ready, url: landed }).catch(e => { log(`  opening tabs/menus: ${e.message.split('\n')[0]}`); return []; }) : [];
      pages.push({ url: landed, path: new URL(landed).pathname + new URL(landed).search + new URL(landed).hash, screenshot, ...inv });
      log(`page ${n}: ${landed}  "${inv.headings[0]?.name ?? inv.title}"  ${inv.buttons.length} buttons, ${inv.fields.length} fields${inv.testIds.length ? `, ${inv.testIds.length} test ids` : ''}${inv.opened.length ? `, ${inv.opened.length} opened` : ''}`);
      // Nav links first: they're the app's main screens.
      const links = [...inv.links].sort((a, b) => Number(b.nav) - Number(a.nav));
      for (const l of links) {
        let u;
        try { u = new URL(l.href); } catch { continue; }
        if (u.origin !== start.origin || SKIP.test(u.href) || SKIP.test(l.name)) continue;
        if (include && !new RegExp(include).test(u.href)) continue;
        if (exclude && new RegExp(exclude).test(u.href)) continue;
        if (!seen.has(keyOf(u.href))) queue.push(u.href);
      }
    }
  } finally {
    await browser.close();
  }
  const result = { startUrl: start.href, origin: start.origin, discoveredAt: new Date().toISOString(), pages };
  fs.writeFileSync(path.join(outDir, 'discovery.json'), JSON.stringify(result, null, 2));
  return result;
}
