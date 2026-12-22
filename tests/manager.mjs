import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as policy from '../aqara_cameras/policy.mjs';

const source = readFileSync(new URL('../aqara_cameras/manager.mjs', import.meta.url), 'utf8');
const shared = { did: 'shared', deviceName: 'Shared camera' };
const devices = [shared, { did: 'private', deviceName: 'Private camera' }];
const options = { username: 'Example', area: 'JP', password: 'fixture', mqtt_url: 'mqtt://broker' };
const offline = async () => {
  throw Error('offline');
};

// Run the manager entry point and actual HTTP handler with isolated I/O, clock and worker.
async function boot({ saved, opts = options, getCameras = async () => devices } = {}) {
  const env = {},
    timers = new Set(),
    workers = [];
  const files = new Map([
    ['/data/options.json', JSON.stringify(opts)],
    ['ui.html', ''],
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
          kill(signal) {
            this.signal = signal;
            this.emit('close');
          },
        });
        workers.push(child);
        return child;
      },
    },
    './dist/aqara.js': api,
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
        this.body = JSON.parse(s);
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
