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
