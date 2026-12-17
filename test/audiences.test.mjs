import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_AUDIENCES, applyAudience, audienceDefs, audienceRunName, checksCard, chooseNarration, describeCheck,
  estimateVideoSeconds, lengthWarning, listAudiences, narrationHash, parseAudienceList, resolveAudience, sceneVisible,
} from '../src/audiences.mjs';

test('audiences: builtin < platform < tour, key by key, with captions merged and sources recorded', () => {
  const defs = audienceDefs({
    platform: { sales: { tone: 'platform tone', voice: 'Jenny', captions: { fontSize: 60 } }, partners: { tone: 'for partners' } },
    tour: { sales: { rate: 3, captions: { highlight: 'box' } }, partners: { label: 'Partner network' }, ops: { tone: 'ops' } },
  });
  assert.equal(defs.sales.tone, 'platform tone');
  assert.equal(defs.sales.rate, 3);
  assert.equal(defs.sales.voice, 'Jenny');
  assert.equal(defs.sales.maxSeconds, 90); // the built-in's, untouched
  assert.deepEqual(defs.sales.captions, { preset: 'bold', fontSize: 60, highlight: 'box' });
  assert.equal(defs.sales.source, 'builtin+platform+tour');
  assert.equal(defs.engineering.source, 'builtin');
  assert.equal(defs.partners.source, 'platform+tour');
  assert.equal(defs.partners.label, 'Partner network');
  assert.equal(defs.ops.source, 'tour');
  assert.equal(defs.ops.label, 'Ops');
  assert.equal(defs.ops.name, 'ops');
  // The built-ins themselves are never changed by a merge.
  assert.deepEqual(BUILTIN_AUDIENCES.sales.captions, { preset: 'bold' });
  for (const a of Object.values(BUILTIN_AUDIENCES)) assert.equal(a.voice, undefined);
  assert.deepEqual(listAudiences(defs).map(a => a.name), ['marketing', 'sales', 'engineering', 'training', 'support', 'exec', 'partners', 'ops']);
});

test('audiences: an unknown name lists the audiences there are', () => {
  assert.throws(() => resolveAudience('investors', audienceDefs()), /unknown audience "investors" \(audiences: marketing, sales, engineering/);
  assert.equal(resolveAudience('exec', audienceDefs()).label, 'Executive');
});

test('audiences: parseAudienceList', () => {
  assert.deepEqual(parseAudienceList('Sales, engineering,sales'), ['sales', 'engineering']);
  assert.deepEqual(parseAudienceList(['exec', 'default,exec']), ['exec', 'default']);
  assert.throws(() => parseAudienceList(true), /needs a name/);
  assert.throws(() => parseAudienceList('sales,9lives'), /"9lives" isn't an audience name/);
  assert.throws(() => parseAudienceList('a_b'), /isn't an audience name/);
  assert.equal(audienceRunName('tour', 'sales'), 'tour-sales');
  assert.equal(audienceRunName('tour', 'default'), 'tour');
});

test('audiences: chooseNarration', () => {
  const scene = { narration: 'The default.', narrations: { sales: 'For sales.', exec: { text: 'For execs.', generated: true, basedOn: narrationHash('The default.') }, training: { text: 'Old.', basedOn: 'deadbeef' } } };
  assert.deepEqual(chooseNarration(scene, 'sales'), { text: 'For sales.', variant: true, generated: false, stale: false });
  assert.deepEqual(chooseNarration(scene, 'exec'), { text: 'For execs.', variant: true, generated: true, stale: false });
  assert.equal(chooseNarration(scene, 'training').stale, true);
  assert.deepEqual(chooseNarration(scene, 'support'), { text: 'The default.', variant: false, generated: false, stale: false });
  assert.equal(chooseNarration(scene, 'default').variant, false);
  assert.equal(narrationHash(' x '), narrationHash('x'));
  assert.match(narrationHash('x'), /^[0-9a-f]{8}$/);
});

test('audiences: sceneVisible', () => {
  const sales = { name: 'sales', skipStyles: ['verification'] }, eng = { name: 'engineering' };
  assert.equal(sceneVisible({}, null), true);
  assert.equal(sceneVisible({ audiences: ['engineering'] }, sales), false);
  assert.equal(sceneVisible({ audiences: ['engineering'] }, eng), true);
  assert.equal(sceneVisible({ skipFor: ['sales'] }, sales), false);
  assert.equal(sceneVisible({ skipFor: ['sales'] }, eng), true);
  assert.equal(sceneVisible({ style: 'verification' }, sales), false);
  assert.equal(sceneVisible({ style: 'verification' }, eng), true);
  // Named explicitly: shown even though its style is skipped.
  assert.equal(sceneVisible({ style: 'verification', audiences: ['sales'] }, sales), true);
});

/** A loaded tour as loadTourJson returns it (only what applyAudience reads). */
function synthetic() {
  const rawScenes = [
    { title: 'Intro', narration: 'Welcome to the tour.', slide: { heading: 'Intro' } },
    { title: 'Add', narration: 'Add a task.', criteria: [1], narrations: { sales: 'Capture work in a second.' },
      steps: [{ fill: 'What needs to be done?', text: 'Buy milk' }, { press: 'Enter' }, { verify: { text: 'Buy milk' } }] },
    { title: 'Details', narration: 'The counter reads one.', style: 'verification', criteria: [2],
      steps: [{ verify: { text: 'items left' }, text: '1 item left' }, { verify: { role: 'button', name: 'Save' }, state: 'enabled', criterion: 3 }] },
    { title: 'Filter', narration: 'Filter the list.', steps: [{ click: 'Active' }, { verify: { url: '/active' } }] },
    { title: 'Engineers only', narration: 'Internals.', audiences: ['engineering'], slide: { heading: 'Internals' } },
  ];
  return {
    name: 'demo', story: { id: 'TODO-1' }, tourFile: 'C:/x/demo.tour.json', video: { trimWaits: 'cut' },
    raw: { scenes: rawScenes },
    scenes: rawScenes.map((s, i) => ({ number: i + 1, title: s.title, narration: s.narration, offCamera: s.camera === false, ...(s.slide ? { slide: s.slide } : {}) })),
  };
}

test('applyAudience: sales narration, hidden scenes off camera, captions, one collapsed warning', () => {
  const def = synthetic();
  const sales = resolveAudience('sales', audienceDefs());
  const { warnings } = applyAudience(def, sales);
  assert.equal(def.raw.scenes[1].narration, 'Capture work in a second.');
  assert.equal(def.scenes[1].narration, 'Capture work in a second.');
  // The verification scene: still runs (camera false), not filmed.
  assert.equal(def.raw.scenes[2].camera, false);
  assert.equal(def.scenes[2].offCamera, true);
  // A slide for engineering only: off camera in the run's list, untouched in raw.
  assert.equal(def.scenes[4].offCamera, true);
  assert.equal(def.raw.scenes[4].camera, undefined);
  assert.equal(def.scenes.length, 5); // never deleted, no checks card
  assert.deepEqual(def.video, { trimWaits: 'cut', captions: { preset: 'bold' } });
  assert.equal(def.audience, sales);
  const missing = warnings.filter(w => /no sales narration/.test(w));
  assert.equal(missing.length, 1);
  assert.equal(missing[0], 'scenes 1, 4 have no sales narration: the default is used (aft retell demo.tour.json --audience sales --llm claude writes them)');
});

test('applyAudience: engineering gets the checks card last, with AC prefixes', () => {
  const def = synthetic();
  applyAudience(def, resolveAudience('engineering', audienceDefs()));
  assert.equal(def.scenes.length, 6);
  assert.equal(def.raw.scenes.length, 6);
  const card = def.raw.scenes[5];
  assert.equal(card.title, 'Checks that ran');
  assert.equal(card.slide.heading, 'Checks that ran');
  assert.deepEqual(card.slide.bullets, ['AC1 · "Buy milk" is shown', 'AC2 · "items left" shows "1 item left"', 'AC3 · button "Save" is enabled', 'the URL contains "/active"']);
  assert.equal(card.narration, 'This video ran 4 checks; here they are.');
  assert.deepEqual(def.scenes[5], { number: 6, title: 'Checks that ran', narration: card.narration, offCamera: false, slide: card.slide });
  assert.equal(def.scenes[4].offCamera, false);
  assert.equal(def.scenes[2].offCamera, false);
});

test('applyAudience: generated and stale variants are warned about', () => {
  const def = synthetic();
  def.raw.scenes[1].narrations = { exec: { text: 'Fast capture.', generated: true, basedOn: narrationHash('Add a task.') } };
  def.raw.scenes[3].narrations = { exec: { text: 'Filters.', basedOn: '00000000' } };
  const { warnings } = applyAudience(def, resolveAudience('exec', audienceDefs()));
  assert.ok(warnings.includes('scene 2 has generated exec narration not yet reviewed'), warnings.join('\n'));
  assert.ok(warnings.includes("scene 4's exec narration was written for an older default narration"), warnings.join('\n'));
  assert.ok(warnings.includes('scene 1 has no exec narration: the default is used (aft retell demo.tour.json --audience exec --llm claude writes them)'));
});

test('applyAudience: no audience, or "default", changes nothing', () => {
  for (const a of [null, { name: 'default', captions: { preset: 'bold' } }]) {
    const def = synthetic(), before = structuredClone(def);
    assert.deepEqual(applyAudience(def, a), { warnings: [] });
    assert.deepEqual(def, before);
  }
});

test('audiences: describeCheck', () => {
  assert.equal(describeCheck({ verify: { role: 'button', name: 'Save' }, state: 'enabled' }), 'button "Save" is enabled');
  assert.equal(describeCheck({ verify: 'Buy milk' }), '"Buy milk" is shown');
  assert.equal(describeCheck({ verify: { text: 'Buy milk' } }), '"Buy milk" is shown');
  assert.equal(describeCheck({ verify: { url: '/done' } }), 'the URL contains "/done"');
  assert.equal(describeCheck({ verify: { title: '/^Home/' } }), 'the title matches /^Home/');
  assert.equal(describeCheck({ verify: { role: 'row', hasText: 'Beta' }, count: 2 }), '2 × row "Beta"');
  assert.equal(describeCheck({ verify: { label: 'Name' }, value: 'Ada' }), 'field "Name" has the value "Ada"');
  assert.equal(describeCheck({ verify: '#banner', state: 'hidden' }), '"#banner" is hidden');
  assert.equal(describeCheck({ click: 'Save' }), null);
  assert.equal(checksCard({ raw: { scenes: [{ steps: [{ click: 'x' }] }] } }), null);
  const many = checksCard({ raw: { scenes: [{ steps: Array.from({ length: 15 }, (_, i) => ({ verify: `T${i}` })) }] } });
  assert.equal(many.slide.bullets.length, 12);
  assert.equal(many.slide.bullets.at(-1), '+4 more');
});

test('audiences: lengthWarning over maxSeconds', () => {
  const def = { audience: { name: 'sales', maxSeconds: 90 }, scenes: [] };
  assert.equal(lengthWarning(def, 80), null);
  assert.equal(lengthWarning(def, 130), 'the sales video runs about 2:10, over its 1:30 (audience "sales" maxSeconds)');
  assert.equal(lengthWarning({ audience: { name: 'support' }, scenes: [] }, 999), null);
  const words = n => Array.from({ length: n }, () => 'word').join(' ');
  const est = { scenes: [{ narration: words(25) }, { narration: words(25), hold: 2 }, { narration: words(250), offCamera: true }] };
  assert.equal(estimateVideoSeconds(est), 10 + 0.75 + 10 + 2);
  est.audience = { name: 'exec', maxSeconds: 20 };
  assert.match(lengthWarning(est), /exec video runs about 0:23, over its 0:20/);
});
