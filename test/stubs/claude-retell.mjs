// A stand-in for `claude -p` in tests (AFT_CLAUDE_STUB, src/plan.mjs claude()). Takes the real claude arguments and
// ignores them; reads the retell input (src/retell.mjs retellInput) on stdin and answers each scene with
// "[<audience>] <title>: <narration>" as the structured output, the way `claude --output-format json` does.
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => { input += c; });
process.stdin.on('end', () => {
  let doc = {};
  try { doc = JSON.parse(input); } catch { /* not JSON: no scenes */ }
  const name = doc?.audience?.name ?? 'default';
  const scenes = (doc?.scenes ?? []).map(s => ({ number: s.number, narration: `[${name}] ${s.title}: ${s.narration}` }));
  process.stdout.write(JSON.stringify({ result: '', structured_output: { scenes } }));
});
