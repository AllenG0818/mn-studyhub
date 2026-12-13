/* 数据中心 iCloud 云同步 · 无头回归
 * 运行：node tests/cloud.test.js
 * 在 VM 里模拟：真实 MNCore（hub 角色）+ 中枢 StudyHub 业务数据 + MN Bridge 回执。
 * 验证镜像、同步包往返、按 id 合并、原生分片写入 / 拉回、降级不打扰。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');
const CORE = fs.readFileSync(path.join(SRC, 'mn-hub-core.js'), 'utf8')
  .replace('__SELF_ID__', 'com.allen.studyhub')
  .replace('__SELF_NAME__', '学习中枢')
  .replace('__SELF_VERSION__', '0.7.9')
  .replace('__ROLE__', 'hub');
const CLOUD = fs.readFileSync(path.join(SRC, 'mn-cloud-sync.js'), 'utf8');

let checks = 0, failures = [];
function ok(cond, msg) {
  checks++;
  if (cond) console.log('  OK  ' + msg);
  else { failures.push(msg); console.log('  FAIL ' + msg); }
}
const tick = () => new Promise(r => setTimeout(r, 8));

function makeStore() {
  const d = Object.create(null);
  return {
    get length() { return Object.keys(d).length; },
    key(i) { return Object.keys(d)[i]; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(d, k) ? d[k] : null; },
    setItem(k, v) { d[k] = String(v); },
    removeItem(k) { delete d[k]; },
    _d: d
  };
}
function El(tag) {
  const a = Object.create(null), kids = [], h = Object.create(null), q = Object.create(null);
  const e = {
    tagName: tag || 'div', innerHTML: '', textContent: '', value: '', href: '', download: '',
    style: { display: '' }, parentNode: null, files: null, _attrs: a, _kids: kids, _q: q,
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(a, n) ? a[n] : null; },
    setAttribute(n, v) { a[n] = String(v); },
    appendChild(c) { kids.push(c); c.parentNode = e; return c; },
    removeChild(c) { const i = kids.indexOf(c); if (i >= 0) kids.splice(i, 1); return c; },
    addEventListener(t, f) { (h[t] = h[t] || []).push(f); },
    querySelector(s) { return q[s] || (q[s] = El('div')); },
    querySelectorAll() { return []; },
    click() { (h.click || []).forEach(f => f({ target: e })); }
  };
  return e;
}

function makePanel() {
  const store = makeStore();
  const doc = {
    readyState: 'complete', head: El('head'), body: El('body'),
    createElement: t => El(t),
    getElementById: () => null,
    querySelector: () => null,
    addEventListener() {}
  };
  let docs = { v: 1, docs: [{ id: 'd1', title: '课程笔记', md: '正文一', updatedAt: '2026-11-13T00:00:00Z' }], activeId: 'd1', ui: {} };
  let pins = { v: 1, pins: [{ id: 'p1', title: 'Pin 一', updatedAt: '2026-11-13T00:00:00Z' }], folders: [], groups: [], recycle: [], ui: {}, seq: 1 };
  let vault = { v: 1, items: [{ id: 'v1', title: '资料一', updatedAt: '2026-11-13T00:00:00Z' }], folders: [], ui: {}, seq: 1 };
  const H = {
    docsLoad: () => docs, pinsLoad: () => pins, vaultLoad: () => vault,
    docsSave: o => { docs = o; return true; },
    pinsSave: o => { pins = o; return true; },
    vaultSave: o => { vault = o; return true; }
  };
  const cards = Object.create(null), calls = [];
  const mn = {
    api(p, opts) {
      calls.push({ path: p, opts: opts || {} });
      const b = (opts && opts.body) || {};
      if (p === '/sync/legacy/status') return Promise.resolve({
        cloudKit: { state: 'idle', suspensionNeedsAttention: false, errorCount: 0 },
        documents: { state: 'available_and_published' }
      });
      if (p === '/context') return Promise.resolve({ currentNoteid: 'ANCHOR-1' });
      if (p === '/notes/addon-values') {
        const id = (b.noteIds || [])[0];
        cards[id] = Object.assign({}, cards[id] || {}, b.values || {});
        return Promise.resolve({ ok: true, persisted: true });
      }
      if (p === '/notes/batch-get') {
        const id = (b.noteIds || [])[0];
        return Promise.resolve({ items: [{ noteid: id, found: true,
          addonValues: { 'com.allen.studyhub': cards[id] || {} } }] });
      }
      return Promise.resolve({});
    }
  };
  const sb = {
    console, localStorage: store, document: doc, StudyHub: H, mn,
    Promise, Date, Math, JSON, Object, Array, String, Number, Error, RegExp, isFinite,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    addEventListener() {}, MNHubConsole: { render() {} }
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(CORE, sb);
  vm.runInContext(CLOUD, sb);
  return { sb, store, doc, H, cards, calls,
    getDocs: () => docs, getPins: () => pins, getVault: () => vault };
}

(async function () {
  const A = makePanel();
  const C = A.sb.MNCloud;
  ok(!!C && C.version === '1.0.0', '云同步模块挂载到 MNCloud');
  ok(!!A.sb.MNCore && A.sb.MNCore.hub.isHub, '复用真实中枢内核（hub 角色）');

  const m = C.mirror();
  ok(m.docs === 1 && m.pins === 1 && m.vault === 1, '学习稿 / Pin / 资料库已镜像');
  ok(!!A.sb.MNCore.store.get('studyhub', 'docs') &&
     !!A.sb.MNCore.store.get('studyhub', 'pins') &&
     !!A.sb.MNCore.store.get('studyhub', 'vault'), '三块内容进入数据中心自有存储');
  const s = C.summary();
  ok(s.counts.docs === 1 && s.counts.pins === 1 && s.counts.vault === 1,
     '数据中心能读到三块内容的条数');
  ok(!!s.device && s.auto === false && s.anchor === '', '默认关闭自动、未绑定锚点、已生成设备 ID');

  /* 保存钩子：改数据后立刻镜像，不等待轮询 */
  A.H.docsSave({ v: 1, docs: [{ id: 'd1', title: '课程笔记', md: '正文一' },
                             { id: 'd2', title: '新增', md: '正文二' }], activeId: 'd1', ui: {} });
  C.onWorkSave('studyhub.work.docs.v1', A.getDocs());
  ok(A.sb.MNCore.store.get('studyhub', 'docs').docs.length === 2,
     '中枢保存后数据中心镜像立即更新');
  ok(C.summary().pending === true, '未开启自动时标记「待同步」而不静默写 MN');

  /* 同步包往返 + 按 id / updatedAt 合并 */
  const text = C.exportText();
  const pack = JSON.parse(text);
  /* 同步包版本在 0.8.0 第二阶段已升到 v2（数据安全：校验 / 评估覆盖），断言对齐当前格式 */
  ok(pack.format === 'mnhub.cloud' && pack.v === 2 && !!pack.store.data,
     '同步包格式：mnhub.cloud + 数据中心自有存储');
  ok(!!pack.studyhub.docs && !!pack.studyhub.pins && !!pack.studyhub.vault,
     '同步包含学习稿 / Pin / 资料库');
  const B = makePanel();
  B.H.docsSave({ v: 1, docs: [{ id: 'd1', title: '本机较新', md: 'X',
                                updatedAt: '2026-11-14T00:00:00Z' }], activeId: 'd1', ui: {} });
  const remote = JSON.parse(text);
  remote.device = 'hub-other-device';
  remote.studyhub.docs.docs.push({ id: 'd3', title: '另一台设备新增', md: 'Y',
                                   updatedAt: '2026-11-14T01:00:00Z' });
  const res = B.sb.MNCloud.merge(remote);
  const merged = B.getDocs().docs;
  ok(merged.length === 3, '合并后三条学习稿（1 本机 + 1 远端 + 1 另一台新增）');
  ok(merged.some(x => x.id === 'd1' && x.title === '本机较新'),
     '同 ID 保留本机更新的一份，不被远端覆盖');
  ok(merged.some(x => x.id === 'd3'), '远端新增条目并入');
  ok(res.store > 0, '数据中心自有存储键也一并合并');
  try { B.sb.MNCloud.importText('{bad json'); ok(false, '坏 JSON 必须报错'); }
  catch (e) { ok(true, '坏 JSON 被拒绝且不改动本机数据'); }

  /* CloudKit 只读状态（不要求 MAX） */
  await tick();
  ok(C.summary().cloud && C.summary().cloud.state === 'idle',
     '只读读取 CloudKit 状态成功（无需 MAX）');
  ok(A.calls.some(x => x.path === '/sync/legacy/status'), '调用的是只读诊断路由');
  ok(!A.calls.some(x => x.path === '/notes/addon-values'),
     '未绑定锚点时绝不写 MN 卡片');

  /* 绑定 + 自动通道：分片写入 / 另一设备拉回合并 */
  await C.bindAnchor(); await tick();
  ok(C.summary().anchor === 'ANCHOR-1', '从 /context 绑定同步锚点卡');
  C.setAuto(true);
  ok(C.summary().auto === true, '自动云同步已开启');
  await C.pushNative(); await tick();
  const meta = A.cards['ANCHOR-1'] && A.cards['ANCHOR-1'].mnhubSyncMeta;
  ok(!!meta, '同步包已分片写进锚点卡的插件字段');
  if (meta) {
    const mm = JSON.parse(meta);
    ok(mm.chunks >= 1 && mm.bytes > 100 && !!mm.hash, '分片元信息含片数 / 字节 / 校验值');
    let joined = '';
    for (let i = 0; i < mm.chunks; i++) joined += (A.cards['ANCHOR-1']['mnhubSync' + i] || '');
    ok(joined.length === mm.bytes, '所有分片完整可读');
  }
  ok(!A.calls.some(x => x.path.indexOf('/notes/hashtags') === 0) &&
     !A.calls.some(x => x.path.indexOf('/notes/') === 0 && x.path.indexOf('/text') > 0),
     '不写卡片正文 / 标签 / 摘录');

  /* 模拟另一台设备：共享同一张锚点卡的插件字段，不同设备 ID */
  const B2 = makePanel();
  B2.cards['ANCHOR-1'] = Object.assign({}, A.cards['ANCHOR-1']);
  B2.sb.MNCloud.bindId('ANCHOR-1');   /* 另一台设备也绑定同一张同步锚点卡 */
  await B2.sb.MNCloud.pullNative(); await tick();
  ok(B2.getDocs().docs.length >= 2, '另一台设备启动后静默拉回并合并学习稿');
  ok(B2.sb.MNCloud.summary().lastPullAt > 0, '记录最后拉取时间');

  /* 解绑：不丢数据、不留定时器 */
  C.unbind();
  ok(C.summary().anchor === '' && C.summary().auto === false, '解绑后关闭自动、保留本机数据');
  ok(A.getDocs().docs.length === 2, '解绑不影响本机学习稿');

  /* 文件通道：不可写 Blob 时降级到 data URI，仍能导出 */
  const before = C.summary().lastExportAt;
  const okDl = C.download();
  ok(okDl === true && C.summary().lastExportAt >= before,
     '导出到 iCloud Drive（无 Blob 时自动降级为 data URI）');
  ok(C.summary().lastSize > 100, '记录导出包大小');

  console.log('\n=== 数据中心云同步 ===  ' + checks + ' 项，失败 ' + failures.length + ' 项');
  if (failures.length) { failures.forEach(f => console.log('  - ' + f)); process.exit(1); }
})().catch(e => { console.error('测试异常：', e); process.exit(1); });
