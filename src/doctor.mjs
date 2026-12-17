// `aft doctor`: checks what this machine has, says how to fix what's missing, and exits non-zero if anything the
// engine needs is missing. Platforms add their own checks with an optional platforms/<name>/requirements.mjs:
//
//   export default async function requirements({ add, which, run, version, toolRoot }) {
//     add('My app: Java 21', ok, detail, 'how to fix', /* required for this target */ true);
//   }
//
// Platform checks are advisory unless --platform <name> names that platform (then its required items count).

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
// Playwright loads only when this check runs.
import { listPlatforms, platformsDir } from './platform.mjs';
import { listVoices, piperPaths, piperVoices } from './tts.mjs';
import { run, which } from './util.mjs';
import { codeRoot } from './home.mjs';
import { browserExecutable } from './browser.mjs';

const win = process.platform === 'win32';

async function version(cmd, args = ['--version']) {
  try { return (await run(cmd, args, { capture: true })).split(/\r?\n/)[0].trim(); } catch { return null; }
}

export async function doctor({ toolRoot, platform: target, quiet = false } = {}) {
  const checks = [];
  const add = (name, ok, detail, fix, required = true, group = 'engine') => checks.push({ name, ok: !!ok, detail, fix, required, group });

  const major = Number(process.versions.node.split('.')[0]);
  add('Node.js 22+', major >= 22, `node ${process.version}`, 'winget install OpenJS.NodeJS.LTS (or nvm / your package manager)');
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const v = which(tool) && await version(tool, ['-version']);
    add(tool, v, v ?? 'not on PATH', win ? 'aft setup ffmpeg (or: winget install Gyan.FFmpeg)' : 'apt install ffmpeg / brew install ffmpeg');
  }
  add('npm packages', fs.existsSync(path.join(codeRoot, 'node_modules', 'playwright')), 'node_modules/playwright', `cd "${codeRoot}" && npm ci`);
  const browser = await browserExecutable();
  add(browser.name, !!browser.path, browser.path ?? browser.tried ?? 'missing',
    browser.name === 'Playwright Chromium' ? (win ? 'aft setup browser' : 'npx playwright install chromium --with-deps') : 'install Microsoft Edge, or unset AFT_BROWSER_CHANNEL');
  if (win) {
    let voices = [];
    try { voices = await listVoices(); } catch { /* no SAPI */ }
    add('Speech: Windows SAPI', voices.length, voices.length ? voices.join(', ') : 'no voices',
      'Settings > Time & language > Speech > add a voice; or --speech silent', false);
  }
  // Piper (--speech piper): optional, free local neural voices on any OS.
  const pp = piperPaths(), pv = piperVoices();
  const hasPiper = fs.existsSync(pp.python);
  add('Speech: Piper (--speech piper)', hasPiper && pv.length,
    hasPiper ? (pv.length ? pv.join(', ') : `no voices in ${pp.voices}`) : `not set up (${pp.python})`,
    'aft voices --install-piper (needs Python 3.9+)', false);
  if (!win && !(hasPiper && pv.length)) add('Speech', true, 'no Windows voices on this OS: --speech piper (above) or --speech silent (captions carry the narration)', '', false);
  const claude = which('claude') && await version('claude');
  add('claude CLI (generate/plan --llm claude)', claude, claude ?? 'not on PATH', 'install Claude Code: https://claude.com/claude-code', false);
  if (claude) {
    // `claude auth status --json` prints { loggedIn, authMethod, … }; an older CLI without it, or bad output, reads as unknown.
    let auth = null;
    try { auth = JSON.parse(await run('claude', ['auth', 'status', '--json'], { capture: true })); } catch { /* unknown */ }
    add('claude signed in', auth?.loggedIn,
      auth ? (auth.loggedIn ? `via ${auth.authMethod ?? 'unknown method'}` : 'not signed in') : 'could not read `claude auth status`',
      'claude auth login (or run `claude` once and sign in)', false);
  }

  const targetsDir = platformsDir(toolRoot, process.cwd());
  // Platforms are data, not a requirement: list what's there; none yet is fine.
  const platforms = listPlatforms(targetsDir);
  add('platforms', true, platforms.length ? platforms.join(', ') : `none yet: aft platform init <name> creates one`, '', false);
  if (target && !listPlatforms(targetsDir).includes(target)) add(`platform ${target}`, false, `not in ${targetsDir}`, `aft platform init ${target}`, true, target);
  for (const app of platforms) {
    const file = path.join(targetsDir, app, 'requirements.mjs');
    if (!fs.existsSync(file) || (target && target !== app)) continue;
    const strict = target === app;
    const hook = (await import(pathToFileURL(file).href)).default;
    await hook({ add: (n, ok, d, fix, required = true) => add(`${app}: ${n}`, ok, d, fix, strict && required, app), which, run, version, toolRoot });
  }

  for (const c of quiet ? checks.filter(c => !c.ok && c.required) : checks)
    console.log(`${c.ok ? ' ok ' : c.required ? 'MISS' : 'warn'}  ${c.name.padEnd(46)} ${c.detail ?? ''}${!c.ok && c.fix ? `\n      fix: ${c.fix}` : ''}`);
  const missing = checks.filter(c => c.required && !c.ok);
  if (!quiet) console.log(missing.length ? `\n${missing.length} required item(s) missing.` : '\nAll required items present.');
  return { schema: 'aft-doctor/1', ok: missing.length === 0, platform: target ?? null, checks };
}
