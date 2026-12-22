import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

const file = new URL('../aqara_cameras/voice/native.js', import.meta.url);
const source = existsSync(file) ? readFileSync(file, 'utf8') : '';
const plain = (value) => JSON.parse(JSON.stringify(value));
const flush = () => new Promise((resolve) => setImmediate(resolve));
const type = 'aqara_cameras/native';

function clock() {
  let now = 0;
  const timers = new Set();
  const schedule = (fn, ms, repeat) => {
    const timer = { fn, at: now + ms, interval: repeat ? ms : 0 };
    timers.add(timer);
    return timer;
  };
  const clear = (timer) => timers.delete(timer);
  return {
    api: {
      Date: { now: () => now },
      setTimeout: (fn, ms) => schedule(fn, ms, false),
      setInterval: (fn, ms) => schedule(fn, ms, true),
      clearInterval: clear,
      clearTimeout: clear,
    },
    timers,
    async tick(ms) {
      const target = now + ms;
      for (;;) {
        const next = [...timers].sort((a, b) => a.at - b.at)[0];
        if (!next || next.at > target) break;
        now = next.at;
        if (next.interval) next.at += next.interval;
        else clear(next);
        next.fn();
        await flush();
      }
      now = target;
    },
  };
}

function fixture() {
  const calls = [],
    live = [],
    ends = [];
  const parent = new EventTarget();
  const controller = new AbortController();
  const external = {
    config: { webrtc: { hasCameraMicrophoneStream: true } },
    async sendMessage(req) {
      calls.push(plain(req));
      return { session_id: 'session' };
    },
    fireMessage(req) {
      calls.push(plain(req));
    },
  };
  const hass = {
    auth: { external },
    async callWS(req) {
      calls.push(plain(req));
      if (req.op === 'arm') return { lease: 'lease', entity_id: 'entity', probe: false };
      return { encoded: true, probe: false };
    },
  };
  const window = { parent };
  const time = clock();
  const context = vm.createContext({ window, ...time.api });
  vm.runInContext(source, context);
  const client = window.AqaraNative;
  const start = () =>
    client.start(hass, 'slug', {
      signal: controller.signal,
      onLive: (state) => live.push(plain(state)),
      onEnd: (reason) => ends.push(reason),
    });
  return { client, calls, live, ends, start, parent, hass, external, controller, context, ...time };
}

test('classic client checks the complete bridge and starts only on demand', async () => {
  const f = fixture();
  assert.ok(f.client, 'window.AqaraNative is missing');
  assert.doesNotMatch(source, /<\/script/i);
  assert.equal(f.client.available(null), false);
  assert.equal(f.client.available(f.hass), true);
  f.external.config.webrtc.hasCameraMicrophoneStream = false;
  assert.equal(f.client.available(f.hass), false);
  f.external.config.webrtc.hasCameraMicrophoneStream = true;
  assert.equal(f.client.available({ auth: f.hass.auth }), false);
  assert.deepEqual(f.calls, []);
  const pending = f.start();
  assert.equal(typeof pending.then, 'function');
  await pending;
  assert.deepEqual(f.calls, [
    { type, op: 'arm', slug: 'slug' },
    { type: 'webrtc/stream/start', payload: { stream_type: 'microphone', entity_id: 'entity' } },
    { type, op: 'bind', lease: 'lease', session_id: 'session' },
  ]);
  assert.deepEqual(f.live, [{ probe: false }]);
  f.controller.abort();
  assert.ok(
    f.calls.some((r) => r.type === 'webrtc/stream/stop' && r.payload.session_id === 'session'),
  );
  assert.ok(f.calls.some((r) => r.type === type && r.op === 'stop' && r.lease === 'lease'));
  assert.equal(f.ends.length, 1);
});

function delayReply(object, method, match = () => true) {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const original = object[method];
  object[method] = async function (req) {
    const reply = await original.call(this, req);
    if (match(req)) await gate;
    return reply;
  };
  return release;
}

for (const phase of ['arm', 'start', 'bind']) {
  test(`cancel during ${phase} releases late resources once, without continuing`, async () => {
    const f = fixture();
    const release =
      phase === 'start'
        ? delayReply(f.external, 'sendMessage')
        : delayReply(f.hass, 'callWS', (req) => req.op === phase);
    let settled = false;
    const pending = f.start().then(() => {
      settled = true;
    });
    await flush();
    f.controller.abort();
    await flush();
    assert.equal(settled, true, 'abort must not wait for a bridge response');
    release();
    await pending;
    await flush();
    assert.deepEqual(f.live, []);
    assert.equal(f.ends.length, 1);
    const ops = f.calls.map((req) => req.op || req.type.split('/').pop());
    assert.equal(ops.filter((op) => op === 'stop').length, phase === 'arm' ? 1 : 2);
    assert.equal(ops.includes('start'), phase !== 'arm');
    assert.equal(ops.includes('bind'), phase === 'bind');
    assert.equal(f.calls.filter((req) => req.op === 'stop').length, 1);
  });
}

test('only a matching parent stop ends the call; failed cleanup does not prevent the other stop', async () => {
  const f = fixture();
  const stopped = (session_id) =>
    f.parent.dispatchEvent(
      Object.assign(new Event('webrtc-stream-stopped'), { detail: { session_id } }),
    );
  await f.start();
  stopped('other');
  assert.deepEqual(f.ends, []);
  f.external.fireMessage = () => {
    throw Error('private');
  };
  stopped('session');
  assert.deepEqual(f.ends, ['interrupted']);
  assert.deepEqual(f.calls.at(-1), { type, op: 'stop', lease: 'lease' });
  stopped('session');
  f.controller.abort();
  assert.equal(f.ends.length, 1);
});

test('a matching stop that races the start response prevents binding a dead stream', async () => {
  const f = fixture();
  const release = delayReply(f.external, 'sendMessage');
  const pending = f.start();
  await flush();
  f.parent.dispatchEvent(
    Object.assign(new Event('webrtc-stream-stopped'), {
      detail: { session_id: 'session' },
    }),
  );
  release();
  await pending;
  assert.deepEqual(f.ends, ['interrupted']);
  assert.deepEqual(f.live, []);
  assert.equal(
    f.calls.some((req) => req.op === 'bind'),
    false,
  );
  assert.equal(f.timers.size, 0);
});

test('a responsive but silent session cannot extend the encoding deadline', async () => {
  const f = fixture();
  const ws = f.hass.callWS;
  f.hass.callWS = async (req) => ({ ...(await ws(req)), encoded: false });
  await f.start();
  await f.tick(25000);
  assert.deepEqual(f.live, []);
  assert.deepEqual(f.ends, ['unavailable']);
  assert.equal(f.timers.size, 0);
});

test('no heartbeat before bind; one per second after bind; signal encoded probe exactly once', async () => {
  const f = fixture();
  const ws = f.hass.callWS;
  f.hass.callWS = async (req) => ({ ...(await ws(req)), encoded: req.op === 'ping', probe: true });
  const release = delayReply(f.hass, 'callWS', (r) => r.op === 'bind');
  const pending = f.start();
  await flush();
  await f.tick(6000);
  const pings = () => f.calls.filter((r) => r.op === 'ping');
  assert.deepEqual(pings(), []);
  assert.deepEqual(f.ends, []);
  release();
  await pending;
  await f.tick(999);
  assert.deepEqual(f.live, []);
  await f.tick(1);
  assert.deepEqual(pings(), [{ type, op: 'ping', lease: 'lease' }]);
  await f.tick(2000);
  assert.equal(pings().length, 3);
  assert.deepEqual(f.live, [{ probe: true }]);
  f.controller.abort();
  assert.equal(f.timers.size, 0);
});

test('initial timeout at 25 seconds closes late session without binding', async () => {
  const f = fixture();
  const release = delayReply(f.external, 'sendMessage');
  const pending = f.start();
  await flush();
  await f.tick(24999);
  assert.deepEqual(f.ends, []);
  await f.tick(1);
  assert.deepEqual(f.ends, ['unavailable']);
  await pending;
  release();
  await flush();
  assert.equal(f.calls.at(-1).type, 'webrtc/stream/stop');
  assert.equal(
    f.calls.some((req) => req.op === 'bind'),
    false,
  );
  assert.equal(f.timers.size, 0);
});

test('encoded call still stops at 120 seconds', async () => {
  const f = fixture();
  await f.start();
  await f.tick(119999);
  assert.deepEqual(f.ends, []);
  await f.tick(1);
  assert.equal(f.ends.length, 1);
  assert.equal(f.timers.size, 0);
});

test('an unresponsive heartbeat stops recording by lease expiry', async () => {
  const f = fixture();
  const release = delayReply(f.hass, 'callWS', (r) => r.op === 'ping');
  await f.start();
  await f.tick(5000);
  assert.deepEqual(f.ends, ['interrupted']);
  release();
  await flush();
  assert.equal(f.live.length, 1);
  assert.equal(f.timers.size, 0);
});

test('permission errors never reveal bridge data or retain an armed lease', async () => {
  for (const error of [
    { name: 'NotAllowedError' },
    { code: 'permission_denied' },
    { error: { code: 'permission_denied' } },
    'Microphone access denied',
  ]) {
    const f = fixture();
    f.external.sendMessage = async () => {
      throw error;
    };
    await f.start();
    assert.deepEqual(f.ends, ['permission']);
    assert.deepEqual(f.calls.at(-1), { type, op: 'stop', lease: 'lease' });
    assert.equal(f.timers.size, 0);
  }
});

const html = readFileSync(new URL('../aqara_cameras/ui.html', import.meta.url), 'utf8');
test('one native injection point before the original UI script', () => {
  assert.equal(html.split('<!--NATIVE_CLIENT-->').length, 2);
  assert.equal(html.split('<script>').length, 2);
  assert.ok(html.indexOf('<!--NATIVE_CLIENT-->') < html.indexOf('<script>'));
});

function ui(secure, language = 'en') {
  const f = fixture();
  const { window } = f.context;
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, { textContent: '' });
    return elements.get(id);
  };
  const card = { querySelector: get, querySelectorAll: () => [], addEventListener() {} };
  get('card').content = { querySelector: get, firstElementChild: { cloneNode: () => card } };
  Object.assign(get('list'), { replaceChildren() {}, append() {} });
  const document = Object.assign(new EventTarget(), { documentElement: {}, getElementById: get });
  const page = new EventTarget();
  const media = [];
  f.parent.document = {
    querySelector: (selector) => (selector === 'home-assistant' ? { hass: f.hass } : null),
  };
  Object.assign(window, {
    isSecureContext: secure,
    addEventListener: page.addEventListener.bind(page),
    AudioContext: class {
      async resume() {}
      async close() {}
    },
  });
  Object.assign(f.context, {
    document,
    AbortController,
    navigator: {
      language,
      mediaDevices: {
        getUserMedia(req) {
          media.push(plain(req));
          return new Promise(() => {});
        },
      },
    },
    fetch: () => new Promise(() => {}),
  });
  const code = html.split('<script>')[1].split('</script>')[0];
  const paint = vm.runInContext(code + '\npaint', f.context);
  paint({
    cloud: true,
    rows: [
      { key: 'key', slug: 'slug', present: true, enabled: true, talkback: true, status: 'video' },
    ],
  });
  const button = get('.speak');
  const click = async (isTrusted = true) => {
    button.onclick({ isTrusted });
    await flush();
  };
  return { ...f, page, document, media, button, click, msg: get('msg') };
}

for (const secure of [false, true]) {
  test(`native before browser; trusted click required, hidden stops (secure=${secure})`, async () => {
    const f = ui(secure);
    await f.click(false);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.media, []);
    await f.click();
    assert.deepEqual(f.calls[0], { type, op: 'arm', slug: 'slug' });
    assert.deepEqual(f.media, []);
    assert.equal(f.button.textContent, 'Stop talking');
    f.document.hidden = true;
    f.document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(f.calls.at(-1).op, 'stop');
    assert.equal(f.button.ariaPressed, 'false');
  });
}

test('HTTPS fallback requires a new trusted click; untrusted clicks never consume it', async () => {
  const f = ui(true);
  f.hass.callWS = async () => {
    throw Error('private-ticket');
  };
  await f.click();
  assert.deepEqual(f.media, []);
  assert.doesNotMatch(f.msg.textContent, /private-ticket/);
  assert.match(f.msg.textContent, /browser/i);
  await f.click(false);
  assert.deepEqual(f.media, []);
  await f.click();
  assert.equal(f.media.length, 1);
  assert.equal(f.media[0].video, false);
  await f.click();
  await f.click();
  assert.equal(f.media.length, 1, 'fallback is for one attempt only');
});

test('missing capability or sandboxed parent leaves the browser flow intact', async () => {
  for (const secure of [true, false]) {
    for (const sandbox of [true, false]) {
      const f = ui(secure);
      if (sandbox)
        Object.defineProperty(f.parent, 'document', {
          get() {
            throw Error('sandbox');
          },
        });
      else f.external.config.webrtc.hasCameraMicrophoneStream = false;
      await f.click();
      assert.deepEqual(f.calls, []);
      assert.equal(f.media.length, secure ? 1 : 0);
      if (!secure) assert.match(f.msg.textContent, /HTTPS/);
    }
  }
});

for (const [lang, diagnostic, permission] of [
  ['zh', /不会.*播放|不.*出声/, /麦克风/],
  ['en', /no audio|not play/i, /microphone/i],
  ['ja', /再生されません|音は出ません/, /マイク/],
]) {
  test(`${lang}: probe explicitly says no output; denial never opens another recorder`, async () => {
    const f = ui(true, lang);
    const ws = f.hass.callWS;
    f.hass.callWS = async (req) => ({ ...(await ws(req)), probe: true });
    await f.click();
    assert.match(f.msg.textContent, diagnostic);
    assert.deepEqual(f.media, []);
    f.page.dispatchEvent(new Event('pagehide'));
    assert.equal(f.button.ariaPressed, 'false');
    assert.equal(f.msg.textContent, '');
    f.external.sendMessage = async () => {
      throw Error('permission denied: private-ticket');
    };
    await f.click();
    assert.deepEqual(f.media, []);
    assert.match(f.msg.textContent, permission);
    assert.doesNotMatch(f.msg.textContent, /private-ticket|HTTPS/);
  });
}

test('one dashboard and app browser client, cancel pending permission without opening a relay', async () => {
  const f = ui(true);
  const background = [...f.timers]; // existing device list refresh
  assert.equal(typeof f.client.browser, 'function');
  assert.doesNotMatch(html, /new WebSocket|mediaDevices\.getUserMedia\(/);
  let grant,
    stopped = 0;
  f.context.navigator.mediaDevices.getUserMedia = () =>
    new Promise((resolve) => {
      grant = resolve;
    });
  f.external.config.webrtc.hasCameraMicrophoneStream = false;
  await f.click();
  await f.click();
  grant({
    getTracks: () => [
      {
        stop() {
          stopped++;
        },
      },
    ],
  });
  await flush();
  assert.equal(stopped, 1);
  assert.equal(f.calls.length, 0);
  assert.deepEqual([...f.timers], background);
});

test('dashboard browser transport rejects a foreign Ingress path and releases capture', async () => {
  const f = ui(true);
  const background = [...f.timers]; // existing device list refresh
  const track = {
    stop() {
      this.stopped = true;
    },
  };
  f.context.navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [track] });
  f.hass.callWS = async ({ endpoint }) =>
    endpoint === '/ingress/session'
      ? { session: 'fixture' }
      : { state: 'started', ingress_url: 'https://invalid.example/' };
  f.client.browser(f.hass, 'cam-' + 'a'.repeat(14), {
    signal: f.controller.signal,
    onEnd: (r) => f.ends.push(r),
  });
  await flush();
  assert.equal(track.stopped, true);
  assert.deepEqual(f.ends, ['interrupted']);
  assert.deepEqual([...f.timers], background);
});
