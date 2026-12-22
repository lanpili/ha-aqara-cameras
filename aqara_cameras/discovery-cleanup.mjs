import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { keyOf } from './policy.mjs';

const chineseNames = {
  'Lens Obstruction Detection': '镜头遮挡检测',
  'AI Sound Detection': '声音识别',
  'Face Detection': '人脸识别',
  'Human Detection': '人形侦测',
  'Pets Detection': '宠物侦测',
  'Vehicle Detection': '车辆侦测',
  'Package Detection': '包裹侦测',
  'Lingerer Detection': '逗留侦测',
  'System Volume': '系统音量',
  'Alarm Volume': '报警音量',
  'Alarm Tone': '报警铃声',
  'WiFi RSSI': '无线信号强度',
  'WiFi Level': '无线信号等级',
  'SD Card': '存储卡',
  'Alarm Status': '报警状态',
  'P2P Stream': 'P2P视频流',
  'Human Tracking': '人形追踪',
  'PTZ Cruise': '云台巡航',
  Motion: '移动侦测',
  Spotlight: '补光灯',
  'SD Card Total': '存储卡总容量',
  'SD Card Free': '存储卡可用容量',
  'SD Card Status': '存储卡状态',
  'SD Card Used': '存储卡使用率',
  'RTSP Stream': 'RTSP 视频流',
  'P2P RTSP Stream': 'P2P RTSP 视频流',
  'Native RTSP Stream': '原生 RTSP 视频流',
  'Live Snapshot URL': '实时抓拍地址',
  'Talkback RTMP Stream': '对讲 RTMP 音频流',
  'PTZ Left': '云台向左',
  'PTZ Right': '云台向右',
  'PTZ Up': '云台向上',
  'PTZ Down': '云台向下',
  'PTZ Stop': '云台停止',
};
const hash = (value) => createHash('sha256').update(value).digest('hex');
export const discoveryScope = (opts) =>
  hash(JSON.stringify([opts.area, opts.username, opts.mqtt_url, opts.mqtt_user]));
function ledgerPath(scope, directory) {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw Error('scope');
  return directory + '/discovery-' + scope + '.json';
}
function ledger(path) {
  let entries = {};
  try {
    entries = JSON.parse(fs.readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (
    !entries ||
    typeof entries !== 'object' ||
    Array.isArray(entries) ||
    Object.entries(entries).some(
      ([topic, row]) =>
        !configTopic.test(topic) ||
        typeof row?.key !== 'string' ||
        !/^[a-f0-9]{24}$/.test(row.key) ||
        typeof row.digest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(row.digest) ||
        (row.status !== undefined && row.status !== 'deleting'),
    )
  )
    throw Error('invalid discovery ledger');
  return {
    entries,
    save() {
      fs.writeFileSync(path + '.tmp', JSON.stringify(entries), { mode: 0o600 });
      fs.renameSync(path + '.tmp', path);
    },
  };
}
const configTopic =
  /^homeassistant\/(?:sensor|binary_sensor|event|button|camera|number|switch|light|select|text)\/([a-zA-Z0-9_-]+)\/[a-zA-Z0-9_-]+\/config$/;
export const prepareWindow = 10000;
// Even fire-and-forget status reports need a callback on a closing IPC channel.
export function sendIPC(ipc, message, done = () => {}) {
  try {
    if (!ipc.connected) throw Error('IPC disconnected');
    ipc.send(message, done);
  } catch (error) {
    done(error);
  }
}
// Journal only discovery topic names and content fingerprints, never snapshots or command/state payloads.
export function trackDiscovery(
  client,
  cameras,
  scope,
  directory = '/data',
  notify,
  ipc = process,
  language = process.env.ENTITY_LANGUAGE,
) {
  notify ??= (journalFault) => sendIPC(ipc, { journalFault });
  const path = ledgerPath(scope, directory);
  const owned = new Map(cameras.map((c) => [c.did.replaceAll('.', '_'), c.did]));
  // Only keep the latest acknowledged fingerprint for each topic, not the payload.
  const pending = new Map();
  let fault = false,
    timer;
  function report(next) {
    if (fault === next) return;
    try {
      notify(next);
      fault = next;
    } catch {
      /* The manager may already have closed IPC. */
    }
  }
  function flush() {
    clearTimeout(timer);
    try {
      const db = ledger(path);
      let dirty = false;
      for (const [topic, row] of pending) {
        const prev = db.entries[topic];
        if (prev?.digest !== row.digest || prev.status === 'deleting' || prev.key !== row.key) {
          db.entries[topic] = row;
          dirty = true;
        }
      }
      if (dirty) db.save();
    } catch {
      report(true);
      timer = setTimeout(flush, 5000);
      timer.unref();
      return;
    }
    pending.clear();
    report(false);
  }
  // Freeze before checking outstanding publishes. Pending fingerprints, not
  // delivery of a fault notification, determine whether it is safe to stop.
  let barrier,
    outstanding = 0;
  function resume(id) {
    if (!barrier || barrier.id !== id) return;
    clearTimeout(barrier.lease);
    barrier = undefined;
  }
  function check(error) {
    if (!barrier || barrier.replied || (!error && outstanding)) return;
    const { id } = barrier;
    barrier.replied = true;
    if (!error && pending.size) flush();
    const ok = !error && !pending.size;
    if (!ok) resume(id);
    sendIPC(ipc, { discoveryPrepared: id, ok }, (err) => {
      if (err) resume(id);
    });
  }
  const publish = client.publish;
  client.publish = function (topic, payload, opts, callback) {
    const match = opts?.retain && typeof topic === 'string' && configTopic.exec(topic);
    const did = match && owned.get(match[1]);
    if (did && payload?.length) {
      const config = JSON.parse(payload.toString());
      const { device } = config;
      if (device?.identifiers?.length === 1 && device.identifiers[0] === did) {
        if (barrier) {
          if (callback) queueMicrotask(() => callback.call(this, Error('Discovery paused')));
          return this;
        }
        if (
          topic.startsWith('homeassistant/switch/') &&
          ['Human Detection', 'Human Tracking', 'PTZ Cruise'].includes(config.name) &&
          cameras.some((c) => c.did === did && c.model === 'lumi.camera.acn017')
        ) {
          config.enabled_by_default = false;
          payload = JSON.stringify(config);
        }
        if (language === 'zh') {
          if (Object.hasOwn(chineseNames, config.name)) config.name = chineseNames[config.name];
          else if (config.name === device.name + ' Camera') config.name = device.name + ' 摄像头';
          else if (config.name === device.name + ' Talkback') config.name = device.name + ' 对讲';
          payload = JSON.stringify(config);
        }
        const digest = hash(payload),
          key = keyOf(did);
        outstanding++;
        let settled = false;
        try {
          return publish.call(this, topic, payload, { ...opts, qos: 1 }, function (...args) {
            if (settled) return;
            settled = true;
            outstanding--;
            if (!args[0]) {
              pending.set(topic, { key, digest });
              flush();
            }
            check(args[0] || pending.size);
            return callback?.apply(this, args);
          });
        } catch (error) {
          if (!settled) outstanding--;
          throw error;
        }
      }
    }
    return publish.apply(this, arguments);
  };
  if (ipc.connected) {
    ipc.on('message', (m) => {
      if (typeof m?.resumeDiscovery === 'string') return resume(m.resumeDiscovery);
      if (typeof m?.prepareDiscovery !== 'string' || barrier) return;
      const id = m.prepareDiscovery;
      // If cancellation itself is lost, outlast both the manager deadline
      // and its seven-second hard-stop grace period before unfreezing.
      const lease = setTimeout(() => resume(id), prepareWindow + 10000);
      lease.unref();
      barrier = { id, lease };
      check();
    });
    ipc.once('disconnect', () => resume(barrier?.id));
    client.on('error', check);
    client.on('close', () => check(Error('broker closed')));
    sendIPC(ipc, { discoveryReady: true });
  }
}
const readWindow = 5000;
async function retained(client, topics, wait, { verify = false, retry = new Set() } = {}) {
  const values = new Map();
  const pending = new Set(topics);
  let complete, timer;
  const receive = (topic, message, packet) => {
    if (!topics.includes(topic)) return;
    if (values.get(topic) !== 'changed')
      values.set(topic, packet.retain ? hash(message) : 'changed');
    if (packet.retain && pending.delete(topic) && !pending.size) complete?.();
  };
  client.on('message', receive);
  try {
    const grants = await wait(client.subscribeAsync(topics, { qos: 1 }));
    if (grants.length !== topics.length || grants.some((g) => g.qos > 2))
      throw Error('read permission');
    if (verify || pending.size) {
      await wait(
        new Promise((resolve) => {
          if (!verify) complete = resolve;
          timer = setTimeout(resolve, readWindow);
        }),
      );
    }
    // Only a previously attempted tombstone can explain a missing initial replay.
    if (!verify && [...pending].some((topic) => !retry.has(topic)))
      throw Error('discovery read timeout');
    await wait(client.unsubscribeAsync(topics));
    return values;
  } finally {
    clearTimeout(timer);
    client.off('message', receive);
  }
}
// Called after the publishing process has stopped, including when disabling the final camera.
export async function removeDiscovery(opts, keys, directory = '/data', mqtt) {
  const db = ledger(ledgerPath(discoveryScope(opts), directory));
  const topics = Object.keys(db.entries).filter(
    (t) => configTopic.test(t) && keys.includes(db.entries[t].key),
  );
  if (!topics.length) return;
  mqtt ??= (await import('mqtt')).default;
  const client = mqtt.connect(opts.mqtt_url, {
    username: opts.mqtt_user,
    password: opts.mqtt_pass,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: 6000,
  });
  let timeout, interrupted;
  const abort = new Promise((_, reject) => {
    const stop = (error) => {
      interrupted ??= error;
      reject(interrupted);
    };
    timeout = setTimeout(() => stop(Error('cleanup timeout')), 15000 + 2 * readWindow);
    client.on('error', stop);
    client.once('close', () => stop(Error('broker closed')));
  });
  const check = () => {
    if (interrupted || !client.connected) throw interrupted ?? Error('interrupted');
  };
  // Interrupt each wait so observation timers and listeners unwind before client.end().
  const wait = async (operation) => {
    const result = await Promise.race([operation, abort]);
    check();
    return result;
  };
  try {
    await wait(once(client, 'connect'));
    const retry = new Set(topics.filter((topic) => db.entries[topic].status === 'deleting'));
    const values = await retained(client, topics, wait, { retry });
    check();
    const owned = [];
    for (const topic of topics) {
      if (values.has(topic) && values.get(topic) === db.entries[topic].digest) owned.push(topic);
      else delete db.entries[topic]; // Replaced, or absent on a retry.
    }
    if (owned.length !== topics.length) db.save();
    const results = await wait(
      Promise.allSettled(
        owned.map(async (topic) => {
          check();
          // Keep the original digest through lost acknowledgements and failed verification.
          if (!retry.has(topic)) {
            db.entries[topic].status = 'deleting';
            try {
              db.save();
            } catch (error) {
              delete db.entries[topic].status;
              throw error;
            }
          }
          await client.publishAsync(topic, '', { retain: true, qos: 1 });
        }),
      ),
    );
    const acknowledged = owned.filter((_, i) => results[i].status === 'fulfilled');
    if (acknowledged.length) {
      const remaining = await retained(client, acknowledged, wait, { verify: true });
      check();
      for (const topic of acknowledged) {
        if (remaining.get(topic) !== db.entries[topic].digest) delete db.entries[topic];
      }
      db.save();
      if (remaining.size) throw Error('discovery still retained');
    }
    const failure = results.find((r) => r.status === 'rejected');
    if (failure) throw failure.reason;
  } finally {
    clearTimeout(timeout);
    client.end(true);
  }
}
