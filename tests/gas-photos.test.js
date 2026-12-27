// 手元のGASコードを架空の設定と通信先で動かし、写真の応答と再送対象を確認する。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const code = readFileSync(join(__dirname, '..', 'gas', 'コード.js'), 'utf8');
const photo = { action: 'uploadFile', key: 'mock', fileName: 'sample.jpg', mimeType: 'image/jpeg',
  base64Data: 'AQID', message: '架空の画像' };

function app({ missing, result = 200, oversized = false } = {}) {
  const calls = [], logs = [];
  const sandbox = vm.createContext({
    console: { error: e => logs.push(e), warn: e => logs.push(e) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: name => name === missing ? '  ' : name === 'CHATWORK_ROOM_ID' ? '123' : 'mock',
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
      return { getResponseCode: () => result, getContentText: () => 'private detail' };
    } },
  });
  vm.runInContext(code, sandbox);
  return {
    calls, logs,
    send: patch => sandbox.doPost({ postData: { contents: JSON.stringify({ ...photo, ...patch }) } }),
  };
}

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
