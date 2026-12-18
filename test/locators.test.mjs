// Self-healing locators (src/locators.mjs): the store, fingerprints' alternatives and the heal order, with a fake page.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { alternatives, heal, LOCATORS_SCHEMA, LocatorStore, locatorsFile, targetKey } from '../src/locators.mjs';
import { checkHeals } from '../src/steps.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aft-locators-'));

describe('locator store', () => {
  test('locatorsFile names', () => {
    assert.equal(locatorsFile('a/b/x.tour.json'), 'a/b/x.locators.json');
    assert.equal(locatorsFile('a/tour.json'), 'a/tour.locators.json');
    assert.equal(locatorsFile('C:/t/My.Tour.JSON'), 'C:/t/My.locators.json');
  });

  test('targetKey is stable across key order (nested too)', () => {
    assert.equal(targetKey({ role: 'button', name: 'Save' }), targetKey({ name: 'Save', role: 'button' }));
    assert.equal(targetKey({ role: 'button', within: { role: 'row', hasText: 'A' } }), targetKey({ within: { hasText: 'A', role: 'row' }, role: 'button' }));
    assert.notEqual(targetKey({ role: 'button', name: 'Save' }), targetKey({ role: 'button', name: 'Send' }));
    assert.equal(targetKey('Save'), '"Save"');
  });

  test('two writers merge: no lost keys, counts add up', () => {
    const file = path.join(tmp(), 'x.locators.json');
    const a = new LocatorStore(file), b = new LocatorStore(file);
    a.record('Save', { role: 'button', name: 'Save', testId: 'save' }, { url: 'http://x/' });
    b.record({ label: 'Name' }, { role: 'textbox', name: 'Name' });
    b.record('Save', { role: 'button', name: 'Save', testId: 'save' });
    assert.equal(a.save(), true);
    assert.equal(b.save(), true);
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(d.schema, LOCATORS_SCHEMA);
    assert.ok(d.updatedAt);
    assert.deepEqual(Object.keys(d.targets).sort(), [targetKey('Save'), targetKey({ label: 'Name' })].sort());
    assert.equal(d.targets[targetKey('Save')].seen, 2);
    assert.equal(new LocatorStore(file).get('Save').testId, 'save');
    assert.equal(fs.readdirSync(path.dirname(file)).filter(f => f.endsWith('.tmp')).length, 0, 'no temp files left');
    assert.equal(a.save(), false, 'nothing new: nothing written');
  });

  test('a folder it cannot write to does not throw', () => {
    const dir = tmp();
    const notADir = path.join(dir, 'file');
    fs.writeFileSync(notADir, 'x');
    const s = new LocatorStore(path.join(notADir, 'x.locators.json'));
    s.record('Save', { role: 'button', name: 'Save' });
    assert.doesNotThrow(() => s.save());
    assert.equal(s.save(), false);
    const ro = new LocatorStore(path.join(dir, 'ro.locators.json'), { readOnly: true });
    ro.record('Save', { role: 'button' });
    assert.equal(ro.save(), false);
    assert.equal(fs.existsSync(path.join(dir, 'ro.locators.json')), false);
  });
});

describe('alternatives and heal', () => {
  test('alternatives come in heal order: testId, id, role, label, text', () => {
    const fp = { role: 'button', name: 'Save', testId: 'save-btn', id: 'save', label: 'Save it', text: 'Save', tag: 'button' };
    assert.deepEqual(alternatives(fp), [{ testId: 'save-btn' }, { css: '#save' }, { role: 'button', name: 'Save' }, { label: 'Save it' }, { text: 'Save' }]);
    assert.deepEqual(alternatives({ role: 'button', name: 'Go', text: 'Go' }), [{ role: 'button', name: 'Go' }, { text: 'Go' }]);
    assert.deepEqual(alternatives(null), []);
    assert.deepEqual(alternatives({ id: 'a.b' }), [{ css: '#a\\.b' }]);
  });

  /** A fake page: each locator built from a spec reports the visible count it is given. */
  const fakeRoot = counts => {
    const loc = key => {
      const n = counts[key] ?? 0;
      return { key, count: async () => n, nth: i => ({ key, i, isVisible: async () => i < n }) };
    };
    return {
      getByTestId: id => loc(`testId:${id}`),
      locator: css => loc(`css:${css}`),
      getByRole: (role, { name }) => loc(`role:${role}:${name}`),
      getByLabel: l => loc(`label:${l}`),
      getByText: t => loc(`text:${t}`),
    };
  };
  const store = fp => ({ get: () => fp });

  test('the fingerprint testId wins over suggest', async () => {
    const root = fakeRoot({ 'testId:save-btn': 1, 'role:button:Store': 1 });
    const h = await heal(root, { role: 'button', name: 'Save' }, { store: store({ role: 'button', name: 'Save', testId: 'save-btn' }), timeout: 0, suggest: async () => ['Store'] });
    assert.deepEqual([h.to, h.via, h.locator.key], [{ testId: 'save-btn' }, 'fingerprint:testId', 'testId:save-btn']);
  });

  test('an ambiguous alternative is skipped; then the next one', async () => {
    const root = fakeRoot({ 'testId:save-btn': 2, 'css:#save': 1 });
    const h = await heal(root, 'Save', { store: store({ role: 'button', testId: 'save-btn', id: 'save' }), timeout: 0, suggest: async () => [] });
    assert.deepEqual([h.to, h.via], [{ css: '#save' }, 'fingerprint:id']);
    assert.equal(await heal(fakeRoot({ 'testId:save-btn': 2 }), 'Save', { store: store({ testId: 'save-btn' }), timeout: 0, suggest: async () => [] }), null);
  });

  test('suggest heals a target found before (a fingerprint) with the same role, exactly; never one never found, nor without a role', async () => {
    const root = fakeRoot({ 'role:button:Save changes': 1 });
    let asked = null;
    const names = async (r, t, o) => { asked = o; return ['Save changes']; };
    // Never found before (no fingerprint): a typo, not a renamed label, so no heal and suggest isn't asked.
    assert.equal(await heal(root, { role: 'button', name: 'Save' }, { store: store(null), timeout: 0, suggest: names }), null);
    assert.equal(asked, null);
    const h = await heal(root, { role: 'button', name: 'Save' }, { store: store({ role: 'button', name: 'Save' }), timeout: 0, suggest: names });
    assert.deepEqual([h.to, h.via, asked.role], [{ role: 'button', name: 'Save changes', exact: true }, 'suggest', 'button']);
    // The role from the fingerprint when the target has none.
    assert.equal((await heal(root, 'Save', { store: store({ role: 'button', name: 'Save' }), timeout: 0, suggest: names })).via, 'suggest');
    asked = null;
    assert.equal(await heal(root, 'Save', { store: store(null), timeout: 0, suggest: names }), null);
    assert.equal(asked, null, 'suggest is not even asked without a role');
  });

  test('the real suggest(): same-role names first', async () => {
    const root = { ...fakeRoot({ 'role:button:Save now': 1 }), evaluate: async () => [{ s: 'Save', r: 'heading' }, { s: 'Save now', r: 'button' }] };
    const h = await heal(root, { role: 'button', name: 'Save' }, { store: store({ role: 'button', name: 'Save' }), timeout: 0 });
    assert.deepEqual(h?.to, { role: 'button', name: 'Save now', exact: true });
  });
});

describe('which checks heal', () => {
  test('a verify with a condition heals its target; a bare verify and a { text } verify never do', () => {
    assert.equal(checkHeals({ verify: { role: 'status' }, text: '2 items left' }), true);
    assert.equal(checkHeals({ verify: { testId: 'total' }, value: '3' }), true);
    assert.equal(checkHeals({ verify: { role: 'checkbox', name: 'Done' }, state: 'checked' }), true);
    assert.equal(checkHeals({ verify: { role: 'button', name: 'Save' } }), false, 'bare: visible');
    assert.equal(checkHeals({ verify: { role: 'button', name: 'Save' }, state: 'visible' }), false);
    assert.equal(checkHeals({ verify: { role: 'button', name: 'Save' }, state: 'hidden' }), false);
    assert.equal(checkHeals({ verify: { text: '2 items left' } }), false, 'the text is the assertion');
    assert.equal(checkHeals({ verify: { text: 'Total' }, text: '3' }), false);
    assert.equal(checkHeals({ verify: 'Save', text: 'x' }), false, 'a string target');
    assert.equal(checkHeals({ verify: { url: '/done' } }), false);
  });
});
