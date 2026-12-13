/* MN Hub Core 无头回归测试
 * 在 VM 里用共享 localStorage 模拟同源多个面板，验证：
 *   中枢优先托管转发、离线自动回退、注册表自动发现、命名空间存储、
 *   MN 原生只读与失败回退、静默重建、保活不打扰、最小化常驻。
 * 运行：node tests/core.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');
const CORE = fs.readFileSync(path.join(SRC, 'mn-hub-core.js'), 'utf8');
const CONSOLE = fs.readFileSync(path.join(SRC, 'mn-hub-console.js'), 'utf8');
const BOUNDARY = fs.readFileSync(path.join(SRC, 'mn-data-boundary.js'), 'utf8');

let checks = 0, failures = [];
function ok(cond, msg) {
  checks++;
  if (cond) console.log('  OK  ' + msg);
  else { failures.push(msg); console.log('  FAIL ' + msg); }
}
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg); }

/* ------------------------------------------------------------ 共享存储 */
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

/* ------------------------------------------------------------ DOM 模拟 */
function El(tag) {
  const attrs = Object.create(null), kids = [], handlers = Object.create(null), q = Object.create(null);
  const e = {
    tagName: tag || 'div', innerHTML: '', textContent: '', value: '', className: '', title: '',
    style: { cssText: '', display: '' }, parentNode: null,
    _attrs: attrs, _handlers: handlers, _kids: kids, _q: q,
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(attrs, n) ? attrs[n] : null; },
    setAttribute(n, v) { attrs[n] = String(v); },
    appendChild(c) { kids.push(c); c.parentNode = e; return c; },
    removeChild(c) { const i = kids.indexOf(c); if (i >= 0) kids.splice(i, 1); c.parentNode = null; return c; },
    addEventListener(t, fn) { (handlers[t] = handlers[t] || []).push(fn); },
    querySelector(sel) { return q[sel] || (q[sel] = El('div')); },
    querySelectorAll() { return []; },
    click() { (handlers.click || []).forEach(f => f({ target: e })); }
  };
  return e;
}
function makeDoc() {
  const body = El('body'), head = El('head');
  const wrap = El('div'), guard = El('div');
  wrap.className = 'app'; guard.className = 'drag-guard';
  body.appendChild(wrap); body.appendChild(guard);
  const byId = Object.create(null);
  const doc = {
    readyState: 'complete', body, head, _byId: byId,
    createElement(tag) { return El(tag); },
    getElementById(id) { return byId[id] || null; },
    querySelector(sel) {
      if (sel === '.wrap') return wrap;
      if (sel === '.drag-guard') return guard;
      if (sel === '.app' || sel === '#root .app') return wrap;
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener(t, fn) { (doc._h = doc._h || {}); (doc._h[t] = doc._h[t] || []).push(fn); }
  };
  return { doc, body, head, wrap, guard };
}

/* ------------------------------------------------------------ 面板沙箱 */
function makePanel(store, cfg) {
  const D = makeDoc();
  const listeners = Object.create(null);
  const apiCalls = [];
  const busCalls = [];
  const responder = cfg.responder || (() => ({ data: {} }));
  const sb = {
    console: { log() {}, warn() {} },
    localStorage: store,
    Promise, Date, Math, JSON,
    setTimeout: () => 0, setInterval: () => 0,
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    document: D.doc,
    mn: {
      api(p, o) {
        apiCalls.push({ path: p, opts: o });
        try { return Promise.resolve(responder(p, o)); }
        catch (e) { return Promise.reject(e); }
      }
    },
    MNMesh: {
      addPeer(id) { busCalls.push(id); return true; },
      _tick() { busCalls.push('_tick'); }
    }
  };
  sb.window = sb;
  vm.createContext(sb);
  const src = CORE.replace(/__SELF_ID__/g, cfg.id)
    .replace(/__ROLE__/g, cfg.role)
    .replace(/__SELF_VERSION__/g, cfg.version || '1.0.0')
    .replace(/__SELF_NAME__/g, cfg.name || cfg.id);
  vm.runInContext(src, sb, { filename: 'mn-hub-core.js' });
  return { sb, D, listeners, apiCalls, busCalls, core: sb.MNCore };
}

async function main() {
  const store = makeStore();
  const TREE = [
    { noteid: 'N1', title: '炎症的概念', hashtags: ['#医学/病理/炎症'], metadata: { colorIndex: 7 } },
    { noteid: 'N2', title: '防御反应', hashtags: [], metadata: { colorIndex: 2 } }
  ];
  let nativeDown = false;
  const responder = (p, o) => {
    if (nativeDown) throw new Error('bridge down');
    if (p.indexOf('/library/study-sets') === 0) return { data: { sets: [{ topicid: 'SS-1', title: '病理学' }] } };
    if (p.indexOf('/study-sets/') === 0 && p.indexOf('/tree') > 0) return { data: { nodes: TREE } };
    if (p.indexOf('/hashtags') > 0) return { data: { hashtags: ['#医学/病理/炎症'] } };
    if (p === '/notes/batch-get') return { data: { items: [{ noteid: 'N1', addonValues: { srs: 3 } }] } };
    if (p.includes('/excerpts')) return { data: { items: [{ text: '原生摘录测试内容' }] } };
    return { data: {} };
  };

  const hub = makePanel(store, {
    id: 'com.allen.studyhub', role: 'hub', version: '0.7.8', name: '学习中枢', responder
  });
  const C = hub.core;

  /* ---------- 1. 内核与中枢角色 ---------- */
  ok(!!C && C.version === '1.0.0' && C.protocol === 1, '中枢内核挂载到 window.MNCore');
  ok(C.role === 'hub' && C.hub.isHub === true, '中枢角色被识别为大脑');
  ok(C.registry().length >= 1 && C.registry()[0].id === 'com.allen.studyhub', 'attach 自动登记到注册表');
  ok(C.hub.online().online === true, '中枢上线即写入在线心跳');
  ok(!!C.hub.services['core.relay'], '中枢暴露托管转发能力');
  ok(C.hub.attachSnippet().indexOf('MNCore.attach') >= 0, '给后续插件的一行接入片段可用');
  ok(hub.listeners.storage && hub.listeners.storage.length >= 1, '中枢注册 storage 唤醒保活');
  ok(hub.listeners.pageshow && hub.listeners.focus, '注册 pageshow / focus 恢复保活');
  ok(hub.D.doc._h && hub.D.doc._h.visibilitychange, '注册可见性变化唤醒');

  /* ---------- 2. MN 原生只读与无缝缓存 ---------- */
  const tr = await C.native.tree('SS-1');
  ok(tr.ok && tr.data.length === 2 && tr.data[0].noteid === 'N1', 'tree 读到 MN 原生脑图节点');
  ok(hub.apiCalls[0].opts.method === 'GET', '原生读取全部只读（GET）');
  ok(hub.apiCalls[0].path.indexOf('hashtags') > 0, 'tree 请求带上脑图标签字段');
  const before = hub.apiCalls.length;
  const tr2 = await C.native.tree('SS-1');
  eq(tr2.data, TREE, '缓存命中直接返回，不重复读 MN');
  ok(hub.apiCalls.length === before && tr2.source === 'cache', '缓存命中零原生请求');
  const tags = await C.native.hashtags('SS-1');
  ok(tags.ok && tags.data.hashtags[0] === '#医学/病理/炎症', '学习集标签层级可原生读取');
  const notes = await C.native.notes(['N1']);
  ok(notes.ok && notes.data[0].addonValues.srs === 3, 'batch-get 带 addons:["*"] 读到卡片插件字段');
  const batchCall = hub.apiCalls.filter(x => x.path === '/notes/batch-get')[0];
  ok(batchCall && JSON.stringify(batchCall.opts.body.addons) === '["*"]', '插件字段按官方要求显式请求');
  const excerpts = await C.native.excerpts('DOC-1');
  ok(excerpts.ok && excerpts.data.items.length === 1 &&
     !Object.keys(store._d).some(k => k.startsWith(C.keys.cache) && /(?:tree|notes|excerpts)\./.test(k)),
    '树、卡片及摘录由原生返回，完整响应只缓存在当前面板');
  const countBeforeVariants = hub.apiCalls.length;
  const forty = Array.from({ length: 40 }, (_, i) => `n${i}`);
  await C.native.tree('SS-1', 'metadata,hashtags');
  await C.native.notes([...forty, 'last-a']);
  await C.native.notes([...forty, 'last-b']);
  ok(hub.apiCalls.length === countBeforeVariants + 3,
    '不同字段的树查询及前 40 个 ID 相同的不同卡片批次不会串用缓存');

  /* 只有当前会话已从原生读到的数据可以作为短期回退。 */
  C._put(C.keys.cache + 'tree.SS-1', { at: 0, data: TREE });
  const legacyContent = store.getItem(C.keys.cache + 'tree.SS-1');
  hub.sb.Date = { now: () => Date.now() + 360000 };
  nativeDown = true;
  const st = await C.native.tree('SS-1');
  nativeDown = false;
  hub.sb.Date = Date;
  ok(st.ok && st.source === 'stale-cache' && st.fresh === false,
    '同面板原生暂不可用时仍可明确标记为过期并回退');
  const failing = makePanel(store, {
    id: 'com.allen.quiz', role: 'child', version: '0.9.46', name: '刷题',
    responder: () => { throw new Error('bridge down'); }
  });
  const fb = await failing.core.native.tree('SS-1');
  ok(!fb.ok && fb.source === 'none' && store.getItem(C.keys.cache + 'tree.SS-1') === legacyContent,
    '新面板原生不可用时不回灌旧正文缓存，旧键保持原样');

  /* ---------- 3. 自有存储：只存 MN 无法承载的数据 ---------- */
  ok(C.store.set('mine', 'a', { x: 1 }) === true, '命名空间存储写入');
  C.store.set('other', 'a', 2);
  eq(C.store.get('mine', 'a'), { x: 1 }, '命名空间读取');
  ok(C.store.get('other', 'a') === 2, '命名空间之间互不覆盖');
  ok(C.store.namespaces().indexOf('mine') >= 0 && C.store.namespaces().indexOf('other') >= 0,
    '可枚举命名空间（数据中心展示用）');
  eq(C.store.keys('mine'), ['a'], '可枚举单个命名空间的键');
  ok(C.store.set('mine', 'huge', 'x'.repeat(450000)) === false, '超大值被容量保护挡住');
  const bundle = C.store.exportAll();
  ok(bundle.protocol === 1 && Object.keys(bundle.data).length >= 2, '可导出自有存储');
  const freshStore = makeStore();
  const fresh = makePanel(freshStore, { id: 'x.y', role: 'child', version: '1', name: '新插件', responder });
  ok(fresh.core.store.importAll(bundle) >= 2, '可导入自有存储');
  eq(fresh.core.store.get('mine', 'a'), { x: 1 }, '导入后数据完整');
  ok(C.store.clear('mine') === 1 && C.store.keys('mine').length === 0, '清理只作用于自己的命名空间');
  ok(C.store.usage().keys >= 1, '可统计占用');

  /* ---------- 4. 中枢托管转发 + 中枢优先读取 ---------- */
  const legacy = {
    v: 3, at: Date.now(), from: 'com.allen.quiz', topicid: 'SS-1', topicTitle: '病理学',
    items: [{ id: 'K1', title: '炎症的概念' }], stats: { highlight: 1 }
  };
  C._put('mnhub.mesh.v2.recite.catalog', legacy);
  const mirrors = C.hub.relay();
  ok(mirrors >= 1, '中枢把旧总线共享键纳入托管');
  const mrec = C._get('mnhub.core.v1.hub.mirror.recite.catalog', null);
  ok(!!mrec && mrec.ref === 'mnhub.mesh.v2.recite.catalog' && mrec.verified === true,
    '中枢镜像只存权威指针，不复制大目录');
  const r1 = C.read('recite.catalog');
  ok(r1.ok && r1.source === 'hub-mirror' && r1.data.topicTitle === '病理学',
    '读者优先经中枢拿到刷题写好的目录');
  ok(r1.waitedForPeer === false, '读取从不等待任何子插件响应');
  ok(r1.hubOnline === true, '中枢在线状态对读者可见');

  /* 中枢离线：自动回退共享快照 / 旧共享键，不报错 */
  mrec.hubAt = Date.now() - 60000;
  C._put('mnhub.core.v1.hub.mirror.recite.catalog', mrec);
  const r2 = C.read('recite.catalog');
  ok(r2.ok && r2.source !== 'hub-mirror' && r2.data.topicTitle === '病理学',
    '中枢离线自动回退，仍能读到目录');
  ok(r2.hubOnline === false, '离线状态被如实标记');

  /* ---------- 5. 快照发布 + 后台静默重建 ---------- */
  const snap = C.snapshot('demo.catalog', { items: [1] }, 'fp1');
  ok(!!snap && snap.by === 'com.allen.studyhub' && !!snap.sig, '快照带来源与内容签名');
  let rebuilt = null;
  const r3 = C.read('demo.live', {
    fp: 'v2',
    rebuild: () => Promise.resolve({ items: [1, 2, 3] }),
    onDone: (x) => { rebuilt = x; }
  });
  ok(r3.rebuilding === true && r3.waitedForPeer === false, '缺失数据后台重建，立即返回不阻塞');
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  const s3 = C.readSnapshot('demo.live');
  ok(!!s3 && s3.data.items.length === 3, '后台重建完成后静默写入快照');
  ok(!!rebuilt && rebuilt.changed === true, '重建完成回调可用');
  const ev = C._get(C.keys.event, null);
  ok(!!ev && ev.topic === 'demo.live.updated', '内容变化自动广播，界面可无感刷新');

  /* ---------- 6. 注册表自动发现 + 动态通信对象 ---------- */
  const regs = C.registry();
  ok(regs.length >= 2 && regs.some(x => x.id === 'com.allen.quiz'),
    '新插件 attach 后中枢自动发现，无需改白名单');
  C.register({ id: 'com.demo.ai', version: '1.0.0', title: '后续插件', capabilities: ['ai.run'] });
  ok(C.caps()['ai.run'] === 'com.demo.ai', '能力目录自动收录后续插件声明的能力');
  C.hub.keepAlive();
  ok(hub.busCalls.indexOf('com.allen.quiz') >= 0 && hub.busCalls.indexOf('com.demo.ai') >= 0,
    '注册表里的新插件自动加入总线通信对象，无需改白名单');
  ok(C.attach({ id: 'another.id' }) === C, 'attach 幂等，重复调用不产生副作用');

  /* ---------- 7. 保活不打扰：不调用会抢屏幕的 MN 接口 ---------- */
  const beforeKeep = hub.apiCalls.length;
  C.hub.keepAlive();
  const keepPaths = hub.apiCalls.slice(beforeKeep).map(x => x.path).join('|');
  ok(keepPaths.indexOf('/focus') < 0 && keepPaths.indexOf('/open') < 0,
    '保活不调用 focus / open 等会抢屏幕的接口');
  ok(C.hub.online().online === true, '保活后中枢仍在线');
  ok(C.hub.sources().channel.indexOf('中枢优先') >= 0, '通道描述以中枢为大脑');
  ok(C.hub.sources().hub.online === true, '数据中心可显示中枢在线状态');
  ok(/POST \/notes\/hashtags/.test(CORE) === false && /confirm:\s*true/.test(CORE) === false,
    '内核不写用户卡片 / 标签，MN 原生内容只读');

  /* ---------- 8. 数据中心 + 最小化常驻 ---------- */
  vm.runInContext(BOUNDARY, hub.sb, { filename: 'mn-data-boundary.js' });
  let estimateCalls = 0;
  hub.sb.MNStore = { storageInfo: async () => {
    estimateCalls++;
    return { available: true, quota: 4 * 1024 * 1024, usage: 1024 * 1024 };
  } };
  vm.runInContext(CONSOLE, hub.sb, { filename: 'mn-hub-console.js' });
  const UI = hub.sb.MNHubConsole;
  ok(!!UI && UI.version === '1.1.0', '中枢数据中心已安装（含 iCloud 云同步）');
  const launch = hub.D.body._kids.filter(x => x.id === 'mnhc-launch')[0];
  ok(!!launch && launch.parentNode === hub.D.body, '常驻胶囊挂在界面上');
  ok(launch.innerHTML.indexOf('最小化') >= 0 && launch.innerHTML.indexOf('数据中心') >= 0,
    '胶囊提供最小化与数据中心入口');
  UI.open();
  const panel = hub.D.body._kids.filter(x => x.id === 'mnhc-panel')[0];
  ok(!!panel && panel.innerHTML.indexOf('数据中心') >= 0, '数据中心可展开');
  ok(panel.innerHTML.indexOf('中枢在线') >= 0, '数据中心显示中枢在线状态');
  ok(panel.innerHTML.indexOf('插件注册表') >= 0 && panel.innerHTML.indexOf('自有存储') >= 0,
    '数据中心展示注册表与自有存储');
  ok(panel.innerHTML.indexOf('MNCore.attach') >= 0, '数据中心给出后续插件接入方式');
  ok(panel.innerHTML.indexOf('最小化常驻') >= 0, '数据中心提供最小化常驻操作');

  function clickConsole(action) {
    const button = El('button');
    button.setAttribute('data-hc', action);
    button.parentNode = panel;
    panel._handlers.click.forEach(fn => fn({ target: button }));
  }
  ok(estimateCalls === 0 && panel.innerHTML.includes('旧存储占用') && panel.innerHTML.includes('尚未检查'),
    '打开数据中心先显示 LS 用量，新库检查由用户触发');
  clickConsole('capacity-refresh');
  clickConsole('capacity-refresh');
  await new Promise(resolve => setImmediate(resolve));
  ok(estimateCalls === 1 && panel.innerHTML.includes('WebView 来源估算') &&
     panel.innerHTML.includes('可用约 3.0 MiB') && panel.innerHTML.includes('新库记录数未读取'),
    '数据中心分列配额与记录数，并合并在途的重复检查');

  hub.sb.MNStudyL2Enabled = true;
  const cacheKey = C.keys.cache + 'protected';
  store.setItem(cacheKey, 'kept');
  clickConsole('clear-cache');
  ok(store.getItem(cacheKey) === 'kept' && panel.innerHTML.includes('已保留原生缓存'),
    'L2 下数据中心原生缓存按钮也保留缓存');

  vm.runInContext(fs.readFileSync(path.join(SRC, 'mn-store-bridge.js'), 'utf8'), hub.sb);
  vm.runInContext(fs.readFileSync(path.join(SRC, '..', 'tools', 'mn-migration-preflight.js'), 'utf8'), hub.sb);
  const rawBeforePreflight = JSON.stringify(store._d);
  clickConsole('migration-preflight');
  ok(panel.innerHTML.includes('检查现有插件数据（只读）') && panel.innerHTML.includes('read-only') &&
     panel.innerHTML.includes('migrationVerified') && JSON.stringify(store._d) === rawBeforePreflight,
    '数据中心真实预检入口只展示汇总，业务存储逐字节保留');
  store.setItem('com.allen.quiz.kpCardMap.v1', '{"linked-question":"linked-card"}');
  hub.sb.MNAPI = { async batchGet(ids) {
    return { ok: true, data: { items: ids.map(noteid => ({ noteid, found: true })) } };
  } };
  const rawBeforeNativeCheck = JSON.stringify(store._d);
  clickConsole('migration-preflight');
  await new Promise(resolve => setImmediate(resolve));
  ok(panel.innerHTML.includes('ENDPOINTS_FOUND') && panel.innerHTML.includes('ASSOCIATION_REVIEW_REQUIRED') &&
     !panel.innerHTML.includes('linked-card') && JSON.stringify(store._d) === rawBeforeNativeCheck,
    '数据中心展示原生核验计数，仍保留迁移闸门且不展示卡片身份');

  UI.minimize(true);
  ok(UI.minimized() === true, '中枢可最小化常驻');
  ok(hub.D.wrap.style.display === 'none' && hub.D.guard.style.display === 'none',
    '最小化只隐藏界面，不卸载中枢');
  const mini = hub.D.body._kids.filter(x => x.id === 'mnhc-mini')[0];
  ok(!!mini && mini.style.display === 'inline-flex', '缩成角落一枚小胶囊');
  ok(C.hub.online().online === true, '最小化后在线状态不掉');
  const afterMini = hub.apiCalls.length;
  UI.minimize(false);
  ok(UI.minimized() === false && hub.D.wrap.style.display === '', '可一键还原中枢窗口');
  ok(hub.apiCalls.length === afterMini, '最小化 / 还原不触发任何原生读写，不影响正常使用');

  /* ---------- 汇总 ---------- */
  console.log('\n=== 汇总 ===');
  console.log(`断言 ${checks} 项，失败 ${failures.length} 项`);
  if (failures.length) {
    failures.forEach(f => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('ALL PASS');
}

main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
