// Test tiers. `npm test` runs the unit tier: everything that runs in this process, in milliseconds. Tests that start
// the real CLI, a browser, ffmpeg or a voice are end-to-end: marked with e2e() below, skipped by `npm test` and run by
// `npm run test:e2e` (test/run.mjs). Running a file directly (node --test test/x.test.mjs) runs both tiers.
//
//   describe('failure modes', e2e({ concurrency: 3, timeout: 900000 }), () => { … })
//   test('a run that …', e2e(), async () => { … })
//
// AFT_TEST_RUNS caps a describe's "concurrency" (test/run.mjs sets it), so the e2e tier never starts more browsers and
// encodes at once than the machine takes.

export const TIER = process.env.AFT_TEST_TIER === 'unit' ? 'unit' : 'all';
export const E2E = TIER !== 'unit';

const RUNS = Number(process.env.AFT_TEST_RUNS) > 0 ? Number(process.env.AFT_TEST_RUNS) : Infinity;

/** Options for a describe or test that runs a real CLI, browser or encoder: skipped in the unit tier. */
export function e2e(opts = {}) {
  if (!E2E) return { ...opts, skip: 'end-to-end: npm run test:e2e' };
  return cap(opts);
}

/** The options with "concurrency" capped at AFT_TEST_RUNS. */
export function cap(opts = {}) {
  if (RUNS === Infinity || opts.concurrency == null) return opts;
  const c = opts.concurrency === true ? Infinity : Number(opts.concurrency);
  return { ...opts, concurrency: Math.max(1, Math.min(c, RUNS)) };
}
