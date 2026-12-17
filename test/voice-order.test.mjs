import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVoiceRoles, rateFor, voiceFor, voiceRoles } from '../src/tts.mjs';

test('voice order: scene > --voice > audience > tour > the system default', () => {
  const audience = { name: 'sales', voice: 'Jenny' };
  assert.equal(voiceFor({ scene: { voice: 'Zira' }, cli: 'David', audience, tour: 'Mark' }), 'Zira');
  assert.equal(voiceFor({ scene: {}, cli: 'David', audience, tour: 'Mark' }), 'David');
  assert.equal(voiceFor({ scene: {}, audience, tour: 'Mark' }), 'Jenny');
  assert.equal(voiceFor({ scene: {}, audience: { name: 'exec' }, tour: 'Mark' }), 'Mark');
  assert.equal(voiceFor({ scene: {} }), undefined);
  // --voice silent means the silent provider, not a voice name.
  assert.equal(voiceFor({ scene: {}, cli: 'silent', audience, tour: 'Mark' }), 'Jenny');
  assert.equal(voiceFor({ scene: {}, cli: 'silent' }), undefined);
});

test('voice order: "@role" through the merged roles (platform < tour < audience < --voice-for)', () => {
  const roles = voiceRoles({
    platform: { narrator: 'P-narrator', customer: 'P-customer', agent: 'P-agent' },
    tour: { customer: 'T-customer', agent: 'T-agent' },
    audience: { agent: 'A-agent' },
    cli: parseVoiceRoles('narrator=Jenny'),
  });
  assert.deepEqual(roles, { narrator: 'Jenny', customer: 'T-customer', agent: 'A-agent' });
  assert.equal(voiceFor({ scene: { voice: '@customer' }, roles }), 'T-customer');
  assert.equal(voiceFor({ scene: {}, tour: '@narrator', roles }), 'Jenny');
  assert.equal(voiceFor({ scene: {}, audience: { voice: '@agent' }, roles }), 'A-agent');
  assert.throws(() => voiceFor({ scene: { voice: '@boss' }, roles }),
    /voice "@boss": no voice role "boss" \(roles: narrator, customer, agent; --voice-for boss=<voice>\)/);
  assert.throws(() => voiceFor({ scene: { voice: '@x' } }), /no voice role "x" \(roles: none/);
  assert.throws(() => voiceFor({ scene: { voice: '@a' }, roles: { a: '@b', b: 'Guy' } }), /another role/);
});

test('voice roles: parseVoiceRoles', () => {
  assert.deepEqual(parseVoiceRoles('narrator=Jenny, customer = Microsoft Guy'), { narrator: 'Jenny', customer: 'Microsoft Guy' });
  const obj = { narrator: 'Jenny' };
  assert.equal(parseVoiceRoles(obj), obj);
  assert.deepEqual(parseVoiceRoles(undefined), {});
  assert.throws(() => parseVoiceRoles('narrator'), /"narrator" isn't role=voice/);
  assert.throws(() => parseVoiceRoles('=Jenny'), /isn't role=voice/);
  assert.throws(() => parseVoiceRoles('narrator='), /isn't role=voice/);
  assert.throws(() => parseVoiceRoles(true), /needs role=voice/);
});

test('rate order: scene > --rate > audience > tour > 0', () => {
  const audience = { rate: -1 };
  assert.equal(rateFor({ scene: { rate: 3 }, cli: 2, audience, tour: 1 }), 3);
  assert.equal(rateFor({ scene: {}, cli: '2', audience, tour: 1 }), 2);
  assert.equal(rateFor({ scene: {}, audience, tour: 1 }), -1);
  assert.equal(rateFor({ scene: {}, tour: 1 }), 1);
  assert.equal(rateFor({ scene: {} }), 0);
  assert.equal(rateFor({ scene: { rate: 0 }, cli: 5 }), 0);
});
