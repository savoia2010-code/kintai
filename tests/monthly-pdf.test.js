const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(require.resolve('../monthly.js'), 'utf8');

// PDF作成に必要な用紙1枚とライブラリの境界だけを模擬する。実時間で20秒は待たない。
function setup({ stall = false } = {}) {
  const element = () => ({
    style: {}, dataset: {}, setAttribute() {}, appendChild() {}, querySelector() { return null; },
    remove() { this.removed = true; },
  });
  const body = element(), overlay = element(), page = element();
  overlay.parentNode = body;
  body.appendChild = host => { body.host = host; };
  const frame = element(), otherFrame = element();
  frame.contentDocument = { querySelector: s => s === '[data-print-job="' + page.dataset.printJob + '"]' ? page : null };
  otherFrame.contentDocument = element();
  const document = {
    body, createElement: element,
    get fonts() { throw new Error('外部フォントを待たないこと'); },
    querySelectorAll: selector => selector === 'iframe.html2canvas-container' ? [frame, otherFrame] : [],
  };
  const source = { cloneNode: () => page };
  const state = { body, overlay, frame, otherFrame, progress: [], scales: [] };
  const jpeg = 'data:image/jpeg;base64,AA==';
  const pdf = {
    internal: { pageSize: { getWidth: () => 210, getHeight: () => 297 } },
    addPage() {}, deletePage() {}, addImage(image) { state.image = image; },
    output: () => new Blob(['%PDF-']),
  };
  state.canvas = { toDataURL: () => jpeg };
  let started;
  state.drawing = new Promise(resolve => { started = resolve; });
  const html2pdf = () => ({
    set({ html2canvas }) {
      if (html2canvas) {
        state.scales.push(html2canvas.scale);
        state.ignore = html2canvas.ignoreElements;
        state.onclone = html2canvas.onclone;
      }
      return this;
    },
    from(node, type) { if (node !== page) assert.equal(type, 'canvas'); return this; },
    toPdf() { return this; }, toContainer() { return this; }, toCanvas() { return this; },
    get(key) {
      if (key === 'canvas') {
        started();
        return stall ? new Promise(() => {}) : state.canvas;
      }
      return { pdf, overlay, container: element() }[key];
    },
  });
  const context = {
    html2pdf, document, File, Blob,
    setTimeout(fn, ms) {
      if (!ms) return setTimeout(fn, 0);
      state.deadline = ms;
      state.expire = fn;
      return fn;
    },
    clearTimeout(fn) { if (fn === state.expire) state.expire = null; },
  };
  vm.runInNewContext(script, context);
  state.run = (signal, light) => context.KintaiMonthly.makePdf(source, '勤務記録.pdf', signal, {
    light, onProgress: (page, count) => state.progress.push([page, count]),
  });
  return state;
}

test('勤務表だけを描画し、プレビューとPDFは同じ画像を使う。軽量版は解像度を下げる', async () => {
  const s = setup();
  const { file, images } = await s.run();
  assert.equal(file.type, 'application/pdf');
  assert.equal(images[0], s.image);
  assert.equal(s.ignore(s.overlay), false);
  assert.equal(s.ignore({ parentNode: s.overlay, tagName: 'TABLE' }), false);
  assert.equal(s.ignore({ parentNode: s.body, tagName: 'DIV' }), true);
  assert.equal(s.ignore({ tagName: 'IMG' }), true);
  assert.equal(s.ignore({ tagName: 'LINK' }), true);
  assert.deepEqual(s.progress, [[1, 1]]);
  assert.equal(s.canvas.width, 0);
  assert.equal(s.expire, null);
  await s.run(undefined, true);
  assert.deepEqual(s.scales, [2, 1.5]);
});

test('Safariの複製先だけが拡大・縮小されたときに用紙幅を補正し、等倍の誤差は無視する', async () => {
  const s = setup();
  await s.run();
  for (const [width, zoom] of [[992.125, '0.8'], [634.96, '1.25'], [794, undefined]]) {
    const box = { style: {}, getBoundingClientRect: () => ({ width }) };
    s.onclone({
      querySelector: q => q === '.html2pdf__container' ? box : null,
      defaultView: { getComputedStyle: () => ({ width: '793.7px' }) },
    });
    assert.equal(box.style.zoom, zoom);
  }
});

for (const close of [false, true]) {
  test('PDF描画が応答しなくても' + (close ? '閉じるとすぐ中断' : '20秒で失敗') + 'し、この用紙の作業領域だけを外す', async () => {
    const s = setup({ stall: true });
    const controller = new AbortController();
    const result = s.run(controller.signal);
    await s.drawing;
    if (close) {
      controller.abort();
      assert.equal(await result, undefined);
    } else {
      assert.equal(s.deadline, 20000);
      s.expire();
      await assert.rejects(result, /20秒/);
    }
    assert.equal(s.expire, null);
    assert.equal(s.body.host.removed, true);
    assert.equal(s.overlay.removed, true);
    assert.equal(s.frame.removed, true);
    assert.equal(s.otherFrame.removed, undefined);
    assert.equal(s.image, undefined);
  });
}
