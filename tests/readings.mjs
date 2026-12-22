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
