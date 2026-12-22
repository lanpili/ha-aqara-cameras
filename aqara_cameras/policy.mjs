import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 24);
export const keyOf = (did) => hash('camera:' + did);
export const revision = (rows) => hash(JSON.stringify(rows));
export function catalog(previous, devices) {
  const rows = previous.map((r) => ({ ...r, present: false }));
  for (const dev of devices) {
    if (!dev.did) continue;
    const key = keyOf(dev.did);
    let r = rows.find((x) => x.key === key);
    if (!r) {
      let port = 8660;
      while (rows.some((x) => x.port === port)) port++;
      if (port > 9499) throw Error('capacity');
      r = { key, enabled: false, ip: '', port, slug: 'cam-' + key.slice(0, 14) };
      rows.push(r);
    }
    Object.assign(r, {
      name: dev.deviceName || dev.originalName || 'Aqara',
      model: dev.originalName || 'Camera',
      present: true,
    });
  }
  return rows.sort((a, b) => a.port - b.port);
}
export function choose(rows, edits) {
  if (!Array.isArray(edits) || rows.length !== edits.length) throw Error('list');
  const ips = new Set();
  return rows.map((r) => {
    const x = edits.find((v) => v.key === r.key);
    if (
      !x ||
      typeof x.ip !== 'string' ||
      typeof x.enabled !== 'boolean' ||
      (x.talkback !== undefined && typeof x.talkback !== 'boolean') ||
      (!r.present && !r.enabled && x.enabled)
    )
      throw Error('invalid');
    const ip = x.ip.trim();
    if (
      ip &&
      (!isIPv4(ip) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || /\.(0|255)$/.test(ip))
    )
      throw Error('ip');
    if (ip && x.enabled) {
      if (ips.has(ip)) throw Error('duplicate');
      ips.add(ip);
    }
    const next = { ...r, enabled: x.enabled, ip };
    if (x.enabled && (x.talkback ?? r.talkback) === true) next.talkback = true;
    else delete next.talkback;
    return next;
  });
}
export function select(rows, list) {
  return list.flatMap((c) => {
    const row = rows.find((r) => r.key === keyOf(c.did) && r.enabled && r.present);
    return row ? [{ ...c, ip: row.ip || undefined }] : [];
  });
}
export function publicRows(rows, status) {
  return rows.map(({ key, name, model, present, enabled, ip, slug, port, talkback }) => ({
    key,
    name,
    model,
    present,
    enabled,
    ip,
    slug,
    port,
    talkback: enabled && talkback === true,
    status: !present ? 'missing' : !enabled ? 'disabled' : status[key] || 'waiting',
  }));
}
