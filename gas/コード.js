/**
 * 勤務記録アプリ - Google Apps Script
 *
 * スクリプトプロパティ設定:
 *   SPREADSHEET_ID   : 連携するスプレッドシートのID
 *   WORKER_NAME      : シート名に使う名前（例: 山田）
 *   CHATWORK_TOKEN / CHATWORK_ROOM_ID : 打刻用。個別設定のない月次報告・写真にも使用
 *   CHATWORK_PHOTO_TOKEN : 写真・月次報告の個別設定用。宛先は用途ごとに1つだけ指定
 *   CHATWORK_PHOTO_TEST_ROOM_ID : 1名だけのチャットで写真を試すとき
 *   CHATWORK_PHOTO_ROOM_ID : 通常の写真送信先
 *   CHATWORK_MONTHLY_TEST_ROOM_ID : 1名だけのチャットで月次報告を試すとき
 *   CHATWORK_MONTHLY_ROOM_ID : 通常の月次報告の送信先
 *   ACCESS_KEY       : アプリからの読み書きに必要な合言葉（doGet / doPost 共通）
 *   DELETED_DATES    : （自動管理・手で編集しない）アプリで削除した日付の記録。他の端末に削除を伝えるために使う
 *
 * 受け付けるアクション:
 *   doPost: saveRecord / deleteRecord / monthlyStatus / sendMonthly / notify（旧版） / photoStatus / uploadFile / punch
 *   doGet : getRecords / getPunches（打刻ログの取得）
 *
 * シート命名規則: {WORKER_NAME}/{YY}/{MM}
 *   例: 山田/26/03
 *
 * 締め日: 前月26日〜当月25日 を1ヶ月とする
 *
 * デプロイ設定:
 *   実行するユーザー: 自分
 *   アクセスできるユーザー: 全員
 */

// ============================================================
// エントリポイント
// ============================================================


function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    let result;

    const keyError = checkAccessKey(data.key);
    if (keyError) return respond({ status: 'error', message: keyError });

    if      (data.action === 'saveRecord')   { saveRecord(data);                                                        }
    else if (data.action === 'deleteRecord') { deleteRecord(data);                                                       }
    else if (data.action === 'notify')       { return respond(sendMonthlyReport_(data.message));                          }
    else if (data.action === 'monthlyStatus') { return respond(beginMonthlyReview_(data.month));                           }
    else if (data.action === 'sendMonthly')   { return respond(sendMonthlyReport_(data.message, data));                    }
    else if (data.action === 'photoStatus') {
      // 写真を端末から送る前に利用可否だけを返す。接続情報は返さない。
      const settings = chatworkSettings_('PHOTO');
      if (settings) {
        const failure = chatworkRoomError_(settings);
        if (failure) return respond(failure);
      }
      return respond({ status: 'ok', configured: !!settings });
    } else if (data.action === 'uploadFile') {
      return respond(uploadFileToChatwork(data.base64Data, data.fileName, data.mimeType, data.message));
    } else if (data.action === 'punch')      { result = punch(data);                                                     }
    else    { throw new Error('不明なアクション: ' + data.action); }

    // 打刻のときだけ、受信日時を返す
    if (data.action === 'punch') return respond({ status: 'ok', receivedAt: result });
    return respond({ status: 'ok' });

  } catch (err) {
    console.error(err);
    return respond({ status: 'error', message: err.message });
  }
}

function respond(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * 合言葉を検証する。問題なければ null、拒否ならエラーメッセージを返す
 * @param {string} providedKey リクエストに付いてきた合言葉
 */
function checkAccessKey(providedKey) {
  const expectedKey = PropertiesService.getScriptProperties().getProperty('ACCESS_KEY');
  if (!expectedKey) return 'スクリプトプロパティ ACCESS_KEY が未設定です';
  if (typeof providedKey !== 'string' || providedKey !== expectedKey) return '合言葉が違います';
  return null;
}

// ============================================================
// スプレッドシート取得
// ============================================================

function getSpreadsheet() {
  const props = PropertiesService.getScriptProperties();
  const id    = props.getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('スクリプトプロパティ SPREADSHEET_ID が未設定です');
  return SpreadsheetApp.openById(id);
}

// ============================================================
// 打刻の通知。写真・月次報告の設定を変更しても打刻の投稿先は変えない。
// ============================================================

function sendChatwork(message) {
  const props  = PropertiesService.getScriptProperties();
  const token  = props.getProperty('CHATWORK_TOKEN');
  const roomId = props.getProperty('CHATWORK_ROOM_ID');
  if (!token || !roomId) {
    console.warn('Chatwork トークンまたはルームIDが未設定です');
    return;
  }
  UrlFetchApp.fetch(`https://api.chatwork.com/v2/rooms/${roomId}/messages`, {
    method:  'post',
    headers: { 'X-ChatWorkToken': token },
    payload: { body: message },
  });
}

// ============================================================
// 写真と月次報告。用途はサーバー側で固定し、リクエストの宛先は使わない。
// ============================================================

function chatworkSettings_(kind) {
  const props = PropertiesService.getScriptProperties();
  const prefix = 'CHATWORK_' + kind;
  const trial = props.getProperty(prefix + '_TEST_ROOM_ID');
  const normal = props.getProperty(prefix + '_ROOM_ID');
  // 専用設定が途中でも旧送信先には戻さない。試験用と通常用が両方ある場合も停止。
  if (trial != null && normal != null) return null;
  const dedicated = trial != null || normal != null;
  const shared = props.getProperty('CHATWORK_PHOTO_TOKEN');
  if (kind === 'PHOTO' && shared != null && !dedicated) return null;
  const token = ((dedicated ? shared : props.getProperty('CHATWORK_TOKEN')) || '').trim();
  const roomId = ((dedicated ? trial ?? normal : props.getProperty('CHATWORK_ROOM_ID')) || '').trim();
  return token && /^[1-9]\d*$/.test(roomId) ? { token, roomId, trial: trial != null } : null;
}

function chatworkRoomStatus_(settings) {
  if (!settings) return 'notConfigured';
  if (!settings.trial) return 'ready';
  try {
    const response = UrlFetchApp.fetch(`https://api.chatwork.com/v2/rooms/${settings.roomId}/members`, {
      method: 'get',
      headers: { 'X-ChatWorkToken': settings.token },
      muteHttpExceptions: true,
      followRedirects: false,
    });
    const code = response.getResponseCode();
    if (code === 429) return 'rateLimited';
    if (code === 401) return 'unauthorized';
    if (code === 403) return 'forbidden';
    if (code !== 200) return 'unavailable';
    const members = JSON.parse(response.getContentText());
    if (!Array.isArray(members) || members.length !== 1) return 'notSingleMember';
    const member = members[0];
    return member && typeof member === 'object' && !Array.isArray(member) ? 'ready' : 'unavailable';
  } catch (err) {
    return 'unavailable';
  }
}

function chatworkRoomError_(settings) {
  const status = chatworkRoomStatus_(settings);
  if (status === 'ready') return null;
  if (status === 'rateLimited') return { status: 'error', code: 'rateLimited', message: '時間をおいて送信してください' };
  return { status: 'error', code: 'rejected', message: 'テスト用チャットの参加者が1名か確認できないため送信を中止しました' };
}

// エディタからの接続確認専用。投稿せず、設定値・応答本文は出力しない。
function checkPhotoTestRoom() {
  const settings = chatworkSettings_('PHOTO');
  console.log('写真テスト接続 ' + (settings && !settings.trial ? 'notTrial' : chatworkRoomStatus_(settings)));
}

function checkMonthlyTestRoom() {
  const settings = chatworkSettings_('MONTHLY');
  console.log('月報テスト接続 ' + (settings && !settings.trial ? 'notTrial' : chatworkRoomStatus_(settings)));
}

// 確認中は送信先の種別だけを表示する。本文・PDFは預からず、月度と宛先だけを一時的に照合する。
function monthlyDestination_(month, settings) {
  return JSON.stringify([month, settings.trial, settings.roomId]);
}

function beginMonthlyReview_(month) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return { status: 'error', code: 'invalidMonth', message: '月度を選び直してください' };
  }
  const settings = chatworkSettings_('MONTHLY');
  if (!settings) return { status: 'error', code: 'notConfigured', message: '月次報告のChatwork送信設定を確認してください' };
  const failure = chatworkRoomError_(settings);
  if (failure) return failure;
  const reviewId = Utilities.getUuid();
  CacheService.getScriptCache().put('monthly:' + reviewId, monthlyDestination_(month, settings), 21600);
  return { status: 'ok', trial: settings.trial, reviewId };
}

// 同じ確認画面からの二重送信を止める。通信中は他の処理のロックを持たない。
function takeMonthlyReview_(data, settings) {
  if (typeof data.reviewId !== 'string' || !/^[a-f0-9-]{36}$/i.test(data.reviewId)) return false;
  const key = 'monthly:' + data.reviewId;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return false;
  try {
    const cache = CacheService.getScriptCache();
    if (cache.get(key) !== monthlyDestination_(data.month, settings)) return false;
    cache.remove(key);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function monthlyPdfBytes_(data) {
  const encoded = data.base64Data;
  if (typeof encoded !== 'string' || encoded.length > 6666668 || encoded.length % 4 !== 0 ||
      !encoded.startsWith('JVBERi0') || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  try {
    const bytes = Utilities.base64Decode(encoded);
    if (bytes.length < 16 || bytes.length > 5000000 ||
        !/^%PDF-\d\.\d/.test(String.fromCharCode(...bytes.slice(0, 8))) ||
        !/%%EOF\s*$/.test(String.fromCharCode(...bytes.slice(-16)))) return null;
    return bytes;
  } catch (err) {
    return null;
  }
}

// UrlFetchAppの自動組み立てでは日本語ファイル名が「????」になる。
// ファイル名と本文をUTF-8で組み立て、PDFのバイト列をそのまま挟む。
function monthlyMultipart_(month, message, bytes) {
  const boundary = 'kintai-' + Utilities.getUuid();
  const header = '--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="message"\r\n' +
    'Content-Type: text/plain; charset=UTF-8\r\n\r\n' + message + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="file"; filename="勤務記録_' + month + '.pdf"\r\n' +
    'Content-Type: application/pdf\r\n\r\n';
  const start = Utilities.newBlob(header).getBytes();
  const end = Utilities.newBlob('\r\n--' + boundary + '--\r\n').getBytes();
  const payload = start.concat(bytes, end);
  if (payload.length !== start.length + bytes.length + end.length) throw new Error('PDFの添付に失敗しました');
  return { contentType: 'multipart/form-data; boundary=' + boundary, payload };
}

// 旧版のnotifyだけは本文のみ。新版は確認した月度と宛先に対し、添付の有無にかかわらず1投稿。
function sendMonthlyReport_(message, review) {
  if (typeof message !== 'string' || !message.trim() || Array.from(message).length > 65535) {
    return { status: 'error', code: 'invalidMessage', message: '月次報告は1〜65,535文字で入力してください' };
  }
  const settings = chatworkSettings_('MONTHLY');
  if (!settings) {
    return { status: 'error', code: 'notConfigured', message: '月次報告のChatwork送信設定を確認してください' };
  }
  let attachment;
  if (review) {
    if (!takeMonthlyReview_(review, settings)) {
      return { status: 'error', code: 'expired', message: '送信先または確認状態が変わりました。送信済みでないか確認し、画面を開き直してください' };
    }
    if (review.includePdf === true) {
      const bytes = monthlyPdfBytes_(review);
      if (bytes) attachment = monthlyMultipart_(review.month, message, bytes);
    }
    if (!attachment && (review.includePdf !== false || review.base64Data !== undefined)) {
      return { status: 'error', code: 'invalidFile', message: '勤務記録PDFを読み込めません。上限は5MBです' };
    }
  }
  const failure = chatworkRoomError_(settings);
  if (failure) return failure;
  try {
    const endpoint = attachment ? 'files' : 'messages';
    const response = UrlFetchApp.fetch(`https://api.chatwork.com/v2/rooms/${settings.roomId}/${endpoint}`, {
      method: 'post',
      headers: { 'X-ChatWorkToken': settings.token },
      ...(attachment || { payload: { body: message } }),
      muteHttpExceptions: true,
      followRedirects: false,
    });
    const code = response.getResponseCode();
    if (code === 200) {
      const result = JSON.parse(response.getContentText());
      const id = attachment ? result.file_id : result.message_id;
      if ((typeof id === 'string' || typeof id === 'number') && /^[1-9]\d*$/.test(String(id))) {
        return attachment ? { status: 'ok', posted: true, uploaded: true } : { status: 'ok', posted: true };
      }
    }
    if (code === 429) return { status: 'error', code: 'rateLimited', message: '時間をおいて送信してください' };
    if (code >= 400 && code < 500 && code !== 408) {
      return { status: 'error', code: 'rejected', message: 'Chatworkが月次報告を受け付けませんでした' };
    }
  } catch (err) {
    // 投稿済みの可能性がある。応答本文や例外は表示せず、自動再送もしない。
  }
  return { status: 'unknown', message: '再送の前にChatworkで月次報告の有無を確認してください' };
}

function uploadFileToChatwork(base64Data, fileName, mimeType, message) {
  // 送信先はサーバーの設定のみ。アプリからルームIDを指定させない。
  const settings = chatworkSettings_('PHOTO');
  if (!settings) {
    return { status: 'error', code: 'notConfigured', message: 'Chatworkの送信設定がありません' };
  }
  const { token, roomId } = settings;
  let payload;
  try {
    const decoded = Utilities.base64Decode(base64Data);
    if (!decoded.length || decoded.length > 5000000) throw new Error();
    payload = { file: Utilities.newBlob(decoded, mimeType, fileName) };
    if (message) payload.message = message;
  } catch (err) {
    return { status: 'error', code: 'invalidFile', message: 'ファイルを読み込めません。上限は5MBです' };
  }

  // 最初の確認後や連続送信中に参加者が増えた場合も、次の写真を送らない。
  const failure = chatworkRoomError_(settings);
  if (failure) return failure;

  // HTTP 200 のときだけ受け付け済みとする。APIの応答本文や例外には接続先などが
  // 含まれ得るため、画面やログには出さない。成否不明のときは再投稿の前に確認する。
  try {
    const response = UrlFetchApp.fetch(`https://api.chatwork.com/v2/rooms/${roomId}/files`, {
      method: 'post',
      headers: { 'X-ChatWorkToken': token },
      payload,
      muteHttpExceptions: true,
      followRedirects: false,
    });
    const code = response.getResponseCode();
    if (code === 200) return { status: 'ok', uploaded: true };
    if (code === 429) return { status: 'error', code: 'rateLimited', message: 'しばらく待ってから送信してください' };
    if (code >= 400 && code < 500 && code !== 408) {
      return { status: 'error', code: 'rejected', message: 'Chatworkがファイルを受け付けませんでした' };
    }
  } catch (err) {
    // 通信断の場合も、Chatworkで受け付けられている可能性がある。
  }
  return { status: 'unknown', message: 'Chatworkで写真の有無を確認してください' };
}

// ============================================================
// シート名・期間の計算
// ============================================================

/**
 * 日付文字列からシート名を返す
 * 締め日ルール: 26日以降は「翌月」扱い
 * 例) 2026-03-18 → 山田/26/03
 *     2026-03-26 → 山田/26/04
 */
function getSheetName(dateStr) {
  const workerName = PropertiesService.getScriptProperties().getProperty('WORKER_NAME') || '名無し';
  const d = new Date(dateStr + 'T00:00:00');
  let year  = d.getFullYear();
  let month = d.getMonth() + 1;

  if (d.getDate() >= 26) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }

  const yy = String(year).slice(-2);
  const mm  = String(month).padStart(2, '0');
  return `${workerName}/${yy}/${mm}`;
}

/**
 * シートが対象とする期間（前月26日〜当月25日）を返す
 */
function getPeriod(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  let year  = d.getFullYear();
  let month = d.getMonth() + 1;

  if (d.getDate() >= 26) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }

  let startYear  = year;
  let startMonth = month - 1;
  if (startMonth < 1) { startMonth = 12; startYear -= 1; }

  const start = new Date(startYear, startMonth - 1, 26);
  const end   = new Date(year,      month - 1,      25);

  return { start, end };
}

// ============================================================
// シート取得 / 初期構築
// ============================================================

function getOrCreateSheet(sheetName, start, end) {
  const ss    = getSpreadsheet();
  let   sheet = ss.getSheetByName(sheetName);

  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    setupSheet(sheet, start, end);
  }

  return sheet;
}

/**
 * 日本の祝日を Google カレンダーから取得
 */
function getHolidays(start, end) {
  try {
    const cal     = CalendarApp.getCalendarById('ja.japanese#holiday@group.v.calendar.google.com');
    if (!cal) return [];
    const nextDay = new Date(end.getTime() + 86400000);
    return cal.getEvents(start, nextDay).map(ev => {
      const d = ev.getStartTime();
      return Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy-MM-dd');
    });
  } catch (e) {
    console.warn('祝日取得失敗:', e);
    return [];
  }
}

/**
 * シートの初期設定
 * - 1行目: タイトル
 * - 2行目: ヘッダー
 * - 3〜33行目: 日付行（前月26日〜当月25日）
 * - 35行目: 合計行
 */
function setupSheet(sheet, start, end) {
  const headers   = ['日付', '区分', '始業', '終業', '休憩', '実働時間', 'みなし時間', '時間外', '場所', '備考'];
  const COL_COUNT = headers.length; // 10

  // ---- 1行目: タイトル ----
  const titleCell = sheet.getRange(1, 1, 1, COL_COUNT);
  titleCell.merge();
  titleCell.setValue(sheet.getName() + ' 勤務記録');
  titleCell.setFontWeight('bold')
           .setHorizontalAlignment('center')
           .setBackground('#4A86E8')
           .setFontColor('#FFFFFF')
           .setFontSize(12);

  // ---- 2行目: ヘッダー ----
  const headerRange = sheet.getRange(2, 1, 1, COL_COUNT);
  headerRange.setValues([headers]);
  headerRange.setBackground('#CFE2F3')
             .setFontWeight('bold')
             .setHorizontalAlignment('center');

  // ---- 祝日一覧 ----
  const holidays = getHolidays(start, end);

  // ---- 3〜33行目: 日付行 ----
  let row = 3;
  const cur = new Date(start);
  while (cur <= end && row <= 33) {
    const dateStr   = Utilities.formatDate(cur, 'Asia/Tokyo', 'yyyy-MM-dd');
    const dayOfWeek = cur.getDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    const isHoliday = holidays.includes(dateStr);

    sheet.getRange(row, 1).setValue(cur.getDate()); // A列: 日のみ数値

    if (isWeekend || isHoliday) {
      sheet.getRange(row, 1, 1, COL_COUNT).setBackground('#FF9900');
    }

    cur.setDate(cur.getDate() + 1);
    row++;
  }

  // ---- 35行目: 合計行 ----
  const sumRow = sheet.getRange(35, 1, 1, COL_COUNT);
  sumRow.setBackground('#CFE2F3').setFontWeight('bold');
  sheet.getRange(35, 1).setValue('合計');
  sheet.getRange(35, 6).setFormula('=SUM(F3:F33)'); // 実働時間
  sheet.getRange(35, 7).setFormula('=SUM(G3:G33)'); // みなし時間
  sheet.getRange(35, 8).setFormula('=SUM(H3:H33)'); // 時間外
  sheet.getRange(35, 6, 1, 3).setNumberFormat('[h]:mm'); // 24時間超え対応

  // ---- 列幅 ----
  sheet.setColumnWidth(1,  55);
  sheet.setColumnWidth(2,  75);
  sheet.setColumnWidth(3,  65);
  sheet.setColumnWidth(4,  65);
  sheet.setColumnWidth(5,  65);
  sheet.setColumnWidth(6,  80);
  sheet.setColumnWidth(7,  90);
  sheet.setColumnWidth(8,  70);
  sheet.setColumnWidth(9,  80);
  sheet.setColumnWidth(10, 220);

  // ---- 枠線（2〜35行目） ----
  sheet.getRange(2, 1, 34, COL_COUNT)
       .setBorder(true, true, true, true, true, true,
                  '#CCCCCC', SpreadsheetApp.BorderStyle.SOLID);

  // ---- 行の高さ ----
  sheet.setRowHeight(1, 30);
  sheet.setRowHeight(2, 24);
}

// ============================================================
// 行の検索
// ============================================================

/**
 * A列の日付（日のみ数値）と突き合わせて行番号を返す
 * 見つからない場合は -1
 */
function findRowByDate(sheet, dateStr) {
  const d      = new Date(dateStr + 'T00:00:00');
  const day    = d.getDate();
  const values = sheet.getRange(3, 1, 31, 1).getValues();
  for (let i = 0; i < values.length; i++) {
    if (values[i][0] === day) return i + 3;
  }
  return -1;
}

// ============================================================
// 時間変換ユーティリティ
// ============================================================

/** "HH:MM" → スプレッドシートのtime値（1 = 24時間） */
function timeStrToFraction(timeStr) {
  if (!timeStr) return '';
  const parts = timeStr.split(':');
  if (parts.length < 2) return '';
  return (parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10)) / 1440;
}

/** 分 → スプレッドシートのtime値 */
function minsToFraction(mins) {
  if (!mins || isNaN(mins)) return 0;
  return mins / 1440;
}

// ============================================================
// doPost ハンドラ実装
// ============================================================

/**
 * 記録の保存（新規・更新共通）
 */
function saveRecord(data) {
  const { start, end } = getPeriod(data.date);
  const sheetName      = getSheetName(data.date);
  const sheet          = getOrCreateSheet(sheetName, start, end);

  const row = findRowByDate(sheet, data.date);
  if (row < 0) {
    throw new Error('日付 ' + data.date + ' に対応する行が見つかりません（シート: ' + sheetName + '）');
  }

  sheet.getRange(row, 2).setValue(data.category || '');                                          // B: 区分
  sheet.getRange(row, 3).setValue(timeStrToFraction(data.startTime));                           // C: 始業
  sheet.getRange(row, 4).setValue(timeStrToFraction(data.endTime));                             // D: 終業
  sheet.getRange(row, 5).setValue(timeStrToFraction(data.breakTime));                           // E: 休憩
  sheet.getRange(row, 6).setValue(minsToFraction(data.actualMins));                             // F: 実働時間
  sheet.getRange(row, 7).setValue(minsToFraction(data.deemedMins));                             // G: みなし時間
  sheet.getRange(row, 8).setValue(timeStrToFraction(data.overtime));                            // H: 時間外
  sheet.getRange(row, 9).setValue(data.location || (data.isRemote ? 'リモート' : '出社'));      // I: 場所
  sheet.getRange(row, 10).setValue(data.notes || '');                                           // J: 備考

  // 時間列フォーマット
  sheet.getRange(row, 3, 1, 3).setNumberFormat('h:mm'); // C〜E
  sheet.getRange(row, 6, 1, 3).setNumberFormat('h:mm'); // F〜H

  // 年休・欠勤は時間列クリア
  if (data.category === '年休' || data.category === '欠勤') {
    sheet.getRange(row, 3, 1, 6).clearContent(); // C〜H
  }

  // 削除済みの日付に入力し直した場合は、削除記録を取り消す
  if (getDeletedDates()[data.date]) {
    updateDeletedDates(map => { delete map[data.date]; return map; });
  }
}

/**
 * 記録の削除（B〜K列クリア、A列の日付は保持）
 */
function deleteRecord(data) {
  // 他の端末に削除を伝えるため、行の有無にかかわらず削除した日付を記録する
  updateDeletedDates(map => { map[data.date] = Date.now(); return map; });

  const sheetName = getSheetName(data.date);
  const sheet     = getSpreadsheet().getSheetByName(sheetName);
  if (!sheet) return;

  const row = findRowByDate(sheet, data.date);
  if (row < 0) return;

  sheet.getRange(row, 2, 1, 9).clearContent(); // B〜J列
}

// ============================================================
// 削除した日付の記録（スクリプトプロパティ DELETED_DATES）
// ============================================================

/** { 'YYYY-MM-DD': 削除時刻(ms) } */
function getDeletedDates() {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty('DELETED_DATES') || '{}');
  } catch (err) {
    return {};
  }
}

/** 同時に書き換えて記録が消えないようロックを取って更新する。400日より古い記録は捨てる */
function updateDeletedDates(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const map    = fn(getDeletedDates());
    const cutoff = Date.now() - 400 * 24 * 60 * 60 * 1000;
    Object.keys(map).forEach(d => { if (map[d] < cutoff) delete map[d]; });
    PropertiesService.getScriptProperties().setProperty('DELETED_DATES', JSON.stringify(map));
  } finally {
    lock.releaseLock();
  }
}

// ============================================================
// 読み出し（アプリへの復元用）
// ============================================================

/**
 * GET エントリポイント
 *
 * 例) {デプロイURL}?action=getRecords&key=合言葉
 *     {デプロイURL}?action=getRecords&key=合言葉&month=2026-08
 *
 * スクリプトプロパティ ACCESS_KEY と一致しない場合は拒否する。
 */
function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    const keyError = checkAccessKey(params.key);
    if (keyError) return respond({ status: 'error', message: keyError });

    const action = params.action || 'getRecords';
    if (action === 'getRecords') {
      return respond({ status: 'ok', entries: getRecords(params.month), deleted: Object.keys(getDeletedDates()) });
    }
    if (action === 'getPunches') return respond({ status: 'ok', punches: getPunches(params.month) });
    throw new Error('不明なアクション: ' + action);

  } catch (err) {
    console.error(err);
    return respond({ status: 'error', message: err.message });
  }
}

/**
 * 記録を取得する
 * @param {string} [month] 'YYYY-MM'（○月度）。省略時は全シート。
 */
function getRecords(month) {
  const ss         = getSpreadsheet();
  const workerName = PropertiesService.getScriptProperties().getProperty('WORKER_NAME') || '名無し';

  let sheets;
  if (month) {
    const parts = String(month).split('-');
    const name  = `${workerName}/${String(parts[0]).slice(-2)}/${zeroPad(parts[1])}`;
    const sh    = ss.getSheetByName(name);
    sheets = sh ? [sh] : [];
  } else {
    sheets = ss.getSheets().filter(s => s.getName().indexOf(workerName + '/') === 0);
  }

  const out = [];
  sheets.forEach(sh => readSheetRecords(sh).forEach(r => out.push(r)));
  out.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return out;
}

/**
 * 1シート分を読み取ってアプリの entry 形式に変換する
 * シート構成: 3〜33行目が日付行、A列=日のみ、B〜J列=区分〜備考
 */
function readSheetRecords(sheet) {
  const parts = sheet.getName().split('/');
  const yy = parseInt(parts[parts.length - 2], 10);
  const mm = parseInt(parts[parts.length - 1], 10);
  if (isNaN(yy) || isNaN(mm)) return [];

  const days = sheet.getRange(3, 1, 31, 1).getValues();          // A列
  const disp = sheet.getRange(3, 2, 31, 9).getDisplayValues();   // B〜J列

  const out = [];
  for (let i = 0; i < days.length; i++) {
    const day = Number(days[i][0]);
    if (!day) continue;

    const row      = disp[i];
    const category = String(row[0] || '').trim();
    if (!category) continue;   // 区分が空の行は未入力とみなす

    // ○月度 + 日 → 実際の日付（26日以降は前月）
    let y = 2000 + yy, m = mm;
    if (day >= 26) { m -= 1; if (m < 1) { m = 12; y -= 1; } }

    out.push({
      date:       `${y}-${zeroPad(m)}-${zeroPad(day)}`,
      category:   category,
      startTime:  normalizeTime(row[1]),
      endTime:    normalizeTime(row[2]),
      breakTime:  normalizeTime(row[3]) || '00:00',
      actualMins: hhmmToMins(row[4]),
      deemedMins: hhmmToMins(row[5]),
      overtime:   normalizeTime(row[6]) || '00:00',
      location:   String(row[7] || '').trim(),
      notes:      String(row[8] || '').trim(),
    });
  }
  return out;
}

// ============================================================
// 打刻ログ（追加だけ・消さない）
// ============================================================

const PUNCH_SHEET_NAME = '打刻ログ';
const PUNCH_HEADER     = ['受信日時', '端末の時刻', '日付', '種別', '場所', '送り元'];
const PUNCH_TYPE_LABEL   = { start: '開始', end: '終了', arrive: '到着', leave: '出発' };
const PUNCH_SOURCE_LABEL = { app: 'アプリ', shortcut: 'ショートカット' };

/**
 * 打刻を打刻ログへ1行追加し、message があれば Chatwork に投稿する
 * @return {string} 受信日時（'yyyy-MM-dd HH:mm:ss'、日本時間）
 */
function punch(data) {
  const type = data.type;
  if (!Object.prototype.hasOwnProperty.call(PUNCH_TYPE_LABEL, type)) {
    throw new Error('不明な打刻の種別: ' + type);
  }
  const source = data.source || 'shortcut';
  if (!Object.prototype.hasOwnProperty.call(PUNCH_SOURCE_LABEL, source)) {
    throw new Error('不明な打刻の送り元: ' + source);
  }

  const now        = new Date();
  const receivedAt = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
  const date = (typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date))
    ? data.date
    : Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd');
  const clientTime = typeof data.clientTime === 'string' ? data.clientTime : '';
  const location   = ['リモート', '出社', '混在'].indexOf(data.location) >= 0 ? data.location : '';

  const row = [receivedAt, clientTime, date, PUNCH_TYPE_LABEL[type], location, PUNCH_SOURCE_LABEL[source]];

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = getSpreadsheet();
    let sheet = ss.getSheetByName(PUNCH_SHEET_NAME);
    if (!sheet) {
      sheet = ss.insertSheet(PUNCH_SHEET_NAME);
      sheet.getRange(1, 1, 1, PUNCH_HEADER.length).setValues([PUNCH_HEADER]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
    const target = sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length);
    target.setNumberFormat('@');   // 日付・時刻に自動変換させず、文字列のまま残す
    target.setValues([row]);
  } finally {
    lock.releaseLock();
  }

  // 先にログへ残してから Chatwork へ投稿する
  if (typeof data.message === 'string' && data.message) sendChatwork(data.message);

  return receivedAt;
}

/**
 * 打刻ログを取得する
 * @param {string} month 'YYYY-MM'（○月度。前月26日〜当月25日）
 */
function getPunches(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!m) throw new Error('month は YYYY-MM で指定してください');
  const year = parseInt(m[1], 10), mon = parseInt(m[2], 10);
  if (mon < 1 || mon > 12) throw new Error('month は YYYY-MM で指定してください');

  let py = year, pm = mon - 1;
  if (pm < 1) { pm = 12; py -= 1; }
  const start = `${py}-${zeroPad(pm)}-26`;
  const end   = `${year}-${zeroPad(mon)}-25`;

  const sheet = getSpreadsheet().getSheetByName(PUNCH_SHEET_NAME);
  if (!sheet) return [];
  const last = sheet.getLastRow();
  if (last < 2) return [];

  const typeCode   = {}; Object.keys(PUNCH_TYPE_LABEL).forEach(k => { typeCode[PUNCH_TYPE_LABEL[k]] = k; });
  const sourceCode = {}; Object.keys(PUNCH_SOURCE_LABEL).forEach(k => { sourceCode[PUNCH_SOURCE_LABEL[k]] = k; });

  // セルが日付型に変わっていても読めるよう、文字列に直す
  const text = (v, fmt) => v instanceof Date ? Utilities.formatDate(v, 'Asia/Tokyo', fmt) : String(v == null ? '' : v);

  const out = [];
  sheet.getRange(2, 1, last - 1, PUNCH_HEADER.length).getValues().forEach(r => {
    const date = text(r[2], 'yyyy-MM-dd');
    if (date < start || date > end) return;
    const type = String(r[3]), source = String(r[5]);
    out.push({
      receivedAt: text(r[0], 'yyyy-MM-dd HH:mm:ss'),
      clientTime: text(r[1], "yyyy-MM-dd'T'HH:mm:ssXXX"),
      date:       date,
      type:       typeCode[type] || type,
      location:   String(r[4]),
      source:     sourceCode[source] || source,
    });
  });
  return out;
}

function zeroPad(n) {
  return String(n).padStart(2, '0');
}

/** 表示値 "9:00" → "09:00"（空や不正値は ''） */
function normalizeTime(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  const p = s.split(':');
  if (p.length < 2) return '';
  const h = parseInt(p[0], 10), m = parseInt(p[1], 10);
  if (isNaN(h) || isNaN(m)) return '';
  return zeroPad(h) + ':' + zeroPad(m);
}

/** 表示値 "7:30" → 450（分） */
function hhmmToMins(v) {
  const s = String(v || '').trim();
  if (!s) return 0;
  const p = s.split(':');
  if (p.length < 2) return 0;
  const h = parseInt(p[0], 10), m = parseInt(p[1], 10);
  if (isNaN(h) || isNaN(m)) return 0;
  return h * 60 + m;
}
