import { attachVoice } from './voice/relay.mjs';
import { removeDiscovery, discoveryScope, sendIPC, prepareWindow } from './discovery-cleanup.mjs';
import fs from 'node:fs';
import http from 'node:http';
import { fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { catalog, choose, publicRows, revision } from './policy.mjs';
process.umask(0o077);
const opts = JSON.parse(fs.readFileSync('/data/options.json'));
const origins = {
  CN: 'aiot-rpc.aqara.cn',
  US: 'aiot-rpc-usa.aqara.com',
  EU: 'rpc-ger.aqara.com',
  RU: 'rpc-ru.aqara.com',
  JP: 'rpc-kr.aqara.com',
  KR: 'rpc-kr.aqara.com',
  AU: 'rpc-au.aqara.com',
  OTHER: 'aiot-rpc-usa.aqara.com',
};
if (!Object.hasOwn(origins, opts.area)) throw Error('Invalid region');
process.env.NODE_ENV = 'production';
process.env.AQUARA_URL = 'https://' + origins[opts.area];
const api = await import('./dist/aqara.js');
const nativeJS = fs.readFileSync('voice/native.js', 'utf8');
const receiver = fs.readFileSync('native-receiver.tar.gz');
const marker = '<!--NATIVE_CLIENT-->';
const template = fs.readFileSync('ui.html', 'utf8');
if (template.split(marker).length !== 2 || /<\/script/i.test(nativeJS))
  throw Error('Native UI packaging failed');
const page = template.replace(
  marker,
  () =>
    `<script>${nativeJS}</script><p><a id="native-package" href="native-receiver.tar.gz" download>Aqara Cameras · HA Core</a></p>`,
);
const db = '/data/cameras.json';
const csrf = randomBytes(24).toString('hex');
const scope = createHash('sha256')
  .update(JSON.stringify([opts.username, opts.area]))
  .digest('hex');
function loadRows() {
  if (!opts.username || !fs.existsSync(db)) return [];
  const saved = JSON.parse(fs.readFileSync(db, 'utf8'));
  return saved?.scope === scope && Array.isArray(saved.rows) ? saved.rows : [];
}
let rows = loadRows();
let status = {},
  last = {},
  worker = null,
  busy = false,
  closing = false,
  cloud = false,
  mqtt = false,
  crashes = 0,
  timer,
  refreshed = 0;
const say = (s) => console.log('[Cameras]', s);
function commit(next) {
  fs.writeFileSync(db + '.tmp', JSON.stringify({ scope, rows: next }), { mode: 0o600 });
  fs.renameSync(db + '.tmp', db);
  rows = next;
}
async function discover() {
  if (!opts.username || !opts.password || !/^mqtts?:\/\//.test(opts.mqtt_url))
    throw Error('configuration');
  if (!process.env.TOKEN) await api.login(opts.username, opts.password);
  const list = await api.getCameras();
  // A worker exit during the request invalidates the session too.
  if (!process.env.TOKEN || !list.length) throw Error('inventory');
  const next = catalog(rows, list);
  if (revision(rows) !== revision(next)) commit(next);
  cloud = true;
  refreshed = Date.now();
  say('Inventory: ' + list.length);
}
const selected = () => rows.filter((r) => r.enabled && r.present);
function launch(force = []) {
  if (closing || worker || !cloud || !selected().length || !process.env.TOKEN) return;
  const env = {
    PATH: process.env.PATH,
    HOME: '/root',
    NODE_ENV: 'production',
    TOKEN: process.env.TOKEN,
    USER_ID: process.env.USER_ID,
    PHONE_ID: api.getPhoneId(),
    AQUARA_URL: process.env.AQUARA_URL,
    MQTT_URL: opts.mqtt_url,
    MQTT_USER: opts.mqtt_user,
    MQTT_PASS: opts.mqtt_pass,
    POLL_INTERVAL: String(opts.poll_interval || 1),
    ENTITY_LANGUAGE: ['zh', 'en'].includes(opts.entity_language)
      ? opts.entity_language
      : opts.area === 'CN'
        ? 'zh'
        : 'en',
    LOG_LEVEL: 'info',
    DISABLE_MQTT_WITH_HAUS: 'false',
    BRIDGE_HOST: '127.0.0.1',
    RTSP_PORT: '8660',
    DISCOVERY_SCOPE: discoveryScope(opts),
    POSITION_SCOPE: scope,
    CAMERA_POLICY: JSON.stringify(rows),
    FORCE_START: JSON.stringify(force),
  };
  status = {};
  last = {};
  mqtt = false;
  let discoveryStarted = 0,
    gotEndpoint = false;
  const c = (worker = fork('dist/index.js', [], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] }));
  say('Starting selected cameras: ' + selected().length);
  for (const stream of [c.stdout, c.stderr])
    stream.on('data', (buf) => {
      const line = buf.toString();
      if (line.includes('Discovery started on local port')) {
        say('P2P discovery ' + ++discoveryStarted);
        gotEndpoint = false;
      }
      if (!gotEndpoint && line.includes('returned camera endpoint candidate')) {
        gotEndpoint = true;
        say('P2P candidates received');
      }
      if (line.includes('Login OK for')) say('P2P authenticated');
      if (line.includes('Session Ready for')) say('P2P session ready');
      if (line.includes('Configured direct camera target')) say('P2P configured address');
      if (line.includes('sendto failed') && !gotEndpoint) say('P2P send failure');
      for (const [tag, re] of Object.entries({
        cloud: /Login failed|device query returned/,
        mqtt: /Broker unavailable/,
        ports: /EADDRINUSE|Assigned port/,
        inventory: /invalid_bridge_inventory/,
        fatal: /Fatal exception/,
        timeout: /Connection establishment timed out/,
      }))
        if (re.test(line)) say('Worker: ' + tag);
    });
  c.on('message', (m) => {
    if (c !== worker || !m) return;
    if (Number.isInteger(m.talkPort) && m.talkPort >= 1935 && m.talkPort <= 65535) {
      c.talkPort = m.talkPort;
      return;
    }
    if (m.discoveryReady === true) {
      c.discoveryReady = true;
      return;
    }
    if (typeof m.journalFault === 'boolean') {
      c.journalFault = m.journalFault;
      say(m.journalFault ? 'Discovery storage error; retrying' : 'Discovery storage recovered');
      return;
    }
    if (typeof m.mqtt === 'boolean') {
      mqtt = m.mqtt;
      return;
    }
    if (selected().some((r) => r.key === m.key)) {
      if (m.status === 'video') {
        if (status[m.key] !== 'video')
          say('Live video on port ' + rows.find((r) => r.key === m.key).port);
        crashes = 0;
        last[m.key] = Date.now();
      }
      status[m.key] = m.status;
    }
  });
  c.on('error', () => say('Worker process error'));
  c.once('close', () => {
    if (c !== worker) return;
    voice.stop();
    worker = null;
    mqtt = false;
    status = {};
    last = {};
    clearSession();
    if (!closing) {
      say('Worker exited; will refresh');
      retryIn(Math.min(120000, 5000 * ++crashes));
    }
  });
}
// A fault notification alone cannot rule out an ACK still in flight. Wait for
// this publisher to freeze and drain, including when it is still starting up.
function prepareDiscovery(c, id) {
  return new Promise((resolve) => {
    let requested = false,
      sent = false,
      prepared = false;
    const fail = () => finish(false);
    const deadline = Date.now() + prepareWindow;
    const timeout = setTimeout(fail, prepareWindow);
    function finish(ok) {
      clearTimeout(timeout);
      c.off('message', receive);
      for (const event of ['error', 'disconnect', 'exit', 'close']) c.off(event, fail);
      resolve(ok && Date.now() < deadline);
    }
    function request() {
      requested = true;
      sendIPC(c, { prepareDiscovery: id }, (error) => {
        if (error) return fail();
        sent = true;
        if (prepared) finish(true);
      });
    }
    function receive(m) {
      if (c !== worker || c.journalFault) return fail();
      if (!requested && c.discoveryReady) return request();
      if (!requested || m?.discoveryPrepared !== id) return;
      if (m.ok !== true) return fail();
      prepared = true;
      if (sent) finish(true);
    }
    c.on('message', receive);
    for (const event of ['error', 'disconnect', 'exit', 'close']) c.once(event, fail);
    if (c.discoveryReady) request();
  });
}
async function stop() {
  voice.stop();
  const c = worker;
  worker = null;
  status = {};
  last = {};
  mqtt = false;
  if (!c) return;
  const ended = new Promise((resolve) => c.once('close', resolve));
  const hard = setTimeout(() => c.kill('SIGKILL'), 7000);
  try {
    c.kill('SIGTERM');
    await ended;
  } finally {
    clearTimeout(hard);
  }
}
const activeKeys = () =>
  selected()
    .map((r) => r.key)
    .join();
function clearSession() {
  cloud = false;
  delete process.env.TOKEN;
  delete process.env.USER_ID;
}
function retryIn(ms) {
  if (closing || timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    return busy ? retryIn(1000) : recover();
  }, ms);
}
async function refresh() {
  try {
    const old = activeKeys();
    await discover();
    clearTimeout(timer);
    timer = undefined;
    if (old !== activeKeys()) await stop();
    launch();
    return true;
  } catch {
    clearSession();
    await stop();
    say('Account refresh failed');
    retryIn(60000);
    return false;
  }
}
async function recover() {
  if (closing || busy) return;
  busy = true;
  try {
    await refresh();
  } finally {
    busy = false;
  }
}
const state = () => {
  const s = { ...status };
  if (!cloud) for (const r of selected()) s[r.key] = 'paused';
  for (const k in s) if (s[k] === 'video' && Date.now() - last[k] > 30000) s[k] = 'retry';
  return {
    rows: publicRows(rows, s),
    revision: revision(rows),
    csrf,
    busy,
    cloud,
    refreshed,
    mqtt,
    worker: !!worker,
  };
};
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'",
  );
  const reply = (code, data) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (req.socket.remoteAddress !== '172.30.32.2') {
    const src = req.socket.remoteAddress || '';
    say(
      'Denied ingress ' +
        (/^172\.30\.3[23]\.\d+$/.test(src) ? src : 'other') +
        ' pathHeader=' +
        !!req.headers['x-ingress-path'],
    );
    return reply(403, { error: 'source' });
  }
  const route = req.url.split('?')[0].replace(/^\/+/, '/');
  if (req.method === 'GET' && route === '/native-receiver.tar.gz') {
    res.writeHead(200, {
      'Content-Type': 'application/gzip',
      'Content-Disposition': 'attachment; filename="aqara-cameras-core.tar.gz"',
    });
    return res.end(receiver);
  }
  if (req.method === 'GET' && route === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(page);
  }
  if (req.method === 'GET' && route === '/state') return reply(200, state());
  if (route === '/voice/ticket' || route === '/voice/check') {
    if (
      req.method !== 'POST' ||
      req.headers['x-camera-csrf'] !== csrf ||
      req.headers['content-type'] !== 'application/json'
    )
      return reply(403, {});
    if (busy || closing) return reply(409, {});
    const ticket = voice.issue(req.headers['x-camera-route'], route === '/voice/check');
    return ticket ? reply(200, { ticket }) : reply(403, {});
  }
  if (
    req.method !== 'POST' ||
    !['/refresh', '/apply'].includes(route) ||
    req.headers['x-camera-csrf'] !== csrf ||
    req.headers['content-type'] !== 'application/json'
  )
    return reply(403, {});
  if (busy || closing) return reply(409, {});
  busy = true;
  try {
    req.setEncoding('utf8');
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (Buffer.byteLength(raw) > 64000) return reply(413, {});
    }
    if (route === '/refresh') {
      if (!(await refresh())) return reply(502, { ...state(), busy: false });
    } else {
      if (!cloud) return reply(503, { ...state(), busy: false });
      let input;
      try {
        input = JSON.parse(raw);
      } catch {
        return reply(400, {});
      }
      if (input?.revision !== revision(rows)) return reply(409, {});
      let next;
      try {
        next = choose(rows, input.rows);
      } catch (e) {
        return reply(422, { error: e.message });
      }
      const fresh = next
        .filter((r) => r.enabled && !rows.find((o) => o.key === r.key)?.enabled)
        .map((r) => r.key);
      if (revision(next) !== revision(rows)) {
        if (next.every((r, i) => r.enabled === rows[i].enabled && r.ip === rows[i].ip)) {
          // Voice-only edits never bounce video or MQTT. Invalidate pending tickets too.
          try {
            commit(next);
          } catch {
            return reply(503, { error: 'storage' });
          }
          voice.stop();
          return reply(200, { ...state(), busy: false });
        }
        const removed = rows.filter((r, i) => r.enabled && !next[i].enabled).map((r) => r.key);
        const c = worker;
        if (c) {
          if (c.journalFault || !c.connected || !c.send) return reply(503, { error: 'storage' });
          const id = randomBytes(16).toString('hex');
          const ok = await prepareDiscovery(c, id);
          if (!ok || c !== worker || !c.connected || c.journalFault || closing) {
            if (c.connected) sendIPC(c, { resumeDiscovery: id });
            return reply(503, { error: 'storage' });
          }
        }
        await stop();
        let saving = false;
        try {
          if (removed.length) await removeDiscovery(opts, removed);
          saving = true;
          commit(next);
        } catch {
          say('Could not apply camera selection; retaining previous settings');
          launch();
          return reply(503, { error: saving ? 'storage' : 'cleanup' });
        }
        launch(fresh);
      } else launch();
    }
    reply(200, { ...state(), busy: false });
  } catch {
    reply(500, {});
  } finally {
    busy = false;
  }
});
const voice = attachVoice(server, (slug) => {
  if (closing || !cloud || !worker?.connected || !worker.talkPort) return null;
  const matches = rows.filter((r) => r.slug === slug);
  const r = matches[0];
  if (
    matches.length !== 1 ||
    !r.enabled ||
    !r.present ||
    r.talkback !== true ||
    status[r.key] !== 'video' ||
    Date.now() - last[r.key] > 30000
  )
    return null;
  return { port: worker.talkPort, worker };
});
server.on('error', () => {
  say('Ingress unavailable');
  process.kill(process.pid, 'SIGTERM');
});
server.requestTimeout = 15000;
server.listen(18737, '172.30.32.1', () => say('Ingress ready'));
for (const sig of ['SIGTERM', 'SIGINT'])
  process.once(sig, async () => {
    closing = true;
    clearTimeout(timer);
    server.close();
    await stop();
    process.exit(0);
  });
await recover();
setInterval(() => {
  if (!closing && !busy && !timer && (!cloud || Date.now() - refreshed > 1800000)) recover();
}, 60000);
