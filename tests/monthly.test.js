const test = require('node:test');
const assert = require('node:assert/strict');
const Monthly = require('../monthly.js');
const Work = require('../work-periods.js');

const month = '2027-01';
const days = [
  { date: '2027-01-26', notes: '次の月', category: '出勤', actualMins: 420, deemedMins: 450 },
  { date: '2027-01-25', notes: '編集, 作業', category: '休日出勤', actualMins: 120, deemedMins: 450, location: 'リモート' },
  { date: '2026-12-25', notes: '前の月', category: '出勤', actualMins: 420, deemedMins: 450 },
  { date: '2026-12-26', notes: '作業, 作業, 打合せ', category: '出勤', actualMins: 360, deemedMins: 450,
    periods: [Work.period('リモート', '09:00', '12:00'), Work.period('出社', '14:00', '17:00')] },
  { date: '2027-01-01', notes: '', category: '年休' },
];
const items = [
  { month, type: '動画', title: 'テスト動画', url: 'https://example.invalid/a?x=1&y=2', description: '説明文' },
  { month: '2026-12', type: '動画', title: '別の月' },
  { month, type: 'アプリ', title: 'アプリの例', extra: '写真データ' },
];

test('年をまたぐ26日〜25日の勤務記録と本文が同じ。別月の登録や写真は含まない', () => {
  const r = Monthly.report(month, days, items);
  assert.deepEqual(r.days.map(d => d.date), ['2026-12-26', '2027-01-01', '2027-01-25']);
  assert.equal(r.fileName, '勤務記録_2027-01.pdf');
  assert.equal(r.workDays, 2);
  assert.equal(r.leaveDays, 1);
  assert.equal(r.itemCount, 2);
  assert.equal(r.totalActualMins, 480);
  assert.equal(r.totalDeemedMins, 900);
  assert.equal(Work.totals(r.days).officeMins, 180);
  assert.equal(Work.totals(r.days).remoteMins, 300);
  assert.match(r.message, /2027年1月度（12\/26〜1\/25） 月次報告/);
  assert.match(r.message, /出勤: 2日 \/ 実働: 08:00（みなし: 15:00）/);
  assert.match(r.message, /作業（2日）/);
  assert.match(r.message, /打合せ（1日）/);
  assert.match(r.message, /テスト動画\n    https:\/\/example.invalid\/a\?x=1&y=2\n    説明文/);
  assert.match(r.message, /アプリの例/);
  assert.doesNotMatch(r.message, /前の月|次の月|別の月|写真データ/);
  assert.equal(days[0].date, '2027-01-26');
});

test('未入力月、うるう年、100時間以上の表示', () => {
  const r = Monthly.report('2028-03', [], items);
  assert.equal(r.itemCount, 0);
  assert.match(r.message, /出勤: 0日 \/ 実働: 00:00/);
  assert.match(r.message, /記録なし\n\n\[成果物\]\n  なし/);
  assert.equal(Monthly.report('2028-03', [{ date: '2028-02-29', category: '出勤' }]).workDays, 1);
  assert.equal(Monthly.minsToHHMM(9450), '157:30');
});

test('本文が同じでもPDFに載る内訳が更新されたら確認をやり直す。別月だけの更新は対象外', () => {
  const report = Monthly.report(month, days, items);
  const edited = structuredClone(days);
  edited[0].actualMins += 30;
  assert.equal(Monthly.unchanged(report, Monthly.report(month, edited, items)), true);
  edited[3].periods[0].location = '出社';
  const changed = Monthly.report(month, edited, items);
  assert.equal(changed.message, report.message);
  assert.equal(Monthly.unchanged(report, changed), false);
  assert.equal(Monthly.unchanged(report, Monthly.report(month, days, items.slice(0, 1))), false);
});

function moveExample() {
  const deliverables = [...items, { ...items[0] }];
  const pictures = [
    { id: 'a', version: 'v1', month, status: 'pending', day: '' },
    { id: 'b', version: 'v2', month, status: 'sent', day: '2026-12-28', sentAt: 123 },
  ];
  const storage = {
    data: JSON.stringify(deliverables),
    getItem(key) { assert.equal(key, 'kintai_v1_deliverables'); return this.data; },
    setItem(key, value) { assert.equal(key, 'kintai_v1_deliverables'); this.data = value; },
  };
  const photoStore = {
    rows: pictures,
    async moveMonth(selection, from, to) {
      assert.deepEqual(selection, this.rows);
      assert.ok(selection.every(p => p.month === from));
      this.rows = selection.map(p => ({ ...p, month: to, version: p.version + '+' }));
      return this.rows;
    },
  };
  return { from: month, to: '2026-12', deliverables, selected: [items[0], items[2]], pictures, storage, photoStore };
}

test('1月度から12月度に選択分だけを移す。同名・移動先の既存分と勤務記録を保ち、直後に戻せる', async () => {
  const op = moveExample();
  const before = JSON.stringify(op.deliverables);
  const moved = await Monthly.moveSelection(op);
  assert.equal(JSON.stringify(op.deliverables), before);
  assert.deepEqual(JSON.parse(op.storage.data), op.deliverables.map((d, i) =>
    i === 0 || i === 2 ? { ...d, month: op.to } : d));
  assert.deepEqual(moved.deliverables, JSON.parse(op.storage.data));
  assert.deepEqual(moved.pictures, op.pictures.map(p => ({ ...p, month: op.to, version: p.version + '+' })));
  const dec = Monthly.report(op.to, days, moved.deliverables);
  const jan = Monthly.report(op.from, days, moved.deliverables);
  assert.equal(dec.itemCount, 3);
  assert.equal(jan.itemCount, 1);
  assert.match(dec.message, /アプリの例/);
  assert.doesNotMatch(jan.message, /アプリの例/);
  assert.deepEqual(dec.days, Monthly.report(op.to, days).days);
  const undone = await Monthly.moveSelection({ ...op, ...moved, from: moved.to, to: moved.from });
  assert.equal(op.storage.data, before);
  assert.deepEqual(undone.pictures, op.pictures.map(p => ({ ...p, version: p.version + '++' })));
});

test('写真だけ・アプリだけでも移動でき、選択していない保存先に触れない', async () => {
  const op = moveExample();
  const photos = await Monthly.moveSelection({ ...op, selected: [], storage: null });
  assert.equal(photos.deliverables, op.deliverables);
  assert.equal(photos.pictures.length, 2);
  const app = await Monthly.moveSelection({ ...op, pictures: [], photoStore: null, selected: [items[2]] });
  assert.deepEqual(app.pictures, []);
  assert.deepEqual(app.selected, [{ ...items[2], month: op.to }]);
});

test('同じ月度、無効な月度、未選択、他月や古い一覧からの選択は保存前に拒否する', async () => {
  const op = moveExample();
  for (const change of [{ to: op.from }, { from: '2027-1' }, { to: '2026-00' }, { to: '2026-13' },
    { selected: [], pictures: [] }, { selected: [items[1]] }, { selected: [{ ...items[0] }] },
    { selected: [items[0], items[0]] }]) {
    await assert.rejects(Monthly.moveSelection({ ...op, ...change }), /選んで|変更され/);
  }
  assert.equal(op.storage.data, JSON.stringify(op.deliverables));
  assert.equal(op.photoStore.rows, op.pictures);
});

test('他画面の成果物の変更が移動前・写真の保存中にあっても上書きしない', async () => {
  for (const during of [false, true]) {
    const op = moveExample();
    const edited = JSON.stringify([...op.deliverables, { month, title: '別画面での追加' }]);
    if (during) {
      const save = op.photoStore.moveMonth.bind(op.photoStore);
      op.photoStore.moveMonth = (...args) => { op.storage.data = edited; return save(...args); };
    } else op.storage.data = edited;
    await assert.rejects(Monthly.moveSelection(op), /変更され/);
    assert.equal(op.storage.data, edited);
    assert.deepEqual(op.photoStore.rows, during ? op.pictures.map(p => ({ ...p, version: p.version + '++' })) : op.pictures);
  }
});

test('写真を移せなければ成果物はそのまま。成果物の容量不足なら新しい版の写真を戻す', async () => {
  const blocked = moveExample();
  blocked.photoStore.moveMonth = async () => { throw new Error('変更あり'); };
  await assert.rejects(Monthly.moveSelection(blocked), /写真を移せません/);
  assert.equal(blocked.storage.data, JSON.stringify(blocked.deliverables));
  const op = moveExample();
  op.storage.setItem = () => { throw new Error('容量不足'); };
  await assert.rejects(Monthly.moveSelection(op), /取り消しました/);
  assert.deepEqual(op.photoStore.rows, op.pictures.map(p => ({ ...p, version: p.version + '++' })));
});

test('取り消し中に写真も変更されたら両方の月度を確認するよう案内する', async () => {
  const op = moveExample();
  op.storage.setItem = () => {
    op.photoStore.moveMonth = async () => { throw new Error('状態変更'); };
    throw new Error('容量不足');
  };
  await assert.rejects(Monthly.moveSelection(op), /両方の月度を確認/);
});

test('確認したファイルを上限ちょうどまで全バイト保持。別月、空、別形式、超過は本文に切り替えない', async () => {
  const r = Monthly.report(month, days, items);
  const bytes = Buffer.alloc(5000000, '0123456789abcdef');
  const pdf = (data, name = r.fileName, type = 'application/pdf') => new File([data], name, { type });
  const message = await Monthly.payload(r, 'sample', true, pdf(bytes));
  assert.deepEqual(Buffer.from(message.base64Data, 'base64'), bytes);
  assert.equal(message.message, r.message);
  assert.equal(message.month, month);
  assert.equal(message.action, 'sendMonthly');
  for (const file of [null, pdf(''), pdf('a', '勤務記録_2026-12.pdf'), pdf('a', r.fileName, 'image/png'), pdf(Buffer.alloc(5000001))]) {
    await assert.rejects(Monthly.payload(r, 'sample', true, file), /勤務記録PDF/);
  }
});
