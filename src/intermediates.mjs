// What a passing run deletes from its own folder once the video is made (src/cli.mjs; --keep-intermediates keeps them):
// the files only the pipeline needed on the way, which are most of a run folder's size. What a person or a later run
// uses stays: the video and captions, footage.mp4 (what --reuse takes), timings, reports, slides, screens, source/,
// traces, artifacts and the ledger. Only inside the run folder given: never another run's (AGENTS.md "Rules").

import fs from 'node:fs';
import path from 'node:path';

/** File names (in the run folder itself) a passing run doesn't keep. */
export const INTERMEDIATES = [
  /^scene-\d+.*\.wav$/, /^scene-\d+\.mp4$/, /^scene-\d+-frames\.txt$/, /^scene-\d+\.txt$/,
  /^concat\.txt$/, /^joined\.mp4$/, /^burned\.mp4$/, /\.voice\.wav$/, /\.jobs\.json$/, /^recording\.(webm|mp4)$/,
];

const size = file => { try { const st = fs.statSync(file); if (!st.isDirectory()) return st.size; return fs.readdirSync(file).reduce((n, f) => n + size(path.join(file, f)), 0); } catch { return 0; } };

/**
 * Deletes a run folder's intermediates: the files INTERMEDIATES names, and clips/ unless legacy (an --legacy-render
 * run's clips/ is its reuse footage). Returns { removed: names, bytes }.
 */
export function pruneIntermediates(outDir, { legacy = false, log } = {}) {
  const root = path.resolve(outDir);
  const removed = [];
  let bytes = 0;
  const drop = name => {
    const file = path.resolve(root, name);
    if (path.dirname(file) !== root) return; // only what sits directly in this run folder
    const n = size(file);
    try { fs.rmSync(file, { recursive: true, force: true }); removed.push(name); bytes += n; } catch (e) { log?.(`intermediates: couldn't remove ${name}: ${e.message}`); }
  };
  let names = [];
  try { names = fs.readdirSync(root); } catch { return { removed, bytes }; }
  for (const name of names) {
    const full = path.join(root, name);
    let dir = false;
    try { dir = fs.lstatSync(full).isDirectory(); } catch { continue; }
    if (dir) { if (name === 'clips' && !legacy) drop(name); continue; }
    if (INTERMEDIATES.some(re => re.test(name))) drop(name);
  }
  if (removed.length) log?.(`intermediates: removed ${removed.length} files (${(bytes / 1048576).toFixed(1)} MB); --keep-intermediates keeps them`);
  return { removed, bytes };
}
