// GASの入口から打刻ログの読み戻しまでを、通信なし・メモリ上のシートで確認する。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const P = require('../punch.js');

const code = readFileSync(join(__dirname, '..', 'gas', 'コード.js'), 'utf8');

// 2027年1月度の既存シート。日付列、時刻の数値と表示値の変換だけを模擬する。
function workSheet() {
  const cells = Array.from({ length: 31 }, (_, i) => [(i + 25) % 31 + 1, ...Array(9).fill('')]);
  const display = v => {
    if (typeof v !== 'number') return v;
    const mins = Math.round(v * 1440);
    return Math.floor(mins / 60) + ':' + String(mins % 60).padStart(2, '0');
  };
  return {
    getName: () => '試験/27/01',
    getRange(row, col, count = 1, width = 1) {
      const values = () => cells.slice(row - 3, row - 3 + count).map(r => r.slice(col - 1, col - 1 + width));
      return {
        getValues: values,
        getDisplayValues: () => values().map(r => r.map(display)),
        setValue(v) { cells[row - 3][col - 1] = v; },
        setNumberFormat() {},
      };
    },
  };
}

function fakeApp() {
  const rows = [], posts = [];
  const work = workSheet();
  let now = 0;
  const sheet = {
    getLastRow: () => rows.length,
    setFrozenRows() {},
    getRange(row, col, count, width) {
      assert.equal(col, 1);
      assert.equal(width, 6);
      return {
        setFontWeight() {},
        setNumberFormat(format) { assert.equal(format, '@'); },
        setValues(values) {
          assert.equal(row, rows.length + 1); // 追記だけ
          assert.equal(values.length, count);
          rows.push(...values.map(v => [...v]));
          return this;
        },
        getValues: () => rows.slice(row - 1, row - 1 + count),
      };
    },
  };
  const app = vm.createContext({
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } },
    Utilities: {
      formatDate(d, zone, format) {
        assert.equal(zone, 'Asia/Tokyo');
        const jst = new Date(d.getTime() + 9 * 3600000).toISOString();
        return format === 'yyyy-MM-dd' ? jst.slice(0, 10) : jst.slice(0, 19).replace('T', ' ');
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: body => ({ setMimeType: () => JSON.parse(body) }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: name => ({ WORKER_NAME: '試験', ACCESS_KEY: 'mock' })[name] }),
    },
  });
  vm.runInContext(code, app);
  // 接続設定や外部サービスは使わない。
  app.getOrCreateSheet = name => { assert.equal(name, work.getName()); return work; };
  app.getSpreadsheet = () => ({
    getSheetByName: name => name === work.getName() ? work : name === '打刻ログ' && rows.length ? sheet : null,
    insertSheet(name) { assert.equal(name, '打刻ログ'); return sheet; },
  });
  app.sendChatwork = () => posts.push(rows.length);
  return {
    rows, posts,
    send(iso, data) {
      now = Date.parse(iso);
      const contents = JSON.stringify({ key: 'mock', action: 'punch', ...data });
      return app.doPost({ postData: { contents } });
    },
    read: (month, action = 'getPunches') => app.doGet({ parameter: { action, key: 'mock', month } }),
  };
}

test('ショートカットの5項目で送信 → 日本時間で追記 → 月度別に読み戻して出社に反映', () => {
  const gas = fakeApp();
  const shortcut = { source: 'shortcut', location: '出社' };
  assert.deepEqual(gas.read('2027-01'), { status: 'ok', punches: [] });
  gas.send('2026-12-25T14:59:59Z', { ...shortcut, type: 'leave' });
  const result = gas.send('2026-12-26T00:12:03Z', { ...shortcut, type: 'arrive' });
  assert.deepEqual(result, { status: 'ok', receivedAt: '2026-12-26 09:12:03' });
  gas.send('2026-12-26T09:48:12Z', { ...shortcut, type: 'leave' });
  assert.equal(gas.rows.length, 4);
  assert.deepEqual(gas.rows[2], ['2026-12-26 09:12:03', '', '2026-12-26', '到着', '出社', 'ショートカット']);
  assert.deepEqual(gas.posts, []);
  assert.equal(gas.read('2026-12').punches.length, 1);
  const { punches } = gas.read('2027-01');
  assert.deepEqual(punches.map(p => p.type), ['arrive', 'leave']);
  assert.ok(punches.every(p => p.source === 'shortcut' && p.clientTime === ''));
  const { changes } = P.planArrivals({ entries: [], punches, range: { from: '2026-12-26', to: '2026-12-26' } });
  assert.equal(changes.length, 1);
  assert.equal(changes[0].entry.startTime, '09:00');
  assert.equal(changes[0].entry.endTime, '18:30');
});

test('開始と終了は打刻ログ2行、勤務記録は同じ日の1件。保存後の表示値も読み戻せる', () => {
  const gas = fakeApp();
  const records = () => gas.read('2027-01', 'getRecords').entries;
  const report = (type, clientTime, actualMins) => {
    const plan = P.planPunch({ type, nowMs: Date.parse(clientTime), entries: records(), location: '出社', tasks: ['撮影'] });
    assert.equal(gas.send(clientTime, { source: 'app', type, date: plan.date, clientTime, location: '出社' }).status, 'ok');
    assert.equal(gas.send(clientTime, { action: 'saveRecord', ...plan.entry, actualMins, deemedMins: 450 }).status, 'ok');
  };
  report('start', '2026-12-28T09:12:00+09:00', 0);
  assert.equal(records()[0].endTime, '');
  report('end', '2026-12-28T18:48:00+09:00', 510);
  assert.deepEqual(records(), [{
    date: '2026-12-28', category: '出勤', location: '出社', notes: '撮影',
    startTime: '09:00', endTime: '18:30', breakTime: '01:00', overtime: '00:00',
    actualMins: 510, deemedMins: 450,
  }]);
  assert.deepEqual(gas.read('2027-01').punches.map(p => p.type), ['start', 'end']);
  assert.deepEqual(gas.posts, []);
});

test('報告は指定した勤務日を優先。文面があるときだけログ追記後に投稿する', () => {
  const gas = fakeApp();
  const data = { source: 'app', date: '2026-12-25', location: 'リモート' };
  gas.send('2026-12-25T02:00:01Z', { ...data, type: 'start', clientTime: '2026-12-25T11:00:00+09:00' });
  const clientTime = '2026-12-26T01:12:00+09:00';
  gas.send('2026-12-25T16:12:04Z', { ...data, type: 'end', clientTime, message: '模擬投稿' });
  assert.deepEqual(gas.posts, [3]);
  assert.equal(gas.read('2027-01').punches.length, 0);
  assert.deepEqual(gas.read('2026-12').punches[1], {
    ...data, type: 'end', clientTime, receivedAt: '2026-12-26 01:12:04',
  });
});

test('未認証・種別や送り元の誤りはエラーを返し、追記も投稿もしない', () => {
  const gas = fakeApp();
  for (const data of [{ type: 'arrive', key: '' }, { type: '到着' }, { type: 'leave', source: 'other' }]) {
    const result = gas.send('2026-12-26T00:00:00Z', { ...data, message: '模擬投稿' });
    assert.equal(result.status, 'error');
  }
  assert.deepEqual(gas.rows, []);
  assert.deepEqual(gas.posts, []);
});

test('出社の記録に在宅で選んだ勤務だけを加え、GAS版12の同じ1行から内訳を復元できる', () => {
  const W = require('../work-periods.js');
  const gas = fakeApp();
  const date = '2026-12-28', time = date + 'T10:00:00Z';
  const base = { date, category: '出勤', deemedMins: 450, notes: '打合せ', overtime: '00:00' };
  const office = W.period('出社', '09:00', '17:00', '01:00');
  const remote = W.period('リモート', '22:30', '00:00');
  const store = data => assert.equal(gas.send(time, { action: 'saveRecord', ...W.toSheet(data) }).status, 'ok');
  store({ ...base, ...office, actualMins: 420 });
  const entry = { ...base, ...office, location: '混在', endTime: '00:00', actualMins: 510, periods: [office, remote] };
  store(entry);
  const read = () => gas.read('2027-01', 'getRecords').entries.map(W.fromSheet);
  assert.deepEqual(read(), [entry]);
  assert.deepEqual(gas.posts, []);
  assert.deepEqual(gas.rows, []);
  store({ ...base, ...office, actualMins: 420 });
  assert.deepEqual(read(), [{ ...base, ...office, actualMins: 420 }]);
});
