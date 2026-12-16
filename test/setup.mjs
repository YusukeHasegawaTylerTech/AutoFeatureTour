// Loaded into every test file's process (package.json: node --test --import ./test/setup.mjs). The lease folder is
// shared by every aft process using this checkout (src/leases.mjs: <tool>/.locks), so tests get their own, one per
// test file: they never wait for (or block) a real aft run, and test files running side by side don't wait for each other either.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.env.NODE_TEST_CONTEXT) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-locks-'));
  process.env.AFT_LOCK_DIR = dir;
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
}
