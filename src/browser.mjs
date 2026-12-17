// The browser every run, login, discovery and slide uses: Playwright's Chromium, or another channel.
//   AFT_BROWSER_CHANNEL unset: Playwright's default (Chromium; headless runs use its headless shell)
//   AFT_BROWSER_CHANNEL=chromium: the full Chromium for headless runs too (no headless shell needed: the desktop app)
//   AFT_BROWSER_CHANNEL=msedge: the Microsoft Edge installed on the machine (nothing to download; its version is the
//                               machine's, so recordings can differ slightly between machines)
// Playwright loads only when a browser starts (it is slow to import).
import fs from 'node:fs';
import path from 'node:path';

export const browserChannel = () => process.env.AFT_BROWSER_CHANNEL || null;

export async function launchChromium(options = {}) {
  const { chromium } = await import('playwright');
  const channel = browserChannel();
  return chromium.launch(channel ? { channel, ...options } : options);
}

/** Where the browser runs from, for `aft doctor`: { name, path } (path null: not found). */
export async function browserExecutable() {
  const channel = browserChannel();
  if (channel === 'msedge' || channel?.startsWith('msedge-')) {
    const dirs = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    const sub = { msedge: 'Edge', 'msedge-beta': 'Edge Beta', 'msedge-dev': 'Edge Dev', 'msedge-canary': 'Edge SxS' }[channel] ?? 'Edge';
    const found = dirs.map(d => path.join(d, 'Microsoft', sub, 'Application', 'msedge.exe')).find(f => fs.existsSync(f));
    return { name: `Microsoft ${sub} (AFT_BROWSER_CHANNEL=${channel})`, path: found ?? null };
  }
  let exe = null;
  try { exe = (await import('playwright')).chromium.executablePath(); } catch { /* not installed */ }
  return { name: 'Playwright Chromium', path: exe && fs.existsSync(exe) ? exe : null, tried: exe };
}
