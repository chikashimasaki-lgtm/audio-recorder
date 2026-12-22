/**
 * 録音画面（src/app.js）の動作検証（依存なし。ブラウザの代わりに最小のモックで動かす）
 *
 * 録音そのものは利用者の操作が要るため自動化できないが、停止の重なり・停止後の時計・
 * スリープ抑止の取り直しは、実機で起きても気づきにくいのでここで固定する。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = f => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function makePage() {
  let now = 1_000_000;
  const els = {}, docHandlers = {}, saved = [];
  const el = sel => (els[sel] = els[sel] || {
    value: { '#bitrate': '64000', '#limit': '0', '#title': '研修' }[sel] || '', checked: false, hidden: true,
    textContent: '', className: '', style: {}, handlers: {},
    addEventListener(t, f) { this.handlers[t] = f; }, appendChild() {}, append() {},
  });
  const track = kind => ({ kind, handlers: {}, stopped: false, stop() { this.stopped = true; },
    addEventListener(t, f) { this.handlers[t] = f; }, getSettings: () => ({ channelCount: 1, displaySurface: 'browser' }) });
  const page = { els, saved, dialogs: 0, locks: [], recorders: [], advance: ms => { now += ms; }, audio: null };
  class FakeRecorder {
    constructor() { if (page.failRecorder) throw new Error('形式が使えません'); this.state = 'inactive'; page.recorders.push(this); }
    static isTypeSupported() { return true; }
    start() { this.state = 'recording'; this.ondataavailable({ data: { size: 10 } }); }
    pause() { this.state = 'paused'; }
    resume() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; }          // onstop は finish() を呼ぶまで来ない（停止待ちの再現）
    finish() { this.onstop(); }
  }
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  const document = {
    visibilityState: 'visible', querySelector: el,
    addEventListener(t, f) { docHandlers[t] = f; },
    createElement: () => ({ click() { saved.push(this.download); }, remove() {}, append() {} }),
    body: { appendChild() {} },
  };
  const window = { MediaRecorder: FakeRecorder, addEventListener() {} };
  const navigator = {
    mediaDevices: { getDisplayMedia: async () => {
      page.dialogs++;
      const a = page.audio = track('audio'), v = page.video = track('video');
      return { getTracks: () => [a, v], getAudioTracks: () => [a], getVideoTracks: () => [v] };
    } },
    wakeLock: { request: async () => {
      const lock = { handlers: {}, addEventListener(t, f) { this.handlers[t] = f; }, release() { this.handlers.release && this.handlers.release(); } };
      page.locks.push(lock); return lock;
    } },
  };
  const ctx = vm.createContext({ document, window, navigator, MediaRecorder: FakeRecorder, Date: FakeDate, console,
    MediaStream: class {}, Blob: class { constructor(c) { this.size = c.reduce((s, x) => s + (x.size || 1), 0); } },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, location: { protocol: 'https:' },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {} });
  vm.runInContext(read('lib.js').replace(/if \(typeof module[\s\S]*$/, '') + '\n' + read('app.js'), ctx);
  docHandlers.DOMContentLoaded();
  page.click = sel => el(sel).handlers.click();
  page.visible = () => docHandlers.visibilitychange();
  page.run = code => vm.runInContext(code, ctx);
  return page;
}

module.exports = async function verifyRecorder(eq) {
  {
    const p = makePage();
    p.click('#start'); p.click('#start'); await flush();
    eq(p.dialogs, 1, '開始を二度押ししても、共有の選択ダイアログは1回だけ');
    p.advance(65_000);
    p.click('#stop'); p.click('#stop'); p.audio.handlers.ended();   // 停止待ちの間に停止・共有終了が重なる
    p.advance(3_000); p.recorders[0].finish(); await flush();
    eq(p.saved.length, 1, '停止が重なっても保存は1回だけ');
    eq(p.els['#toast'].textContent.includes('1:05'), true, '停止待ちの時間は録音時間に含めない');
    p.advance(600_000); p.run('render()');
    eq(p.els['#time'].textContent, '1:05', '停止した後に時計が進み続けない');
    p.click('#start'); await flush();
    eq([p.dialogs, p.els['#time'].textContent], [2, '0:00'], '続けて2回目の録音を始められ、時計は0から');
  }
  {
    const p = makePage();
    p.click('#start'); await flush();
    p.locks[0].release(); p.visible(); await flush();
    eq(p.locks.length, 2, 'ブラウザに解除されたスリープ抑止を、画面に戻ったとき取り直す');
  }
  {
    const p = makePage(); p.failRecorder = true;
    p.click('#start'); await flush();
    eq([p.audio.stopped, p.video.stopped], [true, true], '録音を始められなかったら、共有も終わらせる');
    p.failRecorder = false; p.click('#start'); await flush();
    eq(p.recorders.length, 1, '失敗の後でも、もう一度開始できる');
  }
};
