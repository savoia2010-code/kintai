const test = require('node:test');
const assert = require('node:assert/strict');
const photos = require('../photos.js');
const month = '2026-12';

test('月度変更では送信中の写真、未登録の写真、選択後に削除・更新された写真を拒否する', () => {
  const p = { id: 'a', version: 'v1', month, status: 'pending' };
  for (const status of ['pending', 'sent', 'history']) {
    const item = { ...p, status };
    assert.equal(photos.canMove(item), true);
    assert.equal(photos.canMove({ ...item }, item), true);
  }
  for (const row of [undefined, { ...p, status: 'sending' }, { ...p, status: 'unknown' }, { ...p, version: '' }]) {
    assert.equal(photos.canMove(row), false);
  }
  for (const row of [undefined, { ...p, id: 'b' }, { ...p, status: 'sent' },
    { ...p, version: 'v2' }, { ...p, month: '2027-01' }]) {
    assert.equal(photos.canMove(row, p), false);
  }
});

test('写真の移動先が無効、選択なし、重複選択なら保存先を開く前に中止する', async () => {
  const p = { id: 'a', version: 'v1', month, status: 'pending' };
  for (const [items, to] of [[[p], month], [[p], '2026-13'], [[], '2027-01'], [[p, { ...p }], '2027-01']]) {
    await assert.rejects(photos.store.moveMonth(items, month, to), /移動先と写真/);
  }
});

// 画像も撮影日時も架空。撮影日時以外の文字列を作業データに持ち込まない。
function metadata(endian, stamp, zone) {
  const data = new ArrayBuffer(180);
  const bytes = new Uint8Array(data);
  const view = new DataView(data, 35);
  const u16 = (n, x) => view.setUint16(n, x, endian);
  const u32 = (n, x) => view.setUint32(n, x, endian);
  const put = (n, str) => bytes.set(Buffer.from(str), n + 35);
  put(0, endian ? 'II' : 'MM');
  u16(2, 42); u32(4, 8);
  const tag = (at, id, kind, length, offset) => {
    u16(at, id); u16(at + 2, kind); u32(at + 4, length); u32(at + 8, offset);
  };
  u16(8, 2);
  tag(10, 0x8825, 4, 1, 116);
  tag(22, 0x8769, 4, 1, 42);
  u16(42, zone ? 2 : 1);
  tag(44, 0x9003, 2, 20, 80);
  put(80, stamp);
  if (zone) { tag(56, 0x9011, 2, 7, 105); put(105, zone); }
  put(116, 'PRIVATE');
  return data;
}

test('前日・翌日を月末、年末、うるう日でも正しく表示する。ショートカットに渡すのは日付だけ', () => {
  assert.equal(photos.shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(photos.shiftDay('2027-01-01', -1), '2026-12-31');
  assert.equal(photos.shiftDay('2028-03-01', -1), '2028-02-29');
  assert.equal(photos.shiftDay('2026-02-29', 0), '');
  assert.equal(photos.shortcutURL('2026-02-30'), '');
  assert.equal(photos.shortcutURL('2026-12-21&text=private'), '');
  const url = new URL(photos.shortcutURL('2026-12-21'));
  assert.equal(url.protocol, 'shortcuts:');
  assert.equal(url.host, 'run-shortcut');
  assert.deepEqual([...url.searchParams], [['name','日報の写真'],['input','text'],['text','2026-12-21']]);
});

test('撮影日の取得は両バイト順・時差・日付境界に対応。時差なしなら撮影日のまま', () => {
  for (const endian of [true, false]) {
    const read = (...args) => photos.readCaptureDay(metadata(endian, ...args));
    assert.equal(read('2026:12:25 23:50:00','+09:00'), '2026-12-25');
    assert.equal(read('2026:12:25 23:50:00','+00:00'), '2026-12-26');
    assert.equal(read('2026:12:25 23:50:00','-08:00'), '2026-12-26');
    assert.equal(read('2026:12:25 23:50:00'), '2026-12-25');
    assert.equal(read('2027:01:01 00:00:00','+11:00'), '2026-12-31');
    assert.equal(read('2027:02:29 23:50:00','+09:00'), '');
    assert.equal(read('2026:12:25 25:00:00'), '');
  }
});

test('EXIF欠落、途中で切れたデータ、不正なポインタから日付を捏造しない', () => {
  assert.equal(photos.readCaptureDay(new ArrayBuffer(0)), '');
  const buf = metadata(true, '2026:12:25 20:12:01');
  for (let i = 0; i < 35 + 80 + 19; i++) assert.equal(photos.readCaptureDay(buf.slice(0, i)), '');
  for (const offset of [4, 30, 52]) {
    const bad = buf.slice();
    new DataView(bad, 35).setUint32(offset, 0xffffffff, true);
    assert.equal(photos.readCaptureDay(bad), '');
  }
});

test('送信する画像は縦横比を保ち、小さい写真を引き伸ばさない', () => {
  assert.deepEqual(photos.fitSize(4000, 3000, 3200), [3200, 2400]);
  assert.deepEqual(photos.fitSize(3000, 4000, 2000), [1500, 2000]);
  assert.deepEqual(photos.fitSize(100, 50, 240), [100, 50]);
  assert.deepEqual(photos.fitSize(9000, 1, 100), [100, 1]);
});

const row = (id, status = 'pending', m = month) => ({
  id, status, month: m, mime: 'image/jpeg', size: 4, version: 'v' + id, code: 's' + id,
  day: '2026-12-21', thumb: 'not-for-upload'
});
const sample = Uint8Array.of(0, 255, 1, 8).buffer;

test('登録済みの写真を見返しても重複させない。日付なしの写真は仮表示し、送信状態や日付を変えない', () => {
  const saved = [row('a'), { ...row('b', 'sent'), day: '' }, row('c')];
  const choice = (id, day) => ({ item: { id, day } });
  const loose = { ...choice('d', '2026-12-22'), bytes: sample };
  const g = photos.gallery(saved, [choice('a', '2026-12-20'), choice('b', '2026-12-20'),
    loose, choice('removed', '2026-12-23')]);
  assert.deepEqual(g.review, [loose]);
  assert.deepEqual(g.days, ['2026-12-20', '2026-12-21', '2026-12-22']);
  assert.equal(g.registered.length, 3);
  assert.equal(g.registered[1].status, 'sent');
  assert.equal(g.registered[1].viewDay, '2026-12-20');
  assert.equal(saved[1].viewDay, undefined);
  assert.equal(saved[1].day, '');
  assert.deepEqual(photos.gallery(saved, []), { review: [], registered: saved, days: [] });
  assert.equal(photos.gallery([...saved, row('d')], [loose]).review.length, 0);
});

function memory(items) {
  const records = new Map(items.map(p => [p.id, p]));
  return {
    records, bytes: async () => sample,
    async change(item, patch) {
      const original = records.get(item.id);
      if (original?.version !== item.version || original.status !== item.status) return null;
      const updated = { ...original, ...patch, version: original.version + 'x' };
      records.set(item.id, updated);
      return updated;
    },
    states: () => [...records.values()].map(p => p.status),
  };
}
const batch = (items, db, post, onSent = () => {}) =>
  photos.sendBatch({ month, items, db, post, onSent, caption: ' 作業例 ', interval: 0 });

test('月度とチェックした写真だけを順番に送る。重複・確認待ち・処理済み・他の月は除外', async () => {
  const all = [row('a'),row('b','sent'),row('c','sending'),row('d','history'),row('e','pending','2027-01'),row('f'),row('g')];
  const db = memory(all), sent = [], progress = [];
  const chosen = [...all.slice(0, 6), all[0]];
  assert.deepEqual(photos.targetsFor(chosen, month).map(p => p.id), ['a','f']);
  await batch(chosen, db, async data => sent.push(data), (p, n) => progress.push([p.id, n]));
  assert.deepEqual(sent.map(p => p.message), ['作業例（1/2）','（2/2）']);
  assert.deepEqual(progress, [['a', 1], ['f', 2]]);
  assert.deepEqual(db.states(), ['sent','sent','sending','history','pending','sent','pending']);
  for (const data of sent) {
    assert.deepEqual(Object.keys(data).sort(), ['action','base64Data','fileName','message','mimeType']);
    assert.equal(data.action, 'uploadFile');
    assert.equal(data.base64Data, Buffer.from(sample).toString('base64'));
    assert.doesNotMatch(JSON.stringify(data), /2026|not-for-upload/);
  }
});

test('送信途中で失敗すると成功分を保持し、明示的に拒否された写真と残りだけ再選択できる', async () => {
  const items = [row('a'), row('b'), row('c')], db = memory(items);
  const sent = [];
  await assert.rejects(batch(items, db, async data => {
    sent.push(data.fileName);
    if (sent.length === 2) throw Object.assign(new Error(), { rejected: true });
  }), /失敗/);
  assert.deepEqual(db.states(), ['sent','pending','pending']);
  await batch([...db.records.values()], db, async data => sent.push(data.fileName));
  assert.equal(sent.length, 4);
  assert.equal(sent[1], sent[2]);
  assert.deepEqual(db.states(), ['sent','sent','sent']);
});

test('通信断・受け取り不明の写真は確認待ち。後続操作で自動再送しない', async () => {
  const items = [row('a'), row('b')], db = memory(items);
  await assert.rejects(batch(items, db, async () => { throw new Error('offline'); }), /確認/);
  assert.deepEqual(db.states(), ['sending','pending']);
  const sent = [];
  await batch([...db.records.values()], db, async data => sent.push(data.fileName));
  assert.equal(sent.length, 1);
  assert.deepEqual(db.states(), ['sending','sent']);
});

test('2画面の送信競合や更新前の確認画面では同じ写真を再投稿しない', async () => {
  const items = [row('a')], db = memory(items);
  let posts = 0;
  const send = () => batch(items, db, async () => { posts++; });
  const results = await Promise.allSettled([send(), send()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(posts, 1);
  await assert.rejects(send(), /別の画面/);
  assert.equal(posts, 1);
});

test('容量超過やデータ欠落は送信の前にエラーにする', async () => {
  const items = [row('a')], db = memory(items);
  let posts = 0;
  for (const bytes of [null, new ArrayBuffer(0), new ArrayBuffer(3), new ArrayBuffer(photos.MAX_BYTES + 1)]) {
    db.bytes = async () => bytes;
    if (bytes?.byteLength > photos.MAX_BYTES) items[0].size = bytes.byteLength;
    await assert.rejects(batch(items, db, async () => { posts++; }), /読み込めません/);
  }
  assert.equal(posts, 0);
  assert.deepEqual(db.states(), ['pending']);
});

test('共有する写真が1枚なら画像で渡す。保存内容や送信状態は変えない', async () => {
  const items = [row('a')], db = memory(items);
  const file = await photos.makeShareFile(items, new AbortController().signal, db);
  assert.equal(file.type, 'image/jpeg');
  assert.equal(file.name, photos.fileName(items[0]));
  assert.deepEqual(await file.arrayBuffer(), sample);
  assert.deepEqual(db.states(), ['pending']);
  await assert.rejects(photos.makeShareFile([], {}, db), /選んでください/);
  db.bytes = async () => undefined;
  await assert.rejects(photos.makeShareFile(items, {}, db), /読み込めません/);
});

test('直接送信の未設定・制限・ファイル拒否は理由を区別し、未送信を維持する', async () => {
  for (const [code, reason] of [
    ['notConfigured', /設定/], ['rateLimited', /上限/], ['invalidFile', /登録し直し/],
  ]) {
    const items = [row('a')], db = memory(items);
    await assert.rejects(batch(items, db, async () => {
      throw Object.assign(new Error('非表示'), { rejected: true, code });
    }), reason);
    assert.deepEqual(db.states(), ['pending']);
  }
});
