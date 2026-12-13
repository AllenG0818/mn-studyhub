/* MN Study Zone 无头回归测试
 * 在 VM 里加载「富文本内核 → 分区页面 → 增强层（背诵助手）」，用模拟 DOM 验证：
 *   分区切换、学习集选择、自建目录、四类页面、标题、两种背诵模式、多空、
 *   定位原卡参数、右上角关闭 / 设置代理、划重点去噪与粘着字补齐。
 * 运行：node tests/zone.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');
const CORE = fs.readFileSync(path.join(SRC, 'mn-rich-core.js'), 'utf8');
const ENH = fs.readFileSync(path.join(SRC, 'mn-study-enhance.js'), 'utf8');
const ZONE = fs.readFileSync(path.join(SRC, 'mn-study-zone.js'), 'utf8');
const VOCAB = 'vocab.recite';
const SETS = [
  { topicid: 'SS-PHYSIO', title: '生理学', noteCount: 3998, documentCount: 9 },
  { topicid: 'SS-PATHO', title: '病理学', noteCount: 5752, documentCount: 48 }
];

let checks = 0, failures = [];
function ok(cond, msg) {
  checks++;
  if (cond) console.log('  OK  ' + msg);
  else { failures.push(msg); console.log('  FAIL ' + msg); }
}
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg); }

/* ------------------------------------------------------------ DOM 模拟 */
function El(tag) {
  const attrs = Object.create(null), kids = [], handlers = Object.create(null), q = Object.create(null);
  const e = {
    tagName: tag || 'div', innerHTML: '', textContent: '', value: '', className: '',
    style: { cssText: '' }, parentNode: null, _attrs: attrs, _handlers: handlers, _kids: kids, _q: q,
    classList: {
      _s: Object.create(null),
      add(x) { this._s[x] = 1; }, remove(x) { delete this._s[x]; },
      toggle(x) { if (this._s[x]) delete this._s[x]; else this._s[x] = 1; return !!this._s[x]; },
      contains(x) { return !!this._s[x]; }
    },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(attrs, n) ? attrs[n] : null; },
    setAttribute(n, v) { attrs[n] = String(v); },
    appendChild(c) { kids.push(c); c.parentNode = e; return c; },
    removeChild(c) { const i = kids.indexOf(c); if (i >= 0) kids.splice(i, 1); c.parentNode = null; return c; },
    insertBefore(c) { kids.push(c); c.parentNode = e; return c; },
    addEventListener(t, fn) { (handlers[t] = handlers[t] || []).push(fn); },
    querySelector(sel) { return q[sel] || (q[sel] = El('div')); },
    querySelectorAll() { return []; },
    attachShadow() { const r = El('shadow-root'); e._root = r; return r; },
    click() { (handlers.click || []).forEach(f => f({ target: e })); }
  };
  return e;
}
function makeStore() {
  const d = Object.create(null);
  return {
    get length() { return Object.keys(d).length; },
    key(i) { return Object.keys(d)[i]; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(d, k) ? d[k] : null; },
    setItem(k, v) { d[k] = String(v); },
    removeItem(k) { delete d[k]; }, _data: d
  };
}
function proxyBtn(label, text, on) {
  const b = El('button');
  b.textContent = text;
  b.className = on ? 'seg-item on' : 'seg-item';
  b._proxyLabel = label;
  b.click = function () { b._clicked = (b._clicked || 0) + 1; };
  return b;
}

const CATALOG_KEY = 'mnhub.mesh.v2.recite.catalog';
const SENTENCE = '炎症（inflammation）是具有**血管系统**的活体组织在各种损伤因子的刺激下所发生的以**防御反应为**主的**基本病理过程**。';
function itemsFixture(R) {
  const clo = R.cloze(SENTENCE);
  const base = {
    noteid: 'NOTE-1', path: '生理学 / 第四章 炎症 / 第一节 炎症概述',
    branch: ['生理学', '第四章 炎症', '第一节 炎症概述'],
    raw: '## 炎症的概念\n' + SENTENCE, plain: R.plain(SENTENCE),
    cardTitle: '炎症的概念', kind: 'mark', marks: 3, ink: false, excerpt: true,
    colorIndex: 7, linkedWrong: 2, wrongTotal: 4, source: 'mindmap', page: null,
    bookmd5: '', pin: false, score: 168, topicid: 'SS-PHYSIO', topicTitle: '生理学',
    blanks: clo.blanks, clozeText: clo.text, clozeHtml: clo.html
  };
  return [
    Object.assign({}, base, { id: 'hl:NOTE-1:0', type: 'highlight', title: '血管系统',
      hint: clo.text, score: 190 }),
    Object.assign({}, base, { id: 'kp:NOTE-1', type: 'kp', title: '炎症的概念', score: 40 }),
    Object.assign({}, base, { id: 'hl:NOTE-1:1', type: 'highlight', title: '防御反应为主',
      score: 150, linkedWrong: 0, wrongTotal: 0 }),
    Object.assign({}, base, { id: 'ink:NOTE-2', type: 'ink', title: '手写圈注卡',
      noteid: 'NOTE-2', ink: true, score: 95, blanks: [], clozeText: '', clozeHtml: '' }),
    Object.assign({}, base, { id: 'doc:1', type: 'highlight', title: '原生文档重点',
      source: 'document', page: 28, score: 130 })
  ];
}

async function main() {
  const store = makeStore();
  const body = El('body'), head = El('head');
  const toolbarSide = El('div');
  const sideBtns = [proxyBtn('side', '窄', true), proxyBtn('side', '标准'), proxyBtn('side', '宽')];
  const winBtns = [proxyBtn('win', '紧凑'), proxyBtn('win', '标准'),
    proxyBtn('win', '大'), proxyBtn('win', '自由'), proxyBtn('win', '全屏')];

  const doc = {
    readyState: 'complete', head, body,
    getElementById(id) { return id === 'mnz-style' ? null : (doc._byId && doc._byId[id]) || null; },
    createElement(t) { return El(t); },
    querySelector(sel) { return sel.indexOf('tb-side') >= 0 ? toolbarSide : null; },
    querySelectorAll(sel) {
      if (sel.indexOf('目录宽度') >= 0) return sideBtns;
      if (sel.indexOf('窗口尺寸') >= 0) return winBtns;
      return [];
    },
    addEventListener() {}
  };

  const focusCalls = [], apiCalls = [], published = [], requests = [];
  const winHandlers = Object.create(null);
  let closed = 0, apiMode = 'normal';
  let resolveTree;
  const mesh = {
    action() {}, onEvent() {},
    publish(t, d) { published.push({ topic: t, data: d }); },
    request(to, a, p) { requests.push({ to, action: a, params: p }); return Promise.resolve({ items: [] }); },
    api(p) {
      apiCalls.push(p);
      if (p.indexOf('/library/study-sets') === 0) {
        return Promise.resolve({ items: SETS });
      }
      if (/\/study-sets\/[^/]+\/tree/.test(p)) {
        if (apiMode === 'many-pages') {
          const cursor = +(p.match(/[?&]cursor=(\d+)/)?.[1] || 0);
          return Promise.resolve({ nodes: [{ noteid: `PAGED-${cursor}`, title: `分页卡片 ${cursor}`,
            texts: [{ text: `${SENTENCE} ${cursor}`, excerpt: true }] }], nextCursor: cursor < 6 ? String(cursor + 1) : null });
        }
        if (apiMode === 'mixed-text' || apiMode === 'mixed-missing') {
          return Promise.resolve({ nodes: [
            { noteid: 'MIX-1', title: '原生已有正文', texts: [{ text: SENTENCE, excerpt: true }] },
            { noteid: 'MIX-2', title: '按需读取正文' }
          ] });
        }
        if (apiMode === 'deferred') return new Promise(resolve => { resolveTree = resolve; });
        if (apiMode === 'incomplete') {
          return Promise.resolve({ nodes: [{ noteid: 'PARTIAL' }], nextCursor: 'more' });
        }
        if (apiMode === 'dup-nodes') {
          /* 复现真机「背诵对象重复 58 次」：同一 noteid 在分页/多子图里重复返回 */
          var dup = [];
          for (var d = 0; d < 58; d++) {
            dup.push({ noteid: 'DUP-1', title: '异同对比与核心鉴别要点', parent: 'R', depth: 1, childCount: 0,
              texts: [{ text: '## 异同对比与核心鉴别要点\n' + SENTENCE, excerpt: true, kind: 'text' }], hasInk: false });
          }
          dup.push({ noteid: 'UNIQ-2', title: '唯一卡片', parent: 'R', depth: 1, childCount: 0,
            texts: [{ text: '另一张不同卡片的内容', excerpt: true, kind: 'text' }], hasInk: false });
          return Promise.resolve({ nodes: dup, nextCursor: null });
        }
        if (apiMode === 'no-texts') {
          return Promise.resolve({
            nodes: [
              { noteid: 'B1', title: '绪论', parent: null, depth: 0, childCount: 1 },
              { noteid: 'B2', title: '炎症的概念', parent: 'B1', depth: 1, childCount: 0 }
            ], nextCursor: null
          });
        }
        return Promise.resolve({
          nodes: [
            { noteid: 'T1', title: '绪论', parent: null, depth: 0, childCount: 1, texts: [] },
            { noteid: 'T2', title: '炎症的概念', parent: 'T1', depth: 1, childCount: 0,
              texts: [{ text: '## 炎症的概念\n' + SENTENCE, excerpt: true, kind: 'text' }], hasInk: false },
            { noteid: 'T3', title: '纤维素性炎', parent: 'T1', depth: 1, childCount: 0,
              texts: [{ text: '黏膜; 假膜性炎', excerpt: true, kind: 'text' }], hasInk: true }
          ], nextCursor: null
        });
      }
      if (p === '/notes/batch-get') {
        if (apiMode === 'mixed-text') return Promise.resolve({ items: [
          { noteid: 'MIX-2', texts: [{ text: `${SENTENCE} 补读`, excerpt: true }] }
        ] });
        if (apiMode === 'mixed-missing') return Promise.resolve({ items: [] });
        return Promise.resolve({ items: [
          { noteid: 'B2', title: '炎症的概念', hasInk: false,
            texts: [{ text: '## 炎症的概念\n' + SENTENCE, excerpt: true, kind: 'text' }] }
        ] });
      }
      return Promise.resolve({});
    },
    focusCard(p) { focusCalls.push(p); return Promise.resolve({ ok: true, noteid: p.noteid, note: '定位请求已发出' }); }
  };

  const sb = {
    console, localStorage: store, setTimeout: () => 0, setInterval: () => 0,
    clearTimeout() {}, Promise, Date, Math, JSON, document: doc, MNMesh: mesh,
    addEventListener(t, fn) { (winHandlers[t] = winHandlers[t] || []).push(fn); },
    mn: { close() { closed++; } }
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(CORE, sb, { filename: 'mn-rich-core.js' });
  const R = sb.MNRich;
  store.setItem(CATALOG_KEY, JSON.stringify({
    v: 3, at: Date.now(), from: 'com.allen.quiz', topicid: 'SS-PHYSIO', topicTitle: '生理学',
    items: itemsFixture(R), stats: { kp: 1, highlight: 3, ink: 1, document: 1 },
    totalScanned: 12
  }));

  /* zone 必须先于 enhance 加载（enhance boot 时检测 MNZone） */
  const zsrc = ZONE.replace('__STUDY_SETS__', JSON.stringify(SETS))
    .replace('__ZONE_THEME_CSS__', JSON.stringify('/* 英语分区真实样式表（测试替身） */'));
  ok(!/__STUDY_SETS__/.test(zsrc), '学习集快照占位符已注入');
  ok(!/__ZONE_THEME_CSS__/.test(zsrc), '英语分区样式表占位符已注入');
  ok(!/ctx\.request\(ctx\.ids\.quiz/.test(zsrc), '知识点分区不再向刷题插件发阻塞请求');
  ok(!/插件未响应/.test(zsrc), '源码里已清除「插件未响应」文案');
  vm.runInContext(zsrc, sb, { filename: 'mn-study-zone.js' });
  ok(!!sb.MNZone && sb.MNZone.version === '1.4.0',
    '分区页面挂到 window.MNZone（0.8.9 内嵌刷题页签，保留旧宿主兼容路径）');

  const esrc = ENH.replace(/__SELF_ID__/g, VOCAB)
    .replace(/__SELF_NAME__/g, '背诵助手')
    .replace(/__SELF_VERSION__/g, '0.2.7');
  vm.runInContext(esrc, sb, { filename: 'mn-study-enhance.js' });
  ok(!!sb.MNStudy && sb.MNStudy.ui() === null,
    '0.8.8：背诵助手增强层启动后不再挂任何知识点 UI（功能已迁刷题）');
  /* 产物里 vocab.recite 不加载 mn-study-zone.js；这里显式 install 覆盖
     旧单包兼容路径（ctx.ids.self = vocab.recite），锁住原「英语 / 知识点」
     双分区行为无回归。刷题宿主的新行为由 v088-recite-move.test.js 覆盖。 */
  const zoneCtx = sb.MNStudy.zoneCtx();
  const ui = sb.MNZone.install(zoneCtx);
  ok(ui && ui.version === '1.4.0' && ui.quizHost() === false && ui.embedded() === false,
    '旧背诵助手兼容路径仍可安装完整分区页面（非刷题宿主，仍是覆盖层形态）');

  await Promise.resolve(); await Promise.resolve();
  const st = ui.state;
  const tools = body._kids.filter(x => x.id === 'mnz-tools')[0];
  const styleNode = head._kids.filter(x => x.id === 'mnz-style')[0];
  ok(!!tools && tools.parentNode === body, '右上角工具条独立于 React 工具栏，挂在 body');
  ok(!!styleNode && styleNode.textContent.indexOf('z-index:2147483400') >= 0,
    '工具条层级高于全屏知识点覆盖层');
  ok(!!tools && tools.innerHTML.indexOf('data-tools="close"') >= 0, '右上角工具条含关闭键');
  ok(!!tools && tools.innerHTML.indexOf('data-tools="settings"') >= 0, '右上角工具条含设置入口');
  ok(!!tools && tools.innerHTML.indexOf('data-zone="knowledge"') >= 0, '右上角工具条含英语/知识点分区切换');
  ok(!!styleNode && styleNode.textContent.indexOf('.toolbar .tb-scroll .seg.small') >= 0,
    '顶部窗口/间距档位已隐藏');
  ok(styleNode.textContent.indexOf('#mnz-settings') >= 0, '设置面板样式已注入');

  const host = body._kids.filter(x => x._root)[0];
  ok(!!host, '分区页面挂在 shadow DOM 宿主上');
  const root = host._root;
  const overlay = root._q['[data-z]'];
  ok(!!overlay, '分区根容器已创建');

  /* ---------- 1. 分区切换 ---------- */
  ok(st.zone === 'english' || st.zone === 'knowledge', '分区状态已初始化');
  function fireTools(attrs) {
    const t = El('button');
    Object.keys(attrs).forEach(k => t.setAttribute(k, attrs[k]));
    t.parentNode = tools;
    (tools._handlers.click || []).forEach(f => f({ target: t }));
  }
  fireTools({ 'data-zone': 'knowledge' });
  ok(st.zone === 'knowledge' && host.style.display === 'block', '切到知识点分区后全屏页面显示');
  ok(overlay.innerHTML.indexOf('背诵助手 · 知识点') >= 0, '知识点分区有独立标题');
  ok(overlay.innerHTML.indexOf('data-selset') >= 0, '知识点分区有学习集选择器');
  ok(overlay.innerHTML.indexOf('生理学') >= 0 && overlay.innerHTML.indexOf('病理学') >= 0,
    '下拉里列出刷题的学习集（实时清单）');
  ok(st.setsSource === 'live', '学习集来自实时接口');
  fireTools({ 'data-zone': 'english' });
  ok(st.zone === 'english' && host.style.display === 'none', '切回英语分区后主界面露出');
  fireTools({ 'data-zone': 'knowledge' });

  /* ---------- 1b. 与英语分区同款版式 ---------- */
  ok(overlay.innerHTML.indexOf('class="app ') >= 0, '知识点分区复用英语 .app 设计令牌容器');
  ok(overlay.innerHTML.indexOf('class="toolbar"') >= 0, '顶部导航复用英语 .toolbar');
  ok(overlay.innerHTML.indexOf('class="layout"') >= 0 && overlay.innerHTML.indexOf('class="sidebar"') >= 0,
    '左右分栏复用英语 .layout / .sidebar');
  ok(overlay.innerHTML.indexOf('class="pane mz"') >= 0 &&
     overlay.innerHTML.indexOf('class="mz-kpis"') >= 0 &&
     overlay.innerHTML.indexOf('class="mz-grid"') >= 0,
    '合并页用紧凑 KPI 行 + 自适应图表卡网格，仍落在英语 .pane 里');
  ok(overlay.innerHTML.indexOf('class="mz-kpi ') >= 0 &&
     overlay.innerHTML.indexOf('class="mz-row"') >= 0 &&
     overlay.innerHTML.indexOf('mz-bar') >= 0,
    'KPI / 条形分布复用同一套设计令牌，一屏给全数字');
  ok(overlay.innerHTML.indexOf('<footer class="ft">') >= 0, '底部状态栏复用英语 .ft');
  ok(overlay.innerHTML.indexOf('class="seg-item') >= 0 && overlay.innerHTML.indexOf('class="chip') >= 0,
    '分段控件与筛选胶囊复用英语 .seg-item / .chip');

  /* ---------- 2. 四个页面 ---------- */
  function fireZone(attrs, evt) {
    const t = El('button');
    Object.keys(attrs).forEach(k => t.setAttribute(k, attrs[k]));
    if (attrs.value !== undefined) t.value = attrs.value;
    t.parentNode = root;
    const hs = root._handlers[evt || 'click'] || [];
    hs.forEach(f => f({ target: t }));
  }
  fireZone({ 'data-tab': 'overview' });
  const ovHtml = overlay.innerHTML;
  ok(ovHtml.indexOf('总览 · 分析') >= 0 && ovHtml.indexOf('知识点 · 总览与分析') >= 0,
    '「概览」与「分析总览」已合并成一个页签 / 一页');
  ok(ovHtml.indexOf('知识点总数') >= 0 && ovHtml.indexOf('已掌握占比') >= 0 &&
     ovHtml.indexOf('待复习') >= 0,
    '合并页一排 KPI 给全总数 / 掌握度 / 待复习');
  ok(ovHtml.indexOf('掌握程度') >= 0 && ovHtml.indexOf('重要度分布') >= 0 &&
     ovHtml.indexOf('按类型 / 来源') >= 0 && ovHtml.indexOf('章节分布') >= 0 &&
     ovHtml.indexOf('近 14 天复习') >= 0 && ovHtml.indexOf('排序权重') >= 0,
    '合并页一次聚合复用出六张图表卡，不再两页各算一遍');
  ok(ovHtml.indexOf('本轮范围') >= 0 && ovHtml.indexOf('mz-tools') >= 0,
    '本轮范围收成一行紧凑控件，不再单独占一张卡');
  ok(ovHtml.indexOf('必背目录') < 0 && ovHtml.indexOf('学习集清单') < 0 &&
     ovHtml.indexOf('class="pane-section inset"><h3 class="sub-title">来源') < 0,
    '「必背目录 / 来源 / 学习集清单」堆叠统计卡已隐藏');
  ok(ovHtml.indexOf('目录 · 层级') >= 0, '侧栏保留刷题同款目录树标题');
  ok(ovHtml.indexOf('class="catalog"') >= 0 &&
     ovHtml.indexOf('zt-head') >= 0 && ovHtml.indexOf('zt-lv') >= 0,
    '侧栏层级树复用英语 .catalog 容器并带 L1/L2/L3 徽标');
  ok(ovHtml.indexOf('data-fold=') >= 0 && ovHtml.indexOf('data-branch=') >= 0,
    '侧栏树折叠与章节筛选是独立事件');
  ok(ovHtml.indexOf('已完整读取') >= 0, '侧栏只留一行读取完整度脚注');
  fireZone({ 'data-tab': 'catalog' });
  ok(overlay.innerHTML.indexOf('目录层级在左侧栏') >= 0 &&
     overlay.innerHTML.indexOf('<div class="tree">') < 0,
    '目录层级已搬进侧栏，主区不再重复渲染树');
  ok(overlay.innerHTML.indexOf('背诵对象') >= 0, '目录页列出背诵对象');
  /* 旧偏好 / 旧自动化仍会点 analysis：必须归一到合并页而不是空白 */
  fireZone({ 'data-tab': 'analysis' });
  ok(st.tab === 'overview', '旧 analysis 页签归一到合并后的「总览 · 分析」');
  ok(overlay.innerHTML.indexOf('知识点 · 总览与分析') >= 0 &&
     overlay.innerHTML.indexOf('mz-kpis') >= 0,
    '旧分析页签直接渲染同一张合并页，不留空页面');
  fireZone({ 'data-tab': 'study' });
  let html = overlay.innerHTML;
  ok(html.indexOf('<h2>炎症的概念</h2>') >= 0, '背诵卡片加上了标题');
  ok(html.indexOf('data-mode="cloze"') >= 0 && html.indexOf('data-mode="full"') >= 0,
    '可在「划重点填空 / 背诵全文」之间切换');
  ok((html.match(/【____】/g) || []).length >= 2, '划重点填空一次挖掉多处重点');
  ok(html.indexOf('data-mnr-blank=') >= 0, '每个空可单独揭开');
  ok(html.includes('↗ 定位关联卡片'), '原生文档摘录保留关联卡定位，并和文档来源区分');

  /* ---------- 3. 模式切换与揭答案 ---------- */
  fireZone({ 'data-mode': 'full' });
  html = overlay.innerHTML;
  ok(html.indexOf('完整内容') >= 0 && (html.match(/【____】/g) || []).length === 0,
    '背诵全文模式隐藏整段、不挖空');
  fireZone({ 'data-act': 'reveal' });
  /* 真机反馈修复：目录项只存 320 字预览，揭示时按 noteid 取全文；本例正文 < 320 字，
     直接落盘的预览即完整内容。断言改为校验「揭示后能看到原文要点（血管系统）」，
     与旧版校验渲染标注文案等价，更贴合「全文模式可显示原文」的语义。 */
  ok(overlay.innerHTML.indexOf('血管系统') >= 0, '全文模式可显示原文');
  fireZone({ 'data-mode': 'cloze' });
  fireZone({ 'data-act': 'reveal' });
  ok(overlay.innerHTML.indexOf('划重点答案') >= 0, '填空模式揭晓答案');
  ok(overlay.innerHTML.indexOf('血管系统') >= 0, '答案含全部重点');

  /* ---------- 4. 定位原卡 ---------- */
  fireZone({ 'data-act': 'focus' });
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  ok(focusCalls.length === 1, '点了定位原卡后确实发起一次请求');
  ok(focusCalls[0] && focusCalls[0].noteid === 'NOTE-1', '传入 noteid（不再是字符串裸传）');
  ok(focusCalls[0] && focusCalls[0].topicid === 'SS-PHYSIO', '带上所属学习集 topicid');
  await Promise.resolve();
  ok(overlay.innerHTML.indexOf('定位请求已发出') >= 0, '定位结果回显在卡片上，不再静默失败');

  /* ---------- 5. 右上角设置与关闭 ---------- */
  fireTools({ 'data-tools': 'settings' });
  ok(st.settingsOpen === true, '设置面板已打开');
  const panel = body._kids.filter(x => x.id === 'mnz-settings')[0];
  ok(!!panel, '设置面板挂在右上角');
  ok(panel && panel.innerHTML.indexOf('data-proxy="side:') >= 0 &&
    panel.innerHTML.indexOf('data-proxy="win:') >= 0, '窗口尺寸与目录宽度档位已收进设置');
  const pTarget = El('button');
  pTarget.setAttribute('data-proxy', 'win:4');
  pTarget.parentNode = panel;
  (panel._handlers.click || []).forEach(f => f({ target: pTarget }));
  ok(winBtns[4]._clicked === 1, '点设置里的档位会代理点原按钮（全屏）');
  fireTools({ 'data-tools': 'close' });
  ok(closed === 1, '右上角 ✕ 调用 mn.close() 关闭面板');

  /* ---------- 6. 学习集选择 → 自建目录 ---------- */
  const before = sb.MNStudy.catalog().topicid;
  fireZone({ 'data-selset': '', value: 'SS-PATHO' }, 'change');
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  await Promise.resolve(); await Promise.resolve();
  ok(st.topicid === 'SS-PATHO', '选中另一个刷题学习集');
  const cat = sb.MNStudy.catalog();
  ok(cat && cat.topicid === 'SS-PATHO' && cat.topicTitle === '病理学', '目录切换到所选学习集');
  ok(cat && cat.source === 'zone-tree', '不在共享目录里的学习集由分区页读 tree 自建');
  ok(cat && cat.items.length > 0, '自建目录生成了背诵对象');
  ok(cat.items.some(x => x.branch && x.branch.length), '自建目录保留层级路径');
  /* 0.8.7：落盘出口统一索引化，挖空大字段不落盘，由揭示时 fillRaw() 重建。
     重建行为由 v087-index-catalog.test.js 直接跑真实 fillRaw 源码验证。 */
  ok(cat.items.some(x => x.rawLen > (x.raw || '').length) &&
     cat.items.every(x => !x.clozeText && !x.clozeHtml),
    '自建目录落盘为索引形态：挖空不占配额，rawLen > raw 保证揭示时补全文');
  ok(apiCalls.some(x => x.indexOf('/study-sets/SS-PATHO/tree') === 0), '读取所选学习集的脑图树');
  ok(before === 'SS-PHYSIO', '原学习集未被就地改写');
  ok(published.some(x => x.topic === 'quiz.catalogUpdated'), '切换后广播目录更新给其它插件');

  /* ---------- 7. 划重点识别优化（内核 v2） ---------- */
  ok(R.version === '2.1.1', '富文本内核升级到 v2.1.1（含习题识别与答案卡守卫）');
  eq(R.highlightCandidates(SENTENCE).map(x => x.text),
    ['血管系统', '防御反应为', '基本病理过程'], '识别全部三处划重点');
  const c = R.cloze(SENTENCE);
  ok(c.count === 3, '一次生成三个空');
  ok(c.blanks.indexOf('防御反应为主') >= 0, '粘着字截断自动补成「防御反应为主」');
  ok(R.hasHighlight('机体对刺激所产生的应答性变化称为反应') === false,
    '无标记整句不再被当成划重点');
  ok(R.cloze('机体对刺激所产生的应答性变化称为反应').count === 0, '无重点整句不产生空');
  eq(R.highlightCandidates('如★★★<b>尿毒症的尿素</b>或外源性毒物').map(x => x.text),
    ['尿毒症的尿素'], '识别 HTML 里带 ★★★ 的 <b> 重点');
  ok(R.titleOf('## 炎症的分类\n正文', '回退') === '炎症的分类', '从 Markdown 抽标题');
  ok(R.titleOf('普通正文', '卡片标题') === '卡片标题', '无标题时回退到卡片标题');

  /* ---------- 8. tree 不带正文时用 batch-get 兜底 ---------- */
  apiMode = 'no-texts';
  fireZone({ 'data-selset': '', value: 'SS-PHYSIO' }, 'change');
  await new Promise(res => setImmediate(res));
  await new Promise(res => setImmediate(res));
  ok(apiCalls.some(x => x === '/notes/batch-get'), 'tree 不返回正文时自动走 batch-get 兜底');
  const cat2 = sb.MNStudy.catalog();
  ok(cat2 && cat2.topicid === 'SS-PHYSIO' && cat2.items.length > 0, '兜底后仍能生成所选学习集的知识点');
  ok(cat2.items.some(x => String(x.raw || '').indexOf('血管系统') >= 0), '兜底正文包含原始划重点');

  /* ---------- 9. 0.7.11：右下角自由调整窗口 + 知识点双来源 ---------- */
  ok(String(host.style.cssText).indexOf('pointer-events:none;') >= 0,
    '知识点覆盖层宿主设 pointer-events:none，不再挡住原生 resize 手柄');
  ok(String(root.innerHTML).indexOf('.mnz-grip') >= 0,
    '阴影根自带 resize 手柄样式');
  ok(String(root.innerHTML).indexOf('clip-path:polygon(0 0') < 0 &&
     String(root.innerHTML).indexOf('width:100vw;height:100vh;height:100dvh') >= 0 &&
     String(root.innerHTML).indexOf('translateZ(0)') >= 0,
    '0.7.12 窗口修复：去掉 .z 蒙版，改全视口尺寸 + 独立合成层');
  ok((winHandlers.resize || []).length > 0,
    '0.7.12 已绑定 window.resize 强制重绘（解决 mn.size 后的黑块 / 空白）');
  (winHandlers.resize || []).forEach(f => f({}));
  ok(overlay.style.transform === 'translateZ(0)',
    'resize 后覆盖层切回独立合成层，内容按新尺寸重排');
  const grip = root._q['[data-grip]'];
  ok(!!grip && (grip._handlers.pointerdown || []).length > 0 &&
     (grip._handlers.pointermove || []).length > 0 &&
     (grip._handlers.pointerup || []).length > 0,
    'resize 手柄绑定 pointerdown / move / up');
  const sizeCalls = [];
  sb.mn.size = (w, h) => sizeCalls.push([w, h]);
  sb.innerWidth = 620; sb.innerHeight = 760;
  sb.screen = { availWidth: 1440, availHeight: 900 };
  const pEv = (x, y) => ({ clientX: x, clientY: y, pointerId: 1, preventDefault() {} });
  (grip._handlers.pointerdown || []).forEach(f => f(pEv(100, 100)));
  (grip._handlers.pointermove || []).forEach(f => f(pEv(180, 140)));
  (grip._handlers.pointerup || []).forEach(f => f({ pointerId: 1 }));
  ok(sizeCalls.length > 0 && sizeCalls[0][0] > 620 && sizeCalls[0][1] > 760,
    '拖动右下角确实调用 mn.size() 放大面板');
  ok(store.getItem('vocab.windowSize') === 'free' &&
     JSON.parse(store.getItem('vocab.windowSize.free') || '{}').w > 620,
    '自由尺寸写入原生同款持久化键');

  /* 两套来源共用一份目录，只换读取口径，互不写对方数据 */
  const cur = sb.MNStudy.catalog();
  ok(!!cur && Array.isArray(cur.items) && cur.items.length >= 3,
    '当前目录可用于「全部 / 错题」双来源切分');
  cur.items.forEach(it => { it.linkedWrong = 0; });
  cur.items[0].linkedWrong = 2;
  cur.items[2].linkedWrong = 1;
  /* 刷新会从共享键重载目录，所以按真实运行方式把改动写回 localStorage */
  store.setItem(CATALOG_KEY, JSON.stringify(cur));
  const sc = ui.scopeCounts();
  ok(sc.all === cur.items.length && sc.wrong === 2,
    '来源计数：全部 ' + cur.items.length + ' 条 / 错题标注 2 条');
  fireZone({ 'data-scope': 'wrong' });
  ok(st.scope === 'wrong' && ui.computeStats().total === 2,
    '点「⚑ 错题知识点」后统计只算 2 条错题标注知识点');
  ok(String(overlay.innerHTML).indexOf('⚑ 错题') >= 0,
    '目录状态条标明当前来源');
  ok(JSON.parse(store.getItem('vocab.recite.zone.prefs.v1') || '{}').scope === 'wrong',
    '来源选择持久化到分区偏好');
  ok(sb.MNStudy.state.scope === 'wrong',
    '增强层背诵队列与分区来源口径一致');
  fireZone({ 'data-scope': 'all' });
  ok(st.scope === 'all' && ui.computeStats().total === cur.items.length,
    '切回「◆ 全部知识点」恢复全量，另一套数据未被清空');

  /* ---------- 10. 真机「背诵对象重复 58 次」：tree 重复 noteid 必须去重 ---------- */
  apiMode = 'dup-nodes';
  fireZone({ 'data-selset': '', value: 'SS-PATHO' }, 'change');
  await new Promise(res => setImmediate(res));
  await new Promise(res => setImmediate(res));
  await new Promise(res => setImmediate(res));
  const catDup = sb.MNStudy.catalog();
  /* 注意：同一 noteid 正常会产生多条目录项（1 条 kp + N 条 highlight + 可能的 ink），
     这是设计使然。真机 bug 是「同一 noteid 被重复扫描 58 次」，去重后应只剩
     每个 (noteid, key) 一条。因此校验 id 唯一性，而不是 noteid 唯一性。 */
  const dupIdCount = {};
  (catDup.items || []).forEach(x => { dupIdCount[x.id] = (dupIdCount[x.id] || 0) + 1; });
  const maxDup = Math.max.apply(null, Object.keys(dupIdCount).map(k => dupIdCount[k]).concat([0]));
  ok(maxDup === 1, 'tree 返回 58 个相同 noteid 时目录项 id 已去重（最大重复 ' + maxDup + '）');
  ok(catDup.stats && catDup.stats.dupSkipped === 57,
    '去重统计 dupSkipped = 57（58 个重复里跳掉 57）');
  const kpDup = (catDup.items || []).filter(x => x.id === 'kp:DUP-1').length;
  ok(kpDup === 1, '同一 noteid 的知识点主项只保留 1 条（实测 ' + kpDup + '）');
  ok(catDup.items.some(x => x.noteid === 'UNIQ-2'), '不同 noteid 的卡片未被误删');
  ok((catDup.items || []).filter(x => x.noteid === 'DUP-1').length === 4,
    'DUP-1 去重后保留 1 kp + 3 highlight = 4 条（同 noteid 的多类型项合法）');

  /* L2 分区经同一 UI 入口刷新，保留原始目录直至新结果安全落盘。 */
  vm.runInContext(fs.readFileSync(path.join(SRC, 'mn-store-bridge.js'), 'utf8'), sb);
  let sharedReads = 0, cacheOps = 0;
  sb.MNCore = { read() { sharedReads++; return { data: { items: [{ id: 'slim' }] } }; } };
  sb.MNDataBoundary = { cache: { scan() { cacheOps++; }, clear() { cacheOps++; } } };
  const shardKey = CATALOG_KEY + '.shard.old.0';
  store.setItem(shardKey, 'historical shard');
  const baselineHead = store.getItem(CATALOG_KEY);
  fireZone({ 'data-act': 'clearcache' });
  fireZone({ 'data-act': 'clearcache' });
  ok(cacheOps === 0 && store.getItem(CATALOG_KEY) === baselineHead && store.getItem(shardKey) === 'historical shard',
    'L2 两次点击清理仍保留权威目录与旧分片');

  const settle = () => new Promise(resolve => setImmediate(resolve));
  apiMode = 'incomplete';
  fireZone({ 'data-act': 'resync' });
  await settle();
  ok(sharedReads === 0 && store.getItem(CATALOG_KEY) === baselineHead,
    'L2 重读不经共享快照回灌，尚有下一页时保留原目录');

  apiMode = 'deferred';
  fireZone({ 'data-act': 'resync' });
  const newerHead = JSON.stringify({ ...JSON.parse(baselineHead), at: Date.now() + 60_000 });
  store.setItem(CATALOG_KEY, newerHead);
  resolveTree({ nodes: [{ noteid: 'OLD', texts: [{ text: SENTENCE }] }] });
  await settle();
  ok(store.getItem(CATALOG_KEY) === newerHead && st.syncMsg.includes('共享目录已更新'),
    'L2 异步读取不能覆盖其他面板先写入的目录');

  apiMode = 'normal';
  const saveCatalog = zoneCtx.saveCatalog;
  const eventsBefore = published.length;
  fireZone({ 'data-act': 'resync' });
  await settle();
  ok(store.getItem(CATALOG_KEY) === newerHead && published.length === eventsBefore &&
     zoneCtx.catalog().items.some(item => item.noteid === 'DUP-1') && st.syncMsg.includes('已保留现有目录'),
    '候选重读缺少既有条目时保留共享清单及当前视图，不发布目录更新');

  store.removeItem(CATALOG_KEY);
  zoneCtx.saveCatalog = () => ({ mode: 'preserved', complete: false });
  fireZone({ 'data-act': 'resync' });
  await settle();
  ok(store.getItem(CATALOG_KEY) === null && published.length === eventsBefore &&
     st.syncMsg.includes('未能通过校验或保存'), 'L2 写入失败不替换旧目录或发出成功事件');

  zoneCtx.saveCatalog = saveCatalog;
  fireZone({ 'data-act': 'resync' });
  await settle();
  ok(JSON.parse(store.getItem(CATALOG_KEY)).items.some(item => item.noteid === 'T2') &&
     published.length === eventsBefore + 1 && sharedReads === 0, 'L2 可显式保存通过校验的原生重读结果');
  fireZone({ 'data-act': 'resync' });
  await settle();
  ok(published.length === eventsBefore + 2, '同一学习集且覆盖旧条目时可更新共享目录');

  store.removeItem(CATALOG_KEY);
  apiMode = 'many-pages';
  fireZone({ 'data-act': 'resync' });
  await settle();
  ok(JSON.parse(store.getItem(CATALOG_KEY)).items.some(item => item.noteid === 'PAGED-6'),
    'L2 原生树超过旧五页上限时继续读取，最后一页进入目录');

  store.removeItem(CATALOG_KEY);
  apiMode = 'mixed-text';
  fireZone({ 'data-act': 'resync' });
  await settle();
  const mixedHead = store.getItem(CATALOG_KEY);
  ok(JSON.parse(mixedHead).items.some(item => item.noteid === 'MIX-2'),
    'L2 混合返回时仍按需补读缺少正文字段的卡片');
  apiMode = 'mixed-missing';
  fireZone({ 'data-act': 'resync' });
  await settle();
  ok(store.getItem(CATALOG_KEY) === mixedHead && st.syncMsg.includes('原生卡片读取未完成'),
    'L2 原生补读漏卡时，保留上一份完整目录并提示');

  const savedHead = store.getItem(CATALOG_KEY);
  const savedCatalog = JSON.parse(savedHead);
  store.setItem(CATALOG_KEY, JSON.stringify({ ...savedCatalog, count: savedCatalog.items.length + 1 }));
  const unmodifiedHead = store.getItem(CATALOG_KEY);
  zoneCtx.loadCatalog();
  ok(store.getItem(CATALOG_KEY) === unmodifiedHead, 'L2 加载目录不自动改写旧计数');
  store.removeItem(CATALOG_KEY);
  const incomplete = zoneCtx.saveCatalog({ ...savedCatalog, truncated: true });
  ok(incomplete.complete === false && store.getItem(CATALOG_KEY) === null,
    'L2 没有旧目录时也不发布明确截断的目录');
  store.setItem(CATALOG_KEY, savedHead);

  /* ---------- 汇总 ---------- */
  console.log('\n=== 汇总 ===');
  console.log('断言 ' + checks + ' 项，失败 ' + failures.length + ' 项');
  if (failures.length) { failures.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('ALL PASS');
}

main().catch(e => { console.error(e); process.exit(1); });
