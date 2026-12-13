/* MN AI Match v1 · 错题 ↔ 脑图知识点智能比对（0.7.12）
 * ---------------------------------------------------------------------------
 * 由 build.py 依 config/plugins.json 注入身份后，
 * 作为 /pkg/mn-ai-match.js 注入三个面板，排在 mn-study-enhance.js 之后。
 *
 * 刷题 com.allen.quiz（真正执行比对的一侧）：
 *   - 从 wrongBase() 取全部错题，跳过已经绑定知识卡片的题；
 *   - 候选来自 kpCardCatalog()（脑图里真正的知识卡片，不掺习题分支）；
 *   - 逐题调 MNMesh.ai(noteid, 'match_knowledge', {question, candidates})，
 *     即模板里已声明的官方 AI 任务「判断知识点」；
 *   - AI 不可用时自动退到本地 2-gram 语义兜底，同样写回，绝不空跑；
 *   - 命中后调 setKpCard() 写进刷题原本的手动指定存储 → mindCounts() /
 *     kpCardIds() / 错题本 / 分析页 / 背诵助手「⚑ 错题知识点」全部同步生效。
 *
 * 学习中枢 com.allen.studyhub：把比对结果显示在「分析总览 → 知识点」里，
 *   并把运行请求经星型中继转发给刷题；刷题不在线时给出明确提示而不是「未响应」。
 * 背诵助手 vocab.recite：只读共享结果，在知识点分区的合并页显示覆盖度。
 *
 * 结果键 mnhub.mesh.v2.ai.match，格式 mnhub.ai.match；只写本机 localStorage，
 * 不写 MN 笔记、不发外部网络请求。
 *
 * 第四阶段（aiWriteVerification / aiStatsSeparation，2026-11-15）：
 *   - setKpCard() 本身无返回值且 saveKpMap() 吞掉 setItem 异常（0.7.12 业务
 *     面板实测），因此命中后不再「调完就算写入成功」：writeKp() 调用后独立
 *     回读刷题原生存储键 kpCardMap.v1 核对，写不进去的一律单列 writeFailed，
 *     绝不计入 matched —— 界面「AI 已匹配」从此只反映真正落盘的关联；
 *   - stats 新增 written / writeFailed / pending；w.stats.aiMatched 不再抄
 *     matched（旧口径把本地兜底与写入失败都算成 AI），只记真实 AI 命中且
 *     写入成功的数量；
 *   - 可取消（cancel()）、每 10 题保存进度、中断/取消都保留已完成部分；
 *     上次 write_failed 的题在下次运行时自动重试；
 *   - run({confirm: true}) 进入人工确认模式：命中先挂 pending 不写入，由
 *     confirm()/confirmAll()/reject() 逐一或批量裁决，状态栏提供轻量入口。
 */
(function (global) {
  'use strict';

  var SELF = '__SELF_ID__';
  var NAME = '__SELF_NAME__';
  var VERSION = '__SELF_VERSION__';
  var QUIZ = 'com.allen.quiz';
  var HUB = 'com.allen.studyhub';
  var VOCAB = 'vocab.recite';

  var MATCH_KEY = 'mnhub.mesh.v2.ai.match';
  var WRONG_KEY = 'mnhub.mesh.v2.recite.wrong';
  /* 刷题业务面板（0.7.12 逐字节保留）的本地知识卡关联存储键：
     setKpCard() 无返回值且吞写异常，唯一可靠的写入判定是独立回读这一键。 */
  var KP_MAP_KEY = QUIZ + '.kpCardMap.v1';
  var TASK = 'match_knowledge';
  var MAX_CANDIDATES = 160;
  var DEFAULT_LIMIT = 60;
  var SAVE_EVERY = 10;   /* 每 10 题把进度落盘一次，中断后已完成部分不丢 */
  var FORMAT = 'mnhub.ai.match';

  var doc = global.document;
  var running = false;
  var cancelFlag = false;
  var progress = { running: false, done: 0, total: 0, matched: 0,
    written: 0, writeFailed: 0, pending: 0, message: '', at: 0 };

  function str(x) { return String(x == null ? '' : x); }
  function num(x) { x = Number(x); return isFinite(x) ? x : 0; }
  function now() { return Date.now(); }
  function esc(x) {
    return str(x).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function ls() { try { return global.localStorage; } catch (e) { return null; } }
  function get(key, fb) {
    var s = ls();
    if (!s) return fb;
    try { var v = s.getItem(key); return v == null ? fb : JSON.parse(v); } catch (e) { return fb; }
  }
  function put(key, val) {
    var s = ls();
    if (!s) return false;
    try { s.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; }
  }
  function bus() { return global.MNMesh || null; }
  function publish(topic, data) { try { var b = bus(); if (b) b.publish(topic, data || {}); } catch (e) {} }
  function P(v) { return global.Promise ? global.Promise.resolve(v) : null; }

  /* ------------------------------------------------------------ 文本匹配 */
  function norm(s) {
    return str(s).replace(/[\s\d.．、（）()【】\[\]，,。；;：:！!？?「」『』“”"'—\-]/g, '');
  }
  function bigrams(s) {
    var t = norm(s), out = {}, i;
    for (i = 0; i + 2 <= t.length; i++) out[t.substr(i, 2)] = 1;
    return out;
  }
  function cover(cardG, textG) {
    var ks = Object.keys(cardG), hit = 0, i;
    if (!ks.length) return 0;
    for (i = 0; i < ks.length; i++) if (textG[ks[i]]) hit++;
    return hit / ks.length;
  }
  function hasRun(labelNorm, hayNorm, run) {
    if (labelNorm.length < run) return false;
    for (var i = 0; i + run <= labelNorm.length; i++) {
      if (hayNorm.indexOf(labelNorm.substr(i, run)) >= 0) return true;
    }
    return false;
  }
  /* AI 不可用时的本地兜底：与刷题 0.9.14 的 2-gram + 连续片段近似匹配同口径 */
  function localMatch(question, cards) {
    var hg = bigrams(question), hn = norm(question), best = null, bestScore = 0, i;
    for (i = 0; i < cards.length; i++) {
      var k = cards[i], g = k.grams || bigrams(k.label), nm = k.norm || norm(k.label);
      var sc = cover(g, hg);
      if (nm && hn.indexOf(nm) >= 0) sc += 0.45;
      else if (hasRun(nm, hn, 3)) sc += 0.2;
      if (k.parents && k.parents.length) {
        var pg = bigrams(k.parents.join(''));
        sc += 0.12 * cover(pg, hg);
      }
      if (sc > bestScore) { bestScore = sc; best = k; }
    }
    return bestScore >= 0.42 ? { card: best, score: Math.round(bestScore * 100) / 100 } : null;
  }

  /* ------------------------------------------------------------ 刷题侧素材 */
  function quizReady() {
    return SELF === QUIZ && !!(global.S && global.S.cards &&
      Object.keys(global.S.cards).length && typeof global.wrongBase === 'function' &&
      typeof global.kpCardCatalog === 'function');
  }
  function candidates() {
    var cat = { list: [] };
    try { cat = global.kpCardCatalog() || cat; } catch (e) {}
    var list = (cat.list || []).slice(0, MAX_CANDIDATES);
    var text = list.map(function (k, i) {
      return (i + 1) + '. ' + k.label +
        (k.parents && k.parents.length ? '（上级：' + k.parents.join(' / ') + '）' : '');
    }).join('\n');
    return { list: list, text: text };
  }
  function questionText(qid) {
    var c = global.S.cards[qid] || {};
    try { if (typeof global.stemOf === 'function') return str(global.stemOf(c)).slice(0, 900); } catch (e) {}
    return str(c.title || c.preview || c.text || '').slice(0, 900);
  }
  function boundIds(qid) {
    try { if (typeof global.kpCardIds === 'function') return global.kpCardIds(qid) || []; } catch (e) {}
    return [];
  }
  function findCard(name, list) {
    if (!name || /^(无|没有|none|不知道|不明确|null)$/i.test(str(name).trim())) return null;
    var wanted = norm(name), i, k;
    for (i = 0; i < list.length; i++) {
      k = list[i];
      if (k.label === str(name).trim() || k.norm === wanted || norm(k.label) === wanted) return k;
    }
    /* AI 偶尔把上级路径一起写回来：取最后一段再试 */
    var tail = str(name).split(/\s*(?:\/|›|>|\||、)\s*/).pop().trim();
    if (tail && tail !== name) {
      var tn = norm(tail);
      for (i = 0; i < list.length; i++) {
        k = list[i];
        if (k.label === tail || norm(k.label) === tn) return k;
      }
    }
    for (i = 0; i < list.length; i++) {
      k = list[i];
      var kn = norm(k.label);
      if (kn && (wanted.indexOf(kn) >= 0 || kn.indexOf(wanted) >= 0) &&
          Math.abs(kn.length - wanted.length) <= 4) return k;
    }
    return null;
  }

  /* ------------------------------------------------------------ 调用 AI */
  function aiAnswer(qid, question, candText) {
    var params = { question: question, candidates: candText };
    var r = null;
    try {
      var b = bus();
      if (b && typeof b.ai === 'function') r = b.ai(qid, TASK, params);
      else if (global.mn && typeof global.mn.ai === 'function') r = global.mn.ai(qid, TASK, params);
    } catch (e) { r = null; }
    if (!r || typeof r.then !== 'function') return P(null);
    return r.then(function (res) {
      if (!res || !res.ok) return null;
      var j = res.json || {}, name = j.knowledge || j.Knowledge || '';
      if (!name && res.text) {
        try { name = (JSON.parse(res.text) || {}).knowledge || ''; } catch (e) {
          var m = str(res.text).match(/knowledge\s*["':：]\s*["']?([^"'\n}]+)/i);
          if (m) name = m[1];
        }
      }
      return name ? { knowledge: str(name) } : null;
    }).catch(function () { return null; });
  }

  /* ------------------------------------------------------------ 主流程 */
  function readMatch() {
    var m = get(MATCH_KEY, null);
    if (!m || typeof m !== 'object') {
      return { v: 1, at: 0, format: FORMAT, byQuestion: {}, stats: {
        wrong: 0, scanned: 0, matched: 0, aiMatched: 0, fallback: 0,
        unmatched: 0, skipped: 0, cards: 0,
        written: 0, writeFailed: 0, pending: 0 } };
    }
    m.byQuestion = m.byQuestion || {};
    m.stats = m.stats || {};
    /* 旧版（0.7.12 / 0.8.0 阶段三前）结果键没有这三个字段：读回时补 0，
       消费方（中枢分析页 / 背诵分区合并页 / summary()）不用判空 */
    if (m.stats.written === undefined) m.stats.written = num(m.stats.matched);
    if (m.stats.writeFailed === undefined) m.stats.writeFailed = 0;
    if (m.stats.pending === undefined) m.stats.pending = 0;
    return m;
  }

  /* ---------------------------- 写入验证（第四阶段 E25 / E26 / E27） */
  function verifyWrite(id, cardId) {
    /* 独立回读刷题原生存储键：不信任 setKpCard 的返回值（它没有），
       也不复用它内部的 S.kpMap（内存态，可能与落盘不一致）。 */
    var s = ls();
    if (!s) return { ok: false, code: 'NO_STORAGE' };
    var raw = null;
    try { raw = s.getItem(KP_MAP_KEY); } catch (e) { return { ok: false, code: 'READ_FAILED' }; }
    if (raw == null) return { ok: false, code: 'NOT_WRITTEN' };
    var o = null;
    try { o = JSON.parse(raw); } catch (e) { return { ok: false, code: 'CORRUPT_MAP' }; }
    if (!o || typeof o !== 'object') return { ok: false, code: 'CORRUPT_MAP' };
    var v = o[id];
    if (v === cardId) return { ok: true };
    if (Object.prototype.toString.call(v) === '[object Array]' && v.indexOf(cardId) >= 0)
      return { ok: true };   /* 0.9.21+ 多知识点存数组 */
    return { ok: false, code: 'READBACK_MISMATCH' };
  }

  function writeKp(id, cardId) {
    var err = '';
    try {
      if (typeof global.setKpCard === 'function') global.setKpCard(id, cardId);
      else err = 'NO_SET_FN';
    } catch (e) { err = str(e && e.message || e); }
    if (err) return { ok: false, code: 'SET_FAILED', error: err };
    return verifyWrite(id, cardId);
  }

  function status(msg, extra) {
    progress.message = msg || '';
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) progress[k] = extra[k];
    progress.at = now();
    paintStatus();
  }

  function paintStatus() {
    if (!doc) return;
    var el = doc.getElementById('w-ai-status') || doc.getElementById('hub-ai-status');
    if (!el) return;
    var pctv = progress.total ? Math.round(100 * progress.done / progress.total) : 0;
    el.innerHTML = '<div class="aim-bar"><i style="width:' + pctv + '%"></i></div>' +
      '<span>' + esc(progress.message || (progress.running ? '准备中…' : '尚未运行')) +
      (progress.total ? ' · ' + progress.done + '/' + progress.total : '') + '</span>';
    el.style.display = (progress.running || progress.at) ? '' : 'none';
  }

  /* 人工确认模式轻量入口：比对空闲且有 pending 时，在状态栏给出
     「全部确认 / 全部忽略」与「先确认再写入」开关。业务 HTML 逐字节不动。 */
  function paintPending() {
    if (!doc) return;
    var el = doc.getElementById('w-ai-status') || doc.getElementById('hub-ai-status');
    if (!el) return;
    var n = pendingCount();
    var mode = doc.getElementById('aim-confirm-mode');
    if (!n && !running) {
      if (!progress.at) { el.style.display = 'none'; return; }
      return;   /* 有历史状态时保持 paintStatus 的内容，不覆盖 */
    }
    if (running) return;
    var html = '<span>✋ ' + n + ' 道命中待人工确认</span>' +
      '<button type="button" class="aim-btn" data-act="aim-confirm-all">全部确认写入</button>' +
      '<button type="button" class="aim-btn" data-act="aim-reject-all">全部忽略</button>';
    if (mode) html += '<label class="aim-mode"><input type="checkbox" id="aim-confirm-mode"' +
      (mode.checked ? ' checked' : '') + '>先确认再写入</label>';
    el.innerHTML = html;
    el.style.display = '';
  }

  function bindStatusNode() {
    if (!doc) return;
    var el = doc.getElementById('w-ai-status') || doc.getElementById('hub-ai-status');
    if (!el || el.getAttribute('data-aim-bound')) return;
    try {
      el.setAttribute('data-aim-bound', '1');
      el.addEventListener('click', function (ev) {
        var t = ev && ev.target;
        if (!t || !t.getAttribute) return;
        var act = t.getAttribute('data-act');
        if (act === 'aim-confirm-all') { confirmAll(); paintPending(); }
        else if (act === 'aim-reject-all') {
          var m = readMatch(), ids = Object.keys(m.byQuestion || {}), i;
          for (i = 0; i < ids.length; i++)
            if (m.byQuestion[ids[i]] && m.byQuestion[ids[i]].pending) rejectOne(ids[i]);
          paintPending();
        }
      });
    } catch (e) {}
  }

  function ensureStatusNode() {
    if (!doc) return;
    if (doc.getElementById('w-ai-status')) { bindStatusNode(); return; }
    var sec = doc.getElementById('view-wrong');
    if (!sec) { bindStatusNode(); return; }
    var d = doc.createElement('div');
    d.id = 'w-ai-status';
    d.className = 'aim-status';
    d.style.display = 'none';
    sec.insertBefore(d, sec.firstChild);
    var st = doc.createElement('style');
    st.id = 'aim-style';
    st.textContent = '.aim-status{display:flex;align-items:center;gap:8px;flex-wrap:wrap;' +
      'padding:7px 11px;margin:0 0 8px;border-radius:9px;font-size:11px;' +
      'background:rgba(94,92,230,.09);color:inherit;border:1px solid rgba(94,92,230,.22)}' +
      '.aim-bar{flex:1 1 90px;min-width:70px;height:5px;border-radius:999px;' +
      'background:rgba(120,120,128,.18);overflow:hidden}' +
      '.aim-bar i{display:block;height:100%;background:#5e5ce6;border-radius:999px}' +
      '.aim-btn{border:1px solid rgba(94,92,230,.4);background:rgba(94,92,230,.12);' +
      'color:inherit;border-radius:7px;padding:2px 9px;font-size:11px;cursor:pointer}' +
      '.aim-mode{display:flex;align-items:center;gap:4px;font-size:11px;opacity:.85}';
    if (!doc.getElementById('aim-style') && doc.head) doc.head.appendChild(st);
    bindStatusNode();
  }

  /* 把结果写回刷题原生关联 + 三个共享键，供背诵助手 / 中枢分析直接读 */
  function commit(result, stats, extra) {
    extra = extra || {};
    var at = now();
    var topicid = str(global.S && global.S.topicid || result.topicid || '');
    var topicTitle = str(global.S && global.S.topicTitle || result.topicTitle || '');
    var payload = {
      v: 1, at: at, from: QUIZ, format: FORMAT,
      topicid: topicid, topicTitle: topicTitle,
      interrupted: !!extra.interrupted, cancelled: !!extra.cancelled,
      byQuestion: result.byQuestion, stats: stats
    };
    put(MATCH_KEY, payload);
    /* 先让增强层用新的 kpMap 重建目录 + 错题索引，再补摘要，避免被覆盖。
       C23：返回值必须检查 —— 重建失败/降级时如实留痕，不假装成功。 */
    var catalogResult = null;
    try {
      if (global.MNStudy && typeof global.MNStudy.buildCatalog === 'function') {
        catalogResult = global.MNStudy.buildCatalog();
      }
      if (catalogResult == null) {
        extra.catalogRebuild = 'unavailable';
      } else if (catalogResult.store &&
                 (catalogResult.store.mode === 'degraded' || catalogResult.store.complete === false)) {
        extra.catalogRebuild = 'degraded';
        var B = global.MNDataBoundary;
        if (B && B.quota) try {
          B.quota.noteDegraded('ai.match.catalog', { mode: catalogResult.store.mode,
            count: catalogResult.store.count });
        } catch (e2) {}
      } else extra.catalogRebuild = 'ok';
    } catch (e) {
      extra.catalogRebuild = 'error';
      var B2 = global.MNDataBoundary;
      if (B2 && B2.quota) try { B2.quota.noteFailure('MNStudy.buildCatalog', e); } catch (e3) {}
    }
    var w = get(WRONG_KEY, null) || { v: 1, byNote: {}, noteIds: [], stats: {} };
    w.v = 1; w.at = at; w.aiMatch = {
      at: at, matched: stats.matched, aiMatched: stats.aiMatched,
      fallback: stats.fallback, unmatched: stats.unmatched, wrong: stats.wrong,
      written: num(stats.written), writeFailed: num(stats.writeFailed),
      pending: num(stats.pending), cancelled: !!extra.cancelled,
      interrupted: !!extra.interrupted,
      key: MATCH_KEY
    };
    w.stats = w.stats || {};
    /* E29 口径修正：aiMatched 只记 AI 判定且写入成功的题数，
       不再抄 stats.matched（旧口径把本地兜底也计成 AI 命中） */
    w.stats.aiMatched = stats.aiMatched;
    w.stats.aiMatchedAt = at;
    w.stats.matched = stats.matched;
    w.stats.written = num(stats.written);
    w.stats.writeFailed = num(stats.writeFailed);
    w.stats.pending = num(stats.pending);
    put(WRONG_KEY, w);
    try {
      if (global.MNCore && global.MNCore.snapshot) {
        global.MNCore.snapshot('ai.match', payload);
      }
    } catch (e) {}
    publish('quiz.aiMatchUpdated', { at: at, stats: stats });
    try {
      if (typeof global.renderWrong === 'function') global.renderWrong();
      if (typeof global.renderQuiz === 'function') global.renderQuiz();
    } catch (e) {}
    try { paintPending(); } catch (e) {}
    return payload;
  }

  function run(opts) {
    opts = opts || {};
    if (running) return P({ ok: false, code: 'BUSY', message: '已有比对任务在运行', progress: progress });
    if (!quizReady()) {
      return P({ ok: false, code: 'NO_QUIZ', message: '请先在「刷题」面板打开一个学习集，再发起 AI 比对' });
    }
    var cand = candidates();
    if (!cand.list.length) {
      return P({ ok: false, code: 'NO_CARDS', message: '脑图里没识别到知识卡片，无法比对；请先在脑图页确认知识点目录' });
    }
    var wrong = [];
    try { wrong = global.wrongBase() || []; } catch (e) { wrong = []; }
    var prev = readMatch();
    var byQuestion = prev.byQuestion || {};
    var confirmMode = !!opts.confirm;
    var limit = Math.max(1, Math.min(400, num(opts.limit) || DEFAULT_LIMIT));
    /* 上次写入失败的题自动重试：它们不算「已绑定」，boundIds 有值也放行 */
    function isWriteFailed(qid) {
      var r = byQuestion[qid];
      return !!(r && r.source === 'write_failed');
    }
    var todo = [], skipped = 0, retried = 0, i;
    for (i = 0; i < wrong.length; i++) {
      var qid = wrong[i];
      if (!qid || !global.S.cards[qid]) continue;
      if (isWriteFailed(qid)) {
        if (todo.length < limit) { todo.push(qid); retried++; }
        continue;
      }
      if (!opts.force && boundIds(qid).length) { skipped++; continue; }
      if (todo.length >= limit) break;
      todo.push(qid);
    }
    if (!todo.length) {
      return P({ ok: true, code: 'NOTHING_TO_DO', matched: 0, skipped: skipped,
        message: skipped ? '全部错题都已绑定知识点，无需比对（可勾选「重新判定」强制重跑）'
          : '当前没有错题，先做几道题再来' });
    }
    running = true;
    cancelFlag = false;
    progress = { running: true, done: 0, total: todo.length, matched: 0,
      written: 0, writeFailed: 0, pending: 0, message: '正在比对…', at: now() };
    status('正在比对 ' + todo.length + ' 道错题 · 候选知识卡片 ' + cand.list.length + ' 张' +
      (retried ? '（含上次写入失败重试 ' + retried + ' 道）' : '') +
      (confirmMode ? ' · 人工确认模式' : ''));

    var stats = {
      wrong: wrong.length, scanned: todo.length, matched: 0, aiMatched: 0,
      fallback: 0, unmatched: 0, skipped: skipped, cards: cand.list.length,
      written: 0, writeFailed: 0, pending: 0
    };

    function saveProgress(done) {
      /* 每 SAVE_EVERY 题把已完成部分落盘：面板中途关掉也不丢进度 */
      put(MATCH_KEY, {
        v: 1, at: now(), from: QUIZ, format: FORMAT,
        topicid: str(global.S.topicid || ''), topicTitle: str(global.S.topicTitle || ''),
        partial: true, done: done, total: todo.length,
        byQuestion: byQuestion, stats: stats
      });
    }

    function step(idx) {
      if (cancelFlag) {
        var cErr = new Error('已人工取消');
        cErr.code = 'CANCELLED';
        throw cErr;
      }
      if (idx >= todo.length) return P(null);
      var id = todo[idx];
      var q = questionText(id);
      progress.done = idx;
      status('比对中 ' + (idx + 1) + '/' + todo.length, { done: idx });
      return aiAnswer(id, q, cand.text).then(function (ans) {
        var hit = null, source = '', knowledge = ans ? ans.knowledge : '';
        if (ans) { hit = findCard(knowledge, cand.list); if (hit) source = 'ai'; }
        if (!hit) {
          var lm = localMatch(q, cand.list);
          if (lm) { hit = lm.card; source = 'fallback'; knowledge = hit.label; }
        }
        if (hit) {
          if (confirmMode) {
            /* 人工确认模式：只挂 pending，不碰刷题原生关联 */
            byQuestion[id] = {
              kp: hit.label, cardId: hit.id, question: q.slice(0, 160),
              source: source, knowledge: str(knowledge), at: now(),
              pending: true
            };
            stats.pending++;
          } else {
            var wr = writeKp(id, hit.id);
            if (wr.ok) {
              byQuestion[id] = {
                kp: hit.label, cardId: hit.id, question: q.slice(0, 160),
                source: source, knowledge: str(knowledge), at: now()
              };
              stats.matched++;
              stats.written++;
              if (source === 'ai') stats.aiMatched++; else stats.fallback++;
            } else {
              /* 写入验证失败：不算匹配、不进 matched / aiMatched / fallback，
                 单列 writeFailed 并保留命中线索供重试与人工兜底 */
              byQuestion[id] = {
                kp: hit.label, cardId: hit.id, question: q.slice(0, 160),
                source: 'write_failed', knowledge: str(knowledge), at: now(),
                writeError: wr.code + (wr.error ? ':' + wr.error : '')
              };
              stats.writeFailed++;
            }
          }
        } else {
          byQuestion[id] = { kp: '', cardId: '', question: q.slice(0, 160),
            source: 'unmatched', knowledge: str(knowledge), at: now() };
          stats.unmatched++;
        }
        progress.matched = stats.matched;
        progress.written = stats.written;
        progress.writeFailed = stats.writeFailed;
        progress.pending = stats.pending;
        if ((idx + 1) % SAVE_EVERY === 0) saveProgress(idx + 1);
        return step(idx + 1);
      });
    }

    return step(0).then(function () {
      running = false;
      progress.running = false;
      progress.done = todo.length;
      var payload = commit({ byQuestion: byQuestion, topicid: str(global.S.topicid || ''),
        topicTitle: str(global.S.topicTitle || '') }, stats);
      status('完成：' + stats.matched + '/' + stats.scanned + ' 道题已写入知识点关联' +
        (stats.aiMatched ? '（AI ' + stats.aiMatched + '）' : '') +
        (stats.fallback ? '（本地兜底 ' + stats.fallback + '）' : '') +
        (stats.writeFailed ? ' · ⚠ ' + stats.writeFailed + ' 道写入失败待重试' : '') +
        (stats.pending ? ' · ' + stats.pending + ' 道待人工确认' : ''),
        { running: false, done: todo.length });
      return { ok: true, stats: stats, at: payload.at, key: MATCH_KEY };
    }).catch(function (e) {
      /* 中断（含人工取消）：已完成部分照样 commit，绝不丢进度 */
      running = false;
      progress.running = false;
      var isCancel = !!(e && e.code === 'CANCELLED');
      var done = Math.min(progress.done, stats.matched + stats.fallback +
        stats.unmatched + stats.writeFailed + stats.pending);
      var payload = commit({ byQuestion: byQuestion, topicid: str(global.S.topicid || ''),
        topicTitle: str(global.S.topicTitle || '') }, stats,
        { interrupted: true, cancelled: isCancel });
      status((isCancel ? '已取消：' : '比对中断：') + str(e && e.message || e) +
        ' · 已完成 ' + done + '/' + todo.length + '，结果已保留，下次运行自动续跑',
        { running: false });
      return { ok: false, code: isCancel ? 'CANCELLED' : 'MATCH_FAILED',
        message: str(e && e.message || e), stats: stats,
        interrupted: true, cancelled: isCancel, done: done, at: payload.at };
    });
  }

  /* ---------------------------- 人工确认（第四阶段 E28） */
  function confirmOne(id, cardId) {
    var m = readMatch();
    var r = m.byQuestion[id];
    if (!r || !r.pending) return { ok: false, code: 'NOT_PENDING', message: '该题不在待确认列表' };
    cardId = cardId || r.cardId;
    var wr = writeKp(id, cardId);
    if (wr.ok) {
      r.pending = false;
      if (!r.source || r.source === 'unmatched') r.source = 'confirm';
      if (m.stats) {
        m.stats.pending = Math.max(0, num(m.stats.pending) - 1);
        m.stats.matched = num(m.stats.matched) + 1;
        m.stats.written = num(m.stats.written) + 1;
        if (r.source === 'ai') m.stats.aiMatched = num(m.stats.aiMatched) + 1;
      }
      put(MATCH_KEY, m);
      publish('quiz.aiMatchConfirmed', { id: id, cardId: cardId, at: now() });
      paintPending();
      return { ok: true, id: id, cardId: cardId };
    }
    r.source = 'write_failed';
    r.pending = false;
    r.writeError = wr.code + (wr.error ? ':' + wr.error : '');
    if (m.stats) {
      m.stats.pending = Math.max(0, num(m.stats.pending) - 1);
      m.stats.writeFailed = num(m.stats.writeFailed) + 1;
    }
    put(MATCH_KEY, m);
    paintPending();
    return { ok: false, code: wr.code, message: '写入验证失败：' + wr.code, id: id };
  }

  function confirmAll() {
    var m = readMatch(), ids = Object.keys(m.byQuestion || {}), done = 0, failed = 0, i;
    for (i = 0; i < ids.length; i++) {
      var r = m.byQuestion[ids[i]];
      if (r && r.pending) {
        var c = confirmOne(ids[i], r.cardId);
        if (c.ok) done++; else failed++;
        m = readMatch();   /* confirmOne 已写回，重新读，避免覆盖 */
      }
    }
    paintPending();
    return { ok: true, confirmed: done, failed: failed };
  }

  function rejectOne(id) {
    var m = readMatch();
    var r = m.byQuestion[id];
    if (!r || !r.pending) return { ok: false, code: 'NOT_PENDING', message: '该题不在待确认列表' };
    r.pending = false;
    r.source = 'rejected';
    if (m.stats) m.stats.pending = Math.max(0, num(m.stats.pending) - 1);
    put(MATCH_KEY, m);
    publish('quiz.aiMatchRejected', { id: id, at: now() });
    paintPending();
    return { ok: true, id: id };
  }

  function pendingCount() {
    var m = readMatch(), n = 0, ids = Object.keys(m.byQuestion || {}), i;
    for (i = 0; i < ids.length; i++)
      if (m.byQuestion[ids[i]] && m.byQuestion[ids[i]].pending) n++;
    return n;
  }

  function cancel() {
    if (!running) return { ok: false, code: 'NOT_RUNNING', message: '当前没有运行中的比对' };
    cancelFlag = true;
    return { ok: true, message: '将在当前一题完成后停止并保留结果' };
  }

  /* ------------------------------------------------------------ 对外接口 */
  function summary() {
    var m = readMatch();
    var rows = [], keys = Object.keys(m.byQuestion || {}), i, byKp = {};
    for (i = 0; i < keys.length; i++) {
      var r = m.byQuestion[keys[i]];
      if (r && r.kp) byKp[r.kp] = (byKp[r.kp] || 0) + 1;
    }
    Object.keys(byKp).sort(function (a, b) { return byKp[b] - byKp[a]; })
      .slice(0, 12).forEach(function (k) { rows.push({ label: k, n: byKp[k] }); });
    return {
      ok: true, at: m.at, from: m.from || QUIZ, stats: m.stats || {},
      topKnowledge: rows, total: keys.length, key: MATCH_KEY,
      pending: pendingCount(),
      interrupted: !!m.interrupted, cancelled: !!m.cancelled,
      progress: { running: progress.running, done: progress.done,
        total: progress.total, message: progress.message }
    };
  }

  function confirmModeFromUI(opts) {
    if (opts && opts.confirm !== undefined) return !!opts.confirm;
    var cb = doc && doc.getElementById('aim-confirm-mode');
    return !!(cb && cb.checked);
  }

  function runFromUI(opts) {
    opts = opts || {};
    try { ensureStatusNode(); } catch (e) {}
    if (SELF === QUIZ) {
      opts.confirm = confirmModeFromUI(opts);
      return run(opts);
    }
    var b = bus();
    if (!b || !b.request) return P({ ok: false, code: 'NO_BUS', message: '互联总线未就绪' });
    status('已把比对请求发给刷题面板…', { running: true, total: 0, done: 0 });
    var p = b.request(QUIZ, 'ai.match.run', opts, 180000);
    if (!p || typeof p.then !== 'function') {
      status('刷题面板未在线，请先在刷题里打开学习集', { running: false });
      return P({ ok: false, code: 'NO_QUIZ_PANEL', message: '刷题面板未在线' });
    }
    return p.then(function (r) {
      progress.running = false;
      status(r && r.ok ? ('完成：' + (r.stats ? r.stats.matched : 0) + ' 道题已匹配')
        : ('未完成：' + str(r && r.message || '刷题未返回结果')), { running: false });
      try { if (global.MNHubKP && global.MNHubKP.render) global.MNHubKP.render(); } catch (e) {}
      return r;
    }).catch(function (e) {
      progress.running = false;
      status('比对失败：' + str(e && e.message || e), { running: false });
      return { ok: false, code: 'DELEGATE_FAILED', message: str(e && e.message || e) };
    });
  }

  /* 中枢 / 背诵侧的确认请求经星型中继转发给刷题（比对真正执行侧） */
  function delegateOrRun(action, fn, params) {
    if (SELF === QUIZ) return fn(params || {});
    var b = bus();
    if (!b || !b.request) return P({ ok: false, code: 'NO_BUS', message: '互联总线未就绪' });
    return b.request(QUIZ, action, params || {}, 30000);
  }

  function registerActions() {
    var b = bus();
    if (!b || !b.action) return false;
    b.action('ai.match.get', function () { return readMatch(); });
    b.action('ai.match.summary', function () { return summary(); });
    b.action('ai.match.status', function () {
      return { ok: true, running: progress.running, done: progress.done,
        total: progress.total, message: progress.message,
        written: progress.written, writeFailed: progress.writeFailed,
        pending: progress.pending };
    });
    b.action('ai.match.run', function (p) {
      if (SELF === QUIZ) return run(p);
      p = p || {};
      if (p.confirm === undefined && confirmModeFromUI(p)) p.confirm = true;
      return runFromUI(p);
    });
    b.action('ai.match.cancel', function () {
      if (SELF === QUIZ) return cancel();
      var bb = bus();
      return (bb && bb.request) ? bb.request(QUIZ, 'ai.match.cancel', {}, 5000)
        : P({ ok: false, code: 'NO_BUS', message: '互联总线未就绪' });
    });
    b.action('ai.match.confirm', function (p) {
      return delegateOrRun('ai.match.confirm', function (pp) {
        return confirmOne(pp && pp.id, pp && pp.cardId);
      }, p);
    });
    b.action('ai.match.confirmAll', function () {
      return delegateOrRun('ai.match.confirmAll', confirmAll, {});
    });
    b.action('ai.match.reject', function (p) {
      return delegateOrRun('ai.match.reject', function (pp) {
        return rejectOne(pp && pp.id);
      }, p);
    });
    return true;
  }

  /* 脚本在 head 同步执行：先把全局导出立即可用，再等总线就绪补注册动作 */
  var booted = false;
  function boot() {
    if (booted) return;
    if (!registerActions()) return;      /* 总线还没起来，下一轮重试 */
    booted = true;
    try { ensureStatusNode(); } catch (e) {}
    try { if (SELF === QUIZ) publish('quiz.aiMatchReady', { version: VERSION }); } catch (e) {}
  }

  global.MNAIMatch = {
    version: VERSION, id: SELF, key: MATCH_KEY, task: TASK, format: FORMAT,
    run: run, runFromUI: runFromUI, get: readMatch, summary: summary,
    status: function () { return progress; }, boot: boot,
    cancel: cancel,
    confirm: confirmOne, confirmAll: confirmAll, reject: rejectOne,
    pendingCount: pendingCount, verifyWrite: verifyWrite, writeKp: writeKp,
    candidates: function () { return candidates(); },
    localMatch: localMatch, findCard: findCard
  };
  try { boot(); } catch (e) {}
  if (doc && doc.readyState === 'loading' && doc.addEventListener) {
    try { doc.addEventListener('DOMContentLoaded', boot); } catch (e) {}
  }
  try { global.setTimeout(boot, 600); } catch (e) {}
  try { global.setTimeout(boot, 2400); } catch (e) {}
})(typeof window !== 'undefined' ? window : this);
