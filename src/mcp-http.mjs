// The MCP server over Streamable HTTP (MCP 2025-06-18 / 2025-03-26), for a team on a trusted network.
//
//   aft mcp --http [--host 127.0.0.1] [--port 4778] [--public-url http://aft-vm:4778] [--tls-cert f --tls-key f] [--allow-code]
//   aft mcp token add <user> | list | revoke <user>
//
//   POST   /mcp        JSON-RPC (one message or a batch); Authorization: Bearer <token> names the user. A tools/call from a
//                      client that accepts text/event-stream is answered as a stream: progress while it works, keep-alives,
//                      then the result (proxies don't cut a long wait); everything else as application/json.
//   DELETE /mcp        ends the Mcp-Session-Id session        GET /mcp: 405 (the server never starts a stream)
//   GET    /files/<path under out/>?exp=…&sig=…            a run's files (video, report …), by signed link, no token
//   GET    /health     { ok, version } (no token: for monitoring)
//
// Everything the server keeps is in <checkout>/.mcp-server/ (git-ignored): tokens.json (SHA-256 of each token, never the
// token), link-secret (signs file links; delete it to revoke every link), audit.jsonl (one line per tool call), server.json.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer, Jobs, makePolicy, PROTOCOL_VERSIONS, resolvePath, safeUser } from './mcp.mjs';

const VERSION = (root => { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } });
const stateDir = root => path.join(root, '.mcp-server');
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const LINK_DAYS = Number(process.env.AFT_MCP_LINK_DAYS ?? 14);
const MIME = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.vtt': 'text/vtt', '.md': 'text/markdown; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.yml': 'text/plain; charset=utf-8',
  '.zip': 'application/zip', '.wav': 'audio/wav', '.log': 'text/plain; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };

// ---- tokens ---------------------------------------------------------------------------------------------------------

export function readTokens(root) {
  try { return JSON.parse(fs.readFileSync(path.join(stateDir(root), 'tokens.json'), 'utf8')).users ?? []; } catch { return []; }
}
function writeTokens(root, users) {
  fs.mkdirSync(stateDir(root), { recursive: true });
  const f = path.join(stateDir(root), 'tokens.json');
  fs.writeFileSync(`${f}.tmp`, JSON.stringify({ users }, null, 2)); fs.renameSync(`${f}.tmp`, f);
}
export function addToken(root, user) {
  const name = safeUser(user);
  const token = `aft_${crypto.randomBytes(24).toString('base64url')}`;
  writeTokens(root, [...readTokens(root).filter(u => u.user !== name), { user: name, sha256: sha(token), created: new Date().toISOString() }]);
  return { user: name, token };
}
/** The user a bearer token belongs to, else null. AFT_MCP_TOKEN (+ AFT_MCP_TOKEN_USER) is one more, for a quick start. */
export function userFor(root, token) {
  if (!token) return null;
  const h = Buffer.from(sha(token), 'hex');
  const same = hex => { const b = Buffer.from(hex, 'hex'); return b.length === h.length && crypto.timingSafeEqual(b, h); };
  for (const u of readTokens(root)) if (u.sha256 && same(u.sha256)) return u.user;
  if (process.env.AFT_MCP_TOKEN && same(sha(process.env.AFT_MCP_TOKEN))) return safeUser(process.env.AFT_MCP_TOKEN_USER ?? 'team');
  return null;
}
export function tokenCommand({ root, action, user, json = false }) {
  if (action === 'add') {
    if (!user) throw new Error('Usage: aft mcp token add <user>');
    const t = addToken(root, user);
    process.stderr.write(`token for ${t.user} (shown once; give it to them, it goes in their MCP client's Authorization header):\n`);
    if (json) return t;
    process.stdout.write(`${t.token}\n`);
    return { user: t.user };
  }
  if (action === 'revoke') {
    if (!user) throw new Error('Usage: aft mcp token revoke <user>');
    const before = readTokens(root);
    writeTokens(root, before.filter(u => u.user !== safeUser(user)));
    process.stderr.write(before.length === readTokens(root).length ? `no token for ${user}\n` : `revoked ${user}\n`);
    return { revoked: safeUser(user) };
  }
  if (action === 'list' || !action) {
    const users = readTokens(root).map(({ user: u, created }) => ({ user: u, created }));
    for (const u of users) process.stderr.write(`${u.user.padEnd(24)} ${u.created}\n`);
    if (!users.length) process.stderr.write('no tokens: aft mcp token add <user>\n');
    return { users };
  }
  throw new Error(`Unknown: aft mcp token ${action} (add <user>, list, revoke <user>)`);
}

// ---- signed file links ------------------------------------------------------------------------------------------------

function linkSecret(root) {
  const f = path.join(stateDir(root), 'link-secret');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch {
    fs.mkdirSync(stateDir(root), { recursive: true });
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(f, s, { flag: 'wx' });
    return fs.readFileSync(f, 'utf8').trim();
  }
}
export function signer(root, publicUrl) {
  const secret = linkSecret(root);
  const sig = (rel, exp) => crypto.createHmac('sha256', secret).update(`${rel}\n${exp}`).digest('base64url');
  return {
    url(rel) {
      const exp = Math.floor(Date.now() / 1000) + LINK_DAYS * 86400;
      return `${publicUrl}/files/${rel.split('/').map(encodeURIComponent).join('/')}?exp=${exp}&sig=${sig(rel, exp)}`;
    },
    check(rel, exp, s) {
      if (!(Number(exp) > Date.now() / 1000) || typeof s !== 'string') return false;
      const want = Buffer.from(sig(rel, exp)), got = Buffer.from(s);
      return want.length === got.length && crypto.timingSafeEqual(want, got);
    },
  };
}

function serveFile(req, res, file) {
  const size = fs.statSync(file).size;
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  const head = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' };
  if (range && size) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...head, 'content-length': size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

// ---- the server ---------------------------------------------------------------------------------------------------------

const readBody = (req, limit = 16 * 1024 * 1024) => new Promise((ok, bad) => {
  let n = 0; const chunks = [];
  req.on('data', c => { n += c.length; if (n > limit) { bad(Object.assign(new Error('request too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
  req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
  req.on('error', bad);
});

/** Starts the HTTP server; resolves with { server, url, close } once it listens. */
export async function serveHttp({ root, host = '127.0.0.1', port = 4778, publicUrl, tlsCert, tlsKey, allowCode = false, quiet = false } = {}) {
  const say = m => { if (!quiet) process.stderr.write(`[aft mcp] ${m}\n`); };
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
  if (!readTokens(root).length && !process.env.AFT_MCP_TOKEN) {
    if (!loopback) throw new Error(`no tokens yet: aft mcp token add <user> (one per person), then start the server again`);
    const t = addToken(root, os.userInfo().username);
    say(`no tokens yet: made one for ${t.user}: ${t.token}`);
  }
  const policy = makePolicy({ root, transport: 'http', allowCode });
  const tls = tlsCert && tlsKey ? { cert: fs.readFileSync(tlsCert), key: fs.readFileSync(tlsKey) } : null;
  const auditFile = path.join(stateDir(root), 'audit.jsonl');
  fs.mkdirSync(stateDir(root), { recursive: true });
  const audit = entry => { try { fs.appendFileSync(auditFile, `${JSON.stringify(entry)}\n`); } catch (e) { say(`audit: ${e.message}`); } };
  let links = null;
  const outDir = path.join(policy.root, 'out');
  const fileRef = abs => {
    const rel = path.relative(policy.root, abs).split(path.sep).join('/');
    const ref = { path: rel };
    if (links && rel.startsWith('out/') && !rel.startsWith('out/.mcp/')) ref.url = links.url(rel);
    return ref;
  };
  const jobs = new Jobs({ policy });
  const mcp = createServer({ policy, jobs, audit, fileRef, log: say });
  const sessions = new Map();   // Mcp-Session-Id → { user, created, seen }
  const SESSION_IDLE = 24 * 3600 * 1000;
  setInterval(() => { const now = Date.now(); for (const [k, s] of sessions) if (now - s.seen > SESSION_IDLE) sessions.delete(k); }, 3600 * 1000).unref();

  const send = (res, status, body, headers = {}) => {
    const json = typeof body !== 'string';
    res.writeHead(status, { 'content-type': json ? 'application/json' : 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(json ? JSON.stringify(body) : body);
  };

  async function onMcp(req, res, user) {
    if (req.method === 'GET') return send(res, 405, 'this server sends no server-initiated stream; POST JSON-RPC to /mcp', { allow: 'POST, DELETE' });
    const sid = req.headers['mcp-session-id'];
    if (req.method === 'DELETE') { if (sid) sessions.delete(sid); return send(res, 200, { ended: !!sid }); }
    if (req.method !== 'POST') return send(res, 405, 'POST, DELETE', { allow: 'POST, DELETE' });
    const pv = req.headers['mcp-protocol-version'];
    if (pv && !PROTOCOL_VERSIONS.includes(pv)) return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: `unsupported MCP-Protocol-Version ${pv} (supported: ${PROTOCOL_VERSIONS.join(', ')})` } });
    let msg;
    try { msg = JSON.parse(await readBody(req)); } catch (e) { return send(res, e.status ?? 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: `parse error: ${e.message}` } }); }
    const batch = Array.isArray(msg) ? msg : [msg];
    const init = batch.find(m => m?.method === 'initialize');
    const headers = {};
    if (init) {
      const id = crypto.randomUUID();
      sessions.set(id, { user, created: Date.now(), seen: Date.now() });
      headers['mcp-session-id'] = id;
    } else if (sid) {
      const s = sessions.get(sid);
      // A session this server doesn't know (it restarted, or it expired): 404 makes the client initialize again.
      if (!s || s.user !== user) return send(res, 404, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'session not found: initialize again' } });
      s.seen = Date.now();
    }
    const requests = batch.filter(m => m && m.method !== undefined && m.id !== undefined && m.id !== null);
    if (!requests.length) { for (const m of batch) await mcp.handle(m, { user }); res.writeHead(202, headers); return res.end(); }
    const accept = String(req.headers.accept ?? '');
    const streaming = !Array.isArray(msg) && msg.method === 'tools/call' && accept.includes('text/event-stream');
    if (streaming) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no', ...headers });
      const event = m => { if (!res.writableEnded) res.write(`event: message\ndata: ${JSON.stringify(m)}\n\n`); };
      const keep = setInterval(() => { if (!res.writableEnded) res.write(': keep-alive\n\n'); }, 15000);
      try { event(await mcp.handle(msg, { user, notify: event })); } finally { clearInterval(keep); res.end(); }
      return;
    }
    const out = (await Promise.all(batch.map(m => mcp.handle(m, { user })))).filter(Boolean);
    return send(res, 200, Array.isArray(msg) ? out : out[0], headers);
  }

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/health') return send(res, 200, { ok: true, name: 'autofeaturetour', version: VERSION(root), jobs: jobs.list().filter(j => !j.done).length });
      if (url.pathname.startsWith('/files/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const rel = url.pathname.slice(7).split('/').map(decodeURIComponent).join('/');
        if (!links.check(rel, url.searchParams.get('exp'), url.searchParams.get('sig'))) return send(res, 403, 'this link is invalid or has expired: ask the agent for the file again');
        let abs;
        try { abs = resolvePath(policy, rel); } catch { return send(res, 403, 'not served'); }
        if (!abs.startsWith(outDir + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return send(res, 404, 'gone (the run folder was moved or removed)');
        return serveFile(req, res, abs);
      }
      if (url.pathname === '/' && req.method === 'GET') return send(res, 200, `AutoFeatureTour MCP server ${VERSION(root)}: MCP endpoint ${publicUrl}/mcp (Authorization: Bearer <token>)\n`);
      if (url.pathname !== '/mcp') return send(res, 404, 'not found');
      const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]?.trim();
      const user = userFor(root, bearer);
      if (!user) return send(res, 401, { error: 'a bearer token is needed: aft mcp token add <user> on the server' }, { 'www-authenticate': 'Bearer realm="aft"' });
      return await onMcp(req, res, user);
    } catch (e) {
      say(`${req.method} ${req.url}: ${e.stack ?? e}`);
      if (!res.headersSent) send(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: e.message } });
      else res.end();
    }
  };

  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  server.requestTimeout = 0; server.headersTimeout = 60000;   // a tools/call can wait minutes for a run
  await new Promise((ok, bad) => { server.once('error', bad); server.listen(Number(port), host, ok); });
  const actual = server.address().port;
  const shownHost = loopback ? '127.0.0.1' : host === '0.0.0.0' || host === '::' ? os.hostname() : host;
  publicUrl = (publicUrl ?? `${tls ? 'https' : 'http'}://${shownHost}:${actual}`).replace(/\/+$/, '');
  links = signer(root, publicUrl);
  const stateFile = path.join(stateDir(root), 'server.json');
  fs.writeFileSync(stateFile, JSON.stringify({ pid: process.pid, url: `${publicUrl}/mcp`, host, port: actual, allowCode, startedAt: new Date().toISOString() }, null, 2));
  say(`AutoFeatureTour MCP server: ${publicUrl}/mcp (${tls ? 'TLS' : 'no TLS'}${allowCode ? ', --allow-code' : ''}; checkout ${root})`);
  say(`connect: claude mcp add --transport http aft ${publicUrl}/mcp --header "Authorization: Bearer <token>"`);
  if (!tls && !loopback) say('note: plain HTTP: tokens and files cross the network unencrypted (fine on a trusted network; --tls-cert/--tls-key otherwise)');
  const close = () => new Promise(ok => { jobs.stopAll(); try { fs.rmSync(stateFile, { force: true }); } catch { /* gone */ } server.close(() => ok()); server.closeAllConnections?.(); });
  if (!quiet) for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { close().then(() => process.exit(0)); });
  return { server, url: `${publicUrl}/mcp`, publicUrl, port: actual, close, mcp };
}
