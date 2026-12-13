/* MN Mesh Bus v2 无头回归测试
 * 用 vm + 共享 localStorage mock 同时跑三个「面板」，验证星型中继下的完整通信。
 * 运行：node tests/mesh.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* 0.8.0 起改测 common/ 唯一主源码（原先指向 src/ 旧副本，测的不是发布产物用的代码） */
const SRC = path.join(__dirname, '..', 'common', 'mn-mesh-bus.js');
const template = fs.readFileSync(SRC, 'utf8');

const IDS = {
  HUB: 'com.allen.studyhub',
  QUIZ: 'com.allen.quiz',
  VOCAB: 'vocab.recite'
};
const CFG = {
  [IDS.HUB]: { role: 'hub', version: '0.7.5', prefixes: ['studyhub.'], peers: Object.values(IDS) },
  [IDS.QUIZ]: { role: 'child', version: '0.9.43', prefixes: ['mn.quiz.', 'com.allen.quiz.'], peers: Object.values(IDS) },
  [IDS.VOCAB]: { role: 'child', version: '0.2.5', prefixes: ['vocab.recite.', 'vocab.'], peers: Object.values(IDS) }
};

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

const store = makeStore();
const panels = {};
const aiCalls = [];
const apiCalls = [];
let fetchCalls = 0;
let apiOverride = null;

function makePanel(id) {
  const c = CFG[id];
  const code = template
    .replace(/__SELF_ID__/g, id)
    .replace(/__ROLE__/g, c.role)
    .replace(/__SELF_VERSION__/g, c.version)
    .replace(/__SELF_PREFIXES__/g, JSON.stringify(c.prefixes))
    .replace(/__PEERS__/g, JSON.stringify(c.peers));
  ok(!/__SELF_|__ROLE__|__PEERS__/.test(code), id + ' 占位符全部替换');

  const timers = [];
  const sandbox = {
    localStorage: store,
    document: {
      readyState: 'complete', hidden: false, body: { appendChild() {} },
      addEventListener() {}, createElement() { return {}; }
    },
    addEventListener() {},
    setInterval(fn) { timers.push(fn); return timers.length; },
    clearInterval() {},
    setTimeout(fn, ms) { return { fn, ms }; },
    clearTimeout() {},
    console,
    encodeURIComponent,
    fetch() { fetchCalls++; return Promise.resolve({ json: () => Promise.resolve({ ok: true, text: 'ok' }) }); },
    mn: {
      theme: 'light', version: 1,
      api(p, opts) {
        apiCalls.push({ panel: id, path: p, opts });
        return apiOverride ? apiOverride(p, opts) : Promise.resolve({ ok: true, navigated: true });
      },
      ai(noteid, taskId, params) {
        aiCalls.push({ panel: id, noteid, taskId, params });
        return Promise.resolve({ ok: true, json: { explanation: '测试讲解', key_point: '测试考点' } });
      }
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: id + '/mn-mesh-bus.js' });
  panels[id] = sandbox.MNMesh;
  ok(!!panels[id], id + ' 总线实例已装载');
  return panels[id];
}

/* 手动驱动所有面板的收件/转发循环，模拟真实轮询 */
async function pumpAsync(rounds) {
  for (let i = 0; i < 4; i++) {
    pump(rounds);
    await new Promise(res => setImmediate(res));
  }
  pump(rounds);
}
function pump(rounds) {
  for (let r = 0; r < (rounds || 8); r++) {
    panels[IDS.HUB]._tick();
    panels[IDS.QUIZ]._tick();
    panels[IDS.VOCAB]._tick();
  }
}

(async function run() {
  console.log('\n=== 1. 装载三个面板 ===');
  makePanel(IDS.HUB);
  makePanel(IDS.QUIZ);
  makePanel(IDS.VOCAB);
  await pumpAsync(4);

  console.log('\n=== 2. 在线登记与能力表（星型中继） ===');
  const reg = panels[IDS.HUB].registry();
  ok(reg && reg.topology === 'star-relay', '模板声明拓扑为 star-relay');
  ok(reg && reg.relay === IDS.HUB, '唯一转发节点是学习中枢');
  ok(Object.keys(reg.nodes).length === 3, '登记 3 个插件');
  ok(Object.keys(reg.nodes).every(k => reg.nodes[k].online), '三个插件均在线');
  eq(panels[IDS.QUIZ].caps.provides.indexOf('quiz.wrongbook') >= 0, true, '刷题上报能力');
  eq(panels[IDS.VOCAB].caps.provides.indexOf('vocab.wordbank') >= 0, true, '背单词上报能力');

  console.log('\n=== 3. 子插件之间经中枢往返（刷题 → 背单词） ===');
  let p = panels[IDS.QUIZ].request(IDS.VOCAB, 'link.addWord', {
    word: 'photosynthesis', sentence: 'Photosynthesis requires light.', source: '刷题 · 错题联动'
  }, 5000);
  await pumpAsync(8);
  let r = await p;
  ok(r && r.ok === true && r.added === true, '刷题的生词经中枢转发后被背单词收进词库');
  const wb = JSON.parse(store.getItem('vocab.recite.reading.wordbank') || '[]');
  ok(wb.some(w => w.word === 'photosynthesis'), '词库里真的多了一条生词');
  ok(wb[0].source === '刷题 · 错题联动', '生词来源标注来自刷题');

  console.log('\n=== 4. 反向往返（背单词 → 刷题） ===');
  p = panels[IDS.VOCAB].request(IDS.QUIZ, 'link.mastery', { word: 'photosynthesis', mastery: '熟悉' }, 5000);
  await pumpAsync(8);
  r = await p;
  ok(r && r.ok === true, '掌握度经中枢回传给刷题');
  const qm = JSON.parse(store.getItem('mn.quiz.mesh.v1') || '{}');
  ok(qm.mastery && qm.mastery[0].word === 'photosynthesis', '刷题本地记录了掌握度');

  console.log('\n=== 5. 中枢 ↔ 子插件 请求/响应 ===');
  p = panels[IDS.HUB].request(IDS.QUIZ, 'ping', {}, 5000);
  await pumpAsync(8); r = await p;
  ok(r && r.pong === true && r.id === IDS.QUIZ, '中枢 → 刷题 ping 收到 pong');
  p = panels[IDS.HUB].request(IDS.VOCAB, 'caps.get', {}, 5000);
  await pumpAsync(8); r = await p;
  ok(r && r.caps && r.caps.provides.indexOf('vocab.wordbank') >= 0, '中枢 → 背单词 能力查询成功');
  p = panels[IDS.QUIZ].request(IDS.HUB, 'mesh.registry', {}, 5000);
  await pumpAsync(8); r = await p;
  ok(r && r.nodes && Object.keys(r.nodes).length === 3, '刷题 → 中枢 读取在线表成功');

  console.log('\n=== 6. 广播与事件订阅 ===');
  let hubGot = 0, vocabGot = 0, quizGot = 0;
  panels[IDS.HUB].onEvent('mesh.test', () => hubGot++);
  panels[IDS.VOCAB].onEvent('mesh.test', () => vocabGot++);
  panels[IDS.QUIZ].onEvent('mesh.test', () => quizGot++);
  panels[IDS.QUIZ].publish('mesh.test', { hello: 'world' });
  await pumpAsync(10);
  ok(hubGot === 1, '广播到达中枢（1 次，去重生效）');
  ok(vocabGot === 1, '广播经中枢到达背单词');
  ok(quizGot === 0, '广播不回灌给发送者自己');

  console.log('\n=== 7. 统一统计与任务下发 ===');
  p = panels[IDS.HUB].request(IDS.HUB, 'task.dispatch', {
    dailyGoal: 35, display: 'both', theme: 'light', applyBusinessKeys: true
  }, 5000);
  await pumpAsync(10); r = await p;
  ok(r && r.ok === true && r.targets === 2, '任务同时下发给两个子插件');
  const settings = JSON.parse(store.getItem('mnhub.mesh.v2.settings') || '{}');
  eq(settings.dailyGoal, 35, '共享设置写入 mnhub.mesh.v2.settings');
  const gen = JSON.parse(store.getItem('mn.quiz.general.v1') || '{}');
  eq(gen.dailyGoal, 35, '刷题自己的每日目标被受控更新');
  const vs = JSON.parse(store.getItem('vocab.recite.mesh.settings') || '{}');
  eq(vs.display, 'both', '背单词自己的显示偏好被受控更新');
  p = panels[IDS.QUIZ].request(IDS.HUB, 'stats.get', {}, 5000);
  await pumpAsync(8); r = await p;
  ok(r && r.registry && r.states && r.registry.nodes, '任一插件可读取中枢统一统计');

  console.log('\n=== 8. 卡片定位与 AI 能力共享 ===');
  p = panels[IDS.QUIZ].request(IDS.VOCAB, 'focus.card', { noteid: 'N-TEST-1' }, 5000);
  await pumpAsync(8); r = await p;
  ok(r && r.ok === true && r.noteid === 'N-TEST-1', '跨插件定位请求成功');
  ok(apiCalls.some(c => c.path === '/notes/N-TEST-1/focus' && c.opts.method === 'POST'), '实际调用了官方 /notes/{id}/focus');
  ok(/异步/.test(r.note), '定位结果诚实说明界面切换为异步，不谎称已跳转');

  /* v3 修复：旧版只认 {noteid} 对象，背诵 UI 传字符串导致静默失败 */
  apiCalls.length = 0;
  p = panels[IDS.QUIZ].request(IDS.VOCAB, 'focus.card', 'N-STRING', 5000);
  await pumpAsync(8); r = await p;
  ok(r && r.ok === true && r.noteid === 'N-STRING', '字符串入参也能定位，不再静默 NO_NOTEID');
  ok(apiCalls.some(c => c.path === '/notes/N-STRING/focus'), '字符串入参确实调用官方 focus 路由');

  /* 卡片属于别的学习集：先打开学习集再重发定位 */
  apiCalls.length = 0;
  let focusTries = 0;
  apiOverride = (p2) => {
    if (/\/focus$/.test(p2)) {
      focusTries++;
      return Promise.resolve(focusTries === 1 ? { error: { code: 'NOT_IN_CURRENT_SET' } } : { ok: true });
    }
    return Promise.resolve({ ok: true });
  };
  p = panels[IDS.QUIZ].request(IDS.VOCAB, 'focus.card',
    { noteid: 'N-CROSS', topicid: 'SS-CROSS' }, 5000);
  await pumpAsync(8); r = await p;
  apiOverride = null;
  ok(r && r.ok === true && r.openedSet === true, '定位失败时自动打开所属学习集并重发');
  ok(apiCalls.some(c => c.path === '/study-sets/SS-CROSS/open'), '确实调用 /study-sets/{id}/open');
  ok(focusTries === 2, '重发了一次定位请求');

  p = panels[IDS.HUB].request(IDS.QUIZ, 'ai.run', { noteid: 'N-TEST-2', taskId: 'explain_question', params: {} }, 5000);
  await pumpAsync(8); r = await p;
  ok(r && r.ok === true && r.json.explanation === '测试讲解', '中枢让刷题代跑模板 AI 任务并拿回结果');
  ok(aiCalls.some(c => c.taskId === 'explain_question' && c.panel === IDS.QUIZ), 'AI 任务确实在刷题面板执行');

  console.log('\n=== 9. 快照上报与旧 v1 星型通道兼容 ===');
  panels[IDS.HUB].broadcast('snapshot.request', {});
  await pumpAsync(10);
  ok(!!store.getItem('mnhub.mesh.v2.state.com.allen.quiz'), '刷题分析快照进入共享状态区');
  ok(!!store.getItem('mnhub.mesh.v2.state.vocab.recite'), '背单词分析快照进入共享状态区');
  const q1 = JSON.parse(store.getItem('studyhub.bus.com.allen.quiz.outbox.v1') || '[]');
  ok(q1.some(m => m.type === 'ready') && q1.some(m => m.type === 'analysis.snapshot'), '刷题 v1 旧通道仍上报 ready / 快照');
  ok(q1.every(m => m.to === IDS.HUB && m.from === IDS.QUIZ), 'v1 消息方向严格朝向中枢');

  console.log('\n=== 10. 安全边界：归属校验 / 去重 / 环路 / 无外部请求 ===');
  const foreign = 'vocab.recite.reading.wordbank';
  const before = store.getItem('mn.quiz.mesh.v1');
  store.setItem('studyhub.bus.com.allen.quiz.inbox.v1', JSON.stringify([{
    v: 1, id: 'v1-guard-1', from: IDS.HUB, to: IDS.QUIZ, type: 'writeback.apply',
    payload: { items: { 'vocab.recite.reading.wordbank': '"HACK"', 'mn.quiz.general.v1': '{"dailyGoal":99}' } }
  }]));
  panels[IDS.QUIZ]._v1Poll();
  ok(store.getItem(foreign) !== '"HACK"', 'v1 受控回写拒绝写另一个插件的命名空间');
  ok(JSON.parse(store.getItem('mn.quiz.general.v1') || '{}').dailyGoal === 99, 'v1 受控回写只写本插件自己的键');
  ok(before === store.getItem('mn.quiz.mesh.v1'), '守卫不误伤其它业务键');

  const beforeDropped = panels[IDS.HUB]._stats().dropped;
  store.setItem('mnhub.mesh.v2.out.com.allen.quiz.loop-1', JSON.stringify({
    v: 2, id: 'loop-1', from: IDS.QUIZ, to: IDS.VOCAB, type: 'request',
    ts: Date.now(), ttl: 300000, hops: 3, via: IDS.HUB, payload: {}
  }));
  panels[IDS.HUB]._relay();
  ok(panels[IDS.HUB]._stats().dropped > beforeDropped, '中枢拦截二次转发（环路保护）');
  ok(!Object.keys(store._data).some(k => k === 'mnhub.mesh.v2.in.vocab.recite.loop-1'), '被拦截的消息没有投递到目标');

  const beforeRecv = panels[IDS.VOCAB]._stats().recv;
  const dup = {
    v: 2, id: 'dup-1', from: IDS.HUB, to: IDS.VOCAB, type: 'event',
    ts: Date.now(), ttl: 300000, hops: 1, via: IDS.HUB, payload: { event: 'mesh.dup', data: {} }
  };
  store.setItem('mnhub.mesh.v2.in.vocab.recite.dup-1', JSON.stringify(dup));
  panels[IDS.VOCAB]._poll();
  const dupRecv = panels[IDS.VOCAB]._stats().recv - beforeRecv;
  store.setItem('mnhub.mesh.v2.in.vocab.recite.dup-1', JSON.stringify(dup));
  panels[IDS.VOCAB]._poll();
  ok(panels[IDS.VOCAB]._stats().recv - beforeRecv === dupRecv, '同一 msg.id 只处理一次');
  eq(fetchCalls, 0, '默认不发起任何外部网络请求');
  ok(!Object.keys(store._data).some(k => k.indexOf('mnhub.mesh.v2.out.com.allen.studyhub.') === 0), '中枢不写子插件的 outbox（分片归属）');

  console.log('\n=== 汇总 ===');
  console.log('断言 ' + checks + ' 项，失败 ' + failures.length + ' 项');
  if (failures.length) { failures.forEach(f => console.log('  · ' + f)); process.exit(1); }
  process.exit(0);
})().catch(e => { console.error('测试异常：', e); process.exit(1); });
