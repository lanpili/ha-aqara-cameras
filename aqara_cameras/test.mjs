import assert from 'node:assert/strict';
import { catalog, select, choose, publicRows, revision } from './policy.mjs';
const e = { did: 'e', originalName: 'Camera E1', deviceName: '示例 A' },
  h = { did: 'h', originalName: 'Doorbell Camera Hub G410', deviceName: 'サンプル' },
  o = { ...h, did: 'o', deviceName: 'Example B' };
const all = [h, o, e];
const tree = catalog([], all);
assert.equal(tree.length, 3);
assert.equal(select(tree, all).length, 0);
const edit = tree.map((r) => ({
  key: r.key,
  enabled: r.name !== 'サンプル',
  ip: r.name === '示例 A' ? '10.77.42.30' : '',
}));
const saved = choose(tree, edit);
const active = select(
  saved,
  all.map((row) => ({ ...row, ip: '10.77.42.1' })),
);
assert.deepEqual(active.map((x) => x.did).sort(), ['e', 'o']);
assert.equal(active.find((r) => r.did === 'e').ip, '10.77.42.30');
assert.ok(!active.find((r) => r.did === 'o').ip);
const first = saved.find((x) => x.name === '示例 A');
assert.match(first.slug, /^cam-[0-9a-f]{14}$/);
assert.equal(first.port, 8662);
assert.equal(Math.min(...tree.map((x) => x.port)), 8660);
const nxt = catalog(saved, [{ ...e, deviceName: '新名称' }, h, o, { ...h, did: 'x' }]);
assert.equal(nxt.length, 4);
assert.equal(nxt.filter((x) => x.enabled).length, 2);
assert.equal(nxt.find((x) => x.key === first.key).port, 8662);
assert.equal(new Set(nxt.map((x) => x.slug)).size, 4);
assert.equal(new Set(nxt.map((x) => x.port)).size, 4);
assert.ok(!JSON.stringify(publicRows(nxt, {})).includes('"did"'));
assert.notEqual(revision(tree), revision(saved));
assert.equal(revision(saved), revision(catalog(saved, all.slice().reverse())));
for (const ip of [
  '127.0.0.1',
  '8.8.8.8',
  '10.0.1.300',
  '1.2.3.4:80',
  '/etc',
  '10.77.42.1,more',
  '10.0.0.01',
])
  assert.throws(() =>
    choose(
      tree,
      edit.map((x) => ({ ...x, ip })),
    ),
  );
assert.throws(() => choose(tree, edit.slice(1)));
assert.throws(() => choose(tree, [edit[0], edit[0], edit[2]]));
assert.throws(() =>
  choose(
    tree,
    edit.map((x) => ({ ...x, enabled: 'false' })),
  ),
);
assert.throws(() =>
  choose(
    tree,
    edit.map((x) => ({ ...x, ip: '10.77.42.5', enabled: true })),
  ),
);
assert.equal(
  select(
    choose(
      tree,
      edit.map((x) => ({ ...x, enabled: false })),
    ),
    all,
  ).length,
  0,
);
console.log('PASS: selection, IP validation, stable mappings, discovery, disabled state');
const missing = catalog(saved, [h, o]);
assert.deepEqual(
  select(missing, all).map((x) => x.did),
  ['o'],
);
assert.equal(publicRows(missing, {}).find((x) => x.key === first.key).status, 'missing');
assert.deepEqual(catalog(missing, all), saved);
assert.throws(() =>
  choose(
    missing,
    missing.map((r) => ({ key: r.key, enabled: false, ip: 123 })),
  ),
);
for (const cam of tree) {
  assert.ok(cam.port >= 8660);
  assert.match(cam.slug, /^cam-[a-f0-9]+$/);
}
console.log('PASS: generic names and missing devices');

const voiceEdit = saved.map((r) => ({ ...r, talkback: r.enabled }));
const voiced = choose(saved, voiceEdit);
assert.equal(publicRows(voiced, {})[0].talkback, voiced[0].enabled);
assert.ok(publicRows(saved, {}).every((r) => r.talkback === false));
assert.throws(() =>
  choose(
    saved,
    voiceEdit.map((r) => ({ ...r, talkback: 'true' })),
  ),
);
assert.ok(
  choose(
    voiced,
    voiceEdit.map((r) => ({ ...r, enabled: false })),
  ).every((r) => !r.talkback),
);
assert.ok(choose(voiced, edit).every((r) => !!r.talkback === r.enabled));
console.log('PASS: talkback opt-in and revocation');
