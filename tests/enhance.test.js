/* MN Study Enhance 无头回归测试
 * VM 里同时跑「刷题 / 背诵助手 / 中枢」三个面板，共用一份 localStorage。
 * 覆盖：Markdown+HTML 安全渲染、划重点抽取、原生文档摘录扫描、
 *       错题关联加权、背诵排程、跨插件目录与掌握度回写。
 * 运行：node tests/enhance.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CORE = fs.readFileSync(path.join(__dirname, '..', 'src', 'mn-rich-core.js'), 'utf8');
const ENH = fs.readFileSync(path.join(__dirname, '..', 'src', 'mn-study-enhance.js'), 'utf8');
const IDS = { HUB: 'com.allen.studyhub', QUIZ: 'com.allen.quiz', VOCAB: 'vocab.recite' };
const VERS = { [IDS.HUB]: '0.7.6', [IDS.QUIZ]: '0.9.44', [IDS.VOCAB]: '0.2.6' };
const NAMES = { [IDS.HUB]: '学习中枢', [IDS.QUIZ]: '刷题', [IDS.VOCAB]: '背诵助手' };

let checks = 0, failures = [];
function ok(cond, msg) {
  checks++;
  if (cond) console.log('  OK  ' + msg);
  else { failures.push(msg); console.log('  FAIL ' + msg); }
}
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg); }

function makeStore() {
  const data = Object.create(null);
  return {
    get length() { return Object.keys(data).length; },
    key(i) { return Object.keys(data)[i]; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    removeItem(k) { delete data[k]; },
    _data: data
  };
}

function mockApi(p) {
  if (/\/study-sets\/[^/]+\/documents$/.test(p)) {
    return { items: [{ bookmd5: 'md5-physio', title: '生理学' }] };
  }
  if (/\/documents\/[^/]+\/excerpts/.test(p)) {
    return {
      items: [
        { text: '机体要生存，就得不断与环境进行**物质**和**能量**交换' + '普通正文。'.repeat(50) +
          '只存在于原生长摘录末尾', cardNoteId: 'N1', page: 28 },
        { text: '单纯扩散不需要膜蛋白帮助', cardNoteId: 'N2', page: 14 }
      ],
      nextCursor: null, total: 2
    };
  }
  return {};
}

const TABLE = [
  '## 炎症的分类',
  '<table style="width:100%; border-collapse: collapse;">',
  '  <thead><tr style="background-color: rgb(176, 196, 222);"><th style="padding: 8px;">分类依据</th></tr></thead>',
  '  <tbody><tr><td style="border: 1px solid #ccc;">变质性炎、渗出性炎</td></tr></tbody>',
  '</table>'
].join('\n');

function fakeQuizState() {
  const cards = {
    N1: {
      noteid: 'N1', title: '兴奋性', preview: '兴奋性', texts: [], comments: [], values: {}, children: [],
      hasInk: false,
      raw: {
        noteid: 'N1', title: '兴奋性', hasInk: false,
        metadata: { colorIndex: 7, fillIndex: 1 },
        sourceAnchor: { hasExcerpt: true, page: 29 },
        texts: [{ index: 1, excerpt: true, kind: 'text', text: '**活组织**细胞接受**刺激**产生**反应**的**能力或特性**称为兴奋性（excitability）。' }],
        comments: []
      }
    },
    N2: {
      noteid: 'N2', title: '炎症的分类', preview: '炎症的分类', texts: [], comments: [], values: {}, children: [],
      hasInk: true,
      raw: {
        noteid: 'N2', title: '炎症的分类; {{炎症的分类}}', hasInk: true,
        metadata: { colorIndex: 8, fillIndex: 1 }, sourceAnchor: { hasExcerpt: false },
        texts: [{ index: 1, excerpt: false, kind: 'text', text: TABLE }], comments: []
      }
    },
    N3: {
      noteid: 'N3', title: '题目 1', preview: '题目 1', texts: [], comments: [], values: { wrongCount: 3 }, children: [],
      hasInk: false,
      raw: { noteid: 'N3', title: '题目 1', texts: [], comments: [], hasInk: false }
    },
    /* 0.7.9：用户截图里的习题来源节点 + 它下面的题卡，必须与知识点分开 */
    EX1: {
      noteid: 'EX1', title: '生理病理2000题【炎症习题】', preview: '', texts: [], comments: [], values: {}, children: [],
      hasInk: false,
      raw: { noteid: 'EX1', title: '生理病理2000题【炎症习题】', texts: [{ index: 1, text: '题库说明' }], comments: [], hasInk: false }
    },
    Q1: {
      noteid: 'Q1', title: '1、炎症的定义', preview: '', texts: [], comments: [], values: {}, children: [],
      hasInk: false,
      raw: { noteid: 'Q1', title: '1、炎症的定义', hasInk: false, comments: [],
        texts: [{ index: 1, text: 'A. 甲' }, { index: 2, text: 'B. 乙' },
                { index: 3, text: 'C. 丙' }, { index: 4, text: '答案：B' }] }
    }
  };
  return { cards, nodes: {
    N1: {}, N2: { hasInk: true }, N3: {},
    EX1: { title: '生理病理2000题【炎症习题】', parent: 'N2' },
    Q1: { title: '1、炎症的定义', parent: 'EX1' }
  }, topicid: 'SS-TEST', topicTitle: '生理学' };
}

function fakeEl() {
  const e = {
    innerHTML: '', textContent: '', style: { cssText: '' }, _attrs: {}, parentNode: null,
    classList: {
      _s: Object.create(null),
      add(x) { this._s[x] = 1; }, remove(x) { delete this._s[x]; },
      toggle(x) { if (this._s[x]) delete this._s[x]; else this._s[x] = 1; },
      contains(x) { return !!this._s[x]; }
    },
    getAttribute(n) { return this._attrs[n] || null; },
    setAttribute(n, v) { this._attrs[n] = String(v); },
    appendChild() {}, insertBefore() {}, addEventListener() {},
    querySelector() { return fakeEl(); }, querySelectorAll() { return []; },
    attachShadow() { return fakeRoot(); }
  };
  return e;
}
function fakeRoot() {
  const cache = Object.create(null);
  const r = fakeEl();
  r.attachShadow = undefined;
  r.querySelector = (sel) => cache[sel] || (cache[sel] = fakeEl());
  return r;
}

function makePanel(id, store, withS, withUI, l2Store, reviewTrial) {
  const actions = {}, events = {}, published = [], requests = [];
  const sb = {
    console, localStorage: store,
    setTimeout: () => 0, setInterval: () => 0,
    Promise, Date, Math, JSON,
    document: {
      readyState: 'complete',
      head: { appendChild() {} },
      body: { appendChild() {} },
      getElementById() { return null; },
      createElement() { return withUI ? fakeEl() : { style: { cssText: '' }, textContent: '', appendChild() {} }; },
      querySelectorAll() { return []; },
      addEventListener() {}
    }
  };
  sb.window = sb;
  if (reviewTrial) sb.MNStudyReviewTrialStore = reviewTrial;
  sb.MNMesh = {
    id,
    action(n, fn) { actions[n] = fn; },
    onEvent(t, fn) { (events[t] = events[t] || []).push(fn); },
    publish(t, d) { published.push({ topic: t, data: d }); },
    request(to, a, p) { requests.push({ to, action: a, params: p }); return Promise.resolve({ ok: true }); },
    api(p) { return Promise.resolve(mockApi(p)); },
    focusCard() {}
  };
  if (withS) {
    const S = fakeQuizState();
    sb.S = S;
    sb.nodeTitle = (n) => (S.cards[n] && S.cards[n].title) || n;
    sb.peekPath = () => '生理学 › 第一章';
    sb.mindCounts = () => ({ N1: 2, N2: 0 });
    sb.wrongBase = () => ['N3'];
    sb.kpCardIds = (q) => (q === 'N3' ? ['N1'] : []);
    sb.isQuestion = (c) => c && c.noteid === 'N3';
    sb.peekCard = () => {};
  }
  vm.createContext(sb);
  vm.runInContext(CORE, sb, { filename: 'mn-rich-core.js' });
  if (l2Store) {
    sb.MNStore = l2Store;
    sb.MNStudyL2Enabled = true;
    const bridgeSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'mn-store-bridge.js'), 'utf8');
    vm.runInContext(bridgeSource, sb, { filename: 'mn-store-bridge.js' });
  }
  const src = ENH.replace(/__SELF_ID__/g, id)
    .replace(/__SELF_NAME__/g, NAMES[id])
    .replace(/__SELF_VERSION__/g, VERS[id]);
  ok(!/__SELF_/.test(src), id + ' 占位符全部替换');
  vm.runInContext(src, sb, { filename: 'mn-study-enhance.js' });
  return { sb, actions, events, published, requests };
}

async function main() {
  const store = makeStore();
  const quiz = makePanel(IDS.QUIZ, store, true, true);
  const recite = makePanel(IDS.VOCAB, store, false, true);
  const hub = makePanel(IDS.HUB, store, false, false);

  /* ---------- 1. 富文本内核 ---------- */
  const R = quiz.sb.MNRich;
  ok(!!R && !!quiz.sb.mnrText, '富文本内核挂到 window.MNRich / mnrText');
  const p = R.plain(TABLE);
  ok(p.indexOf('<table') === -1 && p.indexOf('##') === -1, 'plain 去掉 HTML 标签与 Markdown 标记');
  ok(p.indexOf('分类依据') >= 0 && p.indexOf('变质性炎') >= 0, 'plain 保留表格里的文字');
  ok(R.plain('**活组织**细胞接受**刺激**') === '活组织细胞接受刺激', 'plain 去掉划重点星号');
  const h = R.render('**活组织**细胞接受**刺激**产生反应');
  ok(h.indexOf('<mark class="mn-key">活组织</mark>') >= 0, 'render 把划重点渲染成高亮 mark');
  ok(R.render('{{炎症的分类}}').indexOf('mn-cloze') >= 0, 'render 把挖空渲染成可点开的 cloze');
  const mixed = R.render(TABLE);
  ok(mixed.indexOf('<h2>') >= 0 && mixed.indexOf('<table') >= 0 && mixed.indexOf('<td') >= 0,
    'render 同时支持 Markdown 标题与 HTML 表格');
  ok(mixed.indexOf('border-collapse:collapse') >= 0 || mixed.indexOf('border-collapse: collapse') >= 0,
    'render 保留安全的 CSS 属性');
  const evil = R.render('<script>alert(1)</script><img src="javascript:alert(2)" onerror="x()">' +
    '<table style="background:url(http://evil/x); color:red"><tr><td onclick="x()">安全文字</td></tr></table>');
  ok(evil.indexOf('<script') === -1 && evil.indexOf('onerror') === -1 && evil.indexOf('onclick') === -1,
    'sanitize 剥掉脚本与事件属性');
  ok(evil.toLowerCase().indexOf('javascript:') === -1 && evil.indexOf('url(') === -1,
    'sanitize 剥掉 javascript: 与 url() 外链');
  ok(evil.indexOf('安全文字') >= 0 && evil.indexOf('<table') >= 0, 'sanitize 保留白名单标签与文字');
  ok(R.richText('纯文本') === '纯文本', 'richText 对纯文本与 esc 一致');
  ok(R.hasRich(TABLE) && !R.hasRich('普通一句话'), 'hasRich 判定准确');

  /* ---------- 2. 划重点抽取 ---------- */
  const marks = R.extract('**活组织**细胞接受**刺激**产生**反应**');
  eq(marks.map(x => x.text), ['活组织', '刺激', '反应'], 'extract 抽出 3 处划重点');
  ok(R.extract('{{答案}}')[0].kind === 'cloze', 'extract 识别挖空片段');
  ok(R.extract('<mark>重点标记</mark>')[0].text === '重点标记', 'extract 识别 HTML mark');
  ok(R.maskSentence('细胞接受**刺激**产生反应的能力称为兴奋性', '刺激').indexOf('【____】') >= 0,
    'maskSentence 生成背诵挖空提示');
  const cardHtml = R.cardHtml(quiz.sb.S.cards.N2, 'stem');
  ok(cardHtml.indexOf('<table') >= 0 && cardHtml.indexOf('<h2>') >= 0,
    'cardHtml 从 batch-get 原始 texts 渲染 HTML 表格');
  ok(R.cardHtml(quiz.sb.S.cards.N1, 'stem').indexOf('mn-key') >= 0,
    'cardHtml 把摘录里的划重点渲染出来');

  /* ---------- 3. 重点目录与优先级 ---------- */
  let cat = quiz.sb.MNStudy.catalog();
  ok(!!cat && cat.items.length > 0, '刷题启动时自动构建重点目录');
  ok(store.getItem('mnhub.mesh.v2.recite.catalog') !== null, '目录写入三面板共享键');
  const hl = cat.items.filter(x => x.type === 'highlight');
  ok(hl.length >= 4, '四段划重点各自成为独立背诵对象');
  eq(hl[0].plain, '活组织', '排在最前的是划重点');
  ok(cat.items[0].type === 'highlight', '默认顺序：划重点优先于知识点卡片');
  ok(cat.stats.kp === 2 && cat.stats.ink >= 1 && cat.stats.wrongLinked >= 1,
    '统计：知识卡片 / 手写圈注 / 错题关联均识别');
  const n1kp = cat.items.filter(x => x.id === 'kp:N1')[0];
  ok(n1kp && n1kp.linkedWrong === 2 && n1kp.wrongTotal === 3,
    '知识点带上关联错题数与累计错次');
  ok(R.priority({ type: 'highlight', marks: 1 }, { priorityHighlight: true }) >
     R.priority({ type: 'kp' }, { priorityHighlight: true }), '划重点权重高于普通知识点');
  ok(R.priority({ type: 'kp', linkedWrong: 3, wrongTotal: 6 }, { priorityHighlight: false }) >
     R.priority({ type: 'kp' }, { priorityHighlight: false }), '错题关联知识点被加权');
  ok(quiz.sb.MNStudy.quizIndex().N1.marks === 4, '脑图卡片索引记录划重点数');
  ok(!cat.items.some(x => x.noteid === 'EX1' || x.noteid === 'Q1'),
    '习题来源节点与其题卡不再混进知识点目录');
  ok(cat.stats.exerciseSources === 1 && cat.stats.exerciseFiltered === 2,
    '统计记录 1 个习题来源 / 2 张被分离的节点');
  const exBank = JSON.parse(store.getItem('mnhub.mesh.v2.quiz.exercise.bank') || 'null');
  ok(exBank && exBank.stats.sources === 1 && exBank.questions.length === 2,
    '习题单独写入共享题库键 quiz.exercise.bank');
  ok(typeof quiz.sb.MNRich.peekExtras === 'function' &&
     quiz.sb.MNRich.peekExtras(quiz.sb.S.cards.N1).indexOf('送去背诵') >= 0,
    '小窗追加重点徽标与送去背诵按钮');

  /* ---------- 4. 原生文档划重点扫描 ---------- */
  const legacyDocKey = 'mn.quiz.recite.docexcerpts.v1';
  store.setItem(legacyDocKey, '[{"id":"历史摘录保留"}]');
  const scan = await quiz.sb.MNStudy.scanDocs();
  ok(scan.ok && scan.scanned >= 2, '扫描原生文档摘录返回划重点');
  cat = quiz.sb.MNStudy.catalog();
  ok(cat.stats.document >= 2, '原生文档划重点并入目录');
  ok(cat.items.some(x => x.source === 'document' && x.plain === '物质'),
    '原生摘录里的 **物质** 成为背诵对象');
  ok(cat.items.some(x => x.source === 'document' && x.linkedWrong > 0),
    '文档摘录经 cardNoteId 继承错题关联权重');
  ok(quiz.published.some(x => x.topic === 'quiz.highlightScanned'), '扫描结果广播到总线');
  const reference = cat.items.find(item => item.source === 'document' && item.plain === '物质');
  const rawRefs = store.getItem('mn.quiz.recite.documentrefs.v1');
  ok(JSON.parse(rawRefs).some(item => item.id === reference.id && item.raw.length <= 120 &&
     item.rawLen > item.raw.length && item.bookmd5 && item.topicid === 'SS-TEST') &&
     !/只存在于原生长摘录末尾|clozeHtml|clozeText/.test(rawRefs) &&
     store.getItem(legacyDocKey) === '[{"id":"历史摘录保留"}]',
    '新扫描只写原生引用与有限预览，保留旧缓存以供核对');
  const refZone = quiz.sb.MNStudy.zoneCtx();
  refZone.state.filter = 'long-document';
  refZone.refreshList();
  ok(refZone.state.list.length > 0 && refZone.state.list.every(item =>
    item.source === 'document' && item.rawLen > 120), '原生长摘录筛选只列出符合长度的文档条目');
  refZone.state.filter = 'all';
  refZone.refreshList();
  const lookupExcerpt = quiz.sb.MNStudy.zoneCtx().readDocExcerpt;
  const storedBefore = store.getItem(legacyDocKey);
  const originalApi = quiz.sb.MNMesh.api;
  const full = mockApi('/documents/fixture/excerpts').items[0];
  const seen = [];
  quiz.sb.MNMesh.api = p => {
    seen.push(p);
    return Promise.resolve(p.includes('cursor=page-two') ? { items: [full] } :
      { items: [{ ...full, page: 1 }], nextCursor: 'page-two' });
  };
  const ref = { ...reference, raw: reference.raw.slice(0, 12) };
  ok((await lookupExcerpt(ref, cat.topicid)) === full.text && seen.length === 2 &&
     seen.every(p => p.startsWith('/documents/') && p.includes('studySet=')),
    '揭示按学习集和文档查询摘录，跳过错页后读取匹配原文');
  ok(await lookupExcerpt({ ...ref, id: 'doc:old:0:0:1' }, cat.topicid) === null &&
     await lookupExcerpt({ ...ref, raw: '不一致预览' }, cat.topicid) === null &&
     store.getItem('mn.quiz.recite.docexcerpts.v1') === storedBefore,
    '不能核对身份时不套用宿主卡片正文，历史摘录零写入');
  quiz.sb.MNMesh.api = originalApi;

  /* ---------- 5. 三插件总线动作 ---------- */
  ok(['recite.catalog.get', 'quiz.highlights.get', 'recite.scan', 'recite.mastery', 'recite.pin']
    .every(a => typeof quiz.actions[a] === 'function'), '刷题登记 5 个新总线动作');
  ok(['recite.sync', 'recite.stats', 'recite.cards.get', 'recite.open', 'recite.mastery.get']
    .every(a => typeof recite.actions[a] === 'function'), '背诵助手登记 5 个新总线动作');
  ok(typeof hub.actions['recite.dashboard'] === 'function', '中枢登记 recite.dashboard');
  const got = await quiz.actions['recite.catalog.get']({});
  ok(got && got.items.length === cat.items.length, '跨插件请求可拿到完整目录');
  const hs = await quiz.actions['quiz.highlights.get']({});
  ok(hs.ok && hs.total > 0, '中枢可查询重点统计');
  const db = await hub.actions['recite.dashboard']();
  ok(db.ok && db.items > 0 && !!db.stats, '中枢 dashboard 读到共享目录');
  const synced = await recite.actions['recite.sync']({ reason: 'test' });
  ok(synced.ok && synced.items > 0, '背诵助手从共享键同步目录');

  /* ---------- 5b. 0.7.11 错题标注知识点索引与双来源队列 ---------- */
  const wrongIdx = JSON.parse(store.getItem('mnhub.mesh.v2.recite.wrong') || 'null');
  ok(wrongIdx && wrongIdx.format === 'mnhub.recite.wrong' &&
     wrongIdx.stats.notes >= 1 && wrongIdx.byNote.N1.linkedWrong === 2,
    '刷题把错题标注的知识点单独写成共享索引 recite.wrong');
  ok(wrongIdx.noteIds.indexOf('N1') >= 0 && wrongIdx.byNote.N1.wrongTotal === 3,
    '错题索引按 noteid 记录关联题数与累计错次');
  ok(typeof quiz.actions['recite.wrong.get'] === 'function', '刷题登记错题索引查询动作');
  const wi = await quiz.actions['recite.wrong.get']({});
  ok(wi && wi.byNote.N1.linkedWrong === 2, '跨面板可查询错题知识点索引');
  ok(quiz.published.some(x => x.topic === 'quiz.wrongUpdated'), '错题索引更新广播到总线');
  const allQ = recite.sb.MNStudy.refreshList();
  recite.sb.MNStudy.state.scope = 'wrong';
  const wrongQ = recite.sb.MNStudy.refreshList();
  ok(allQ.length > wrongQ.length && wrongQ.length > 0 &&
     wrongQ.every(x => x.linkedWrong > 0),
    '切到「错题知识点」后背诵队列只留被错题标注的知识点');
  recite.sb.MNStudy.state.scope = 'all';
  ok(recite.sb.MNStudy.refreshList().length === allQ.length,
    '切回「全部知识点」队列完整恢复，两套来源互不清空');

  /* ---------- 6. 背诵排程与掌握度回写 ---------- */
  const list = recite.sb.MNStudy.refreshList();
  ok(list.length > 0 && list[0].type === 'highlight', '背诵队列首位是划重点');
  ok(list.some(x => x.linkedWrong > 0 && x.type === 'highlight'), '错题关联的划重点进入队列');
  const item = list[0];
  const t0 = Date.now();
  const st = recite.sb.MNStudy.grade(item, 'good');
  ok(st.reps === 1 && st.due > t0 + 20 * 60 * 60 * 1000, '「记住了」安排 1 天后复习');
  const st2 = R.srs(st, 'again', t0);
  ok(st2.reps === 0 && st2.lapses === 1 && st2.due - t0 <= 11 * 60 * 1000,
    '「忘记了」重置并 10 分钟后重来');
  ok(recite.sb.MNStudy.deck()[item.id] && recite.sb.MNStudy.deck()[item.id].reps === 1,
    '复习状态持久化到本机词库键');
  ok(store.getItem('mnhub.mesh.v2.recite.mastery') !== null, '掌握度写入共享键');
  ok(recite.published.some(x => x.topic === 'recite.masteryUpdated'), '掌握度广播事件');
  ok(recite.requests.some(x => x.to === IDS.QUIZ && x.action === 'recite.mastery'),
    '掌握度请求回写刷题插件');
  const m = await quiz.actions['recite.mastery']({ itemId: item.id, noteid: item.noteid, grade: 'good' });
  ok(m.ok && m.total >= 1, '刷题插件接收并登记掌握度');
  ok(store.getItem('mn.quiz.recite.mastery.v1') !== null, '刷题侧掌握度落盘');
  const stats = await recite.actions['recite.stats']({});
  ok(stats.ok && stats.items > 0 && stats.solid === 0, '背诵统计可读');

  /* ---------- 7. 改名与容量 ---------- */
  ok(recite.sb.MNStudy.name === '背诵助手' && recite.sb.MNStudy.id === 'vocab.recite',
    '显示名改为背诵助手，addonid 保持不变');
  ok(hub.sb.MNStudy.name === '学习中枢' && quiz.sb.MNStudy.version === '0.9.44',
    '三个面板参数化注入正确');
  ok(cat.items.every(x => x.raw.length <= 4000), '单条正文仍有 4000 字上限');
  ok(cat.complete === true && cat.items.length > 0, '共享目录明确标记为完整');
  ok(quiz.sb.MNStudy.catalogInfo().items === cat.items.length,
    'catalogInfo 读到的条数与内存目录一致');
  /* 0.8.8：知识点背诵迁入刷题。刷题保留重点识别面板；背诵助手只留英语分区，
     增强层不再挂任何知识点浮层（ui() === null），也不再退化成 v2 背诵浮层。 */
  ok(!!quiz.sb.MNStudy.ui() && recite.sb.MNStudy.ui() === null,
    '刷题保留重点识别面板，背诵助手不再挂知识点 UI');
  /* 0.8.9：背诵入口从悬浮 chip 上移到刷题顶部第 8 个原生页签 */
  ok(quiz.sb.MNStudy.ui().root.innerHTML.indexOf('data-act="toggle"') >= 0 &&
     quiz.sb.MNStudy.ui().root.innerHTML.indexOf('data-act="recite"') === -1 &&
     ENH.indexOf('顶部「背诵」页签') >= 0,
    '左下角只保留「★ 重点识别」，背诵入口改由顶部原生页签承载');
  ok(quiz.sb.MNStudy.zoneUI() === null,
    '未加载分区模块的 VM 里刷题安全空转，不因缺失 MNZone 崩溃');
  let uiErr = '';
  try {
    quiz.sb.MNStudy.ui().render();
    recite.sb.MNStudy.state.view = 'browse';
    recite.sb.MNStudy.state.view = 'study';
    recite.sb.MNStudy.state.revealed = true;
    quiz.sb.MNStudy.catalogInfo();
  } catch (e) { uiErr = String(e && e.stack || e); }
  ok(!uiErr, '刷题面板渲染 / 背诵助手无 UI 下的状态与目录读取无异常' + (uiErr ? ' :: ' + uiErr.slice(0, 240) : ''));

  /* ---------- 8. 0.8.7：2725 条级别的大目录 → 索引化单键直写 ----------
     真实数据量化：3275 条 × 937 字符 = 5.86 MiB 超 5MiB 配额；索引化后
     3275 条 × 313 字符 ≈ 1.96 MiB，直接单键写全，不再分片、不再降级。
     「分片能力仍在」由 v087-index-catalog.test.js 的极端大目录专项覆盖。 */
  const BIG_N = 2725;                       /* 复刻用户截图里刷题脑图的知识点数量 */
  const filler = '细胞膜内外离子分布与跨膜转运的生理机制说明'.repeat(45);
  const bigItems = [];
  for (let i = 0; i < BIG_N; i++) {
    bigItems.push({ id: 'BIG-' + i, type: 'kp', noteid: 'N-' + i,
      title: '知识点 ' + i, plain: '知识点 ' + i, raw: filler,
      branch: ['第 ' + (i % 12 + 1) + ' 章'], linkedWrong: 0, score: BIG_N - i });
  }
  const bigCat = { v: 3, at: Date.now(), from: IDS.QUIZ, topicid: 'SS-BIG',
    topicTitle: '大目录', items: bigItems, stats: { total: BIG_N },
    totalScanned: BIG_N, complete: true };
  const saved = quiz.sb.MNStudy.saveCatalog(bigCat);
  ok(saved.mode === 'single' && saved.count === BIG_N && saved.shards === 0,
    '索引化后 ' + BIG_N + ' 条目录单键直写（' + saved.chars + ' 字符），不再分片 / 降级');
  const head = JSON.parse(store.getItem('mnhub.mesh.v2.recite.catalog'));
  ok(head.sharded !== true && head.indexed === 3 && head.items.length === BIG_N,
    '主共享键存索引形态全量目录（indexed=3），不带 sharded 标记');
  ok(head.items.every(x => !x.clozeText && !x.clozeHtml && !x.hint && x.raw.length <= 64),
    '落盘条目只留索引 + 64 字预览，长文本不占配额（揭示时按需重建）');
  const reread = quiz.sb.MNStudy.readCatalog();
  ok(reread && reread.items.length === BIG_N && reread.complete === true,
    'readCatalog() 完整读回 ' + BIG_N + ' 条，且标记为完整');
  ok(reread.items[BIG_N - 1].id === 'BIG-' + (BIG_N - 1),
    '最后一条知识点也没丢（旧版 600 条截断正栽在这里）');
  const info = quiz.sb.MNStudy.catalogInfo();
  ok(info.items === BIG_N && info.complete === true && info.stats.total === BIG_N,
    'catalogInfo() 对中枢分析总览暴露完整度 / 分片数 / 统计');
  const across = recite.sb.MNStudy.readCatalog();
  ok(across && across.items.length === BIG_N && across.complete === true,
    '背诵助手从同一个共享键也能读全，不再只显示 600');
  /* 分片 → 单键回落：必须清掉残留的 sharded 标记，否则会被误判「未读全」 */
  bigCat.items = bigCat.items.slice(0, 3);
  const saved2 = quiz.sb.MNStudy.saveCatalog(bigCat);
  ok(saved2.mode === 'single' && saved2.shards === 0,
    '目录缩回小体积后自动回到单键直写');
  const back = quiz.sb.MNStudy.readCatalog();
  ok(back && back.items.length === 3 && !back.sharded && back.complete !== false,
    '单键回落时清掉旧分片标记，读取不依赖历史分片');
  ok(Object.keys(store._data).filter(k => k.indexOf('.shard.') >= 0).length === 0,
    '单键测试从未创建分片');

  /* ---------- 9. 容量回归：2842 条目录必须能在受限 localStorage 配额下完整持久化 ----------
     复现真机「110 / 2842 未读全」根因：旧版每条目录存 4000 字全文 + 预渲染 clozeHtml，
     单条约 5.5KB；2842 条 ≈ 15MB 远超 localStorage ~5MB 配额，分片写入只有少量落盘，
     但清单头 count 仍记 2842，于是界面报「未读全（约 110 / 2842）」。
     修复后每条目录只存 320 字预览（rawLen 记原始长），单条约 1.4KB；2842 条 ≈ 3.8MB，
     可在 5MB 配额内完整分片落盘。 */
  function makeQuotaStore(limit) {
    const data = Object.create(null);
    let used = 0;
    const ov = (k, v) => k.length + String(v).length;
    return {
      get length() { return Object.keys(data).length; },
      key(i) { return Object.keys(data)[i]; },
      getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem(k, v) {
        v = String(v);
        const old = data[k];
        const add = ov(k, v) - (old !== undefined ? ov(k, old) : 0);
        if (used + add > limit) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
        if (old !== undefined) used -= ov(k, old);
        data[k] = v; used += ov(k, v);
      },
      removeItem(k) { if (Object.prototype.hasOwnProperty.call(data, k)) { used -= ov(k, data[k]); delete data[k]; } },
      _data: data, _size: () => used
    };
  }
  const QUOTA = 5 * 1024 * 1024;                       // 贴近真实 Safari/iOS WKWebView localStorage 上限
  const LONG = '细胞膜内外离子分布与跨膜转运的生理机制说明'.repeat(120);  // ~2880 字原始正文
  const CAP_N = 2842;                                 // 用户截图里背诵脑图的知识点总数
  function capItem(i, oversized) {
    const raw = LONG;
    const it = {
      id: 'KP-' + i, type: 'kp', noteid: 'N-' + i, title: '知识点 ' + i,
      path: '第1章 › 第' + (i % 12 + 1) + '节',
      raw: oversized ? raw : raw.slice(0, 320), rawLen: raw.length,
      plain: ('知识点 ' + i + ' 的要点说明').slice(0, 220),
      hint: raw.slice(0, 240),
      kind: '', marks: 1, ink: false, excerpt: true, colorIndex: 3,
      cardColor: null, linkedWrong: 0, wrongTotal: 0, source: 'mindmap', page: null,
      bookmd5: '', pin: false, score: 0,
      cardTitle: '知识点 ' + i, branch: ['第' + (i % 12 + 1) + '章'],
      blanks: [], clozeText: raw.slice(0, 400),
      topicid: 'SS', topicTitle: '大目录'
    };
    if (oversized) {
      it.plain = ('知识点 ' + i + ' 的要点说明内容').repeat(30).slice(0, 900);
      it.clozeHtml = '<div class="mnr-rich"><p>' + raw.slice(0, 1500) + '</p></div>';
    } else {
      it.clozeHtml = '';   /* 修复：揭示时按 noteid 取全文本地重建，不随目录落盘 */
    }
    return it;
  }
  /* (a) 修复后形态：逐条体积封顶，这是配额内可落盘的前提 */
  let maxItem = 0;
  const newItems = [];
  for (let i = 0; i < CAP_N; i++) { const it = capItem(i, false); newItems.push(it); maxItem = Math.max(maxItem, JSON.stringify(it).length); }
  ok(maxItem <= 1500, '修复后单条目录序列化 ≤ 1500 字符（实测 ' + maxItem + '），体积骤降才是配额内可落盘的前提');
  const quotaNew = makeQuotaStore(QUOTA);
  const capNew = makePanel(IDS.HUB, quotaNew, false, false);
  const newCat = { v: 3, at: Date.now(), from: IDS.QUIZ, topicid: 'SS', topicTitle: '大目录',
    items: newItems, stats: { total: CAP_N }, totalScanned: CAP_N, complete: true };
  const savedNew = capNew.sb.MNStudy.saveCatalog(newCat);
  ok(savedNew.complete === true && savedNew.count === CAP_N,
     '修复后 ' + CAP_N + ' 条目录在 5MB 配额下完整落盘（mode=' + savedNew.mode + '，' + savedNew.shards + ' 片，complete=true）');
  const backNew = capNew.sb.MNStudy.readCatalog();
  ok(backNew && backNew.items.length === CAP_N && backNew.complete === true,
     '修复后 readCatalog() 透明拼回全部 ' + CAP_N + ' 条，不再只剩 110 条可读');
  ok(quotaNew._size() <= QUOTA, '修复后落盘总占用 ' + (quotaNew._size() / 1024 / 1024).toFixed(2) + 'MB ≤ 5MB 配额');
  /* (b) 旧版形态：每条存全文 + 预渲染 clozeHtml。
     0.8.7 起落盘出口统一索引化，任何来源（含历史旧形态对象）都会被压缩，
     所以这里验证「旧形态也不再触发容量截断」——BUG 从架构上被消除，
     而不再只是「修复后的形态恰好够用」。 */
  const oldItems = [];
  let maxOldItem = 0;
  for (let i = 0; i < CAP_N; i++) {
    const it = capItem(i, true);
    oldItems.push(it);
    maxOldItem = Math.max(maxOldItem, JSON.stringify(it).length);
  }
  const quotaOld = makeQuotaStore(QUOTA);
  const capOld = makePanel(IDS.HUB, quotaOld, false, false);
  const oldCat = { v: 3, at: Date.now(), from: IDS.QUIZ, topicid: 'SS', topicTitle: '大目录',
    items: oldItems, stats: { total: CAP_N }, totalScanned: CAP_N, complete: true };
  const savedOld = capOld.sb.MNStudy.saveCatalog(oldCat);
  const backOld = capOld.sb.MNStudy.readCatalog();
  const gotOld = backOld ? backOld.items.length : 0;
  ok(gotOld === CAP_N && savedOld.complete === true,
     '旧形态 ' + CAP_N + ' 条（单条 ' + maxOldItem + ' 字符）经索引化后仍完整落盘 ' + gotOld + ' 条，不再复现「110 / 2842」截断');
  ok(quotaOld._size() < quotaNew._size() * 1.2,
     '旧形态与新形态落盘占用同量级（' + (quotaOld._size() / 1024 / 1024).toFixed(2) + 'MB vs ' +
     (quotaNew._size() / 1024 / 1024).toFixed(2) + 'MB），证明索引化与输入形态无关');

  /* ---------- 10. 读取级去重回归：旧缓存固化的重复 id 必须被清掉 ----------
     真机「背诵对象（58）」全是同一张卡片：0.8.3 之前的旧目录在 localStorage 里
     固化了 58 个相同 id，清理缓存未清干净时 readCatalog() 会原样读回。
     修复后 readCatalog() / loadCatalog() 在读取出口按 id 保序去重，
     并把干净目录回写释放被重复占用的配额。 */
  {
    const dupStore = makeQuotaStore(QUOTA);
    const dupPanel = makePanel(IDS.VOCAB, dupStore, true, false);
    /* 构造：58 个相同 id 的重复条目 + 1 个不同 id（模拟旧缓存固化） */
    const dupRaw = [];
    for (let i = 0; i < 58; i++) dupRaw.push(capItem(0, false));   // 全部 id = 'KP-0'
    dupRaw.push(capItem(7, false));                                 // id = 'KP-7'
    const dirtyCat = { v: 3, at: Date.now(), from: IDS.QUIZ, topicid: 'SS', topicTitle: '大目录',
      items: dupRaw, count: dupRaw.length, stats: { total: dupRaw.length },
      totalScanned: dupRaw.length, complete: true };
    /* 直接写单键（绕过 saveCatalog 的生成路径，模拟历史遗留脏数据） */
    dupStore.setItem('mnhub.mesh.v2.recite.catalog', JSON.stringify(dirtyCat));
    const sizeBefore = dupStore._size();
    const readBack = dupPanel.sb.MNStudy.readCatalog();
    const ids = (readBack.items || []).map(x => x.id);
    const idSet = new Set(ids);
    ok(readBack.items.length === 2 && idSet.size === 2,
       'readCatalog() 把 58 个重复 id 去重为 2 条唯一未重复（实测 ' + readBack.items.length + ' 条 / ' + idSet.size + ' 个唯一 id）');
    ok(ids.filter(x => x === 'KP-0').length === 1, '同一 id KP-0 只保留 1 条（不再重复 58 次）');
    ok(new Set(ids).size === ids.length, '读回后所有 id 均唯一，无任何重复');
    /* loadCatalog 回写释放：调用一次 loadCatalog，脏键应被干净目录覆盖、占用下降 */
    dupPanel.sb.MNStudy.loadCatalog();
    const sizeAfter = dupStore._size();
    ok(sizeAfter < sizeBefore,
       'loadCatalog() 去重后回写干净目录，localStorage 占用下降（' +
       (sizeBefore / 1024).toFixed(1) + 'KB → ' + (sizeAfter / 1024).toFixed(1) + 'KB），回收重复占用的配额');
    const reRead = dupPanel.sb.MNStudy.readCatalog();
    ok(reRead.items.length === 2, '回写后再次读取仍为 2 条（去重结果持续生效，不反复膨胀）');
  }

  {
    const catalogKey = 'mnhub.mesh.v2.recite.catalog';
    const masteryKey = 'mn.quiz.recite.mastery.v1';
    const eventKey = 'mnhub.mesh.v2.recite.mastery';
    const journalKey = 'mnhub.store.v1.journal';
    const store = makeQuotaStore(QUOTA);
    const old = JSON.stringify({items: [{id: 'legacy-123'}], complete: true, at: 1});
    store.setItem(catalogKey, old);
    let shadowWrites = 0;
    const enabled = makePanel(IDS.QUIZ, store, true, false, {
      open: async () => ({ok: true}),
      put: async () => {shadowWrites++; return {ok: true}}
    });
    const boot = enabled.sb.MNStoreBridge.snapshot();
    ok(boot.state === 'HYDRATING' && boot.baseline[catalogKey].raw === old &&
      store.getItem(catalogKey) === old && enabled.sb.MNStudy.readCatalog().items[0].id === 'legacy-123',
      '隔离接入先冻结旧目录，启动重建留在内存，读取仍返回旧库');
    const success = await enabled.actions['recite.mastery']({itemId: 'probe', grade: 'good'});
    const rows = JSON.parse(store.getItem(journalKey));
    ok(success.ok && JSON.parse(store.getItem(masteryKey)).probe.grade === 'good' &&
      rows.some(row => row.key === masteryKey && row.business === 'saved'),
      '掌握度继续同步写入旧库，L2 登记成功回执');
    ok(store.getItem(eventKey) !== null && rows.every(row => row.key !== eventKey) && shadowWrites === 0,
      '掌握度通信键不进恢复日志，隔离接入期间没有影子写入');

    const originalSet = store.setItem.bind(store);
    store.setItem = (key, value) => {
      if (key === masteryKey) throw new Error('QuotaExceededError');
      originalSet(key, value);
    };
    const rejected = await enabled.actions['recite.mastery']({itemId: 'blocked', grade: 'good'});
    ok(!rejected.ok && !JSON.parse(store.getItem(masteryKey)).blocked &&
      enabled.sb.MNStoreBridge.snapshot().dirty[masteryKey].business === 'failed',
      '上层能收到掌握度写入失败，适配层不会记成已保存');
  }

  {
    const legacy = makeStore();
    const deckKey = 'vocab.recite.recite.deck.v1';
    legacy.setItem(deckKey, '{"old":{"reps":8}}');
    const rows = new Map();
    const name = 'mnhub.trial.review-state.test';
    let allowWrite = true;
    const isolated = {
      dbName: name, open: async () => ({ok: true, data: {name}}),
      getAll: async () => ({ok: true, data: [...rows.values()]}),
      get: async (_table, id) => ({ok: true, data: rows.get(id) || null}),
      compareAndSwap: async (_table, id, expected, next) => {
        if (!allowWrite) return {ok: false, error: {code: 'TX_ABORTED'}};
        if (expected !== (rows.get(id) || null)) return {ok: false, error: {code: 'RECORD_CONFLICT'}};
        rows.set(id, next);
        return {ok: true};
      }
    };
    const review = makePanel(IDS.QUIZ, legacy, true, false, null, isolated);
    const context = review.sb.MNStudy.zoneCtx();
    const item = { id: 'review-test', title: '只在内存中的原文' };
    const pending = context.pinRecite(item);
    ok(item.pin === undefined, '置顶界面等待 IndexedDB 事务提交');
    ok((await pending).ok && item.pin === true, '隔离置顶成功后更新界面');
    const scored = await review.sb.MNStudy.grade(item, 'good');
    ok(scored.ok && rows.get(item.id).reps === 1 && rows.get(item.id).pin &&
       !JSON.stringify(rows.get(item.id)).includes(item.title), '同一记录保存评分和置顶，只携带业务状态');
    const legacyQuizPins = 'mn.quiz.recite.pins.v1';
    legacy.setItem(legacyQuizPins, '{"old-note":42}');
    const quizPin = await review.actions['recite.pin']({ noteid: 'N1' });
    ok(quizPin.ok && rows.get('quiz:N1').noteid === 'N1' && rows.get('quiz:N1').ownerPlugin === IDS.QUIZ &&
       legacy.getItem(legacyQuizPins) === '{"old-note":42}', '刷题送去背诵已连接隔离 IndexedDB，保留旧库');
    ok(review.sb.MNStudy.state.list.some(row => row.noteid === 'N1' && row.pin), '提交后才显示刷题置顶');
    const reopened = makePanel(IDS.VOCAB, legacy, false, false, null, isolated);
    const readBack = await reopened.actions['recite.deck.get']();
    ok(readBack.ok && readBack.deck[item.id].reps === 1 && !readBack.deck.old &&
       legacy.getItem(deckKey) === '{"old":{"reps":8}}' && review.requests.length === 0,
       '重开其他插件读回隔离 IndexedDB，旧进度原值及旧同步入口保持隔离');
    allowWrite = false;
    const failed = await context.pinRecite(item);
    ok(!failed.ok && item.pin && rows.get(item.id).pin, '事务失败不改变已置顶状态');
  }
  console.log('\n断言 ' + checks + ' 项，失败 ' + failures.length + ' 项');
  if (failures.length) { failures.forEach(f => console.log('  FAIL ' + f)); process.exit(1); }
  console.log('ALL PASS');
}

main().catch(e => { console.error(e); process.exit(1); });
