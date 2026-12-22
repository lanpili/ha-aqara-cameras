import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createReadings } from '../aqara_cameras/readings.mjs';
const client = Object.assign(new EventEmitter(), {
  connected: true,
  publish(topic, payload, opts, cb) {
    sent.push({ topic, payload, opts });
    cb?.(null);
  },
});
const sent = [];
const api = createReadings(client, 'zh');
const camera = {
  device: { firmwareVersion: '4.2.1' },
  mqttDevice: {
    id: 'mock_1',
    identifiers: ['mock.1'],
    name: '示例',
    manufacturer: 'Aqara',
    model: 'Camera',
  },
};
const now = Date.now();
const poll = (t, extra = []) =>
  api.update(camera, [{ attr: 'bell_ring', value: '1', timeStamp: t }, ...extra], now);
const events = () => sent.filter((x) => x.topic.includes('/event/') && x.topic.endsWith('/state'));
poll(now - 10000);
poll(now - 10000);
assert.equal(events().length, 0);
poll(now - 200);
poll(now - 300);
poll(now - 200);
poll(now - 100);
assert.equal(events().length, 2);
assert(events().every((x) => !x.opts.retain && JSON.parse(x.payload).event_type === 'ring'));
assert(sent.some((x) => x.payload === '4.2.1'));
assert(sent.some((x) => x.payload === new Date(now - 100).toISOString()));
console.log('PASS: new timestamp only, non-retained events');
const settings = [
  'high_temp_alarm',
  'face_push_enable',
  'face_detect_enable',
  'time_sleep_enable',
  'device_night_tip_light',
  'damage_alarm',
  'face_record_enable',
  'doorbell_push_enable',
  'low_temp_alarm',
  'doorbell_record_enable',
  'pets_detect_enable',
];
poll(now - 100, [
  ...settings.map((attr) => ({ attr, value: '0' })),
  { attr: 'device_battery_power', value: '100' },
  { attr: 'camera_volume', value: '80' },
  { attr: 'face_interval', value: '180' },
  { attr: 'detect_human_event', value: 'private', timeStamp: now - 100 },
  { attr: 'secret', value: 'private' },
]);
const configs = sent.filter((x) => x.topic.endsWith('/config')).map((x) => JSON.parse(x.payload));
for (const k of [
  ...settings,
  'device_battery_power',
  'camera_volume',
  'face_interval',
  'last_person',
  'person',
])
  assert(
    configs.some((c) => c.unique_id === 'mock_1_aq_' + k),
    k,
  );
assert(configs.every((c) => !c.command_topic && /[一-龥]/.test(c.name)));
assert(!JSON.stringify(sent).includes('private'));
assert(sent.some((x) => x.payload === 'OFF'));
assert(!sent.some((x) => x.topic.includes('system_volume')));
client.connected = false;
poll(now);
client.connected = true;
client.emit('connect');
poll(now);
assert.equal(events().length, 2);
api.update(camera, [{ attr: 'bell_ring', timeStamp: now + 1000, value: '1' }], now + 100000);
assert.equal(events().length, 2);
console.log('PASS: Chinese, capability filtering, privacy, stale and reconnect');
import { trackDiscovery } from '../aqara_cameras/discovery-cleanup.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readings-'));
try {
  const scope = 'a'.repeat(64);
  trackDiscovery(client, [{ did: 'mock.1' }], scope, dir, () => {}, { connected: false }, 'zh');
  const legacy = { device: camera.mqttDevice, unique_id: 'keep', name: 'System Volume' };
  client.publish('homeassistant/number/mock_1/system_volume/config', JSON.stringify(legacy), {
    retain: true,
  });
  assert.deepEqual(JSON.parse(sent.at(-1).payload), { ...legacy, name: '系统音量' });
  const c = createReadings(client, 'zh');
  c.update(camera, [{ attr: 'bell_ring', value: 1, timeStamp: now }]);
  const ledger = JSON.parse(fs.readFileSync(path.join(dir, `discovery-${scope}.json`)));
  assert(Object.keys(ledger).some((t) => t.includes('/event/mock_1/aq_ring/')));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('PASS: localized legacy name and event cleanup tracking');
import { attributesFor } from '../aqara_cameras/readings.mjs';
const extended = [
  'alarm_time_length',
  'damage_alarm_event',
  'doorbell_bell_volume',
  'en_nnlight',
  'gateway_language',
  'gesture_detect_enable',
  'humans_track_enable',
  'ir_cut',
  'md_interval',
  'md_push_enable',
  'md_record_enable',
  'mdtrigger',
  'music_volume',
  'mute_mode',
  'nas_status',
  'package_detect_enable',
  'pet_push_enable',
  'pet_record_enable',
  'pir_enable',
  'pir_interval',
  'pir_push_enable',
  'pir_record_enable',
  'pir_stay_time',
  'ptz_position',
  'record_mode',
  'rtsp_enable',
  'vehicle_detect_enable',
  'vehicle_push_enable',
  'vehicle_record_enable',
  'video_mode',
  'work_mode',
];
for (const model of ['lumi.camera.acn017', 'lumi.camera.acn007']) {
  const chosen = attributesFor(model, ['bell_ring']);
  assert(extended.every((k) => chosen.includes(k)));
  assert.equal(new Set(chosen).size, chosen.length);
}
assert(!attributesFor('unverified', []).includes('ptz_position'));
const rec = [];
const mock = new EventEmitter();
mock.connected = true;
mock.publish = (topic, value, opts) => rec.push({ topic, value, opts });
const extra = createReadings(mock, 'zh');
const c5 = { ...camera, device: { model: 'lumi.camera.acn007' } };
const fixture = extended.map((attr) => ({
  attr,
  value:
    {
      ptz_position: JSON.stringify({ x: -5, y: 3, step_x: -7, x_dir: 1, private: 'secret' }),
      record_mode: { mode: 2, cover: 1, private: 'secret' },
      alarm_time_length: -1,
      damage_alarm_event: 'secret',
      en_nnlight: 1234567,
    }[attr] ?? 1,
  timeStamp: now - 2000,
}));
extra.update(c5, fixture, now);
const config5 = rec.filter((x) => x.topic.endsWith('/config')).map((x) => JSON.parse(x.value));
assert(
  config5.every(
    (c) =>
      Boolean(c.command_topic) === c.unique_id.endsWith('_aq_position') && /[一-龥]/.test(c.name),
  ),
);
assert(config5.length === new Set(config5.map((c) => c.unique_id)).size);
for (const k of extended
  .filter((k) => !['record_mode', 'ptz_position', 'damage_alarm_event'].includes(k))
  .concat([
    'record_mode_mode',
    'record_mode_cover',
    'ptz_position_x',
    'ptz_position_y',
    'ptz_position_step_x',
    'ptz_position_x_dir',
    'last_tamper',
    'tamper',
  ]))
  assert(
    config5.some((c) => c.unique_id.endsWith('_aq_' + k)),
    k,
  );
assert(!rec.some((x) => x.topic.includes('/event/') && x.topic.endsWith('/state')));
extra.update(
  c5,
  [
    { attr: 'damage_alarm_event', timeStamp: now, value: 'secret' },
    { attr: 'ptz_position', value: 'secret' },
    { attr: 'record_mode', value: { mode: 'secret' } },
  ],
  now,
);
assert(!JSON.stringify(rec).includes('secret'));
assert.equal(
  rec.filter((x) => !x.opts.retain && JSON.parse(x.value).event_type === 'tamper').length,
  1,
);
console.log('PASS extended readings, numeric allowlist and tamper event');
import { createPositionWriter } from '../aqara_cameras/readings.mjs';
const calls = [];
const posClient = Object.assign(new EventEmitter(), {
  connected: true,
  publish: (t, s, o) => calls.push([t, s, o]),
});
const posReader = createReadings(posClient, 'zh');
const e1 = { ...c5, device: { ...c5.device, did: 'demo' } };
const positionRow = { attr: 'ptz_position', value: '{"x":-31,"y":13}' };
posReader.update(e1, [positionRow]);
const posConfig = JSON.parse(
  calls.find(([t]) => t.startsWith('homeassistant/text/') && t.endsWith('/config'))[1],
);
assert(calls.some(([t, p]) => t === posConfig.state_topic && p === '-31,13'));
assert.equal(posConfig.retain, false);
const sentMoves = [];
const writePosition = createPositionWriter(async (...args) => sentMoves.push(args));
const sendMove = (v, packet = {}, camera = e1) =>
  writePosition([camera], posConfig.command_topic, Buffer.from(v), packet);
for (const v of ['-176,0', '0,-16', '176,1', '0,53', '3.5,0', '3,4,5', '2,3junk', '13', 'NaN,4'])
  await sendMove(v);
await sendMove('3,4', { retain: true });
await sendMove('3,4', { dup: true });
await sendMove('3,4', {}, { ...e1, device: { model: 'lumi.camera.acn017', did: 'demo' } });
await writePosition([], posConfig.command_topic, Buffer.from('3,4'), {});
assert.equal(sentMoves.length, 0);
await Promise.all([sendMove('-27,13'), sendMove('1,1')]);
assert.deepEqual(sentMoves, [['ptz_position', '{"x":-27,"y":13}', 'demo']]);
assert(!calls.some(([, v]) => v === '-27,13'));
console.log('PASS: E1 paired coordinate command, bounds, stale commands, no optimistic state');
import { presetStore } from '../aqara_cameras/readings.mjs';
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'named-'));
try {
  const scope = 'b'.repeat(64),
    store = presetStore(scope, folder);
  const ops = [];
  let live = { x: -17, y: 9 };
  const worker = (s) =>
    createPositionWriter(
      async (...args) => ops.push(args),
      s,
      async () => ({ code: 0, result: [{ attr: 'ptz_position', value: JSON.stringify(live) }] }),
    );
  const act = (w, key, name, pkt = {}) =>
    w(
      [e1],
      `homeassistant/${key === 'go' ? 'select' : 'text'}/mock_1/aq_preset_${key}/set`,
      Buffer.from(name),
      pkt,
    );
  await act(worker(store), 'go', '入口');
  await act(worker(store), 'save', '入口', { retain: true });
  assert.equal(store.list('demo').length, 0);
  for (const name of ['入口', 'Garage 2', '门口左侧', '駐車場']) {
    await act(worker(store), 'save', name);
    live.x++;
  }
  assert.equal(ops.length, 0);
  assert.equal(store.list('demo').length, 4);
  const reload = presetStore(scope, folder);
  assert.equal(reload.list('demo').length, 4);
  assert.equal(reload.list('another').length, 0);
  assert.equal(presetStore('c'.repeat(64), folder).list('demo').length, 0);
  await act(worker(reload), 'go', '入口');
  assert.deepEqual(ops, [['ptz_position', '{"x":-17,"y":9}', 'demo']]);
  const reader = createReadings(posClient, 'zh', reload);
  reader.update(e1, [positionRow]);
  const options = () =>
    JSON.parse(calls.filter(([t]) => t.endsWith('/aq_preset_go/config')).at(-1)[1]).options;
  assert(options().includes('入口'));
  assert(options().includes('駐車場'));
  await act(worker(reload), 'delete', 'Garage 2');
  reader.update(e1, [positionRow]);
  assert(!options().includes('Garage 2'));
  await act(worker(reload), 'save', '入口');
  assert.equal(reload.list('demo').length, 3);
  live = { x: 999, y: 8 };
  await act(worker(reload), 'save', '入口');
  await act(worker(reload), 'go', '入口');
  assert.equal(ops.at(-1)[1], '{"x":-13,"y":9}');
  await act(worker(reload), 'delete', '入口', { dup: true });
  assert.equal(reload.list('demo').length, 3);
  assert(
    calls.some(
      ([t, p]) =>
        t.endsWith('/aq_presets/attributes') && JSON.parse(p).positions['入口'] === '-17,9',
    ),
  );
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
console.log('PASS: custom names, restart, recall, overwrite, delete, options, isolation');
{
  const d = { ...camera, device: { model: 'lumi.camera.acn017', did: 'fake' } };
  let values = ['55', '2', '61'],
    calls = 0;
  const writes = [];
  const conn = {
    post: async (path, body) => {
      calls++;
      assert.equal(path, '/app/v1.0/lumi/res/query/by/resourceId');
      assert.deepEqual(body.data, [
        { options: ['1.10.85', '14.47.85', '14.181.85'], subjectId: 'fake' },
      ]);
      return {
        data: {
          code: 0,
          result: body.data[0].options.map((resourceId, i) => ({
            subjectId: 'fake',
            resourceId,
            value: values[i],
          })),
        },
      };
    },
  };
  let ctl = createReadings(client, 'zh');
  sent.length = 0;
  await ctl.pollChime(d, conn);
  await ctl.pollChime(d, conn);
  assert.equal(calls, 1);
  const states6 = () => sent.filter((x) => x.topic.endsWith('/state')).map((x) => x.payload);
  assert.deepEqual(states6(), ['55', '2', '61']);
  const conf = sent.filter((x) => x.topic.endsWith('/config')).map((x) => JSON.parse(x.payload));
  assert.deepEqual(
    conf.map((x) => [x.name, x.min, x.max, x.optimistic]),
    [
      ['室内铃声音量', 0, 100, false],
      ['响铃次数', 1, 2, false],
      ['室外机按铃音量', 0, 100, false],
    ],
  );
  await ctl.pollChime({ ...d, device: { model: 'lumi.camera.acn007', did: 'another' } }, conn);
  assert.equal(calls, 1);
  const send = (i, v, p = {}, ds = [d]) =>
    ctl.sendChime(
      ds,
      conf[i].command_topic,
      Buffer.from(v),
      p,
      conn,
      async (...args) => writes.push(args),
      async () => {},
    );
  await send(0, '101');
  await send(1, '3');
  await send(0, '40', { retain: true });
  await send(0, '41', { dup: true });
  await send(0, '40', {}, [d, d]);
  assert.equal(writes.length, 0);
  for (const bad of ['101.0', '42.01', '4e1', '42.']) await send(0, bad);
  await send(1, '0.0');
  await send(0, '42.0');
  assert.deepEqual(writes, [['1.10.85', 42, 'fake']]);
  assert.ok(!states6().includes('42'));
  values = ['55', '1', '61'];
  await send(1, '1');
  assert.deepEqual(writes[1], ['assigned_bell_ring_time', 1, 'fake']);
  assert.equal(states6().at(-1), '1');
  assert.equal(conf[2].command_topic, 'homeassistant/number/mock_1/aq_outdoor_volume/set');
  for (const bad of ['-1', '101', '9.9', 'NaN', '']) await send(2, bad);
  await send(2, '23', { retain: true });
  assert.equal(writes.length, 2);
  values[2] = '60';
  assert.equal(await send(2, '60'), true);
  assert.deepEqual(writes[2], ['14.181.85', 60, 'fake']);
  assert.equal(states6().at(-1), '60');
  console.log('PASS: G410 chime readback, bounds, routing, isolation and no optimistic state');

  ctl = createReadings(client, 'zh');
  writes.length = 0;
  const poll = ctl.pollChime(d, conn);
  const queued = [send(0, '22'), send(1, '1'), send(0, '55')];
  assert.equal(writes.length, 0);
  await Promise.all([poll, ...queued]);
  assert.deepEqual(writes, [
    ['1.10.85', 55, 'fake'],
    ['assigned_bell_ring_time', 1, 'fake'],
  ]);

  writes.length = 0;
  values[1] = '3'; // Active command's readback revokes ring count.
  const active = send(0, '55');
  const pending = [send(1, '2'), send(2, '32'), send(2, '60')];
  assert.equal(writes.length, 1);
  await Promise.all([active, ...pending]);
  assert.deepEqual(writes, [
    ['1.10.85', 55, 'fake'],
    ['14.181.85', 60, 'fake'],
  ]);

  writes.length = 0;
  const outstanding = [send(0, '55'), send(2, '60')];
  client.connected = false;
  client.emit('close');
  client.connected = true;
  client.emit('connect');
  await Promise.all(outstanding);
  assert.deepEqual(writes, [['1.10.85', 55, 'fake']]);
  console.log('PASS: chime poll and command queues, coalescing, capability loss and disconnect');
}
{
  const d = { ...camera, device: { model: 'lumi.camera.acn017', did: 'demo-rt' } };
  const ctl = createReadings(client, 'zh');
  sent.length = 0;
  const row = { attr: 'rtsp_enable', value: '0', subjectId: d.device.did };
  const topic = 'homeassistant/switch/mock_1/aq_native_rtsp';
  const state = () => sent.filter((x) => x.topic === topic + '/state').map((x) => x.payload);
  ctl.update(d, [{ ...row, subjectId: 'different' }]);
  ctl.update({ ...d, device: { ...d.device, model: 'lumi.camera.acn007' } }, [row]);
  assert.deepEqual(state(), []);
  ctl.update(d, [row]);
  assert.deepEqual(state(), ['OFF']);
  const cfg = JSON.parse(sent.find((x) => x.topic === topic + '/config').payload);
  assert.equal(cfg.command_topic, topic + '/set');
  assert.equal(cfg.optimistic, false);
  assert.equal(cfg.retain, false);
  assert.equal(cfg.entity_category, undefined);
  const writes = [];
  const send = (v, p = {}, ds = [d]) =>
    ctl.sendRtsp(ds, cfg.command_topic, Buffer.from(v), p, async (...args) => writes.push(args));
  await send('ON', { retain: true });
  await send('ON', { dup: true });
  await send('1');
  await send('ON', {}, [d, d]);
  assert.equal(writes.length, 0);
  await send('ON');
  assert.deepEqual(state(), ['OFF']);
  ctl.update(d, [{ ...row, value: 1 }]);
  assert.deepEqual(state(), ['OFF', 'ON']);
  await send('OFF');
  assert.deepEqual(writes, [
    ['rtsp_enable', 1, 'demo-rt'],
    ['rtsp_enable', 0, 'demo-rt'],
  ]);
  console.log('PASS: native RTSP isolated command, no write on discovery, confirmed state only');
}
{
  const d = { ...camera, device: { model: 'lumi.camera.acn017', did: 'demo' } };
  const bus = createReadings(client, 'zh');
  sent.length = 0;
  const ip = '10.12.34.56';
  const raw = JSON.stringify(
    Object.fromEntries(
      ['1200p', '960p', '480p'].map((title, i) => [
        title,
        `rtsp://mock:private@${ip}:8554/ch${i + 1}?secret=hidden#frag`,
      ]),
    ),
  );
  const feed = (value, model = d.device.model) =>
    bus.nativeAddresses({ ...d, device: { ...d.device, model } }, ip, value);
  const states = () => sent.filter((x) => x.topic.endsWith('/state')).map((x) => x.payload);
  const main = feed(raw);
  assert.equal(main, `rtsp://${ip}:8554/ch1`);
  assert.deepEqual(
    states().sort(),
    [1, 2, 3].map((n) => `rtsp://${ip}:8554/ch${n}`),
  );
  assert.doesNotMatch(JSON.stringify(sent), /private|hidden|frag|secret|@/);
  sent.length = 0;
  assert.equal(feed(raw.replaceAll(ip, '203.0.113.6')), 'unknown');
  assert.ok(states().every((s) => s === 'unknown'));
  assert.equal(feed('bad'), 'unknown');
  assert.equal(feed(raw.replaceAll('/ch', '/evil/ch')), 'unknown');
  assert.equal(feed(raw.replaceAll('8554', '9554')), `rtsp://${ip}:9554/ch1`);
  console.log('PASS: native address redaction, host and path validation, port change');
}
