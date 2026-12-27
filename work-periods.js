/* 1日分の勤務の内訳。場所の候補・在宅時間は記録に含めない。 */
(function (root) {
  'use strict';

  const OFFICE = '出社', REMOTE = 'リモート';
  const marker = '【勤務内訳】';
  const hhmm = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const mins = t => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : NaN;

  function period(location, startTime = '', endTime = '', breakTime = '00:00') {
    return { location, startTime, endTime: endTime === '24:00' ? '00:00' : endTime, breakTime };
  }

  // 保存済みの時刻は、同じ日のタイムラインの候補より優先する。
  function forDay(entry, officeDay) {
    if (entry) {
      if (entry.periods && entry.periods.length) return entry.periods.map(p => ({ ...p }));
      const location = entry.location || (entry.isRemote === false ? OFFICE : REMOTE);
      return [period(location, entry.startTime, entry.endTime, entry.breakTime || '00:00')];
    }
    if (!officeDay) return [];
    const floor = t => hhmm(Math.floor(mins(t) / 30) * 30);
    return [period(OFFICE, floor(officeDay.arrive), officeDay.leave === '24:00' ? '00:00' : floor(officeDay.leave), '01:00')];
  }

  function bounds(p) {
    const start = mins(p.startTime), end = mins(p.endTime);
    return [start, end < start ? end + 1440 : end];
  }

  // 前日の深夜勤務を当日の在宅勤務としてもう一度選ばない。翌日の始業も確認する。
  function dayLimits(date, byDate) {
    const day = Date.parse(date + 'T00:00:00Z');
    if (!Number.isFinite(day)) return {};
    const work = offset => {
      const e = byDate.get(new Date(day + offset * 86400000).toISOString().slice(0, 10));
      return e && (e.category === '出勤' || e.category === '休日出勤') ? e : {};
    };
    const prev = work(-1), next = work(1);
    const from = mins(prev.endTime) < mins(prev.startTime) ? mins(prev.endTime) : 0;
    const nextStart = mins(next.startTime);
    return { from, to: Number.isFinite(nextStart) ? 1440 + nextStart : Infinity };
  }

  function summarize(periods, limits = {}) {
    if (!periods.length) return { error: '勤務した時間を追加してください' };
    const sorted = periods.slice().sort((a, b) => mins(a.startTime) - mins(b.startTime));
    let first, last, officeMins = 0, remoteMins = 0, breaks = 0;
    for (const p of sorted) {
      const [start, end] = bounds(p);
      const rest = mins(p.breakTime);
      if (p.location !== OFFICE && p.location !== REMOTE) return { error: '勤務場所を選んでください' };
      if (!Number.isFinite(start + end)) return { error: p.location + 'の開始・終了を入力してください' };
      if (start === end) return { error: p.location + 'の開始と終了が同じです' };
      if (start < last) return { error: '勤務時間が重なっています。開始・終了を確認してください' };
      if (!Number.isFinite(rest) || rest > end - start) return { error: p.location + 'の休憩時間を確認してください' };
      if (first === undefined) first = start;
      last = end;
      breaks += rest;
      if (p.location === OFFICE) officeMins += end - start - rest;
      else remoteMins += end - start - rest;
    }
    if (first < limits.from) return { error: '前日から続く勤務と重なっています' };
    if (last > limits.to) return { error: '翌日の勤務と重なっています' };
    if (last - first >= 1440) return { error: '始業から24時間以上の勤務は日付を分けてください' };
    const actualMins = officeMins + remoteMins;
    // 休憩だけの時間帯を加えても、働いた場所は変えない。
    const location = officeMins && remoteMins ? '混在' : officeMins ? OFFICE : remoteMins ? REMOTE :
      sorted.some(p => p.location !== sorted[0].location) ? '混在' : sorted[0].location;
    return {
      periods: sorted, startTime: hhmm(first), endTime: hhmm(last % 1440), breakTime: hhmm(breaks),
      location,
      actualMins, officeMins, remoteMins, gapMins: last - first - breaks - actualMins
    };
  }

  // 在宅のうち、記録済みの勤務と重ならない連続した30分枠。移動や休憩をまたがない。
  function available(windows, periods, limits = {}) {
    const taken = periods.map(bounds);
    const result = [];
    for (const w of windows) {
      let span = null;
      for (let t = w.from; t < w.to; t += 30) {
        if (t < limits.from || taken.some(([a, b]) => t < b && a < t + 30)) { span = null; continue; }
        if (!span) {
          span = { from: t, to: t + 30, label: w.label };
          result.push(span);
        } else span.to = t + 30;
      }
    }
    return result;
  }

  function describe(periods) {
    return periods.map(p => p.location + ' ' + p.startTime + '〜' +
      (p.endTime === '00:00' ? '24:00' : p.endTime) + ' 休憩' + p.breakTime).join(' / ');
  }

  // GAS版12の10列のまま、確定した勤務だけを備考の最終行に書く。画面や作業別集計では分離する。
  function toSheet(record) {
    const { periods, ...row } = record;
    if (periods && periods.length) {
      row.notes = (row.notes ? row.notes + '\n' : '') + marker + describe(periods);
    }
    return row;
  }

  function fromSheet(row) {
    const lines = (row.notes || '').split('\n');
    const line = lines[lines.length - 1];
    if (!line.startsWith(marker) || (row.category !== '出勤' && row.category !== '休日出勤')) return row;
    const periods = [];
    for (const item of line.slice(marker.length).split(' / ')) {
      const match = /^(出社|リモート) (\d\d:\d\d)〜(\d\d:\d\d) 休憩(\d\d:\d\d)$/.exec(item);
      if (!match) return row;
      periods.push(period(...match.slice(1)));
    }
    const summary = summarize(periods);
    // シートで直接変更された日計と矛盾する場合は、元の備考も日計も勝手に変えない。
    if (summary.error || ['startTime', 'endTime', 'breakTime', 'actualMins'].some(k => summary[k] !== row[k])) return row;
    // 旧版は片方の実働が0分でも2種類の時間帯があれば混在としていた。
    const oldMixed = row.location === '混在' && periods.some(p => p.location !== periods[0].location);
    if (summary.location !== row.location && !oldMixed) return row;
    return { ...row, notes: lines.slice(0, -1).join('\n'), periods: summary.periods };
  }

  function totals(entries) {
    const result = { officeMins: 0, remoteMins: 0, unassignedMins: 0 };
    for (const e of entries) {
      if (e.category !== '出勤' && e.category !== '休日出勤') continue;
      const sum = e.periods && summarize(e.periods);
      const location = e.location || (e.isRemote === false ? OFFICE : REMOTE);
      if (sum && !sum.error) {
        result.officeMins += sum.officeMins;
        result.remoteMins += sum.remoteMins;
      } else if (location === OFFICE) result.officeMins += e.actualMins || 0;
      else if (location === REMOTE) result.remoteMins += e.actualMins || 0;
      else result.unassignedMins += e.actualMins || 0;
    }
    return result;
  }

  const api = { period, forDay, dayLimits, summarize, available, describe, toSheet, fromSheet, totals };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KintaiWork = api;
})(typeof window !== 'undefined' ? window : globalThis);
