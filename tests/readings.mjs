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
