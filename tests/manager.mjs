import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs, { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import test from 'node:test';
import vm from 'node:vm';
import {
  discoveryScope,
  prepareWindow,
  removeDiscovery,
  sendIPC,
  trackDiscovery,
} from '../aqara_cameras/discovery-cleanup.mjs';
import * as policy from '../aqara_cameras/policy.mjs';

const source = readFileSync(new URL('../aqara_cameras/manager.mjs', import.meta.url), 'utf8');
const shared = { did: 'shared', deviceName: 'Shared camera' };
const devices = [shared, { did: 'private', deviceName: 'Private camera' }];
const options = { username: 'Example', area: 'JP', password: 'fixture', mqtt_url: 'mqtt://broker' };
const offline = async () => {
  throw Error('offline');
};

// Run the manager entry point and actual HTTP handler with isolated I/O, clock and worker.
async function boot({
  cleanup = async () => {},
  ready = true,
  saved,
  opts = options,
  getCameras = async () => devices,
} = {}) {
  const env = {},
    timers = new Set(),
    workers = [];
  const files = new Map([
    ['/data/options.json', JSON.stringify(opts)],
    ['ui.html', '<!--NATIVE_CLIENT-->'],
    ['voice/native.js', 'window.AqaraNative=fixture;'],
    ['native-receiver.tar.gz', 'receiver-fixture'],
  ]);
  const db = '/data/cameras.json';
  if (saved) files.set(db, saved);
  let handler,
    tick,
    now = 1;
  const context = vm.createContext({
    Buffer,
    Date: { now: () => now },
    process: { env, umask() {}, once() {} },
    setInterval(fn) {
      tick = fn;
    },
    setTimeout(fn, ms) {
      const t = { fn, ms };
      timers.add(t);
      return t;
    },
    clearTimeout: (t) => timers.delete(t),
  });
  const api = {
    async login() {
      env.TOKEN = crypto.randomUUID();
      env.USER_ID = 'user';
    },
    getCameras,
    getPhoneId: () => 'phone',
  };
  const modules = {
    'node:crypto': crypto,
    './policy.mjs': policy,
    './voice/relay.mjs': {
      attachVoice: () => ({
        stop() {},
        issue() {
          return null;
        },
      }),
    },
    'node:fs': {
      default: {
        existsSync: (p) => files.has(p),
        readFileSync: (p) => files.get(p),
        writeFileSync: (p, s) => files.set(p, s),
        renameSync: (p, q) => files.set(q, files.get(p)),
      },
    },
    'node:http': {
      default: {
        createServer(fn) {
          handler = fn;
          return { on() {}, listen() {} };
        },
      },
    },
    'node:child_process': {
      fork() {
        const child = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          connected: true,
          send(message, done) {
            done(null);
            if (message.prepareDiscovery)
              this.emit('message', { discoveryPrepared: message.prepareDiscovery, ok: true });
          },
          kill(signal) {
            this.signal = signal;
            this.emit('close');
          },
        });
        workers.push(child);
        if (ready) queueMicrotask(() => child.emit('message', { discoveryReady: true }));
        return child;
      },
    },
    './dist/aqara.js': api,
    './discovery-cleanup.mjs': {
      removeDiscovery: cleanup,
      discoveryScope: () => 'test',
      sendIPC,
      prepareWindow,
    },
  };
  const link = (name) =>
    new vm.SyntheticModule(
      Object.keys(modules[name]),
      function () {
        for (const [k, v] of Object.entries(modules[name])) this.setExport(k, v);
      },
      { context },
    );
  const manager = new vm.SourceTextModule(source, {
    context,
    async importModuleDynamically(name) {
      const mod = link(name);
      await mod.link(link);
      await mod.evaluate();
      return mod;
    },
  });
  await manager.link(link);
  await manager.evaluate();
  async function request(url, body, beforeBody) {
    const req = {
      url,
      method: body ? 'POST' : 'GET',
      socket: { remoteAddress: '172.30.32.2' },
      headers: { 'content-type': 'application/json', 'x-camera-csrf': body?.csrf },
      setEncoding() {},
      async *[Symbol.asyncIterator]() {
        if (beforeBody) await beforeBody();
        yield JSON.stringify(body);
      },
    };
    const res = {
      setHeader() {},
      writeHead(code) {
        this.code = code;
      },
      end(s) {
        this.body = url === '/' || (url === '/native-receiver.tar.gz' && this.code === 200) ? s : JSON.parse(s);
      },
    };
    await handler(req, res);
    return res;
  }
  async function retry() {
    assert.equal(timers.size, 1);
    const [timer] = timers;
    timers.delete(timer);
    await timer.fn();
  }
  return {
    request,
    retry,
    state: async () => (await request('/state')).body,
    saved: () => files.get(db),
    workers,
    env,
    timers,
    async poll() {
      now += 1800001;
      tick();
      await new Promise(setImmediate);
    },
  };
}


test('native receiver ships inside authenticated app, not a second server', async () => {
  const app = await boot();
  const page = await app.request('/');
  assert.equal(page.code, 200);
  assert.match(page.body, /<script>window.AqaraNative=fixture;<\/script>/);
  assert.match(page.body, /href="native-receiver.tar.gz"/);
  assert.equal((await app.request('/native-receiver.tar.gz')).body, 'receiver-fixture');
  assert.notEqual((await app.request('/native-receiver.tar.gz', {})).code, 200);
  assert.notEqual((await app.request('/native-receiver.tar.gz/other')).code, 200);
});

async function enabled(config) {
  const app = await boot(config);
  const s = await app.state();
  Object.assign(s.rows[0], { enabled: true, ip: '10.0.0.8' });
  assert.equal((await app.request('/apply', s)).code, 200);
  assert.equal(app.workers.length, 1);
  return app;
}

test('only the exact username and region restore selections, even with a shared endpoint and device', async () => {
  const saved = (await enabled()).saved();
  assert.ok(!saved.includes(options.username));
  const { scope } = JSON.parse(saved);
  assert.match(scope, /^[a-f0-9]{64}$/);
  const same = await boot({ saved, opts: { ...options, password: 'changed' } });
  assert.ok(!JSON.stringify(await same.state()).includes(scope));
  assert.equal(same.workers.length, 1);
  for (const change of [{ username: 'example' }, { username: 'Example ' }, { area: 'KR' }]) {
    const opts = { ...options, ...change };
    const failed = await boot({ opts, saved, getCameras: offline });
    assert.deepEqual((await failed.state()).rows, []);
    const fresh = await boot({ opts, saved, getCameras: async () => [shared] });
    const { rows } = await fresh.state();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].enabled, false);
    assert.equal(rows[0].ip, '');
    assert.equal(fresh.workers.length, 0);
  }
});

test('unscoped legacy rows are neither displayed offline nor enabled on discovery', async () => {
  const rows = policy.catalog([], devices);
  rows[0].enabled = true;
  const saved = JSON.stringify(rows);
  const failed = await boot({ saved, getCameras: offline });
  assert.deepEqual((await failed.state()).rows, []);
  const fresh = await boot({ saved });
  assert.equal(fresh.workers.length, 0);
  assert.equal((await fresh.state()).rows[0].enabled, false);
});

function assertOffline(app, state) {
  assert.equal(state.cloud, false);
  assert.equal(state.worker, false);
  assert.equal(state.mqtt, false);
  assert.equal(state.rows[0].status, 'paused');
  assert.equal(state.rows[1].status, 'disabled');
  assert.equal(app.env.TOKEN, undefined);
  assert.equal(app.env.USER_ID, undefined);
}

for (const mode of ['manual', 'periodic', 'empty']) {
  test(`${mode} refresh failure stops active media and clears the session until re-login`, async () => {
    let fail = false;
    const app = await enabled({
      getCameras: async () => (!fail ? devices : mode === 'empty' ? [] : offline()),
    });
    const child = app.workers[0],
      before = await app.state();
    child.emit('message', { mqtt: true });
    child.emit('message', { key: before.rows[0].key, status: 'video' });
    assert.equal((await app.state()).rows[0].status, 'video');
    fail = true;
    if (mode === 'periodic') await app.poll();
    else {
      const response = await app.request('/refresh', before);
      assert.equal(response.code, 502);
      assertOffline(app, response.body);
    }
    assert.equal(child.signal, 'SIGTERM');
    child.emit('message', { mqtt: true });
    assertOffline(app, await app.state());
    assert.equal((await app.request('/apply', before)).code, 503);
    fail = false;
    assert.equal((await app.request('/refresh', before)).code, 200);
    assert.equal(app.workers.length, 2);
    assert.equal(app.timers.size, 0);
  });
}

for (const busy of [false, true]) {
  test(`edits cannot cancel crash recovery (retry during request: ${busy})`, async () => {
    const app = await enabled();
    const edit = await app.state();
    edit.rows[0].ip = '10.0.0.9';
    const saved = app.saved();
    app.workers[0].emit('close', 1);
    assertOffline(app, await app.state());
    assert.equal([...app.timers][0].ms, 5000);
    const result = await app.request('/apply', edit, busy ? app.retry : undefined);
    assert.equal(result.code, 503);
    assertOffline(app, await app.state());
    assert.equal(app.saved(), saved);
    await app.retry();
    assert.equal((await app.state()).cloud, true);
    assert.equal(app.workers.length, 2);
    assert.equal(app.timers.size, 0);
  });
}

test('a stale inventory response after a crash cannot restore cloud without credentials', async () => {
  let crash;
  const app = await enabled({
    getCameras: async () => {
      crash?.();
      return devices;
    },
  });
  crash = () => app.workers[0].emit('close', 1);
  const response = await app.request('/refresh', await app.state());
  assert.equal(response.code, 502);
  assertOffline(app, await app.state());
  crash = undefined;
  await app.retry();
  assert.equal(app.workers.length, 2);
  assert.equal(app.timers.size, 0);
});
test('explicit deselection removes only the stopped camera discovery, even when it was the last camera', async () => {
  const removed = [];
  const app = await enabled({
    cleanup: async (opts, keys) => {
      assert.equal(app.workers[0].signal, 'SIGTERM');
      removed.push(...keys);
    },
  });
  const s = await app.state();
  const selected = s.rows.find((x) => x.enabled);
  selected.enabled = false;
  assert.equal((await app.request('/apply', s)).code, 200);
  assert.deepEqual(removed, [selected.key]);
  assert.equal((await app.state()).worker, false);
});
test('broker failure does not persist a false success; camera can be deselected again', async () => {
  let fail = true;
  const app = await enabled({
    cleanup: async () => {
      if (fail) throw Error('offline');
    },
  });
  const s = await app.state();
  s.rows[0].enabled = false;
  assert.equal((await app.request('/apply', s)).code, 503);
  assert.equal((await app.state()).rows[0].enabled, true);
  assert.equal((await app.state()).worker, true);
  fail = false;
  assert.equal((await app.request('/apply', s)).code, 200);
  assert.equal((await app.state()).worker, false);
});

const motion = 'homeassistant/binary_sensor/shared/motion/config';
const config = (name) => JSON.stringify({ name, device: { identifiers: [shared.did] } });
test('default off only for unverified G410 legacy switches', (t) => {
  for (const model of ['lumi.camera.acn017', 'lumi.camera.acn007']) {
    const { client, sent } = discovery(t, undefined, undefined, model);
    for (const name of ['Human Detection', 'Human Tracking', 'PTZ Cruise', 'P2P Stream']) {
      const payload = JSON.stringify({ name, device: { identifiers: ['shared'] } });
      client.publish('homeassistant/switch/shared/example/config', payload, { retain: true });
      const [, body, , ack] = sent.at(-1);
      ack(null);
      const hide = model === 'lumi.camera.acn017' && name !== 'P2P Stream';
      assert.equal(JSON.parse(body).enabled_by_default, hide ? false : undefined);
    }
  }
});

function discovery(t, notify, ipc, model) {
  const dir = mkdtempSync(`${tmpdir()}/discovery-`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scope = discoveryScope(options);
  const path = `${dir}/discovery-${scope}.json`;
  const read = () => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});
  const sent = [];
  const client = Object.assign(new EventEmitter(), {
    publish(...args) {
      sent.push(args);
      return this;
    },
  });
  trackDiscovery(client, [{ ...shared, model }], scope, dir, notify, ipc);
  return { client, sent, read, dir, path };
}

test('only successful QoS 1 discovery publishes replace a fingerprint and callbacks are forwarded', (t) => {
  const { client, sent, read } = discovery(t);
  const opts = { retain: true, qos: 0 };
  assert.equal(client.publish(motion, config('old'), opts), client);
  assert.deepEqual(read(), {});
  assert.equal(sent[0][2].qos, 1);
  assert.equal(opts.qos, 0);
  sent[0][3](null);
  const previous = read();
  assert.ok(previous[motion].digest);
  const calls = [];
  const cb = (...args) => calls.push(args);
  const error = Error('denied');
  const packet = { messageId: 7 };
  client.publish(motion, config('new'), opts, cb);
  assert.deepEqual(read(), previous);
  sent[1][3](error, packet);
  assert.deepEqual(read(), previous);
  client.publish(motion, config('new'), opts, cb);
  sent[2][3](null, packet);
  assert.notEqual(read()[motion].digest, previous[motion].digest);
  assert.deepEqual(calls, [
    [error, packet],
    [null, packet],
  ]);
  client.publish('state', 'ON', cb);
  assert.deepEqual(sent[3], ['state', 'ON', cb]);
});

const battery = 'homeassistant/sensor/shared/battery/config';
function publisher(t, child, notify) {
  const ipc = Object.assign(new EventEmitter(), {
    connected: true,
    send(message, done) {
      child.emit('message', message);
      done(null);
    },
  });
  child.send = (message, done) => {
    queueMicrotask(() => ipc.emit('message', message));
    done(null);
  };
  return { ipc, ...discovery(t, notify, ipc) };
}

test('apply waits through startup and outstanding ACKs, freezing only owned discovery', async (t) => {
  let cleaned;
  const app = await enabled({ ready: false, cleanup: async () => (cleaned = read()) });
  const [child] = app.workers;
  const edit = await app.state();
  edit.rows[0].enabled = false;
  const result = app.request('/apply', edit);
  await new Promise(setImmediate);
  assert.equal(child.signal, undefined);
  // Worker installs tracking, then publishes before the manager's request arrives.
  const { client, sent, read, ipc } = publisher(t, child);
  const opts = { retain: true };
  client.publish(motion, config('one'), opts);
  client.publish(battery, config('two'), opts);
  await new Promise(setImmediate);
  assert.equal(child.discoveryReady, true);
  assert.equal(child.signal, undefined);
  const calls = [];
  const cb = (...args) => calls.push(args);
  assert.equal(client.publish(motion, config('blocked'), opts, cb), client);
  client.publish('state', 'ON', cb);
  client.publish(battery, '{}', opts, cb);
  assert.deepEqual(sent.slice(2), [
    ['state', 'ON', cb],
    [battery, '{}', opts, cb],
  ]);
  sent[1][3](null);
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  assert.ok(calls[0][0] instanceof Error);
  assert.equal(child.signal, undefined);
  sent[0][3](null);
  ipc.emit('message', { resumeDiscovery: 'wrong-request' });
  client.publish(motion, config('still blocked'), opts);
  assert.equal(sent.length, 4);
  assert.equal((await result).code, 200);
  assert.equal(child.signal, 'SIGTERM');
  assert.deepEqual(Object.keys(cleaned).sort(), [motion, battery].sort());
  assert.equal(app.timers.size, 0);
});

test('unreported pending fingerprint blocks stop and is flushed on retry', async (t) => {
  const app = await enabled();
  const [child] = app.workers;
  const { client, sent, path, read } = publisher(t, child, () => {});
  const edit = await app.state();
  edit.rows[0].enabled = false;
  fs.mkdirSync(path + '.tmp');
  client.publish(motion, config('pending'), { retain: true });
  sent.pop()[3](null);
  assert.equal((await app.request('/apply', edit)).code, 503);
  assert.equal(child.signal, undefined);
  assert.deepEqual(read(), {});
  fs.rmdirSync(path + '.tmp');
  assert.equal((await app.request('/apply', edit)).code, 200);
  assert.ok(read()[motion].digest);
});

for (const cause of ['timeout', 'negative ACK', 'broker close', 'broker error']) {
  test(`cancelled prepare resumes publication after ${cause}`, async (t) => {
    const app = await enabled();
    const [child] = app.workers;
    const { client, sent } = publisher(t, child);
    const edit = await app.state();
    edit.rows[0].ip = '10.0.0.9';
    client.publish(motion, config('first'), { retain: true });
    const result = app.request('/apply', edit);
    await new Promise(setImmediate);
    if (cause === 'timeout') await app.retry();
    else if (cause === 'negative ACK') sent[0][3](Error('denied'));
    else if (cause === 'broker close') client.emit('close');
    else client.emit('error', Error('broker'));
    assert.equal((await result).code, 503);
    assert.equal(child.signal, undefined);
    assert.equal(app.timers.size, 0);
    client.publish(motion, config('resumed'), { retain: true });
    assert.equal(sent.length, 2);
    if (cause !== 'negative ACK') sent[0][3](null);
    sent[1][3](null);
    assert.equal((await app.request('/apply', edit)).code, 200);
  });
}

test('lost cancellation cannot leave discovery frozen or allow an expired reply', async (t) => {
  const app = await enabled();
  const [child] = app.workers;
  const edit = await app.state();
  edit.rows[0].enabled = false;
  const { ipc, client, sent } = publisher(t, child);
  let delayed, release;
  const original = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms > prepareWindow) release = fn;
    return original(fn, ms, ...args);
  });
  ipc.send = (m, done) => {
    delayed = m;
    done(null);
  };
  const send = child.send;
  child.send = (m, done) => (m.resumeDiscovery ? done(Error('lost')) : send(m, done));
  const result = app.request('/apply', edit);
  await new Promise(setImmediate);
  assert.equal(delayed.ok, true);
  await app.poll(); // Move the manager's clock past the deadline before its timer runs.
  child.emit('message', delayed);
  assert.equal((await result).code, 503);
  assert.equal(child.signal, undefined);
  release();
  client.publish(motion, config('resumed'), { retain: true });
  assert.equal(sent.length, 1);
});

test('a timeout, stale request ID or different worker cannot authorize the next stop', async () => {
  const app = await enabled();
  const edit = await app.state();
  edit.rows[0].ip = '10.0.0.9';
  assert.equal((await app.request('/apply', edit)).code, 200);
  const [old, child] = app.workers;
  const next = await app.state();
  next.rows[0].enabled = false;
  const ids = [];
  child.send = (message, done) => {
    if (message.prepareDiscovery) ids.push(message.prepareDiscovery);
    done(null);
  };
  const first = app.request('/apply', next);
  await new Promise(setImmediate);
  await app.retry();
  assert.equal((await first).code, 503);
  const second = app.request('/apply', next);
  await new Promise(setImmediate);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  child.emit('message', { discoveryPrepared: ids[0], ok: true });
  old.emit('message', { discoveryPrepared: ids[1], ok: true });
  await new Promise(setImmediate);
  assert.equal(child.signal, undefined);
  child.emit('message', { discoveryPrepared: ids[1], ok: true });
  assert.equal((await second).code, 200);
  assert.equal(child.listenerCount('message'), 1);
  assert.equal(app.timers.size, 0);
});

for (const failure of [
  'no IPC',
  'not ready',
  'throw',
  'send error',
  'disconnect',
  'error',
  'rejected',
  'malformed',
]) {
  test(`prepare fails closed: ${failure}`, async () => {
    const app = await enabled({ ready: failure !== 'not ready' });
    const [child] = app.workers;
    const edit = await app.state();
    const before = app.saved();
    edit.rows[1].enabled = true;
    child.send =
      failure === 'no IPC'
        ? undefined
        : (message, done) => {
            const id = message.prepareDiscovery;
            if (!id) return done(null);
            if (failure === 'throw') throw Error('send');
            if (failure === 'send error') return done(Error('send'));
            done(null);
            if (failure === 'disconnect' || failure === 'error')
              return child.emit(failure, Error('IPC'));
            child.emit('message', {
              discoveryPrepared: id,
              ok: failure === 'malformed' ? 'true' : false,
            });
          };
    const result = app.request('/apply', edit);
    if (failure === 'not ready') {
      await new Promise(setImmediate);
      await app.retry();
    }
    assert.equal((await result).code, 503);
    assert.equal(child.signal, undefined);
    assert.equal(app.saved(), before);
    assert.equal(app.timers.size, 0);
    assert.equal(child.listenerCount('message'), 1);
    assert.equal(child.listenerCount('disconnect'), 0);
  });
}

function cleanup(t, replay, acknowledge = () => {}, observe = () => {}) {
  const { client, sent, read, dir } = discovery(t);
  for (const topic of [motion, battery]) {
    client.publish(topic, config('old'), { retain: true });
    sent.pop()[3](null);
  }
  const deleted = [];
  const mqtt = {
    connect() {
      const broker = new EventEmitter();
      let initial = true;
      broker.connected = true;
      broker.end = () => {};
      broker.unsubscribeAsync = async () => {};
      broker.subscribeAsync = async (topics) => {
        const send = (topic, name = 'old') =>
          broker.emit('message', topic, config(name), { retain: true });
        (initial ? replay : observe)(send, topics, broker);
        initial = false;
        return topics.map(() => ({ qos: 1 }));
      };
      broker.publishAsync = async (topic, payload, opts) => {
        assert.equal(payload, '');
        assert.deepEqual(opts, { retain: true, qos: 1 });
        deleted.push(topic);
        await acknowledge(topic, broker);
      };
      queueMicrotask(() => broker.emit('connect'));
      return broker;
    },
  };
  const run = () => removeDiscovery(options, [policy.keyOf(shared.did)], dir, mqtt);
  return { run, deleted, read, dir, client, sent };
}

test('cleanup waits for slow retained discovery and protects a replacement', async (t) => {
  const { run, deleted, read } = cleanup(t, (send) => {
    send(battery, 'replacement');
    send(battery, 'replacement');
    setTimeout(() => send(motion), 450);
  });
  await run();
  assert.deepEqual(deleted, [motion]);
  assert.deepEqual(read(), {});
});

test('incomplete initial discovery read times out without deleting or forgetting any topic', async (t) => {
  const { run, deleted, read } = cleanup(t, (send) => send(motion));
  const previous = read();
  await assert.rejects(run(), /timeout/);
  assert.deepEqual(deleted, []);
  assert.deepEqual(read(), previous);
});

test('partial cleanup checkpoints each acknowledgement so a retry needs only the failed topic', async (t) => {
  let fail = true;
  const { run, deleted, read } = cleanup(
    t,
    (send) => {
      if (fail) send(motion);
      send(battery);
    },
    (topic) => {
      if (fail && topic === battery) throw Error('denied');
    },
  );
  await assert.rejects(run(), /denied/);
  assert.deepEqual(Object.keys(read()), [battery]);
  fail = false;
  await run();
  assert.deepEqual(deleted, [motion, battery, battery]);
  assert.deepEqual(read(), {});
});

test('delayed post-delete replay keeps only the reappearing owned discovery for retry', async (t) => {
  let duringVerification;
  const { run, read } = cleanup(
    t,
    (send) => {
      send(motion);
      send(battery);
    },
    undefined,
    (send) => {
      duringVerification = read();
      setTimeout(() => send(battery), 450);
    },
  );
  const previous = read();
  await assert.rejects(run(), /still retained/);
  for (const topic of [motion, battery])
    assert.deepEqual(duringVerification[topic], { ...previous[topic], status: 'deleting' });
  assert.deepEqual(read(), { [battery]: duringVerification[battery] });
});

test('lost acknowledgement after removal allows a silent retry only after the full read window', async (t) => {
  const retained = new Set([motion, battery]);
  let beforeDelete;
  const { run, read, deleted } = cleanup(
    t,
    (send) => {
      for (const topic of retained) send(topic, topic === motion ? 'old' : 'replacement');
    },
    (topic, broker) => {
      beforeDelete = read()[topic];
      retained.delete(topic);
      broker.connected = false;
      broker.emit('close');
      return new Promise(() => {});
    },
  );
  const previous = read();
  await assert.rejects(run(), /broker closed/);
  const started = performance.now();
  await run();
  assert.ok(performance.now() - started >= 4900);
  assert.deepEqual(beforeDelete, { ...previous[motion], status: 'deleting' });
  assert.deepEqual(deleted, [motion]);
  assert.deepEqual(read(), {});
});

test('same-payload republish cancels deletion intent without exposing replacements on retry', async (t) => {
  let retry = false;
  let replaced = false;
  const { run, read, deleted, dir } = cleanup(
    t,
    (send) => {
      if (!retry) send(motion);
      if (replaced) send(motion, 'replacement');
      send(battery, retry ? 'replacement' : 'old');
    },
    () => {
      throw Error('denied');
    },
  );
  const previous = read();
  await assert.rejects(run(), /denied/);
  retry = true;
  const worker = {
    publish(topic, payload, opts, cb) {
      cb(null);
    },
  };
  trackDiscovery(worker, [shared], discoveryScope(options), dir);
  worker.publish(motion, config('old'), { retain: true });
  assert.deepEqual(read()[motion], previous[motion]);
  assert.equal(read()[battery].status, 'deleting');
  await assert.rejects(run(), /timeout/);
  replaced = true;
  await run();
  assert.deepEqual(read(), {});
  assert.deepEqual(deleted, [motion, battery]);
});

test('a reused publisher updates only the republished entry after a failed cleanup', async (t) => {
  const { run, read, client, sent } = cleanup(
    t,
    (send) => {
      send(motion);
      send(battery);
    },
    () => {
      throw Error('denied');
    },
  );
  const previous = read();
  await assert.rejects(run(), /denied/);
  client.publish(motion, config('old'), { retain: true });
  sent.pop()[3](null);
  assert.deepEqual(read(), {
    [motion]: previous[motion],
    [battery]: { ...previous[battery], status: 'deleting' },
  });
});

test('disconnect during verification cancels observation without forgetting ownership', async (t) => {
  let connection;
  const { run, read } = cleanup(
    t,
    (send) => {
      send(motion);
      send(battery);
    },
    undefined,
    (send, topics, broker) => {
      connection = broker;
      setImmediate(() => {
        broker.connected = false;
        broker.emit('close');
      });
    },
  );
  const previous = read();
  await assert.rejects(run(), /broker closed/);
  assert.equal(connection.listenerCount('message'), 0);
  for (const topic of [motion, battery])
    assert.deepEqual(read()[topic], { ...previous[topic], status: 'deleting' });
});
for (const [method, code] of [
  ['writeFileSync', 'ENOSPC'],
  ['readFileSync', 'EACCES'],
  ['renameSync', 'EIO'],
]) {
  test(`journal ${code}: keep last file, forward ack once and retry pending records`, (t) => {
    const alerts = [],
      calls = [];
    const { client, sent, read, path } = discovery(t, (warning) => alerts.push(warning));
    const packet = { messageId: 1 };
    const publish = (topic, value) => {
      client.publish(topic, config(value), { retain: true }, function (...args) {
        calls.push([this === client, ...args]);
      });
      const ack = sent.pop()[3];
      assert.doesNotThrow(() => ack.call(client, null, packet));
    };
    publish(motion, 'old');
    const previous = read();
    calls.length = 0;
    const fn = fs[method];
    const fault = t.mock.method(fs, method, (file, ...args) => {
      if (file === path || file === path + '.tmp')
        throw Object.assign(Error('sensitive file details'), { code });
      return fn(file, ...args);
    });
    publish(motion, 'new');
    publish(battery, 'next');
    fault.mock.restore();
    assert.deepEqual(read(), previous);
    assert.deepEqual(alerts, [true]);
    publish(battery, 'latest');
    assert.deepEqual(alerts, [true, false]);
    assert.notEqual(previous[motion].digest, read()[motion].digest);
    assert.equal(
      read()[battery].digest,
      crypto.createHash('sha256').update(config('latest')).digest('hex'),
    );
    assert.deepEqual(
      calls,
      Array.from({ length: 3 }, () => [true, null, packet]),
    );
  });
}
test('ledger rejects arrays that coerce to valid hex strings', async (t) => {
  const { path, dir } = discovery(t);
  const row = { key: policy.keyOf(shared.did), digest: 'f'.repeat(64) };
  for (const field of ['key', 'digest']) {
    fs.writeFileSync(path, JSON.stringify({ [motion]: { ...row, [field]: [row[field]] } }));
    await assert.rejects(removeDiscovery(options, [], dir), /invalid discovery ledger/);
  }
});
test('journal corruption is not overwritten and cannot suppress the publish callback', async (t) => {
  const alerts = [];
  const { client, sent, path, dir } = discovery(t, (val) => alerts.push(val));
  let calls = 0;
  for (const text of ['bad json', '[]', 'null', '{"unexpected":false}']) {
    fs.writeFileSync(path, text);
    client.publish(motion, config('ok'), { retain: true }, () => calls++);
    assert.doesNotThrow(() => sent.pop()[3](null));
    assert.equal(readFileSync(path, 'utf8'), text);
    await assert.rejects(removeDiscovery(options, [policy.keyOf(shared.did)], dir));
  }
  assert.equal(calls, 4);
  assert.deepEqual(alerts, [true]);
  fs.writeFileSync(path, '{}');
  await new Promise((resolve) => setTimeout(resolve, 5250));
  assert.deepEqual(alerts, [true, false]);
  assert.equal(JSON.parse(readFileSync(path, 'utf8'))[motion].key, policy.keyOf(shared.did));
});
test('delayed journal fault during apply must not be lost by stopping the worker', async () => {
  const removed = [];
  const app = await enabled({ cleanup: async (_, keys) => removed.push(...keys) });
  const [child] = app.workers;
  const before = app.saved();
  const edit = await app.state();
  edit.rows[0].enabled = false;
  const messages = [];
  child.send = (message, done) => {
    messages.push(message);
    done(null);
  };
  const result = app.request('/apply', edit);
  await new Promise(setImmediate);
  child.emit('message', { journalFault: true });
  child.emit('message', { discoveryPrepared: messages[0]?.prepareDiscovery, ok: true });
  assert.equal((await result).code, 503);
  assert.equal(child.signal, undefined);
  assert.equal(app.saved(), before);
  assert.deepEqual(removed, []);
  assert.ok(messages[0].prepareDiscovery);
  assert.equal(messages[1].resumeDiscovery, messages[0].prepareDiscovery);
  assert.equal(app.timers.size, 0);
});
test('journal failure blocks changes without stopping the stream, then allows retry', async () => {
  const app = await enabled();
  const worker = app.workers[0];
  const s = await app.state();
  s.rows[0].enabled = false;
  worker.emit('message', { journalFault: true });
  const reply = await app.request('/apply', s);
  assert.equal(reply.code, 503);
  assert.equal(reply.body.error, 'storage');
  assert.equal(worker.signal, undefined);
  assert.equal((await app.state()).worker, true);
  assert.equal((await app.state()).rows[0].enabled, true);
  worker.emit('message', { journalFault: false });
  assert.equal((await app.request('/apply', s)).code, 200);
});

test('talkback opt-in changes only the chosen camera and leaves the worker running', async () => {
  const a = await enabled();
  const state = await a.state();
  const row = state.rows[0];
  assert.equal(row.talkback, false);
  row.talkback = true;
  const resp = await a.request('/apply', state);
  assert.equal(resp.code, 200);
  assert.equal(resp.body.rows[0].talkback, true);
  assert.equal(resp.body.rows[1].talkback, false);
  assert.equal(a.workers.length, 1);
  assert.equal((await a.request('/apply', state)).code, 409);
  const saved = a.saved();
  const restored = await boot({ saved });
  const s = await restored.state();
  assert.equal(s.rows[0].talkback, true);
  s.rows[0].enabled = false;
  assert.equal((await restored.request('/apply', s)).body.rows[0].talkback, false);
});
