// Saved logins (Playwright storageState), one file per target and role: auth/<target>/<role>.json (git-ignored).
// `aft login` creates it, either by running the tour's login steps (credentials from env vars / .env only) or, with
// --manual, by opening a real browser window for SSO/MFA and saving the state once you've logged in by hand.
// Tours load the file, so credentials are never typed on camera and login isn't repeated every run.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
// Playwright loads when a browser is launched, so commands that need none start faster.
const chromiumNow = async () => (await import('playwright')).chromium;
import { Failure } from './failures.mjs';
import { loginKey, withLease } from './leases.mjs';
import { plainActor, runSteps } from './steps.mjs';
import { log } from './util.mjs';
import { Workarounds } from './workarounds.mjs';

const SAFE = /^[A-Za-z0-9_-]+$/;

export function authFile(toolRoot, target, role = 'default') {
  if (!SAFE.test(target) || !SAFE.test(role)) throw new Error(`Target and role names must match ${SAFE} (got "${target}", "${role}")`);
  return path.join(toolRoot, 'auth', target, `${role}.json`);
}

/**
 * Logs in and saves storageState to file. Returns file. One sign-in per saved login at a time, across aft processes
 * (a login lease, src/leases.mjs). unlessSavedSince (ms): another run saved this login after that moment, while
 * this one waited its turn, so use that one instead of signing in again (an app may end the older session of the
 * same account).
 */
export async function saveLogin(opts) {
  const { file, unlessSavedSince } = opts;
  return withLease([{ key: loginKey(file), mode: 'exclusive' }], { what: `sign-in (${path.basename(path.dirname(file))}/${path.basename(file, '.json')})`, log }, async () => {
    const at = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
    if (unlessSavedSince && at > unlessSavedSince) { log(`saved login: ${file} (signed in by another run just now)`); return file; }
    return signInAndSave(opts);
  });
}

async function signInAndSave({ baseUrl, steps, file, manual = false, viewport, timeouts, ready, ignoreHTTPSErrors, failureShot, signedIn, workarounds }) {
  if (!manual && !steps?.length) throw new Error('No login steps in the tour; add "login": { "steps": [...] } or use --manual');
  const browser = await (await chromiumNow()).launch({ headless: !manual });
  try {
    const context = await browser.newContext({ viewport, ignoreHTTPSErrors });
    const page = await context.newPage();
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: timeouts?.navigation ?? 60000 });
    if (manual) {
      log('Log in in the browser window (SSO, MFA…), then press Enter here.');
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      await new Promise(r => rl.question('', () => { rl.close(); r(); }));
    } else {
      try {
        // Known issues apply off camera too (a popup on the sign-in page), but are only logged here.
        const wa = workarounds?.length ? new Workarounds(workarounds, { baseUrl, timeouts, ready, log }) : undefined;
        await runSteps(plainActor(page, { workarounds: wa }), steps, { baseUrl, unpaced: true, timeouts, ready });
        if (signedIn) await page.locator(signedIn).first().waitFor({ timeout: timeouts?.waitFor ?? 30000 });
      } catch (e) {
        if (failureShot) await page.screenshot({ path: failureShot }).catch(() => {});
        const sso = !/^https?:\/\/(localhost|127\.)/.test(page.url()) && new URL(page.url()).host !== new URL(baseUrl).host;
        throw new Failure('login', `sign-in failed at ${page.url()}: ${e.message.split('\n')[0].replace(/^SCRIPT failure: /, '')}${sso ? ' (redirected to another site: SSO? use aft login --manual)' : ''}`);
      }
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Written beside it and renamed over it: a run starting now reads the old login or the new one, never half of one.
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(await context.storageState(), null, 2));
    fs.renameSync(tmp, file);
    log(`saved login: ${file}`);
    return file;
  } finally {
    await browser.close();
  }
}
