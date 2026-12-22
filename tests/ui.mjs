import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import vm from 'node:vm';
const code = readFileSync(new URL('../aqara_cameras/ui.html', import.meta.url), 'utf8')
  .split('<script>')[1]
  .split('</script>')[0];
for (const [language, want] of [
  ['en-GB', 'Save and apply'],
  ['ja-JP', '保存して適用'],
  ['zh-CN', '保存并应用'],
  ['fr-FR', 'Save and apply'],
]) {
  const items = new Map(),
    get = (id) => {
      if (!items.has(id))
        items.set(id, { textContent: '', content: { querySelector: (sel) => get(sel) } });
      return items.get(id);
    };
  const context = vm.createContext({
    navigator: { language },
    window: { addEventListener() {} },
    document: { addEventListener() {}, documentElement: {}, getElementById: get },
    setInterval() {},
    fetch: () => new Promise(() => {}),
  });
  const { paint, mark } = vm.runInContext(code + '\n({ paint, mark })', context);
  assert.equal(get('save').textContent, want);
  const list = get('list');
  list.replaceChildren = () => {
    list.card = null;
  };
  list.append = (card) => {
    list.card = card;
  };
  get('card').content.firstElementChild = {
    cloneNode: () => ({
      querySelector: get,
      querySelectorAll: () => [get('[type=checkbox]'), get('[type=text]')],
      addEventListener() {},
    }),
  };
  const current = {
    csrf: 'first',
    revision: 'a',
    cloud: true,
    busy: false,
    worker: true,
    rows: [
      {
        present: true,
        key: 'key',
        name: 'Prior camera',
        model: 'Camera',
        ip: '',
        enabled: true,
        status: 'video',
      },
    ],
  };
  paint(current);
  assert.equal(get('.voice-toggle').checked, false);
  assert.equal(get('.speak').hidden, true);
  const paused = {
    ...current,
    cloud: false,
    worker: false,
    rows: [{ ...current.rows[0], status: 'paused' }],
  };
  context.fetch = async () => ({ ok: false, status: 502, json: async () => paused });
  await get('refresh').onclick();
  assert.equal(get('[type=checkbox]').disabled, true);
  assert.equal(get('[type=text]').disabled, true);
  assert.equal(get('refresh').disabled, false);
  if (language === 'en-GB') {
    assert.match(get('small').textContent, /Stream paused/);
    assert.match(get('summary').textContent, /offline|paused/i);
  }
  paint(current);
  assert.equal(get('[type=checkbox]').disabled, false);
  get('.voice-toggle').checked = true;
  mark();
  get('[type=text]').value = '10.0.0.9';
  paint(paused);
  assert.equal(get('save').disabled, true);
  assert.equal(get('refresh').disabled, false);
  context.fetch = async () => ({ ok: true, json: async () => current });
  await get('refresh').onclick();
  assert.equal(get('[type=text]').value, '10.0.0.9');
  assert.equal(get('save').disabled, false);
  assert.ok(list.card);
  context.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: 'cleanup' }) });
  const previousFetch = context.fetch;
  let sent;
  context.fetch = (path, options) => {
    sent = JSON.parse(options.body);
    return previousFetch();
  };
  await get('save').onclick();
  assert.equal(sent.rows[0].talkback, true);
  assert.match(get('msg').textContent, /MQTT/);
  assert.equal(get('save').disabled, false);
  context.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: 'storage' }) });
  await get('save').onclick();
  assert.match(get('msg').textContent, /存储|storage|ストレージ/i);
  assert.equal(get('save').disabled, false);
  paint({ ...paused, revision: 'changed' });
  assert.equal(get('save').disabled, true, 'conflicting edits must not hide a cloud failure');
  if (language === 'en-GB') assert.match(get('small').textContent, /Stream paused/);
  paint({ csrf: 'next', revision: 'b', cloud: false, busy: false, rows: [] });
  assert.equal(
    list.card,
    null,
    'a new manager session must clear old inventory even with pending edits',
  );
  assert.equal(get('save').disabled, true);
}
console.log('PASS: en, ja, zh and language fallback');
