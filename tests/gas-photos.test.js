// 手元のGASコードを架空の設定と通信先で動かし、写真の応答と再送対象を確認する。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const photos = require('../photos.js');
const code = readFileSync(join(__dirname, '..', 'gas', 'コード.js'), 'utf8');
const photo = { action: 'uploadFile', key: 'mock', fileName: 'sample.jpg', mimeType: 'image/jpeg',
  base64Data: 'AQID', message: '架空の画像' };

const trial = { CHATWORK_PHOTO_TOKEN: 'mockPhoto', CHATWORK_PHOTO_TEST_ROOM_ID: '456' };

function app({ missing, result = 200, oversized = false, props = {}, members = () => [{}] } = {}) {
  const calls = [], logs = [];
  const settings = { ACCESS_KEY: 'mock', CHATWORK_TOKEN: 'mock', CHATWORK_ROOM_ID: '123', ...props };
  const sandbox = vm.createContext({
    console: { log: e => logs.push(e), error: e => logs.push(e), warn: e => logs.push(e) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: name => name === missing ? '  ' : settings[name] ?? null,
    }) },
    Utilities: {
      base64Decode: s => oversized ? { length: 5000001 } : Buffer.from(s, 'base64'),
      newBlob: (bytes, type, name) => ({ bytes: [...bytes], type, name }),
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
      return { getResponseCode: () => result, getContentText: () => 'private detail' };
    } },
  });
  vm.runInContext(code, sandbox);
  return {
    calls, logs, check: () => sandbox.checkPhotoTestRoom(),
    send: patch => sandbox.doPost({ postData: { contents: JSON.stringify({ ...photo, ...patch }) } }),
  };
}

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
