import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import WebSocket from 'ws';
import { attachVoice } from './relay.mjs';
const route = 'cam-aaaaaaaaaaaaaa';
let available = true;
const server = http.createServer((req, res) => {
  const t = relay.issue(req.headers.route, true);
  res.writeHead(t ? 200 : 403);
  res.end(t || '');
});
const relay = attachVoice(
  server,
  (slug) => (slug === route && available ? { port: 1935, worker: 1 } : null),
  '127.0.0.1',
);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const next = async (w) => JSON.parse((await once(w, 'message'))[0]);
async function open(ticket, rate = 48000) {
  const w = new WebSocket(base.replace('http:', 'ws:') + '/voice/stream');
  await once(w, 'open');
  w.send(JSON.stringify({ ticket, rate }));
  return w;
}
assert.equal(relay.issue('unknown', false), null);
assert.equal(relay.issue('cam-aaaaaaaaaaaaaa/extra', false), null);
const issue = async () => (await fetch(base, { headers: { route } })).text();
const ticket = await issue();
const w = await open(ticket);
assert.equal((await next(w)).state, 'ready');
const reuse = await open(ticket);
assert.equal((await once(reuse, 'close'))[0], 1008);
const other = await open(await issue());
assert.equal((await next(other)).state, 'busy');
let encoded = false;
w.on('message', (m) => {
  if (JSON.parse(m).state === 'encoded') encoded = true;
});
for (let i = 0; i < 36; i++) {
  w.send(new Int16Array(2048));
  await new Promise((r) => setTimeout(r, 43));
}
assert.ok(encoded);
available = false;
assert.equal((await once(w, 'close'))[0], 1008);
assert.equal(relay.issue(route, true), null);
available = true;
const bad = await open(await issue(), 42);
assert.equal((await once(bad, 'close'))[0], 1008);
const idle = await open(await issue());
assert.equal((await next(idle)).state, 'ready');
assert.equal((await once(idle, 'close'))[0], 1008);
relay.stop();
server.close();
console.log('PASS: isolated AAC, one-use ticket, busy, revocation, invalid rate and idle timeout');
