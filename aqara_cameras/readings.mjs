import { isIPv4 } from 'node:net';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
const presetTopic = (id, op) =>
  `homeassistant/${op === 'go' ? 'select' : 'text'}/${id}/aq_preset_${op}/set`;
function validName(n) {
  return (
    typeof n === 'string' &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]{0,31}$/u.test(n) &&
    n === n.trim() &&
    !['unknown', 'unavailable', 'none', 'constructor', 'prototype', 'tostring'].includes(
      n.toLowerCase(),
    )
  );
}
export function presetStore(scope, dir = '/data') {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw Error('invalid scope');
  const cache = new Map();
  function load(path) {
    const rows = JSON.parse(fs.readFileSync(path, 'utf8'));
    if (
      !Array.isArray(rows) ||
      rows.length > 100 ||
      !rows.every(
        (x) =>
          Array.isArray(x) &&
          x.length === 2 &&
          validName(x[0]) &&
          typeof x[1] === 'string' &&
          coordinates(x[1]),
      ) ||
      new Map(rows).size !== rows.length
    )
      throw Error('invalid positions');
    return rows;
  }
  function file(did) {
    if (!did) throw Error('missing device');
    return (
      dir +
      '/positions-' +
      createHash('sha256')
        .update(JSON.stringify([scope, did]))
        .digest('hex') +
      '.json'
    );
  }
  function list(did) {
    const path = file(did);
    if (!cache.has(path)) {
      try {
        cache.set(path, load(path));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        cache.set(path, []);
      }
    }
    return cache.get(path).map((x) => [...x]);
  }
  function set(did, name, value) {
    if (!validName(name)) return;
    const path = file(did),
      m = new Map(list(did));
    if (value === null) {
      if (!m.delete(name)) return;
    } else {
      if (!coordinates(value)) return;
      m.set(name, value);
    }
    if (m.size > 100) throw Error('preset limit');
    const tmp = path + '.' + randomUUID();
    try {
      fs.writeFileSync(tmp, JSON.stringify([...m]), { mode: 0o600, flag: 'wx', flush: true });
      load(tmp);
      fs.renameSync(tmp, path);
      cache.delete(path);
      cache.set(path, load(path));
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  return { list, set };
}
const e1Model = 'lumi.camera.acn007';
const xyPattern = '^-?(?:0|[1-9][0-9]{0,2}),-?(?:0|[1-9][0-9]?)$';
function coordinates(s) {
  if (!new RegExp(xyPattern).test(s)) return null;
  const [x, y] = s.split(',').map(Number);
  return x >= -175 && x <= 175 && y >= -15 && y <= 52 ? { x, y } : null;
}
const positionTopic = (id) => `homeassistant/text/${id}/aq_position/set`;
export function createPositionWriter(write, store, query) {
  const busy = new Set(),
    after = new Map();
  return async (cameras, topic, msg, packet) => {
    if (!packet || packet.retain || packet.dup || msg.length > 128) return;
    const parts = topic.split('/');
    const matches = cameras.filter((c) => c.mqttDevice.id === parts[2]);
    if (matches.length !== 1 || matches[0].device.model !== e1Model) return;
    const did = matches[0].device.did,
      id = parts[2];
    if (!did || busy.has(did) || Date.now() < (after.get(did) || 0)) return;
    const op = store && ['go', 'save', 'delete'].find((x) => topic === presetTopic(id, x));
    const name = msg.toString().trim().normalize('NFC');
    if (op ? !validName(name) : topic !== positionTopic(id)) return;
    let moving = false;
    busy.add(did);
    try {
      if (op === 'delete') {
        store.set(did, name, null);
        return;
      }
      if (op === 'save') {
        const res = await query(['ptz_position'], did);
        if (res?.code !== 0 || !Array.isArray(res.result)) return;
        let v = res.result.find((r) => r.attr === 'ptz_position')?.value;
        if (typeof v === 'string') {
          if (v.length > 4096) return;
          try {
            v = JSON.parse(v);
          } catch {
            return;
          }
        }
        if (
          !v ||
          !['string', 'number'].includes(typeof v.x) ||
          !['string', 'number'].includes(typeof v.y)
        )
          return;
        const pair = `${v.x},${v.y}`;
        if (coordinates(pair)) store.set(did, name, pair);
        return;
      }
      const target = coordinates(op === 'go' ? new Map(store.list(did)).get(name) : msg.toString());
      if (!target) return;
      moving = true;
      await write('ptz_position', JSON.stringify(target), did);
    } finally {
      if (moving) after.set(did, Date.now() + 1500);
      busy.delete(did);
    }
  };
}
const settings = {
  high_temp_alarm: ['高温报警', 'High temperature alarm'],
  low_temp_alarm: ['低温报警', 'Low temperature alarm'],
  face_push_enable: ['人脸识别推送', 'Face notifications'],
  face_detect_enable: ['人脸识别', 'Face detection'],
  time_sleep_enable: ['定时休眠', 'Scheduled sleep'],
  device_night_tip_light: ['设备指示灯', 'Indicator light'],
  damage_alarm: ['防拆报警', 'Tamper alarm'],
  face_record_enable: ['人脸录像', 'Face recording'],
  doorbell_push_enable: ['按铃推送', 'Doorbell notifications'],
  doorbell_record_enable: ['按铃录像', 'Doorbell recording'],
  pets_detect_enable: ['宠物侦测', 'Pet detection'],
  device_battery_power: [
    '电池电量',
    'Battery level',
    100,
    { device_class: 'battery', unit_of_measurement: '%' },
  ],
  camera_volume: ['摄像头音量', 'Camera volume', 100, {}],
  face_interval: ['人脸识别间隔', 'Face recognition interval', 3600, {}],
};
export const extraAttrs = [...Object.keys(settings), 'bell_ring'];
// The cloud returns last-occurrence timestamps, not momentary button states.
// These are reported properties, not proof of hardware support or write access.
const extendedModels = new Set(['lumi.camera.acn017', 'lumi.camera.acn007']);
const flags = {
  gesture_detect_enable: ['手势识别', 'Gesture detection'],
  humans_track_enable: ['人形追踪状态', 'Person tracking state'],
  md_push_enable: ['移动侦测推送', 'Motion notifications'],
  md_record_enable: ['移动侦测录像', 'Motion recording'],
  package_detect_enable: ['包裹侦测', 'Package detection'],
  pet_push_enable: ['宠物侦测推送', 'Pet notifications'],
  pet_record_enable: ['宠物侦测录像', 'Pet recording'],
  pir_enable: ['PIR 侦测', 'PIR detection'],
  pir_push_enable: ['PIR 侦测推送', 'PIR notifications'],
  pir_record_enable: ['PIR 侦测录像', 'PIR recording'],
  rtsp_enable: ['RTSP 启用状态', 'RTSP enabled'],
  vehicle_detect_enable: ['车辆侦测', 'Vehicle detection'],
  vehicle_push_enable: ['车辆侦测推送', 'Vehicle notifications'],
  vehicle_record_enable: ['车辆侦测录像', 'Vehicle recording'],
};
const codes = {
  alarm_time_length: ['报警时长', 'Alarm duration'],
  doorbell_bell_volume: ['门铃铃声音量字段', 'Doorbell bell volume'],
  en_nnlight: ['夜灯字段', 'NN light'],
  gateway_language: ['设备语言', 'Gateway language'],
  ir_cut: ['红外滤镜', 'IR cut'],
  md_interval: ['移动侦测间隔', 'Motion interval'],
  mdtrigger: ['移动触发', 'Motion trigger'],
  music_volume: ['音乐音量', 'Music volume'],
  mute_mode: ['静音模式', 'Mute mode'],
  nas_status: ['NAS 状态', 'NAS status'],
  pir_interval: ['PIR 侦测间隔', 'PIR interval'],
  pir_stay_time: ['PIR 逗留时间', 'PIR dwell time'],
  video_mode: ['视频模式', 'Video mode'],
  work_mode: ['工作模式', 'Work mode'],
};
const parts = {
  record_mode: {
    mode: ['录像模式', 'Recording mode'],
    cover: ['录像覆盖标记', 'Recording overwrite flag'],
  },
  ptz_position: {
    x: ['云台 X 位置', 'Pan position'],
    y: ['云台 Y 位置', 'Tilt position'],
    step_x: ['云台 X 步数', 'Pan steps'],
    step_y: ['云台 Y 步数', 'Tilt steps'],
    x_dir: ['云台 X 方向', 'Pan direction'],
    y_dir: ['云台 Y 方向', 'Tilt direction'],
  },
};
const extendedKeys = [
  ...Object.keys(flags),
  ...Object.keys(codes),
  ...Object.keys(parts),
  'damage_alarm_event',
];
export function attributesFor(model, events) {
  return [
    ...new Set([...events, ...extraAttrs, ...(extendedModels.has(model) ? extendedKeys : [])]),
  ];
}
const occurrences = {
  damage_alarm_event: ['tamper', '防拆报警', 'Tamper alarm'],
  bell_ring: ['ring', '按铃', 'Doorbell ring'],
  detect_human_event: ['person', '人形侦测', 'Person detected'],
  human_detect_event: ['person', '人形侦测', 'Person detected'],
  person_detect_event: ['person', '人形侦测', 'Person detected'],
  detect_face_event: ['face', '人脸侦测', 'Face detected'],
  detect_pets_event: ['pet', '宠物侦测', 'Pet detected'],
  pet_detect_event: ['pet', '宠物侦测', 'Pet detected'],
  detect_vehicle_event: ['vehicle', '车辆侦测', 'Vehicle detected'],
  vehicle_detect_event: ['vehicle', '车辆侦测', 'Vehicle detected'],
  package_detect_event: ['package', '包裹侦测', 'Package detected'],
};
const chimeFields = [
  {
    rid: '1.10.85',
    attr: '1.10.85',
    key: 'indoor_volume',
    cn: '室内铃声音量',
    en: 'Indoor chime volume',
    min: 0,
    max: 100,
  },
  {
    rid: '14.47.85',
    attr: 'assigned_bell_ring_time',
    key: 'ring_count',
    cn: '响铃次数',
    en: 'Ring count',
    min: 1,
    max: 2,
  },
  {
    rid: '14.181.85',
    attr: '14.181.85',
    key: 'outdoor_volume',
    cn: '室外机按铃音量',
    en: 'Outdoor doorbell volume',
    min: 0,
    max: 100,
  },
];
const chimeTopic = (id, f) => `homeassistant/number/${id}/aq_${f.key}/set`;
function chimeValue(f, x) {
  return (
    ['string', 'number'].includes(typeof x) &&
    /^(0|[1-9][0-9]{0,2})$/.test(String(x)) &&
    Number(x) >= f.min &&
    Number(x) <= f.max
  );
}
export function createReadings(client, language, store) {
  const zh = language === 'zh';
  const versions = new Map();
  const known = new Set(),
    last = new Map(),
    states = new Map();
  client.on('connect', () => {
    known.clear();
    states.clear();
  });
  const nextChime = new Map(),
    chimeQueues = new Map(),
    supported = new Map();
  let chimeSession = 0;
  async function runChime(did, field, task) {
    const pending = chimeQueues.get(did);
    if (pending) {
      return new Promise((resolve, reject) => {
        pending.get(field)?.resolve();
        pending.set(field, { task, resolve, reject });
      });
    }
    const queue = new Map();
    chimeQueues.set(did, queue);
    async function run(task) {
      try {
        return await task();
      } finally {
        if (!queue.size) chimeQueues.delete(did);
        else {
          const [key, next] = queue.entries().next().value;
          queue.delete(key);
          run(next.task).then(next.resolve, next.reject);
        }
      }
    }
    return run(task);
  }
  async function readChime(camera, api) {
    const session = chimeSession;
    const subjectId = camera.device.did;
    const { data } = await api.post(
      '/app/v1.0/lumi/res/query/by/resourceId',
      { data: [{ options: chimeFields.map((f) => f.rid), subjectId }] },
      { timeout: 6000 },
    );
    if (session !== chimeSession || !client.connected) return [];
    if (data?.code !== 0 || !Array.isArray(data.result)) throw Error('Invalid chime response');
    const rows = [];
    for (const f of chimeFields) {
      const hits = data.result.filter((r) => r?.resourceId === f.rid && r.subjectId === subjectId);
      if (hits.length === 1 && chimeValue(f, hits[0].value))
        rows.push({ f, value: String(hits[0].value) });
    }
    supported.set(
      subjectId,
      rows.map((r) => r.f),
    );
    update(camera, [], Date.now(), rows);
    return rows;
  }
  async function pollChime(camera, api) {
    const { did, model } = camera.device;
    if (
      !did ||
      model !== 'lumi.camera.acn017' ||
      !client.connected ||
      chimeQueues.has(did) ||
      Date.now() < (nextChime.get(did) || 0)
    )
      return;
    nextChime.set(did, Date.now() + 60000);
    await runChime(did, null, () => readChime(camera, api));
  }
  function update(camera, rows, now = Date.now(), chimeRows, addresses) {
    const { id, identifiers, manufacturer, model, name } = camera.mqttDevice;
    const device = { identifiers, manufacturer, model, name };
    function emit(domain, key, label, value, options = {}) {
      if (!client.connected) return;
      const path = `homeassistant/${domain}/${id}/aq_${key}`;
      const topic = path + '/state';
      if (!known.has(path)) {
        const config = {
          name: label,
          unique_id: id + '_aq_' + key,
          state_topic: topic,
          device,
          ...options,
        };
        known.add(path);
        client.publish(
          path + '/config',
          JSON.stringify(config),
          { retain: true, qos: 1 },
          (err) => {
            if (err) known.delete(path);
          },
        );
      }
      if (value == null) return;
      const event = domain === 'event';
      if (!event && states.get(topic) === value) return;
      if (!event) states.set(topic, value);
      client.publish(topic, value, { retain: !event, qos: event ? 0 : 1 }, (err) => {
        if (err) states.delete(topic);
      });
    }
    if (addresses) {
      for (const title of ['1200p', '960p', '480p'])
        emit(
          'sensor',
          'native_rtsp_' + title,
          (zh ? '原生 RTSP 地址 ' : 'Native RTSP address ') + title,
          addresses.get(title) || 'unknown',
          { entity_category: 'diagnostic' },
        );
      return;
    }
    if (chimeRows) {
      for (const { f, value } of chimeRows)
        emit('number', f.key, zh ? f.cn : f.en, value, {
          min: f.min,
          max: f.max,
          step: 1,
          mode: f.min === 0 ? 'slider' : 'box',
          ...(f.min === 0 ? { unit_of_measurement: '%' } : {}),
          command_topic: chimeTopic(id, f),
          optimistic: false,
          retain: false,
        });
      return;
    }
    const fw = camera.device.firmwareVersion;
    if (typeof fw === 'string' && /^[0-9][0-9._-]{0,49}$/.test(fw))
      emit('sensor', 'firmware', zh ? '固件版本' : 'Firmware version', fw, {
        entity_category: 'diagnostic',
      });
    const latest = new Map();
    for (const row of rows) {
      if (!row || row.value == null || row.value === '') continue;
      if (extendedModels.has(camera.device.model)) {
        const raw = (key, names, v) => {
          if (!['string', 'number'].includes(typeof v) || !/^-?\d{1,10}$/.test(String(v))) return;
          emit('sensor', key, zh ? names[0] + '（原始值）' : names[1] + ' (raw)', String(v), {
            entity_category: 'diagnostic',
          });
        };
        const k = row.attr;
        if (
          k === 'rtsp_enable' &&
          camera.device.model === 'lumi.camera.acn017' &&
          camera.device.did &&
          row.subjectId === camera.device.did &&
          ['0', '1', 0, 1].includes(row.value)
        ) {
          rtspCapable.add(camera.device.did);
          emit(
            'switch',
            'native_rtsp',
            zh ? '原生 RTSP' : 'Native RTSP',
            Number(row.value) ? 'ON' : 'OFF',
            {
              command_topic: rtspTopic(id),
              optimistic: false,
              retain: false,
            },
          );
        }
        if (Object.hasOwn(flags, k)) {
          const val = row.value;
          if (
            ['string', 'number', 'boolean'].includes(typeof val) &&
            /^(0|1|false|true|on|off)$/i.test(String(val))
          )
            emit(
              'binary_sensor',
              k,
              flags[k][zh ? 0 : 1],
              /^(1|true|on)$/i.test(String(val)) ? 'ON' : 'OFF',
              { entity_category: 'diagnostic' },
            );
          continue;
        }
        if (Object.hasOwn(codes, k)) {
          raw(k, codes[k], row.value);
          continue;
        }
        if (Object.hasOwn(parts, k)) {
          let v = row.value;
          if (typeof v === 'string') {
            if (v.length > 4096) continue;
            try {
              v = JSON.parse(v);
            } catch {
              continue;
            }
          }
          if (
            k === 'ptz_position' &&
            camera.device.model === e1Model &&
            v &&
            ['number', 'string'].includes(typeof v.x) &&
            ['number', 'string'].includes(typeof v.y)
          ) {
            const xy = coordinates(`${v.x},${v.y}`);
            if (xy && store) {
              try {
                const items = store.list(camera.device.did),
                  placeholder = zh ? '— 选择位置 —' : '— Select position —';
                const opts = [placeholder, ...items.map(([n]) => n)];
                const goPath = `homeassistant/select/${id}/aq_preset_go`;
                const signature = JSON.stringify(opts);
                if (versions.get(id) !== signature) {
                  known.delete(goPath);
                  versions.set(id, signature);
                }
                emit(
                  'select',
                  'preset_go',
                  zh ? '前往已保存位置' : 'Go to saved position',
                  placeholder,
                  {
                    options: opts,
                    command_topic: presetTopic(id, 'go'),
                    optimistic: false,
                    retain: false,
                  },
                );
                for (const op of ['save', 'delete'])
                  emit(
                    'text',
                    'preset_' + op,
                    op === 'save'
                      ? zh
                        ? '保存当前位置（输入名称）'
                        : 'Save current position by name'
                      : zh
                        ? '删除位置（输入名称）'
                        : 'Delete position by name',
                    '',
                    {
                      command_topic: presetTopic(id, op),
                      optimistic: false,
                      retain: false,
                      min: 0,
                      max: 32,
                      entity_category: 'config',
                    },
                  );
                const topic = `homeassistant/sensor/${id}/aq_presets/attributes`;
                emit(
                  'sensor',
                  'presets',
                  zh ? '已保存位置' : 'Saved positions',
                  String(items.length),
                  { json_attributes_topic: topic },
                );
                const payload = JSON.stringify({ positions: Object.fromEntries(items) });
                if (client.connected && states.get(topic) !== payload) {
                  states.set(topic, payload);
                  client.publish(topic, payload, { retain: true, qos: 1 }, (err) => {
                    if (err) states.delete(topic);
                  });
                }
              } catch {
                if (!versions.has('error:' + id)) {
                  versions.set('error:' + id, true);
                  console.warn('Cannot read saved positions');
                }
              }
            }
            if (xy)
              emit(
                'text',
                'position',
                zh ? '云台坐标定位 X,Y' : 'PTZ position X,Y',
                `${xy.x},${xy.y}`,
                {
                  command_topic: positionTopic(id),
                  retain: false,
                  optimistic: false,
                  min: 3,
                  max: 8,
                  pattern: xyPattern,
                },
              );
          }
          if (v && typeof v === 'object' && !Array.isArray(v))
            for (const [sub, names] of Object.entries(parts[k]))
              if (Object.hasOwn(v, sub)) raw(k + '_' + sub, names, v[sub]);
          continue;
        }
      } else if (row.attr === 'damage_alarm_event') continue;
      if (Object.hasOwn(settings, row.attr)) {
        const [cn, en, max, options] = settings[row.attr];
        const label = zh ? cn : en;
        const v = String(row.value);
        if (max === undefined) {
          if (/^(0|1|false|true|on|off)$/i.test(v))
            emit('binary_sensor', row.attr, label, /^(1|true|on)$/i.test(v) ? 'ON' : 'OFF');
        } else if (/^\d{1,4}$/.test(v) && Number(v) <= max)
          emit('sensor', row.attr, label, v, options);
        continue;
      }
      if (!Object.hasOwn(occurrences, row.attr)) continue;
      const [key, cn, en] = occurrences[row.attr];
      let t = Number(row.timeStamp);
      if (t >= 1e9 && t < 1e10) t *= 1000;
      if (!Number.isSafeInteger(t) || t < 1e12 || t > now + 5000) continue;
      if (!latest.has(key) || latest.get(key).t < t) latest.set(key, { t, cn, en });
    }
    for (const [key, { t, cn, en }] of latest) {
      const uid = id + ':' + key,
        prev = last.get(uid);
      const stamp = Math.max(t, prev ?? 0);
      last.set(uid, stamp);
      emit(
        'sensor',
        'last_' + key,
        zh ? '上次' + cn : 'Last ' + en.toLowerCase(),
        new Date(stamp).toISOString(),
        { device_class: 'timestamp' },
      );
      const fresh = prev !== undefined && t > prev && now - t <= 60000;
      emit(
        'event',
        key,
        zh ? cn + '事件' : en,
        fresh ? JSON.stringify({ event_type: key, occurred_at: new Date(t).toISOString() }) : null,
        { event_types: [key], ...(key === 'ring' ? { device_class: 'doorbell' } : {}) },
      );
    }
  }
  async function sendChime(
    cameras,
    topic,
    msg,
    packet,
    api,
    write,
    wait = (ms) => new Promise((done) => setTimeout(done, ms)),
  ) {
    if (!client.connected || !packet || packet.retain || packet.dup || msg.length > 32) return;
    const value = msg.toString().replace(/\.0+$/, '');
    const id = topic.split('/')[2],
      f = chimeFields.find((x) => topic === chimeTopic(id, x));
    const targets = cameras.filter((c) => c.mqttDevice.id === id);
    if (!f || targets.length !== 1 || !chimeValue(f, value)) return;
    const camera = targets[0],
      { model, did } = camera.device;
    if (model !== 'lumi.camera.acn017' || !did) return;
    const session = chimeSession;
    return runChime(did, f, async () => {
      if (!client.connected || session !== chimeSession || !supported.get(did)?.includes(f)) return;
      const target = Number(value);
      await write(f.attr, target, did);
      for (const ms of [1200, 1800]) {
        if (session !== chimeSession || !client.connected) return;
        await wait(ms);
        if (session !== chimeSession || !client.connected) return;
        const actual = await readChime(camera, api);
        if (actual.some((r) => r.f === f && Number(r.value) === target)) return true;
      }
      return false;
    });
  }
  const rtspCapable = new Set(),
    rtspQueue = new Map();
  const rtspTopic = (id) => `homeassistant/switch/${id}/aq_native_rtsp/set`;
  async function sendRtsp(cameras, topic, msg, packet, write) {
    if (!client.connected || !packet || packet.retain || packet.dup || msg.length > 3) return;
    const value = msg.toString();
    if (value !== 'ON' && value !== 'OFF') return;
    const targets = cameras.filter((c) => rtspTopic(c.mqttDevice.id) === topic);
    if (targets.length !== 1) return;
    const { did, model } = targets[0].device;
    if (!did || model !== 'lumi.camera.acn017' || !rtspCapable.has(did)) return;
    const prev = rtspQueue.get(did);
    const pending = (async () => {
      await prev?.catch(() => {});
      if (rtspQueue.get(did) !== pending || !client.connected || !rtspCapable.has(did)) return;
      await write('rtsp_enable', value === 'ON' ? 1 : 0, did);
    })();
    rtspQueue.set(did, pending);
    try {
      await pending;
    } finally {
      if (rtspQueue.get(did) === pending) rtspQueue.delete(did);
    }
  }
  client.on('close', () => {
    chimeSession++;
    supported.clear();
    nextChime.clear();
    for (const queue of chimeQueues.values()) {
      for (const entry of queue.values()) entry.resolve();
      queue.clear();
    }
    rtspCapable.clear();
    rtspQueue.clear();
  });
  function nativeAddresses(camera, ip, raw) {
    let obj;
    try {
      obj = typeof raw === 'string' && raw.length < 16384 ? JSON.parse(raw) : raw;
    } catch {}
    const addresses = new Map();
    const g410 = camera.device.model === 'lumi.camera.acn017';
    if (
      typeof ip === 'string' &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) &&
      obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj)
    ) {
      for (const [title, v] of Object.entries(obj)) {
        if (!/^\d{3,4}p$/.test(title) || typeof v !== 'string' || v.length > 2048) continue;
        try {
          const u = new URL(v);
          if (
            u.protocol !== 'rtsp:' ||
            u.hostname !== ip ||
            !isIPv4(ip) ||
            u.port === '0' ||
            !/^\/ch[1-9]\d?$/.test(u.pathname)
          )
            continue;
          addresses.set(title, `rtsp://${ip}:${u.port || 554}${u.pathname}`);
        } catch {}
      }
    }
    if (g410) update(camera, [], Date.now(), null, addresses);
    return (
      addresses.get([...addresses.keys()].sort((a, b) => parseInt(b) - parseInt(a))[0]) || 'unknown'
    );
  }
  return { update, pollChime, sendChime, sendRtsp, nativeAddresses };
}
