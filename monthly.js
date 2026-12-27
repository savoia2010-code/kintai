/* 「レポート」と「成果物」の集計、確認画面と出力に使う勤務記録。 */
(function (root) {
  'use strict';

  const icons = { '動画': '🎬', 'アプリ': '📱', '画像': '🖼️', 'その他': '📎' };
  const deliverablesKey = 'kintai_v1_deliverables';
  const pad = n => String(n).padStart(2, '0');
  const maxBytes = 5000000;

  function minsToHHMM(mins) {
    if (!mins || mins < 0) mins = 0;
    return pad(Math.floor(mins / 60)) + ':' + pad(mins % 60);
  }

  function getReportPeriod(ym) {
    const [y, month] = ym.split('-').map(Number);
    const startMonth = month === 1 ? 12 : month - 1;
    return {
      startDate: (month === 1 ? y - 1 : y) + '-' + pad(startMonth) + '-26',
      endDate: ym + '-25', month, startMonth,
    };
  }

  function formatPeriodLabel(ym) {
    const p = getReportPeriod(ym);
    return p.startMonth + '/26〜' + p.month + '/25';
  }

  function monthTitle(ym) {
    const [y, m] = ym.split('-');
    return y + '年' + Number(m) + '月度';
  }

  function report(month, entries, deliverables = []) {
    const period = getReportPeriod(month);
    const days = entries.filter(e => e.date >= period.startDate && e.date <= period.endDate)
      .sort((a, b) => a.date.localeCompare(b.date));
    const workDays = days.filter(e => e.category === '出勤' || e.category === '休日出勤').length;
    const leaveDays = days.filter(e => e.category === '年休' || e.category === '欠勤').length;
    const totalActualMins = days.reduce((sum, e) => sum + (Number(e.actualMins) || 0), 0);
    const totalDeemedMins = days.reduce((sum, e) => sum + (Number(e.deemedMins) || 0), 0);
    const counts = new Map();
    for (const day of days) {
      const tasks = (day.notes || '').split(',').map(t => t.trim()).filter(Boolean);
      for (const t of new Set(tasks)) counts.set(t, (counts.get(t) || 0) + 1);
    }
    const taskLines = [...counts].sort((a, b) => b[1] - a[1])
      .map(([t, count]) => '  ・' + t + '（' + count + '日）').join('\n') || '  記録なし';
    const items = deliverables.filter(d => d.month === month);
    const itemLines = items.map(d =>
      '  ' + (icons[d.type] || '📎') + ' [' + d.type + '] ' + d.title +
      (d.url ? '\n    ' + d.url : '') + (d.description ? '\n    ' + d.description : '')
    ).join('\n') || '  なし';
    const message = '【' + monthTitle(month) + '（' + formatPeriodLabel(month) + '） 月次報告】\n' +
      '出勤: ' + workDays + '日 / 実働: ' + minsToHHMM(totalActualMins) +
      '（みなし: ' + minsToHHMM(totalDeemedMins) + '）\n\n' +
      '[作業内容]\n' + taskLines + '\n\n[成果物]\n' + itemLines;
    return { month, days, workDays, leaveDays, totalActualMins, totalDeemedMins, message,
      itemCount: items.length, fileName: '勤務記録_' + month + '.pdf' };
  }

  // 同期で時刻や勤務内訳だけ変わった場合は本文が同じでもPDFを確認し直す。
  function unchanged(before, after) {
    return before.month === after.month && before.message === after.message &&
      JSON.stringify(before.days) === JSON.stringify(after.days);
  }

  // 月度だけ変更する。別の月の登録や、同じ名前の別の成果物はそのままにする。
  // 写真はIndexedDB、他の成果物はlocalStorage。後者の保存に失敗したら写真を戻す。
  async function moveSelection({ from, to, selected, pictures, deliverables, storage, photoStore }) {
    const valid = m => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
    if (!valid(from) || !valid(to) || from === to) throw new Error('別の月度を選んでください。');
    if (!selected.length && !pictures.length) throw new Error('移す写真か成果物を選んでください。');
    const targets = new Set(selected);
    const moved = [];
    const next = selected.length ? deliverables.map(item => {
      if (item.month !== from || !targets.has(item)) return item;
      const changed = { ...item, month: to };
      moved.push(changed);
      return changed;
    }) : deliverables;
    const conflict = '成果物が変更されています。アプリを開き直して選び直してください。';
    if (moved.length !== selected.length) throw new Error(conflict);
    const original = selected.length && JSON.stringify(deliverables);
    const check = () => {
      if (selected.length && storage.getItem(deliverablesKey) !== original) throw new Error(conflict);
    };
    check();
    let photos = [];
    if (pictures.length) {
      try {
        photos = await photoStore.moveMonth(pictures, from, to);
      } catch {
        throw new Error('写真を移せませんでした。送信状態と端末の空き容量を確認し、選び直してください。');
      }
    }
    if (selected.length) {
      try {
        check();
        storage.setItem(deliverablesKey, JSON.stringify(next));
      } catch (err) {
        if (photos.length) {
          try { await photoStore.moveMonth(photos, to, from); }
          catch { throw new Error('成果物を保存できず、写真を戻せませんでした。両方の月度を確認してください。'); }
        }
        throw new Error(err.message === conflict ? conflict : '移動を取り消しました。端末の空き容量を確認してください。');
      }
    }
    return { deliverables: next, selected: moved, pictures: photos, from, to };
  }

  // A4の実寸で1日分ずつ配置。内訳は同じtbody、合計は最後の日と同じページに置く。
  function paginate(host, source) {
    const first = source.cloneNode(true);
    first.className = 'record-paper';
    host.appendChild(first);
    const pages = [first];
    const table = first.querySelector('table');
    if (!table) return pages;
    const days = Array.from(table.tBodies);
    const total = table.tFoot;
    for (const day of days) day.remove();
    total.remove();
    const next = first.cloneNode(true);
    next.querySelector('h2').append('（続き）');
    next.querySelectorAll('[data-summary]').forEach(el => el.remove());
    let page = first, target = table;
    const fits = () => target.getBoundingClientRect().bottom <=
      page.getBoundingClientRect().bottom - parseFloat(getComputedStyle(page).paddingBottom);
    for (const [i, day] of days.entries()) {
      const last = i === days.length - 1;
      target.appendChild(day);
      if (last) target.appendChild(total);
      if (fits()) continue;
      page = next.cloneNode(true);
      target = page.querySelector('table');
      host.appendChild(page);
      pages.push(page);
      target.appendChild(day);
      if (last) target.appendChild(total);
      if (!fits()) throw new Error('1日分が用紙に収まりません。長い備考を短くしてください。');
    }
    return pages;
  }

  let jobNumber = 0;

  // html2canvasは対象外の写真も含めて文書を複製し、WebKitでは画像の準備を待つ。
  // 用紙を載せたオーバーレイだけを残す。アイコン用の外部CSSも勤務表には不要。
  function ignoreForPaper(element, overlay) {
    return (element.parentNode === document.body && element !== overlay) ||
      element.tagName === 'IMG' || element.tagName === 'LINK';
  }

  // Safariでページを拡大すると、複製先の用紙だけが大きくなり、右端と下端が切れることがある。
  // 実測に差がある場合だけ、複製先の用紙をCSSで指定した幅に戻す。
  function fitClonedPaper(doc) {
    const box = doc.querySelector('.html2pdf__container');
    if (!box || !doc.defaultView) return;
    const width = box.getBoundingClientRect().width;
    const expected = parseFloat(doc.defaultView.getComputedStyle(box).width);
    if (width > 0 && expected > 0 && Math.abs(width - expected) > 1) {
      box.style.zoom = String(expected / width);
    }
  }

  // A4ごとに同じJPEGを確認画面とPDFに使う。閉じた時と時間切れの時は、
  // ライブラリの処理が応答しなくても待機を終え、この作成分の作業領域を片付ける。
  async function makePdf(source, fileName, signal, { onProgress, light = false } = {}) {
    if (signal?.aborted) return;
    if (!root.html2pdf) throw new Error('PDF機能を読み込めません。アプリを開き直してください。');
    const jobId = String(++jobNumber);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-10000px;top:0;pointer-events:none';
    host.setAttribute('aria-hidden', 'true');
    host.setAttribute('data-html2canvas-ignore', '');
    document.body.appendChild(host);
    const jsPDF = { unit: 'mm', format: 'a4', orientation: 'portrait' };
    let stop;
    const stopped = new Promise((_, reject) => { stop = reject; });
    const wait = work => Promise.race([work, stopped]);
    const cancel = () => stop(new Error('PDFの作成を中止しました。'));
    const timer = setTimeout(() => stop(new Error('PDFの作成が20秒以内に完了しませんでした。')), 20000);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      // 画面のスタイル更新を一度待つ。用紙内は端末の標準フォントだけで描画する。
      await wait(new Promise(resolve => setTimeout(resolve, 0)));
      const pages = paginate(host, source);
      const blank = document.createElement('canvas');
      blank.width = blank.height = 8;
      // 0.10.1 の自動判定ではcanvasまでHTML扱いになり、ここでも画面全体が複製される。
      const pdf = await wait(root.html2pdf().set({ jsPDF }).from(blank, 'canvas').toPdf().get('pdf'));
      const images = [];
      for (const [i, page] of pages.entries()) {
        if (signal?.aborted) return;
        onProgress?.(i + 1, pages.length);
        page.dataset.printJob = jobId;
        const footer = document.createElement('div');
        footer.className = 'record-page-number';
        footer.textContent = (i + 1) + ' / ' + pages.length;
        page.appendChild(footer);
        let overlay, canvas;
        try {
          const job = root.html2pdf().set({ jsPDF, margin: 0, pagebreak: { mode: [] },
            html2canvas: { scale: light ? 1.5 : 2, scrollX: 0, scrollY: 0, windowWidth: 900, windowHeight: 1200,
              ignoreElements: element => ignoreForPaper(element, overlay), onclone: fitClonedPaper,
              logging: false } }).from(page).toContainer();
          overlay = await wait(job.get('overlay'));
          // 印刷範囲が元画面のスクロール位置でずれないよう原点を固定。
          Object.assign(overlay.style, { width: '210mm', height: '297mm', right: 'auto', bottom: 'auto' });
          (await wait(job.get('container'))).style.margin = '0';
          canvas = await wait(job.toCanvas().get('canvas'));
          const jpeg = canvas.toDataURL('image/jpeg', light ? 0.88 : 0.94);
          if (!jpeg.startsWith('data:image/jpeg;base64,')) throw new Error('PDF用の画像を作成できませんでした。');
          pdf.addPage('a4', 'portrait');
          pdf.addImage(jpeg, 'JPEG', 0, 0, pdf.internal.pageSize.getWidth(), pdf.internal.pageSize.getHeight(), 'sheet' + i);
          images.push(jpeg);
        } finally {
          if (canvas) canvas.width = canvas.height = 0;
          overlay?.remove();
        }
      }
      pdf.deletePage(1);
      const file = new File([pdf.output('blob')], fileName, { type: 'application/pdf' });
      return { file, images };
    } catch (err) {
      if (signal?.aborted) return;
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      host.remove();
      for (const frame of document.querySelectorAll('iframe.html2canvas-container')) {
        if (frame.contentDocument?.querySelector('[data-print-job="' + jobId + '"]')) frame.remove();
      }
    }
  }

  // 確認画面で開けるFileそのものを読む。送信時にPDFを再生成しない。
  async function payload(report, reviewId, includePdf, file) {
    const data = { action: 'sendMonthly', month: report.month, message: report.message, reviewId, includePdf };
    if (includePdf) {
      if (!file || file.name !== report.fileName || file.type !== 'application/pdf' || !file.size || file.size > maxBytes) {
        throw new Error('勤務記録PDFのファイル名とサイズを確認してください。上限は5MBです。');
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const chunks = [];
      for (let at = 0; at < bytes.length; at += 16384) {
        chunks.push(String.fromCharCode(...bytes.subarray(at, at + 16384)));
      }
      data.base64Data = btoa(chunks.join(''));
    }
    return data;
  }

  const api = { report, getReportPeriod, formatPeriodLabel, monthTitle, minsToHHMM, icons,
    unchanged, moveSelection, deliverablesKey, makePdf, payload, maxBytes };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KintaiMonthly = api;
})(typeof window === 'undefined' ? globalThis : window);
