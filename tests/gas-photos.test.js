// 手元のGASコードを架空の設定と通信先で動かし、写真と月次報告の宛先・結果を確認する。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const photos = require('../photos.js');
const Monthly = require('../monthly.js');
const { randomUUID } = require('node:crypto');
const code = readFileSync(join(__dirname, '..', 'gas', 'コード.js'), 'utf8');
const photo = { action: 'uploadFile', key: 'mock', fileName: 'sample.jpg', mimeType: 'image/jpeg',
  base64Data: 'AQID', message: '架空の画像' };

const trial = { CHATWORK_PHOTO_TOKEN: 'mockPhoto', CHATWORK_PHOTO_TEST_ROOM_ID: '456' };
const monthly = { ...trial, CHATWORK_MONTHLY_TEST_ROOM_ID: '789' };
const report = { action: 'notify', message: '【架空の月次報告】\n[成果物]\n動画と説明\nhttps://example.invalid/a?x=1&y=2' };

function app({ missing, result = 200, oversized = false, props = {}, members = () => [{}], locked = false,
  fileCode = result, fileBody = '{"file_id":234}',
  messageCode = result, messageBody = '{"message_id":"123"}' } = {}) {
  const calls = [], logs = [];
  const cache = new Map();
  const settings = { ACCESS_KEY: 'mock', CHATWORK_TOKEN: 'mock', CHATWORK_ROOM_ID: '123', ...props };
  const sandbox = vm.createContext({
    console: { log: e => logs.push(e), error: e => logs.push(e), warn: e => logs.push(e) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: name => name === missing ? '  ' : settings[name] ?? null,
    }) },
    CacheService: { getScriptCache: () => ({
      get: k => cache.get(k), put: (k, v) => cache.set(k, v), remove: k => cache.delete(k),
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !locked, releaseLock() {} }) },
    Utilities: {
      getUuid: randomUUID,
      base64Decode: s => oversized ? { length: 5000001 } : [...Buffer.from(s, 'base64')],
      newBlob: (bytes, type, name) => typeof bytes === 'string'
        ? { getBytes: () => Array.from(new Int8Array(Buffer.from(bytes, 'utf8'))) }
        : { bytes: [...bytes], type, name },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: body => ({ setMimeType: () => JSON.parse(body) }),
    },
    UrlFetchApp: { fetch(url, options) {
      calls.push({ url, options });
      if (result === 'timeout') throw new Error('private detail');
      if (url.endsWith('/members')) {
        return { getResponseCode: () => result, getContentText: () => JSON.stringify(members()) };
      }
      if (url.endsWith('/messages')) {
        if (messageCode === 'timeout') throw new Error('private detail');
        return { getResponseCode: () => messageCode, getContentText: () => messageBody };
      }
      if (fileCode === 'timeout') throw new Error('private detail');
      return { getResponseCode: () => fileCode, getContentText: () => fileBody };
    } },
  });
  vm.runInContext(code, sandbox);
  return {
    calls, logs, cache, settings, check: () => sandbox.checkPhotoTestRoom(), checkMonthly: () => sandbox.checkMonthlyTestRoom(),
    punchMessage: message => sandbox.sendChatwork(message),
    post: data => sandbox.doPost({ postData: { contents: JSON.stringify({ key: 'mock', ...data }) } }),
    send: patch => sandbox.doPost({ postData: { contents: JSON.stringify({ ...photo, ...patch }) } }),
  };
}

test('月次報告の接続確認では投稿しない。写真・打刻とは別のテスト先だけに本文を1通送る', () => {
  const gas = app({ props: monthly });
  gas.checkMonthly();
  assert.deepEqual(gas.logs, ['月報テスト接続 ready']);
  assert.deepEqual(gas.calls.map(c => c.options.method), ['get']);
  assert.deepEqual(gas.send({ ...report, roomId: '999', trial: false }), { status: 'ok', posted: true });
  assert.equal(gas.send().uploaded, true);
  gas.punchMessage('打刻例');
  assert.deepEqual(gas.calls.map(c => c.url.split('/rooms/')[1]),
    ['789/members', '789/members', '789/messages', '456/members', '456/files', '123/messages']);
  const post = gas.calls[2].options;
  assert.equal(post.method, 'post');
  assert.equal(post.followRedirects, false);
  assert.equal(post.muteHttpExceptions, true);
  assert.deepEqual(Object.keys(post.payload), ['body']);
  assert.equal(post.payload.body, report.message);
  assert.equal(post.headers['X-ChatWorkToken'], 'mockPhoto');
  assert.equal(gas.calls[5].options.headers['X-ChatWorkToken'], 'mock');
});

test('月次報告の未設定、二重指定、無効な宛先、認証・本文の不備は送信前に止める', () => {
  for (const props of [
    { ...trial, CHATWORK_TOKEN: null }, { CHATWORK_ROOM_ID: null }, { ...monthly, CHATWORK_PHOTO_TOKEN: null },
    { ...monthly, CHATWORK_MONTHLY_TEST_ROOM_ID: '' }, { ...monthly, CHATWORK_MONTHLY_TEST_ROOM_ID: '789/other' },
    { ...monthly, CHATWORK_MONTHLY_ROOM_ID: '123' }, { ...monthly, CHATWORK_MONTHLY_ROOM_ID: '' },
  ]) {
    const gas = app({ props });
    assert.equal(gas.send(report).code, 'notConfigured');
    assert.equal(gas.calls.length, 0);
  }
  const gas = app({ props: monthly });
  assert.equal(gas.send({ ...report, key: '' }).status, 'error');
  for (const message of [null, ' ', 123, 'あ'.repeat(65536)]) {
    assert.equal(gas.send({ ...report, message }).code, 'invalidMessage');
  }
  assert.equal(gas.calls.length, 0);
});

test('月次報告のテスト先が1人と確認できない、または認証が切れた場合は投稿しない', () => {
  for (const options of [{ members: () => [{}, {}] }, { members: () => [] }, { result: 401 },
    { result: 403 }, { result: 429 }, { result: 'timeout' }]) {
    const gas = app({ props: monthly, ...options });
    assert.equal(gas.send(report).status, 'error');
    assert.deepEqual(gas.calls.map(c => c.options.method), ['get']);
    assert.deepEqual(gas.logs, []);
  }
});

test('月次報告はHTTP 200と投稿IDの両方で成功と判定。拒否と成否不明を区別し自動再送しない', () => {
  for (const [messageCode, messageBody, status] of [
    [200, '{"message_id":"123"}', 'ok'], [200, '{"message_id":123}', 'ok'],
    [200, 'private detail', 'unknown'], [200, '{}', 'unknown'], [200, '{"message_id":[1]}', 'unknown'],
    [400, '', 'error'], [401, '', 'error'], [403, '', 'error'], [429, '', 'error'],
    [302, '', 'unknown'], [408, '', 'unknown'], [503, '', 'unknown'], ['timeout', '', 'unknown'],
  ]) {
    const gas = app({ props: monthly, messageCode, messageBody });
    const response = gas.send(report);
    assert.equal(response.status, status);
    assert.equal(response.posted, status === 'ok' ? true : undefined);
    if (messageCode === 429) assert.equal(response.code, 'rateLimited');
    assert.deepEqual(gas.calls.map(c => c.options.method), ['get', 'post']);
    assert.doesNotMatch(JSON.stringify(response), /private detail|message_id|mockPhoto|789/);
    assert.deepEqual(gas.logs, []);
  }
});

test('月次報告の通常用の宛先だけを変えても写真と打刻の宛先は変わらない', () => {
  const gas = app({ props: { ...trial, CHATWORK_MONTHLY_ROOM_ID: '789' } });
  gas.checkMonthly();
  assert.deepEqual(gas.logs, ['月報テスト接続 notTrial']);
  assert.equal(gas.send({ ...report, message: 'あ'.repeat(65535) }).posted, true);
  assert.equal(gas.send().uploaded, true);
  gas.punchMessage('開始');
  assert.deepEqual(gas.calls.map(c => c.url.split('/rooms/')[1]),
    ['789/messages', '456/members', '456/files', '123/messages']);
});

test('写真専用の設定が途中・不正・送信先が二重なら、文字通知の宛先にも送らない', () => {
  for (const props of [
    { CHATWORK_PHOTO_TOKEN: '' }, { CHATWORK_PHOTO_TOKEN: 'mockPhoto' },
    { CHATWORK_PHOTO_ROOM_ID: '456' }, { ...trial, CHATWORK_PHOTO_TOKEN: ' ' },
    { ...trial, CHATWORK_PHOTO_TEST_ROOM_ID: '0' }, { ...trial, CHATWORK_PHOTO_TEST_ROOM_ID: '456/other' },
    { ...trial, CHATWORK_PHOTO_ROOM_ID: '789' }, { ...trial, CHATWORK_PHOTO_ROOM_ID: '' },
  ]) {
    const gas = app({ props });
    assert.equal(gas.send({ action: 'photoStatus' }).configured, false);
    assert.equal(gas.send().code, 'notConfigured');
    assert.equal(gas.calls.length, 0);
  }
});

test('写真専用の通常送信先と文字通知を独立させ、アプリ側の宛先指定は無視する', () => {
  const gas = app({ props: { CHATWORK_PHOTO_TOKEN: 'mockPhoto', CHATWORK_PHOTO_ROOM_ID: '789' } });
  gas.check();
  assert.deepEqual(gas.logs, ['写真テスト接続 notTrial']);
  assert.equal(gas.send({ action: 'photoStatus' }).configured, true);
  assert.equal(gas.send({ roomId: '123' }).uploaded, true);
  assert.equal(gas.send({ action: 'notify' }).status, 'ok');
  assert.equal(gas.calls.length, 2);
  assert.match(gas.calls[0].url, /\/789\/files$/);
  assert.equal(gas.calls[0].options.headers['X-ChatWorkToken'], 'mockPhoto');
  assert.match(gas.calls[1].url, /\/123\/messages$/);
  assert.equal(gas.calls[1].options.headers['X-ChatWorkToken'], 'mock');
});

test('テスト時は接続と1人だけの部屋を確認できなければ、投稿前に停止する', () => {
  for (const [result, members, status] of [
    [200, [], 'notSingleMember'], [200, [{}, {}], 'notSingleMember'], [200, null, 'notSingleMember'],
    [200, [null], 'unavailable'], [200, ['private detail'], 'unavailable'],
    [200, undefined, 'unavailable'], [401, [], 'unauthorized'], [403, [], 'forbidden'],
    [429, [], 'rateLimited'], [302, [], 'unavailable'], ['timeout', [], 'unavailable'],
  ]) {
    const gas = app({ props: trial, result, members: () => members });
    assert.equal(gas.send({ key: '' }).status, 'error');
    assert.equal(gas.send({ base64Data: '' }).code, 'invalidFile');
    assert.equal(gas.calls.length, 0);
    gas.check();
    const response = gas.send({ action: 'photoStatus' });
    assert.equal(response.status, 'error');
    assert.equal(response.configured, undefined);
    assert.doesNotMatch(JSON.stringify(response), /private detail|mockPhoto|456/);
    assert.equal(gas.send().code, result === 429 ? 'rateLimited' : 'rejected');
    assert.deepEqual(gas.logs, ['写真テスト接続 ' + status]);
    assert.equal(gas.calls.length, 3);
    for (const { url, options } of gas.calls) {
      assert.match(url, /\/456\/members$/);
      assert.equal(options.method, 'get');
      assert.equal(options.followRedirects, false);
      assert.equal(options.payload, undefined);
    }
  }
});

test('アプリからテスト用に2枚を一括送信し、途中で参加者が増えた場合は2枚目を未送信に戻す', async () => {
  for (const joined of [false, true]) {
    let count = 0;
    const gas = app({ props: trial, members: () => joined && ++count >= 3 ? [{}, {}] : [{}] });
    assert.deepEqual(gas.send({ action: 'photoStatus' }), { status: 'ok', configured: true });
    const month = '2026-12';
    const items = ['aaaaaaaa', 'bbbbbbbb'].map(id => ({
      id, code: id, status: 'pending', month, size: 3, mime: 'image/jpeg',
    }));
    const batch = photos.sendBatch({ items, month, caption: 'サンプル', interval: 0, onSent() {},
      db: { bytes: () => Uint8Array.of(1, 2, 3), change: (item, patch) => Object.assign(item, patch) },
      post: async data => {
        const response = gas.send({ ...data, roomId: '123' });
        if (!response.uploaded) throw Object.assign(new Error(), { rejected: true, code: response.code });
      } });
    if (joined) await assert.rejects(batch, /送信に失敗/);
    else await batch;
    assert.deepEqual(items.map(p => p.status), ['sent', joined ? 'pending' : 'sent']);
    const expected = ['members', 'members', 'files', 'members'];
    if (!joined) expected.push('files');
    assert.deepEqual(gas.calls.map(c => c.url), expected.map(p => 'https://api.chatwork.com/v2/rooms/456/' + p));
    const messages = gas.calls.filter(c => c.options.method === 'post').map(c => c.options.payload.message);
    assert.deepEqual(messages, joined ? ['サンプル（1/2）'] : ['サンプル（1/2）', '（2/2）']);
  }
});

test('10枚を1回の操作で順に送り、連番・内容・送信済みの記録が1枚ずつ一致する', async () => {
  const gas = app({ props: trial });
  const month = '2026-12';
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1, code: String(i + 1).padStart(8, '0'), month, size: 1, mime: 'image/jpeg', status: 'pending',
  }));
  assert.equal(gas.send({ action: 'photoStatus' }).configured, true);
  const progress = [];
  await photos.sendBatch({
    month, items, caption: 'サンプル', interval: 0,
    db: { bytes: id => Uint8Array.of(id), change: (item, patch) => Object.assign(item, patch) },
    post: data => assert.equal(gas.send(data).uploaded, true),
    onSent: (item, n) => progress.push([item.id, n]),
  });
  const uploads = gas.calls.filter(c => c.options.method === 'post');
  assert.equal(uploads.length, 10);
  assert.equal(gas.calls.filter(c => c.url.endsWith('/members')).length, 11);
  for (const [i, { options: { payload } }] of uploads.entries()) {
    assert.equal(payload.message, (i === 0 ? 'サンプル' : '') + '（' + (i + 1) + '/10）');
    assert.deepEqual(payload.file.bytes, [i + 1]);
    assert.deepEqual(progress[i], [i + 1, i + 1]);
    assert.equal(items[i].status, 'sent');
  }
  assert.deepEqual(photos.targetsFor(items, month), []);
});

test('写真を送る前に、認証済みの端末へ設定の有無だけを返す。Chatworkへは通信しない', () => {
  const gas = app();
  assert.deepEqual(gas.send({ action: 'photoStatus' }), { status: 'ok', configured: true });
  assert.equal(gas.send({ action: 'photoStatus', key: '' }).status, 'error');
  assert.equal(gas.calls.length, 0);
  for (const missing of ['CHATWORK_ROOM_ID', 'CHATWORK_TOKEN']) {
    const empty = app({ missing });
    assert.deepEqual(empty.send({ action: 'photoStatus' }), { status: 'ok', configured: false });
    assert.equal(empty.calls.length, 0);
  }
});

test('写真の送信設定が欠けていれば明示的なエラー。認証失敗・空ファイル・上限超過でも通信しない', () => {
  for (const missing of ['CHATWORK_ROOM_ID', 'CHATWORK_TOKEN']) {
    const gas = app({ missing });
    const response = gas.send();
    assert.equal(response.status, 'error');
    assert.equal(response.code, 'notConfigured');
    assert.equal(gas.calls.length, 0);
  }
  const gas = app();
  assert.equal(gas.send({ key: '' }).status, 'error');
  assert.equal(gas.send({ base64Data: '' }).code, 'invalidFile');
  assert.equal(gas.send({ base64Data: null }).code, 'invalidFile');
  assert.equal(gas.calls.length, 0);
  const large = app({ oversized: true });
  assert.equal(large.send().code, 'invalidFile');
  assert.equal(large.calls.length, 0);
});

test('写真は設定した部屋だけに送る。コメントなしなら省略し、受け付け成功を区別できる', () => {
  const gas = app();
  assert.deepEqual(gas.send({ roomId: '456', destination: '456' }), { status: 'ok', uploaded: true });
  const { url, options } = gas.calls[0];
  assert.match(url, /\/rooms\/123\/files$/);
  assert.equal(options.method, 'post');
  assert.equal(options.followRedirects, false);
  assert.equal(options.muteHttpExceptions, true);
  assert.deepEqual(options.payload.file, { bytes: [1, 2, 3], type: 'image/jpeg', name: 'sample.jpg' });
  assert.equal(options.payload.message, photo.message);
  gas.send({ message: '' });
  assert.equal('message' in gas.calls[1].options.payload, false);
});

test('Chatworkの拒否と通信障害を区別。自動再送せず、例外と応答本文を画面やログに出さない', () => {
  for (const result of [400, 401, 403, 408, 429, 302, 500, 503, 'timeout']) {
    const gas = app({ result });
    const response = gas.send();
    assert.equal(response.status, [400, 401, 403, 429].includes(result) ? 'error' : 'unknown');
    if (result === 429) assert.equal(response.code, 'rateLimited');
    assert.equal(response.uploaded, undefined);
    assert.equal(gas.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(response), /private detail/);
    assert.deepEqual(gas.logs, []);
  }
});

const reviewRequest = { action: 'monthlyStatus', month: '2027-01' };
const sample = Monthly.report(reviewRequest.month, [
  { date: '2026-12-26', category: '出勤', actualMins: 300, deemedMins: 450, notes: 'サンプル作成' },
], [{ month: '2027-01', type: '動画', title: '見本', url: 'https://example.invalid/movie' }]);
const sampleBytes = Buffer.from('%PDF-1.3\n%\xff\x00\xd3\n%%EOF\n', 'latin1');
const sampleFile = new File([sampleBytes], sample.fileName, { type: 'application/pdf' });
const reviewed = (gas, pdf = true) => Monthly.payload(sample, gas.post(reviewRequest).reviewId, pdf, sampleFile);

test('月次報告と写真を同じ通常用チャットに切り替えると古い確認は無効になり、打刻の宛先は変わらない', async () => {
  const gas = app({ props: { ...monthly, CHATWORK_PHOTO_TEST_ROOM_ID: '789' } });
  const previous = await reviewed(gas);
  for (const kind of ['MONTHLY', 'PHOTO']) {
    delete gas.settings[`CHATWORK_${kind}_TEST_ROOM_ID`];
    gas.settings[`CHATWORK_${kind}_ROOM_ID`] = '654';
  }
  assert.equal(gas.post(previous).code, 'expired');
  const destination = gas.post(reviewRequest);
  assert.equal(destination.trial, false);
  assert.equal(gas.post({ action: 'photoStatus' }).configured, true);
  assert.deepEqual(gas.calls.map(c => c.options.method), ['get']);
  const data = await Monthly.payload(sample, destination.reviewId, true, sampleFile);
  assert.equal(gas.post(data).uploaded, true);
  assert.equal(gas.send().uploaded, true);
  gas.punchMessage('開始');
  assert.deepEqual(gas.calls.map(c => c.url.split('/rooms/')[1]),
    ['789/members', '654/files', '654/files', '123/messages']);
});

test('確認時は本文・添付を送らず、確定時に確認したPDFと成果物を月次用チャットへ1投稿', async () => {
  const gas = app({ props: monthly });
  const destination = gas.post(reviewRequest);
  assert.deepEqual(Object.keys(destination).sort(), ['reviewId', 'status', 'trial']);
  assert.equal(destination.trial, true);
  assert.deepEqual(gas.calls.map(c => c.options.method), ['get']);
  assert.equal(gas.calls[0].options.payload, undefined);
  const data = await Monthly.payload(sample, destination.reviewId, true, sampleFile);
  const response = gas.post({ ...data, roomId: '456', fileName: 'other.png', mimeType: 'image/png' });
  assert.deepEqual(response, { status: 'ok', posted: true, uploaded: true });
  assert.equal(gas.post(data).code, 'expired');
  assert.equal(gas.cache.size, 0);
  assert.deepEqual(gas.calls.map(c => c.url.split('/rooms/')[1]), ['789/members', '789/members', '789/files']);
  const post = gas.calls.at(-1).options;
  assert.equal(post.headers['X-ChatWorkToken'], 'mockPhoto');
  assert.equal(post.method, 'post');
  assert.equal(post.followRedirects, false);
  assert.equal(post.muteHttpExceptions, true);
  assert.match(post.contentType, /^multipart\/form-data; boundary=kintai-/);
  const form = await new Response(Buffer.from(post.payload), { headers: { 'Content-Type': post.contentType } }).formData();
  assert.deepEqual([...form.keys()], ['message', 'file']);
  assert.equal(form.get('file').type, 'application/pdf');
  assert.equal(form.get('file').name, '勤務記録_2027-01.pdf');
  assert.deepEqual(Buffer.from(await form.get('file').arrayBuffer()), sampleBytes);
  assert.equal(form.get('message'), sample.message);
  assert.match(form.get('message'), /動画.*見本/);
  assert.deepEqual(gas.logs, []);
});

test('明示的にPDFを外した場合は1通の本文のみ。通常用の宛先での確認でも投稿直前まで送信しない', async () => {
  const gas = app({ props: { ...trial, CHATWORK_MONTHLY_ROOM_ID: '765' } });
  const destination = gas.post(reviewRequest);
  assert.equal(destination.trial, false);
  assert.equal(gas.calls.length, 0);
  const data = await Monthly.payload(sample, destination.reviewId, false, sampleFile);
  assert.equal('base64Data' in data, false);
  assert.deepEqual(gas.post(data), { status: 'ok', posted: true });
  assert.deepEqual(gas.calls.map(c => c.url.split('/rooms/')[1]), ['765/messages']);
  assert.equal(gas.calls[0].options.payload.body, sample.message);
  assert.equal(gas.post(data).code, 'expired');
});

test('宛先・種別・月度の変更、確認切れ、並行処理中は添付も本文も送らない', async () => {
  for (const scenario of ['room', 'mode', 'month', 'expired', 'busy', 'wrongId', 'noId']) {
    const gas = app({ props: monthly, locked: scenario === 'busy' });
    const data = await reviewed(gas);
    if (scenario === 'room') gas.settings.CHATWORK_MONTHLY_TEST_ROOM_ID = '888';
    if (scenario === 'mode') {
      delete gas.settings.CHATWORK_MONTHLY_TEST_ROOM_ID;
      gas.settings.CHATWORK_MONTHLY_ROOM_ID = '789';
    }
    if (scenario === 'month') data.month = '2027-02';
    if (scenario === 'expired') gas.cache.clear();
    if (scenario === 'wrongId') data.reviewId = randomUUID();
    if (scenario === 'noId') delete data.reviewId;
    assert.equal(gas.post(data).code, 'expired', scenario);
    assert.deepEqual(gas.calls.map(c => c.options.method), ['get']);
  }
});

test('確認後に1人でなくなったテスト用チャット、認証不備、未設定のときは停止', async () => {
  let people = [{}];
  const gas = app({ props: monthly, members: () => people });
  const data = await reviewed(gas);
  people = [{}, {}];
  assert.equal(gas.post(data).code, 'rejected');
  assert.equal(gas.post(reviewRequest).code, 'rejected');
  assert.equal(gas.post({ ...reviewRequest, key: '' }).status, 'error');
  assert.equal(gas.post({ ...data, key: '' }).status, 'error');
  for (const month of [202701, '2027-00', '2027-13', '2027-01.pdf', '../2027-02', '']) {
    assert.equal(gas.post({ ...reviewRequest, month }).code, 'invalidMonth');
  }
  delete gas.settings.CHATWORK_PHOTO_TOKEN;
  assert.equal(gas.post(reviewRequest).code, 'notConfigured');
  assert.equal(gas.post(data).code, 'notConfigured');
  assert.deepEqual(gas.calls.map(c => c.options.method), ['get', 'get', 'get']);
});

test('添付の指定忘れ、形式不正、上限超過で本文のみを送ってしまわない', async () => {
  for (const change of [
    { includePdf: false }, { includePdf: undefined }, { includePdf: 'true' }, { base64Data: undefined },
    { base64Data: 'AQID' }, { base64Data: Buffer.from('%PDF-1.3\n未完了').toString('base64') },
    { base64Data: 'JVBERi0xLjMK' + 'a'.repeat(6666668) }, { base64Data: 'JVBERi0xLjMK%%!!' },
    { message: ' ' }, { message: 'あ'.repeat(65536) },
  ]) {
    const gas = app({ props: monthly });
    assert.equal(gas.post({ ...await reviewed(gas), ...change }).status, 'error');
    assert.deepEqual(gas.calls.map(c => c.options.method), ['get']);
  }
  const gas = app({ props: monthly, oversized: true });
  assert.equal(gas.post(await reviewed(gas)).code, 'invalidFile');
  assert.equal(gas.calls.length, 1);
});

test('添付はHTTP 200とファイルIDで成功。投稿拒否と成否不明を分け、再送も本文への切替もしない', async () => {
  for (const [fileCode, fileBody, status] of [
    [200, '{"file_id":"23"}', 'ok'], [200, '{"message_id":123}', 'unknown'],
    [200, '{"file_id":[]}', 'unknown'], [200, '{"file_id":0}', 'unknown'], [200, 'private detail', 'unknown'],
    [400, '', 'error'], [403, '', 'error'], [413, '', 'error'], [429, '', 'error'],
    [408, '', 'unknown'], [500, '', 'unknown'], ['timeout', '', 'unknown'],
  ]) {
    const gas = app({ props: monthly, fileCode, fileBody });
    const data = await reviewed(gas);
    const reply = gas.post(data);
    assert.equal(reply.status, status);
    assert.doesNotMatch(JSON.stringify(reply), /private detail|file_id|mockPhoto|789/);
    assert.equal(gas.post(data).code, 'expired');
    assert.deepEqual(gas.calls.map(c => c.options.method), ['get', 'get', 'post']);
    assert.deepEqual(gas.logs, []);
  }
});
