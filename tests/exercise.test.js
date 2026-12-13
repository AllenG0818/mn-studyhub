/* 习题自动识别与知识点分离 · 纯函数回归
 * 运行：node tests/exercise.test.js
 * 真机样例来自用户截图：第四章 炎症 下的三个 L3 习题来源节点。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');
const RICH = fs.readFileSync(path.join(SRC, 'mn-rich-core.js'), 'utf8');
const sb = { console, Date, Math, JSON, RegExp, String, Number, Object, Array, Error, isFinite };
sb.window = sb;
vm.createContext(sb);
vm.runInContext(RICH, sb);
const R = sb.MNRich;

let checks = 0, failures = [];
function ok(cond, msg) {
  checks++;
  if (cond) console.log('  OK  ' + msg);
  else { failures.push(msg); console.log('  FAIL ' + msg); }
}

ok(!!R && R.version === '2.1.1', 'MNRich 升到 2.1.1 且导出习题识别 API');
ok(typeof R.isExerciseTitle === 'function' && typeof R.isExerciseCard === 'function' &&
   typeof R.exerciseMap === 'function' && typeof R.exerciseIn === 'function',
   '四个习题识别接口齐全');

/* --- 真机截图里的三个标题 --- */
const REAL = [
  '生理病理2000题【炎症习题】',
  '病理解剖学【炎症习题】',
  '病理学学习指导与习题集【炎症习题】'
];
REAL.forEach(function (t, i) { ok(R.isExerciseTitle(t), '识别截图习题来源 ' + (i + 1) + '：' + t); });
ok(R.isExerciseTitle('生理学题库'), '识别「题库」');
ok(R.isExerciseTitle('2026年考研真题集'), '识别「真题集」');
ok(!R.isExerciseTitle('第四章 炎症'), '普通章节标题不被误判');
ok(!R.isExerciseTitle('炎症概述与病理变化'), '普通知识点标题不被误判');
ok(!R.isExerciseTitle(''), '空标题不误判');

/* --- 卡片正文特征 --- */
const q = {
  title: '12、关于炎症的叙述，正确的是',
  texts: [{ text: 'A. 炎症一定是感染引起的' }, { text: 'B. 炎症是防御反应' },
          { text: 'C. 炎症只发生在体表' }, { text: 'D. 炎症没有渗出' }]
};
const kp = { title: '炎症概述', texts: [{ text: '炎症是具有血管系统的活体组织对损伤因子所发生的防御反应。' }] };
ok(R.isExerciseCard(q), '带 A/B/C/D 连续选项的卡片自动识别为题目');
ok(!R.isExerciseCard(kp), '普通知识卡片不被误判为题目');
ok(R.isExerciseCard({ hashtags: ['#practice/question'], texts: [] }), '显式题目标签仍识别');
ok(R.isExerciseCard({ title: '3、炎症的基本病理变化', texts: [{ text: '参考答案：B' }] }),
   '题号 + 答案标记识别为题目');
ok(!R.isExerciseCard({ texts: [{ text: 'A. 概念一' }, { text: 'B. 概念二' }] }),
   '只有两个选项不误判（知识点里常见的并列举例）');

/* --- 祖先传播：习题来源节点下的所有后代都归题库 --- */
const nodes = [
  { noteid: 'ROOT', parent: '', title: '病理学' },
  { noteid: 'CH4', parent: 'ROOT', title: '第四章 炎症' },
  { noteid: 'EX1', parent: 'CH4', title: '生理病理2000题【炎症习题】' },
  { noteid: 'Q1', parent: 'EX1', title: '1、炎症的定义', texts: [{ text: 'A. 甲' }, { text: 'B. 乙' }, { text: 'C. 丙' }] },
  { noteid: 'A1', parent: 'Q1', title: '答案：B' },
  { noteid: 'KP1', parent: 'CH4', title: '炎症概述', texts: [{ text: '炎症是防御反应' }] }
];
const map = R.exerciseMap(nodes);
ok(map.count === 1, '只把真正的习题来源节点算作来源（不是每张题卡）');
ok(map.sources[0] && map.sources[0].noteid === 'EX1', '来源节点定位到 EX1');
ok(R.exerciseIn('EX1', map) && R.exerciseIn('Q1', map) && R.exerciseIn('A1', map),
   '习题分支向下传播到题卡与答案卡');
ok(!R.exerciseIn('CH4', map) && !R.exerciseIn('KP1', map) && !R.exerciseIn('ROOT', map),
   '父章节与同级知识点不进习题分支');
const obj = {};
nodes.forEach(function (n) { obj[n.noteid] = n; });
const map2 = R.exerciseMap(obj);
ok(map2.branchCount === map.branchCount, 'id→node 对象与 tree 数组两种输入结果一致');
ok(R.exerciseIn('missing', map) === false, '未知节点返回 false');

/* --- 0.7.10 真机纠错：答案卡不是题目（截图「题目没有对应答案卡（487）」） --- */
const realQ = {
  noteid: 'Q16', title: '16. 出血性梗死常发生在______和______。',
  hashtags: ['#practice/question', '#局部血液循环障碍', '#生理病理2000题'],
  texts: [{ text: '二、填空题：出血性梗死常发生在____、____。' }]
};
const realA = {
  noteid: 'A16', title: '16. 出血性梗死最好发器官',
  hashtags: ['#practice/answer', '#局部血液循环障碍', '#生理病理2000题'],
  texts: [{ text: '- 肺\n- 肠' },
          { text: '#practice/answer #局部血液循环障碍 #生理病理2000题' }]
};
ok(typeof R.isAnswerTag === 'function', '共用内核导出 isAnswerTag');
ok(R.isAnswerTag(realA) === true && R.isAnswerTag(realQ) === false,
   '真机答案卡标签被识别，题卡不被误认');
ok(R.isExerciseCard(realA) === false,
   '#practice/answer 不再让答案卡被判成题目');
ok(R.isExerciseCard(realQ) === true,
   '#practice/question 题卡仍然识别为题目');
ok(R.isExerciseCard({ hashtags: ['#practice/answer'], title: '1、炎症的定义',
                      texts: [{ text: 'A. 甲' }, { text: 'B. 乙' },
                              { text: 'C. 丙' }, { text: '答案：B' }] }) === false,
   '答案卡即使抄了题干和 A/B/C 选项也不是题目');
const pairTree = [
  { noteid: 'EX', parent: '', title: '生理病理2000题【局部血液循环障碍习题】' },
  { noteid: 'SEC', parent: 'EX', title: '二、填空题' },
  Object.assign({ parent: 'SEC' }, realQ),
  Object.assign({ parent: 'Q16' }, realA)
];
const pairMap = R.exerciseMap(pairTree);
ok(R.exerciseIn('A16', pairMap) === true,
   '答案卡仍归习题分支，不进知识点目录');
ok(pairMap.count === 1 && pairMap.sources[0].noteid === 'EX',
   '题库节点仍是唯一习题来源');

console.log('\n=== 习题识别 ===  ' + checks + ' 项，失败 ' + failures.length + ' 项');
if (failures.length) { failures.forEach(f => console.log('  - ' + f)); process.exit(1); }
