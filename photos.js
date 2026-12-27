/* 選んだ写真だけを扱う。見返すだけの写真はDBに入れず、通信は呼び出し側で明示する。 */
(function (root) {
  'use strict';

  const DB_NAME = 'kintai_v1_photos';
  const MAX_BYTES = 5000000; // Chatwork APIの1ファイル上限
  const SHORTCUT = '日報の写真';

  function shiftDay(date, n) {
    const d = new Date(date + 'T00:00:00Z');
    if (!Number.isFinite(+d) || d.toISOString().slice(0, 10) !== date) return '';
    return new Date(+d + n * 86400000).toISOString().slice(0, 10);
  }

  function shortcutURL(date) {
    if (!date || !shiftDay(date, 0)) return '';
    return 'shortcuts://run-shortcut?name=' + encodeURIComponent(SHORTCUT) + '&input=text&text=' + date;
  }

  // EXIFが無い場合はファイルの更新日を撮影日とみなさない。
  function captureDate(time, offset) {
    if (!/^\d{4}:\d{2}:\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) return '';
    const day = time.slice(0, 10).replaceAll(':', '-');
    if (!shiftDay(day, 0)) return '';
    if (!/^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(offset)) return day;
    const stamp = Date.parse(day + 'T' + time.slice(11) + offset);
    return new Date(stamp + 9 * 3600000).toISOString().slice(0, 10);
  }

  // JPEG/HEIC/PNGなどの先頭にあるTIFFヘッダーから撮影日時だけを読む。
  // GPSを含む他のIFDは参照しない。タグ欠落や不正なオフセットでも写真自体は選べる。
  function readCaptureDay(buffer) {
    const data = new DataView(buffer, 0, Math.min(buffer.byteLength, 1024 * 1024));
    const end = data.byteLength;
    let tries = 0;
    for (let pos = 0; pos + 8 <= end && tries < 8; pos++) {
      const magic = data.getUint32(pos);
      const le = magic === 0x49492a00;
      if (!le && magic !== 0x4d4d002a) continue;
      tries++;
      const u16 = n => data.getUint16(pos + n, le);
      const u32 = n => data.getUint32(pos + n, le);
      function tag(ifd, id, type) {
        if (ifd < 8 || pos + ifd + 2 > end) return null;
        const count = Math.min(u16(ifd), 512);
        for (let i = 0; i < count; i++) {
          const at = ifd + 2 + i * 12;
          if (pos + at + 12 > end) return null;
          if (u16(at) === id && u16(at + 2) === type) return at;
        }
        return null;
      }
      const pointer = tag(u32(4), 0x8769, 4);
      if (!pointer || u32(pointer + 4) !== 1) continue;
      const exif = u32(pointer + 8);
      const ascii = (id, length) => {
        const at = tag(exif, id, 2);
        if (!at || u32(at + 4) < length) return '';
        const from = pos + u32(at + 8);
        if (from + length > end) return '';
        return String.fromCharCode(...new Uint8Array(buffer, from, length));
      };
      const date = captureDate(ascii(0x9003, 19), ascii(0x9011, 6));
      if (date) return date;
    }
    return '';
  }

  function fitSize(width, height, maxEdge) {
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
  }

  function draw(img, edge, opaque) {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = fitSize(img.naturalWidth, img.naturalHeight, edge);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('写真を処理する空き容量がありません');
    if (opaque) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function encode(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(b => b?.size ? resolve(b) : reject(new Error('写真を変換できませんでした')), type, quality);
    });
  }

  async function withImage(bytes, type, run) {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const img = new Image();
    try {
      await new Promise((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('写真を開けません。JPEGまたはPNGで選び直してください'));
        img.src = url;
      });
      return await run(img);
    } finally {
      img.src = '';
      URL.revokeObjectURL(url);
    }
  }

  async function imageCopy(img, edge, png) {
    const canvas = draw(img, edge, !png);
    try {
      return await encode(canvas, png ? 'image/png' : 'image/jpeg', edge === 3200 ? 0.92 : 0.87);
    } finally {
      canvas.width = 0;
    }
  }

  // 端末の原本は変えない。写真を描き直して撮影場所や機種情報をコピーに持ち込まない。
  async function prepare(file, fallbackDate) {
    const type = file.type.toLowerCase();
    if (!/^image\/(?:jpe?g|png|webp|avif|heic|heif)$/.test(type) &&
        (type || !/\.(?:jpe?g|png|webp|avif|heic|heif)$/i.test(file.name))) {
      throw new Error('写真はJPEG、PNGなどの静止画を選んでください');
    }
    const raw = await file.arrayBuffer();
    const captured = readCaptureDay(raw);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
    const id = Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
    return withImage(raw, type, async img => {
      const canvas = draw(img, 240, true);
      const thumb = canvas.toDataURL('image/jpeg', 0.8);
      canvas.width = 0;
      let png = type === 'image/png' || /\.png$/i.test(file.name);
      let copy;
      for (const edge of [3200, 2560, 2048, 1600]) {
        copy = await imageCopy(img, edge, png);
        if (copy.size <= MAX_BYTES) break;
        png = false;
      }
      if (copy.size > MAX_BYTES) throw new Error('5MB以内に変換できませんでした');
      const item = { id, day: captured || fallbackDate || '', captured: !!captured,
        thumb, size: copy.size, mime: copy.type, status: 'pending' };
      return { item, bytes: await copy.arrayBuffer() };
    });
  }

  // 一覧からは軽いプレビューだけを取得する。本体は写真ごとに取り出す。
  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('items', { keyPath: 'id' });
        // iOSで写真選択時の一時Fileを直接保存しない。独立したArrayBufferにする。
        req.result.createObjectStore('files');
      };
      req.onblocked = () => reject(new Error('ほかの勤怠画面を閉じてください'));
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }

  async function transaction(stores, mode, operation) {
    const db = await openDB();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(stores, mode);
        let result;
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(tx.error || new Error('写真の保存を中断しました'));
        try {
          operation(name => tx.objectStore(name), value => { result = value; });
        } catch (e) {
          tx.abort();
          reject(e);
        }
      });
    } finally {
      db.close();
    }
  }

  function read(store, id) {
    return transaction([store], 'readonly', (get, done) => {
      const req = id === undefined ? get(store).getAll() : get(store).get(id);
      req.onsuccess = () => done(req.result);
    });
  }

  function register(item, bytes) {
    return transaction(['items', 'files'], 'readwrite', (get, done) => {
      const req = get('items').get(item.id);
      req.onsuccess = () => {
        if (req.result) { done(false); return; }
        get('items').add(item);
        get('files').add(bytes, item.id);
        done(true);
      };
    });
  }

  // 複数タブから同じ写真を送らない。削除・再登録した写真や別の送信処理を上書きしない。
  function change(item, patch) {
    return transaction(['items', 'files'], 'readwrite', (get, done) => {
      const req = get('items').get(item.id);
      req.onsuccess = () => {
        const old = req.result;
        if (!old || old.version !== item.version || old.status !== item.status) { done(null); return; }
        if (patch === null) {
          get('items').delete(item.id);
          get('files').delete(item.id);
          done(true);
        } else {
          const next = { ...old, ...patch, version: crypto.randomUUID() };
          get('items').put(next);
          done(next);
        }
      };
    });
  }

  // 共有画面自体は受信を保証しない。本人が到着を確認した分をまとめて反映する。
  function markShared(items) {
    return transaction(['items'], 'readwrite', (get, done) => {
      const records = get('items');
      const sentAt = Date.now();
      items.forEach(item => {
        const req = records.get(item.id);
        req.onsuccess = () => {
          const row = req.result;
          if (!row || row.status !== 'pending' || row.version !== item.version) {
            records.transaction.abort();
            return;
          }
          records.put({ ...row, status: 'sent', sentAt, version: crypto.randomUUID() });
        };
      });
      done(true);
    });
  }

  // 送信中・結果不明の写真は、送信結果が確定するまで移さない。
  function canMove(item, selected = item) {
    return !!item?.version && ['pending', 'sent', 'history'].includes(item.status) &&
      item.id === selected.id && item.version === selected.version &&
      item.month === selected.month && item.status === selected.status;
  }

  // 写真本体には触れず、一覧で選んだ全件の月度だけを1トランザクションで更新する。
  // 送信開始や登録し直しを検出したら、すでに処理した行も含めて取り消す。
  async function moveMonth(items, from, to) {
    const valid = m => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
    if (!valid(from) || !valid(to) || from === to || !items.length ||
        new Set(items.map(p => p.id)).size !== items.length) throw new Error('移動先と写真を確認してください');
    return transaction(['items'], 'readwrite', (get, done) => {
      const records = get('items');
      const moved = [];
      items.forEach(item => {
        const req = records.get(item.id);
        req.onsuccess = () => {
          const row = req.result;
          if (!canMove(row, item) || row.month !== from) {
            records.transaction.abort();
            return;
          }
          const next = { ...row, month: to, version: crypto.randomUUID() };
          records.put(next);
          moved.push(next);
        };
      });
      done(moved);
    });
  }

  const store = { list: () => read('items'), bytes: id => read('files', id), register, change, markShared, moveMonth };

  // 一覧で選び直した登録済み写真も見られるようにする。日付なしの写真を一時的に
  // 表示しただけでは、保存済みの日付や月度、送信状態を更新しない。
  function gallery(items, picked) {
    const saved = new Map(items.map(p => [p.id, p]));
    const review = [], days = new Set();
    for (const choice of picked) {
      const { id, day } = choice.item;
      const row = saved.get(id);
      if (row) {
        if (!row.day) saved.set(id, { ...row, viewDay: day });
        days.add(row.day || day);
      } else if (choice.bytes) {
        review.push(choice);
        days.add(day);
      }
    }
    return { review, registered: [...saved.values()], days: [...days].filter(Boolean).sort() };
  }

  function targetsFor(items, month) {
    const picked = new Set();
    return items.filter(item => {
      if (item.month !== month || item.status !== 'pending' || picked.has(item.id)) return false;
      picked.add(item.id);
      return true;
    });
  }

  // 処理状態を変更しても同じファイル名にする。端末での名前・撮影日・照合用IDは送らない。
  function fileName(item) {
    return 'photo-' + item.code + (item.mime === 'image/png' ? '.png' : '.jpg');
  }

  function checkedBytes(item, bytes) {
    if (!bytes || bytes.byteLength !== item.size || !bytes.byteLength || bytes.byteLength > MAX_BYTES) {
      throw new Error('登録した写真を読み込めません。原本から登録し直してください');
    }
    return new Uint8Array(bytes);
  }

  // Chatworkのモバイル共有は一度に1ファイル。複数枚は1枚ずつ画像と同じ縦横比の
  // ページにする。共有ボタンの操作時には完成済みのFileをそのまま渡す。
  async function makeShareFile(items, signal, db = store) {
    if (!items.length) throw new Error('共有する写真を選んでください');
    const first = items[0];
    if (items.length === 1) {
      const bytes = checkedBytes(first, await db.bytes(first.id));
      return new File([bytes], fileName(first), { type: first.mime });
    }
    if (!root.html2pdf) throw new Error('PDF機能を読み込めません。アプリを開き直してください');
    // 既存の月次レポートと同じライブラリからPDFを作る。日報の画面は取り込まない。
    const blank = document.createElement('canvas');
    blank.width = blank.height = 8;
    const pdf = await root.html2pdf().set({ jsPDF: { unit: 'pt', format: [8, 8] } }).from(blank).toPdf().get('pdf');
    for (const [index, photo] of items.entries()) {
      if (signal.aborted) return null;
      const bytes = checkedBytes(photo, await db.bytes(photo.id));
      await withImage(bytes, photo.mime, async img => {
        const [w, h] = fitSize(img.naturalWidth, img.naturalHeight, 792);
        const jpeg = photo.mime === 'image/jpeg' && Math.max(img.naturalWidth, img.naturalHeight) <= 2048
          ? bytes : new Uint8Array(await (await imageCopy(img, 2048, false)).arrayBuffer());
        pdf.addPage([w, h], w > h ? 'landscape' : 'portrait');
        pdf.addImage(jpeg, 'JPEG', 0, 0, w, h, 'page' + index);
      });
    }
    if (signal.aborted) return null;
    pdf.deletePage(1);
    return new File([pdf.output('blob')], 'photos-' + first.code + '.pdf', { type: 'application/pdf' });
  }

  function filePayload(item, bytes, label) {
    const data = checkedBytes(item, bytes);
    const chunks = [];
    for (let at = 0; at < data.length; at += 16384) {
      chunks.push(String.fromCharCode(...data.subarray(at, at + 16384)));
    }
    return { action: 'uploadFile', base64Data: btoa(chunks.join('')), mimeType: item.mime,
      fileName: fileName(item), message: label };
  }

  // 写真ごとに送信前・後を保存する。応答が無い場合は二重投稿を防ぐため、確認するまで対象から外す。
  async function sendBatch({ items, month, caption, post, onSent, db = store, interval = 700 }) {
    const targets = targetsFor(items, month);
    if (!targets.length) throw new Error('未送信の写真を選んでください');
    for (const [i, photo] of targets.entries()) {
      const number = targets.length > 1 ? '（' + (i + 1) + '/' + targets.length + '）' : '';
      const label = (i === 0 ? caption.trim() : '') + number;
      const upload = filePayload(photo, await db.bytes(photo.id), label);
      const claimed = await db.change(photo, { status: 'sending' });
      if (!claimed) throw new Error('別の画面で変更がありました。写真を確認してください');
      try {
        await post(upload);
      } catch (err) {
        if (!err.rejected) throw new Error('送信結果が分かりません。Chatworkで写真の有無を確認してください');
        await db.change(claimed, { status: 'pending' });
        if (err.code === 'notConfigured') throw new Error('GASのChatwork送信設定がありません。写真は未送信です');
        if (err.code === 'rateLimited') throw new Error('Chatworkの送信回数の上限です。しばらく待ってから送信してください');
        if (err.code === 'invalidFile') throw new Error('写真を読み込めません。元の写真から登録し直してください');
        throw new Error('送信に失敗しました。接続設定と送信先を確認してください');
      }
      const sent = await db.change(claimed, { status: 'sent', sentAt: Date.now() });
      if (!sent) throw new Error('送信結果を保存できません。送信先を確認してください');
      onSent(sent, i + 1);
      if (interval && i + 1 < targets.length) await new Promise(resolve => setTimeout(resolve, interval));
    }
  }

  const api = { DB_NAME, MAX_BYTES, SHORTCUT, shiftDay, shortcutURL, captureDate, readCaptureDay,
    fitSize, prepare, store, gallery, canMove, targetsFor, fileName, makeShareFile, filePayload, sendBatch };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KintaiPhotos = api;
})(typeof window !== 'undefined' ? window : globalThis);
