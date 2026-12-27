const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../work-periods.js');
const P = require('../punch.js');
const T = require('../timeline.js');

const office = W.period('出社', '09:00', '17:00', '01:00');
const evening = W.period('リモート', '19:00', '21:00');
const morning = W.period('リモート', '07:30', '08:00');
const day = { date: '2026-12-28', category: '出勤', notes: '撮影, 打合せ',
  startTime: '09:00', endTime: '21:00', breakTime: '01:00', location: '混在',
  periods: [office, evening], actualMins: 540, deemedMins: 450, overtime: '00:00' };

test('帰宅後と出社前のリモートを追加しても、移動と休憩を実働に含めない', () => {
  const periods = [evening, office, morning];
  const s = W.summarize(periods);
  assert.deepEqual(s, { periods: [morning, office, evening], startTime: '07:30', endTime: '21:00',
    location: '混在', breakTime: '01:00', gapMins: 180, officeMins: 420, remoteMins: 150, actualMins: 570 });
  assert.equal(periods[0], evening);
  assert.equal(W.summarize([office, evening]).actualMins, 540);
});

test('保存済みの時間を優先し、会社の候補だけなら出社を30分で切り捨てる。自宅だけなら未選択', () => {
  const candidate = { arrive: '09:12', leave: '17:29' };
  assert.deepEqual(W.forDay(null, candidate), [office]);
  assert.deepEqual(W.forDay(null, null), []);
  assert.deepEqual(W.forDay(day, candidate), day.periods);
  assert.deepEqual(W.forDay({ ...office, isRemote: false, location: '', endTime: '18:00' }, candidate),
    [{ ...office, endTime: '18:00' }]);
  assert.equal(W.forDay(null, { arrive: '09:00', leave: '24:00' })[0].endTime, '00:00');
});

test('区間ごとに休憩を差し引く。隣接・同じ場所の分割・深夜に対応', () => {
  const late = W.period('リモート', '22:00', '01:30', '00:30');
  const s = W.summarize([late, W.period('リモート', '21:00', '22:00')]);
  assert.equal(s.actualMins, 240);
  assert.equal(s.location, 'リモート');
  assert.equal(s.endTime, '01:30');
  assert.equal(s.gapMins, 0);
  assert.equal(W.summarize([W.period('リモート', '23:30', '24:00')]).actualMins, 30);
});

test('重複・未入力・同時刻・休憩超過・不正な時刻を実働にしない', () => {
  for (const periods of [[], [office, W.period('リモート', '08:00', '09:30')], [office, office],
    [W.period('出社', '09:00', '09:00')], [W.period('リモート')], [{ ...office, breakTime: '08:30' }],
    [{ ...office, startTime: '09:70' }], [{ ...office, endTime: '25:00' }],
    [W.period('リモート', '00:00', '01:00'), W.period('出社', '21:00', '00:00')]]) {
    assert.ok(W.summarize(periods).error);
  }
});

test('在宅中の既存記録・外出をまたぐ区間は選べない', () => {
  const spans = W.available([{ from: 420, to: 570, label: '朝' }, { from: 990, to: 1440, label: '夜' }],
    [morning, office, evening]);
  assert.deepEqual(spans, [
    { from: 420, to: 450, label: '朝' }, { from: 480, to: 540, label: '朝' },
    { from: 1020, to: 1140, label: '夜' }, { from: 1260, to: 1440, label: '夜' }
  ]);
});

test('月度や年をまたぐ前日からの勤務も在宅枠から外し、翌日の勤務との重複を防ぐ', () => {
  const early = W.period('リモート', '00:00', '01:00');
  const late = W.period('リモート', '22:00', '01:00');
  const records = new Map([
    ['2026-12-31', { ...late, category: '休日出勤' }],
    ['2027-01-02', { ...early, category: '出勤' }],
  ]);
  const limits = W.dayLimits('2027-01-01', records);
  assert.deepEqual(limits, { from: 60, to: 1440 });
  assert.deepEqual(W.available([{ from: 0, to: 420, label: '朝' }], [office], limits),
    [{ from: 60, to: 420, label: '朝' }]);
  assert.match(W.summarize([early, office], limits).error, /前日/);
  assert.match(W.summarize([office, late], limits).error, /翌日/);
  assert.equal(W.summarize([W.period('リモート', '01:00', '02:00'), office,
    W.period('リモート', '23:00', '24:00')], limits).actualMins, 540);
  assert.equal(W.summarize([office, late], W.dayLimits('2027-01-03', records)).actualMins, 600);
  records.set('2027-01-25', { ...late, category: '出勤' });
  assert.equal(W.dayLimits('2027-01-26', records).from, 60);
  records.set('2027-01-25', { ...late, category: '年休' });
  assert.equal(W.dayLimits('2027-01-26', records).from, 0);
});

test('既存の備考と勤務内訳を分離。シートで変更された内容を勝手に置き換えない', () => {
  for (const notes of ['', '撮影, 追加作業', 'メモ\n別の行']) {
    const row = W.toSheet({ ...day, notes });
    assert.equal(row.periods, undefined);
    assert.equal(row.notes, (notes ? notes + '\n' : '') + '【勤務内訳】出社 09:00〜17:00 休憩01:00 / リモート 19:00〜21:00 休憩00:00');
    assert.deepEqual(W.fromSheet(row), { ...day, notes });
    for (const changed of [{ actualMins: 480 }, { location: '出社' }, { notes: '【勤務内訳】メモ' }, { category: '欠勤' }]) {
      const edited = { ...row, ...changed };
      assert.equal(W.fromSheet(edited), edited);
    }
  }
  assert.deepEqual(W.toSheet({ action: 'deleteRecord', date: day.date }), { action: 'deleteRecord', date: day.date });
});

test('月の場所別集計は従来の混在を未分類にし、年休は数えない', () => {
  const totals = W.totals([day, { ...day, periods: undefined, actualMins: 450 },
    { category: '出勤', isRemote: false, actualMins: 30 }, { category: '休日出勤', location: 'リモート', actualMins: 60 },
    { ...day, category: '年休' }]);
  assert.deepEqual(totals, { officeMins: 450, remoteMins: 180, unassignedMins: 450 });
});

test('内訳のある日を再打刻や照合で単一の時間帯に戻さない', () => {
  const range = { from: day.date, to: day.date };
  const punches = [{ date: day.date, type: 'end', receivedAt: day.date + ' 22:00:00' }];
  for (const type of ['start', 'end']) {
    const plan = P.planPunch({ type, entries: [day], nowMs: Date.parse(day.date + 'T19:00:00+09:00') });
    assert.equal(plan.entry, null);
    assert.match(plan.skipped, /内訳/);
  }
  const [diff] = P.comparePunches([day], punches, range);
  assert.equal(diff.status, 'diff');
  assert.equal(diff.suggestion, null);
  assert.equal(T.compareDay(day, { arrive: '09:15', leave: '17:20' }, true).status, 'ok');
  const mismatch = T.compareDay(day, { arrive: '09:15', leave: '19:20' }, true);
  assert.equal(mismatch.status, 'diff');
  assert.equal(mismatch.suggestion, null);
});

test('従来の「混在」の時間をすべて出社・すべてリモートにはしない', () => {
  const periods = W.forDay({ ...day, periods: undefined });
  assert.equal(periods[0].location, '混在');
  assert.match(W.summarize(periods).error, /場所/);
});

test('時間帯の順番が変わっても実働と日計が変わらない。連続した30分枠の選択に過不足がない', () => {
  const windows = [{ from: 0, to: 1440, label: '終日' }];
  const t = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + (n % 60 ? '30' : '00');
  for (let start = 0; start < 1440; start += 30) {
    for (let end = start + 30; end <= 1440; end += 30) {
      if (!start && end === 1440) continue;
      const p = W.period('リモート', t(start), t(end));
      const spans = W.available(windows, [p]);
      assert.equal(spans.reduce((n, w) => n + w.to - w.from, 0), 1440 - end + start);
      assert.equal(W.summarize([p]).actualMins, end - start);
      if (start < 17 * 60 && end > 9 * 60) {
        assert.match(W.summarize([office, p]).error, /重なって/);
      } else {
        const s = W.summarize([p, office]);
        assert.deepEqual(W.summarize([office, p]), s);
        assert.equal(s.actualMins, 420 + end - start);
        const row = W.toSheet({ ...day, ...s });
        assert.deepEqual(W.fromSheet(row).periods, s.periods);
      }
    }
  }
});

test('同じ日の時間を追加・削除すると出社のみ、リモートのみ、混在が切り替わり、保存後もそのまま', () => {
  for (const [periods, expected] of [
    [[office], '出社'], [[morning], 'リモート'], [[evening, morning], 'リモート'],
    [[office, morning], '混在'], [[evening, office, morning], '混在'],
    [[{ ...morning, location: '出社' }, office], '出社'],
  ]) {
    const summary = W.summarize(periods);
    assert.equal(summary.location, expected);
    const restored = W.fromSheet(W.toSheet({ ...day, ...summary }));
    assert.equal(restored.location, expected);
    assert.deepEqual(restored.periods, summary.periods);
  }
});

test('片方が休憩だけなら実際に働いた場所を使い、旧版の「混在」も内訳を失わずに読み戻せる', () => {
  for (const [periods, location] of [
    [[office, { ...evening, breakTime: '02:00' }], '出社'],
    [[{ ...office, breakTime: '08:00' }, evening], 'リモート'],
  ]) {
    const summary = W.summarize(periods);
    assert.equal(summary.location, location);
    const row = W.toSheet({ ...day, ...summary });
    assert.deepEqual(W.fromSheet(row).periods, periods);
    assert.deepEqual(W.fromSheet({ ...row, location: '混在' }).periods, periods);
    assert.equal(W.fromSheet({ ...row, location: '混在', actualMins: 1 }).periods, undefined);
  }
});
