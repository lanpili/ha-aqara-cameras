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
const occurrences = {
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
export function createReadings(client, language) {
  const zh = language === 'zh';
  const known = new Set(),
    last = new Map(),
    states = new Map();
  client.on('connect', () => {
    known.clear();
    states.clear();
  });
  function update(camera, rows, now = Date.now()) {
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
    const fw = camera.device.firmwareVersion;
    if (typeof fw === 'string' && /^[0-9][0-9._-]{0,49}$/.test(fw))
      emit('sensor', 'firmware', zh ? '固件版本' : 'Firmware version', fw, {
        entity_category: 'diagnostic',
      });
    const latest = new Map();
    for (const row of rows) {
      if (!row || row.value == null || row.value === '') continue;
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
  return { update };
}
