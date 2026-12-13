/* ===========================================================================
 * MN Quiz UI Upgrade · 刷题区视觉重排 + 手写批注 + 三目录单侧栏  v1.2.0
 * ---------------------------------------------------------------------------
 * 只注入 com.allen.quiz。全部能力靠「运行时追加 / 移动既有节点 + 属性开关」实现，
 * 不改基线 HTML、冻结内联 JS、事件绑定、业务数据、Star-Relay 与存储后端。
 *
 * v1.2.0（真机第二轮反馈「没成功」）：严格按字面做「合并」，不再隐藏宿主侧栏。
 *   ① 宿主 #side-title 恒为「目录」；宿主 syncSideModeBtns() 会反复把它写回
 *      「题目目录 / 错题目录」，用 MutationObserver 守住。
 *   ② #side-mode 追加「知识点目录」tab，与题目目录 / 错题目录三者互相切换；
 *      点它自动切到刷题顶部「背诵」页签（showView），不依赖任何自定义页签属性。
 *   ③ 新建 #side-zone，把分区 shadow 内 .toolbar（重新读取 / 清理缓存 /
 *      仅待复习 / 主区视图 / 学习集 / 来源切换 / 知识点数）与 .sidebar
 *      （知识点目录树 + ↑↓ + 折叠 + 章节筛选）整体镜像进侧栏。
 *      分区 UI 在 open shadow DOM（host.attachShadow），直接搬节点会断掉
 *      绑在 shadow root 的委托；因此用「镜像 HTML + 点击转发回 shadow 内真实
 *      节点 .click()」：同一套 onZoneClick 处理，功能零损失，分区源码零改动。
 *   ④ 往 shadow root 注入一条 style，隐藏原 .toolbar / .sidebar 并让 .main
 *      撑满，视觉上只剩宿主这一条左栏；disable() 可完整还原。
 *
 * v1.1.0 保留的修复：
 *   - 当前题原生卡片 id 从 #toc-body .toc-item.now[data-q] 只读取得；
 *   - POST /notes/{id}/annotation-editor 用 readOnly:true + editorOpened 判定
 *     （官方返回 persisted:false，旧实现必然误判失败）；
 *   - 成组边框去掉 color-mix()、主区按 100dvh 逐级撑满、批注按钮流内可见。
 *
 * 视觉总开关：html[data-mn-ui="on"]；页签档 [data-mn-page]；高度档 [data-mn-main-h]；
 *   侧栏档 #side[data-mn-mode] = questions | wrong | knowledge。
 *   disable() 移除 data-mn-ui 并拆掉合并 DOM，可一键还原 0.7.12 基线。
 *
 * 口径：本机 VM 演练不等于真机验证。原生作答纸能否在面板内唤起、shadow 转发
 *   在 WKWebView 的实际表现、iPad 编辑器尺寸与 WebView 回收，仍待真机逐项验收。
 * ========================================================================= */
(function (global) {
  'use strict';

  var doc = global.document;
  var VER = '1.5.0';
  var obs = null;          /* #quiz-body childList：题目重绘 */
  var pageObs = null;      /* #view-recite class：页签切换 */
  var segObs = null;       /* .seg class：页签切换兜底 */
  var active = false;
  var running = false;
  var customNoteId = '';
  var moved = [];
  var resizeBound = false;
  var clickBound = false;
  var repaintTimer = null;
  var pageTimer = null;

  function str(x) { return String(x == null ? '' : x); }
  function el(id) { return doc.getElementById(id); }
  function root() { return doc.documentElement || null; }

  /* ---------------------------------------------------------------- 题型 */
  function qtype(q) {
    var b = q && q.querySelector ? q.querySelector('.q-eyebrow') : null;
    var t = b ? str(b.textContent) : '';
    if (t.indexOf('选择题') >= 0) return 'choice';
    if (t.indexOf('判断题') >= 0) return 'judge';
    return 'other';
  }

  /* ------------------------------------------------- 当前题目的原生卡片 id
     基线把当前卡放在 renderQuiz() 的闭包里（S.current），新模块读不到。
     但 syncSide() 会把 S.current 打到目录项上：
       #toc-body .toc-item.now[data-q] —— 这就是当前题的 noteid。
     只读回退链，任何一环都取不到就禁用按钮，绝不猜 id、绝不误写别的卡。 */
  function attrOf(sel, name) {
    try {
      var n = doc.querySelector ? doc.querySelector(sel) : null;
      return n ? str(n.getAttribute(name)) : '';
    } catch (e) { return ''; }
  }
  function resolveNoteId(box, q) {
    if (customNoteId) return customNoteId;
    var id = attrOf('#toc-body .toc-item.now[data-q]', 'data-q') ||
             attrOf('#side .toc-item.now[data-q]', 'data-q') ||
             attrOf('.toc-item.now[data-q]', 'data-q');
    if (id) return id;
    /* 目录被搜索过滤时 .now 可能不在可见集合里，用命中项兜底 */
    id = attrOf('.toc-item.hit[data-q]', 'data-q');
    if (id) return id;
    /* 未来若题干卡自带标记，优先直接读；当前基线没有，保留兼容 */
    id = attrOf('#quiz-body [data-noteid]', 'data-noteid') ||
         attrOf('.q[data-noteid]', 'data-noteid');
    if (id) return id;
    /* 宿主若显式登记了可读来源，仍只读、不猜 */
    var core = global.MNCore || global.MNCORE || null;
    if (core) {
      if (typeof core.currentNoteId === 'function') return str(core.currentNoteId());
      if (core.current && core.current.noteid) return str(core.current.noteid);
      if (core.state && core.state.current) return str(core.state.current);
    }
    return '';
  }
  function setNoteId(id) { customNoteId = str(id); }

  /* ------------------------------------------------------------ 轻量提示
     只改属性、不改 DOM 结构，避免触发 #quiz-body 的 childList 重排。
     data-mn-msg 由 CSS ::after 显示，用户能看见失败原因而不是「点了没反应」。 */
  function note(btn, msg, show) {
    if (!btn) return;
    try {
      btn.setAttribute('title', str(msg));
      btn.setAttribute('aria-label', str(msg));
    } catch (e) {}
    var wrap = btn.parentNode;
    if (wrap && wrap.setAttribute) {
      try { wrap.setAttribute('data-mn-msg', show ? str(msg) : ''); } catch (e) {}
    }
  }
  function errText(r) {
    if (!r) return '接口无响应';
    var e = r.error || (r.data && r.data.error);
    if (e) return str(e.code || 'ERROR') + ' · ' + str(e.message || '接口返回错误');
    return '接口未返回成功';
  }
  function pickRevision(r) {
    var d = r && r.data;
    if (!d || typeof d !== 'object') return '';
    var cands = [d, d.data, d.result, d.note, d.card];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (!c || typeof c !== 'object') continue;
      var v = c.revision || c.commentsRevision || c.commentRevision;
      if (v) return str(v);
    }
    return '';
  }

  /* -------------------------------------------------- 唤起 MN 原生作答纸 */
  function openAnnotation(id, btn) {
    var api = global.MNAPI;
    if (!api || typeof api.call !== 'function') {
      note(btn, '当前环境没有 MNAPI，无法打开作答纸', true); return;
    }
    var base = '/notes/' + encodeURIComponent(id);
    var chain = api.call(base + '/comments', { method: 'GET' }).then(function (r) {
      if (!r || !r.ok) { note(btn, '读不到批注版本：' + errText(r), true); return; }
      var rev = pickRevision(r);
      if (!rev) { note(btn, '这张卡没有批注版本号，未打开作答纸', true); return; }
      /* readOnly:true —— 打开编辑器不产生数据写入，MNAPI 不应按写操作
         强求 persisted:true（官方该接口恰好返回 persisted:false）。 */
      return api.call(base + '/annotation-editor', {
        method: 'POST',
        readOnly: true,
        body: { expectedRevision: rev }
      }).then(function (w) {
        if (!w || !w.ok) { note(btn, '未能打开作答纸：' + errText(w), true); return; }
        if (w.data && w.data.editorOpened === false) {
          note(btn, '原生编辑器未打开：' + errText(w), true); return;
        }
        note(btn, '已在 MarginNote 打开作答纸，手写后点保存', true);
      });
    });
    /* 失败只提示，不抛到业务链路、不改任何数据 */
    if (chain && typeof chain['catch'] === 'function') {
      chain['catch'](function (e) {
        note(btn, '打开作答纸失败：' + str(e && e.message || e || '未知错误'), true);
      });
    }
  }

  function injectAnnotate(q, type) {
    var focus = q && q.querySelector ? q.querySelector('.q-focus') : null;
    if (!focus) return;
    var old = focus.querySelector('.mn-annotate-wrap');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var wrap = doc.createElement('div');
    wrap.className = 'mn-annotate-wrap';
    wrap.setAttribute('data-mn-ui', 'annotate');
    wrap.setAttribute('data-mn-msg', '');
    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'mn-annotate';
    btn.textContent = '✍ 手写批注';
    var id = resolveNoteId(el('quiz-body'), q);
    if (!id) {
      btn.disabled = true;
      note(btn, '当前题未解析到原生卡片 id（请展开题目目录），批注暂不可用', true);
    } else {
      btn.onclick = function () { openAnnotation(id, btn); };
      note(btn, type === 'judge'
        ? '在 MarginNote 里手写判断题批注'
        : '在 MarginNote 里手写选择题批注', false);
    }
    wrap.appendChild(btn);
    focus.appendChild(wrap);
  }

  /* ------------------------------------------- AI 工具下移到选项之后
     .q-tools / #ai-warn / #q-ai-out 原本是 .q 的子节点，选项块是
     #quiz-body 的直接子节点。移动节点不改变基线事件绑定（仍是同一批
     DOM 节点，document 级委托不依赖层级），disable() 可放回。 */
  function relocate(box, q) {
    var tail = box.querySelector('.choice-list') || box.querySelector('.judge-list');
    if (!tail) return;
    var cand = [q.querySelector('#ai-warn'), q.querySelector('.q-tools'), q.querySelector('#q-ai-out')];
    var nodes = [], i, n;
    for (i = 0; i < cand.length; i++) { if (cand[i]) nodes.push(cand[i]); }
    if (!nodes.length) return;
    var ref = tail.nextSibling;
    for (i = 0; i < nodes.length; i++) {
      n = nodes[i];
      if (moved.indexOf(n) < 0) moved.push(n);
      box.insertBefore(n, ref);
    }
  }

  /* ------------------------------------------------------- 主区高度档 */
  function heightBand() {
    var r = root();
    var vh = (r && r.clientHeight) || global.innerHeight || 0;
    var box = el('quiz-body');
    var h = box && box.clientHeight ? box.clientHeight : 0;
    var band = (vh >= 760 || h >= 640) ? 'tall' : (vh && vh <= 480 ? 'short' : 'normal');
    if (r && r.getAttribute('data-mn-main-h') !== band) {
      r.setAttribute('data-mn-main-h', band);
    }
  }

  /* ------------------------------------------------------- 当前页签档
     ① #view-recite 的 hidden 是 showView() 第一步结果，最可靠；
     ② .tab.on[data-view] 作为页签高亮兜底；
     ③ 背诵页由 zone 的 onView() 直接写同一个属性（权威通道，见
        mn-study-zone.js），这里只在缺位时补齐，值始终一致。 */
  function viewName() {
    var vr = doc.getElementById ? doc.getElementById('view-recite') : null;
    if (vr && str(vr.className || '').indexOf('hidden') < 0) return 'recite';
    var on = doc.querySelector ? doc.querySelector('.tab.on[data-view]') : null;
    var n = on ? str(on.getAttribute('data-view')) : '';
    if (n === 'recite') return 'recite';
    if (n === 'quiz') return 'quiz';
    return 'other';
  }
  function pageBand() {
    var r = root();
    if (!r) return;
    var page = viewName();
    if (r.getAttribute('data-mn-page') !== page) r.setAttribute('data-mn-page', page);
    onPageChange(page);
  }
  function schedulePage() {
    if (pageTimer && global.clearTimeout) { global.clearTimeout(pageTimer); pageTimer = null; }
    if (!global.setTimeout) { pageBand(); return; }
    pageTimer = global.setTimeout(function () { pageTimer = null; pageBand(); }, 0);
  }
  function observePage() {
    if (!global.MutationObserver) return;
    var vr = doc.getElementById ? doc.getElementById('view-recite') : null;
    if (vr && !pageObs) {
      try {
        pageObs = new global.MutationObserver(schedulePage);
        pageObs.observe(vr, { attributes: true, attributeFilter: ['class'] });
      } catch (e) { pageObs = null; }
    }
    var seg = doc.querySelector ? doc.querySelector('.seg') : null;
    if (seg && !segObs) {
      try {
        segObs = new global.MutationObserver(schedulePage);
        segObs.observe(seg, { attributes: true, subtree: true, attributeFilter: ['class'] });
      } catch (e) { segObs = null; }
    }
  }
  function bindClick() {
    if (clickBound || !doc.addEventListener) return;
    clickBound = true;
    /* 只在冒泡阶段读一次，不 preventDefault、不 stopPropagation、不改事件目标 */
    try {
      doc.addEventListener('click', function () {
        schedulePage();
        if (global.setTimeout) global.setTimeout(pageBand, 160);
      }, false);
    } catch (e) { clickBound = false; }
  }
  function onResize() {
    if (repaintTimer && global.clearTimeout) { global.clearTimeout(repaintTimer); repaintTimer = null; }
    if (!global.setTimeout) { heightBand(); pageBand(); return; }
    repaintTimer = global.setTimeout(function () {
      repaintTimer = null;
      heightBand();
      pageBand();
    }, 120);
  }
  function bindResize() {
    if (resizeBound || !global.addEventListener) return;
    resizeBound = true;
    try { global.addEventListener('resize', onResize, false); } catch (e) {}
    try {
      if (global.visualViewport && global.visualViewport.addEventListener) {
        global.visualViewport.addEventListener('resize', onResize, false);
      }
    } catch (e) {}
  }

  /* =====================================================================
     v1.2.0：三目录单侧栏合并
     ---------------------------------------------------------------------
     分区（mn-study-zone.js）的 UI 在 open shadow DOM 内，事件委托绑在 shadow
     root。跨边界 appendChild 搬节点会让 ↑/↓、折叠、章节筛选、来源切换全部失效
     （这正是不能「直接搬」的原因）。因此采用镜像 + 转发：
       - 从 shadow 内读 .toolbar / .sidebar 的 HTML，镜像到宿主 #side-zone；
       - 镜像区点击时，按 data-* 找到 shadow 内同值真实节点并调用 .click()，
         事件照旧冒泡到 shadow root 的 onZoneClick，状态与重绘完全由分区负责；
       - 分区每次 renderOverlay() 重写 overlay.innerHTML，MutationObserver
         自动把最新 HTML 同步回镜像区，目录树 / 计数 / 高亮不会过期。
     分区源码零改动；撤销只需拆掉镜像容器、tab 与注入 style。
     ===================================================================== */
  var MG = {
    ready: false, side: null, modes: null, title: null, box: null, tab: null,
    titleMo: null, modeMo: null, zoneMo: null, zoneNode: null,
    zStyle: null, hStyle: null,
    mode: 'questions', hostOn: 'questions', userPicked: false,
    lastPage: '', lastHtml: '', applyTitle: null
  };

  /* 注入 shadow root 的样式：原工具条 / 原侧栏退场，主区铺满。
     只在刷题内嵌视图生效；旧背诵助手覆盖层不加载本模块。 */
  var ZONE_HIDE_CSS = [
    '.z .app > .toolbar{display:none!important}',
    '.z .app > .layout > .sidebar{display:none!important}',
    '.z .app > .layout{display:block!important;height:100%!important}',
    '.z .app > .layout > .main{width:100%!important;max-width:none!important;',
    'height:100%!important;overflow:auto!important}'
  ].join('');

  /* v1.4.0：镜像视觉与刷题模板同源。
     全部取宿主 :root 的 --accent / --glass* / --tx* / --line 设计变量，
     复刻 .glass 卡片、.side-view 分段控件、.toc-item 玻璃胶囊行。
     这段样式由创建 #side-zone 的同一模块注入宿主 document，
     不依赖外部 mn-quiz-ui.css 是否已加载（真机上该链路存在不确定性）。
     teardown 时整块移除，一键撤销不残留。 */
  var MIRROR_CSS = [
    '#side-zone{',
      '--mz-accent:var(--accent,#2a6fd6);',
      '--mz-accent-soft:var(--accent-bg,rgba(42,111,214,.10));',
      '--mz-glass:var(--glass,linear-gradient(138deg,rgba(255,255,255,.72),rgba(255,255,255,.40)));',
      '--mz-glass-2:var(--glass-2,linear-gradient(138deg,rgba(255,255,255,.58),rgba(255,255,255,.28)));',
      '--mz-edge:var(--glass-line,rgba(255,255,255,.88));',
      '--mz-shadow:var(--glass-shadow,0 12px 30px rgba(30,55,95,.10));',
      '--mz-line:var(--line,rgba(38,62,98,.10));',
      '--mz-tx:var(--tx,#1c2735);',
      '--mz-tx-2:var(--tx-2,#52627a);',
      '--mz-tx-3:var(--tx-3,#8997ab);',
      '--mz-warn:#d68a2a;',
      'font-family:var(--mn-font,-apple-system,BlinkMacSystemFont,PingFang SC,sans-serif);',
      'font-size:11px;color:var(--mz-tx);margin-top:8px;',
    '}',
    '#side-zone{display:none}',
    '#side-zone[data-mn-visible="1"]{display:flex;flex-direction:column;',
      'flex:1 1 auto;min-height:0;overflow-y:auto;gap:8px}',
    '#side-zone .mnz-mirror{display:flex;flex-direction:column;gap:8px;min-height:0}',
    /* 两张玻璃卡，与 .toc-bar / .toc-sum / .glass 同质感 */
    '#side-zone .toolbar,#side-zone .sidebar{',
      'display:flex;flex-direction:column;gap:7px;padding:9px;',
      'border:1px solid var(--mz-edge);border-radius:14px;',
      'background:var(--mz-glass);',
      '-webkit-backdrop-filter:blur(22px) saturate(180%);',
      'backdrop-filter:blur(22px) saturate(180%);',
      'box-shadow:var(--mz-shadow)}',
    '#side-zone .tb-brand,#side-zone .tb-divider,',
    '#side-zone .sidebar > .scope-bar{display:none!important}',
    /* 分段控件：复刻宿主 .side-view */
    '#side-zone .tb-side{display:flex;gap:3px;padding:3px;width:100%;',
      'border-radius:11px;background:var(--mz-glass-2)}',
    '#side-zone .seg{display:flex;gap:3px;width:100%}',
    '#side-zone .seg-item{flex:1 1 0;min-width:0;padding:5px 3px;border:0;',
      'border-radius:8px;background:transparent;color:var(--mz-tx-2);',
      'font:inherit;font-size:10.5px;white-space:nowrap;text-align:center;cursor:pointer}',
    '#side-zone .seg-item.on{background:var(--mz-glass);color:var(--mz-accent);',
      'font-weight:600;box-shadow:0 2px 8px rgba(30,55,95,.12),inset 0 1px 0 #fff}',
    /* 操作行 */
    '#side-zone .tb-scroll{display:flex;flex-wrap:wrap;align-items:center;gap:5px;width:100%}',
    '#side-zone select.sel,#side-zone .ghost{',
      'flex:1 1 auto;min-width:0;padding:5px 8px;',
      'border:1px solid var(--mz-edge);border-radius:9px;',
      'background:var(--mz-glass-2);color:var(--mz-tx);',
      'box-shadow:inset 0 1px 0 rgba(255,255,255,.9);',
      'font:inherit;font-size:10.5px;white-space:nowrap;cursor:pointer}',
    '#side-zone select.sel{flex:1 1 100%}',
    '#side-zone .ghost:hover{color:var(--mz-accent);border-color:var(--mz-accent)}',
    '#side-zone .tb-badge{padding:3px 9px;border-radius:999px;',
      'background:var(--mz-accent-soft);color:var(--mz-accent);',
      'font-size:11px;font-weight:600;font-variant-numeric:tabular-nums}',
    /* 来源切换胶囊 */
    '#side-zone .scope-sw{display:flex;gap:4px;width:100%}',
    '#side-zone .scope-sw button{flex:1 1 0;min-width:0;padding:6px 5px;',
      'border:1px solid var(--mz-line);border-radius:999px;',
      'background:var(--mz-glass-2);color:var(--mz-tx-2);',
      'font:inherit;font-size:10.5px;white-space:nowrap;cursor:pointer}',
    '#side-zone .scope-sw button.on{background:var(--mz-accent);',
      'border-color:var(--mz-accent);color:#fff;font-weight:600;',
      'box-shadow:0 3px 10px rgba(42,111,214,.28)}',
    '#side-zone .scope-sw button.ex.on{background:var(--mz-warn);',
      'border-color:var(--mz-warn);box-shadow:0 3px 10px rgba(214,138,42,.28)}',
    '#side-zone .scope-sw button b{margin-left:3px;padding:0 5px;',
      'border-radius:999px;background:rgba(255,255,255,.26);',
      'font-weight:600;font-size:10px}',
    '#side-zone .scope-note{margin:0;padding:6px 9px;border-radius:9px;',
      'background:var(--mz-accent-soft);color:var(--mz-tx-2);',
      'font-size:10.5px;line-height:1.5}',
    /* 目录头 */
    '#side-zone .catalog{display:flex;flex-direction:column;min-height:0}',
    '#side-zone .side-head{display:flex;align-items:center;flex-wrap:wrap;',
      'gap:6px;padding:2px 2px 8px}',
    '#side-zone .side-head .side-title{font-size:12px;font-weight:600;',
      'color:var(--mz-tx);margin:0}',
    '#side-zone .side-count{margin-left:auto;padding:1px 7px;border-radius:999px;',
      'background:var(--mz-accent-soft);color:var(--mz-accent);',
      'font-size:10px;font-weight:600;font-variant-numeric:tabular-nums}',
    '#side-zone .zt-reset,#side-zone .side-close{',
      'width:22px;height:22px;padding:0;border:1px solid var(--mz-line);',
      'border-radius:7px;background:var(--mz-glass-2);color:var(--mz-tx-2);',
      'font:inherit;font-size:12px;line-height:20px;text-align:center;cursor:pointer}',
    '#side-zone .zt-reset{width:auto;padding:0 8px;font-size:10px}',
    '#side-zone .cat-scroll{flex:1 1 auto;min-height:0;max-height:none;',
      'overflow-y:auto;padding:2px 1px 8px}',
    /* v1.5.0 层级鲜明：L1 = 整行浅蓝分组带（实心徽标 + 书页图标 +
       粗体蓝标题 + 共 N）；L2+ = 缩进浅色子行（描边小徽标 + 菱形 +
       常规深色标题）。参照截图里 MarginNote 原生大纲的层级语言。 */
    '#side-zone .zt-branch{margin-left:8px;padding-left:8px;',
      'border-left:1px dashed var(--mz-line)}',
    '#side-zone .cat-scroll > .zt-branch[data-lv="0"]{',
      'margin-left:0;padding-left:0;border-left:0}',
    '#side-zone .zt-branch[data-lv="1"]{margin-left:10px;',
      'border-left:2px solid rgba(42,111,214,.28)}',
    '#side-zone .zt-branch[data-lv="2"]{margin-left:12px;',
      'border-left:2px solid rgba(42,111,214,.18)}',
    '#side-zone .zt-branch[data-lv="3"]{margin-left:13px}',
    '#side-zone .zt-branch[data-lv="4"]{margin-left:13px}',
    '#side-zone .zt-head{position:relative;display:flex;align-items:center;',
      'gap:6px;padding:5px 8px;margin:2px 0;border:1px solid var(--mz-edge);',
      'border-radius:9px;background:var(--mz-glass-2);',
      'box-shadow:inset 0 1px 0 rgba(255,255,255,.9);',
      'transition:transform .18s ease,box-shadow .18s ease}',
    '#side-zone .zt-head:hover{transform:translateX(2px);box-shadow:var(--mz-shadow)}',
    /* —— L1 分组标题 —— */
    '#side-zone .zt-branch[data-lv="0"] > .zt-head{',
      'padding:8px 10px;margin:9px 0 5px;border-color:transparent;',
      'border-radius:10px;',
      'background:linear-gradient(90deg,var(--mz-accent-soft),rgba(255,255,255,.18));',
      'box-shadow:none}',
    '#side-zone .zt-branch[data-lv="0"] > .zt-head::before{',
      'content:"";position:absolute;left:0;top:6px;bottom:6px;width:3px;',
      'border-radius:3px;background:var(--mz-accent)}',
    '#side-zone .zt-branch[data-lv="0"] > .zt-head .zt-lv{',
      'padding:2px 7px;border-radius:6px;background:var(--mz-accent);color:#fff;',
      'font-size:10px;font-weight:700;',
      'box-shadow:0 2px 7px rgba(42,111,214,.28)}',
    '#side-zone .zt-branch[data-lv="0"] > .zt-head .zt-name{',
      'color:var(--mz-accent);font-size:12.5px;font-weight:700}',
    '#side-zone .zt-branch[data-lv="0"] > .zt-head .zt-name::before{',
      'content:"▤";margin-right:5px;font-size:11px;opacity:.8}',
    '#side-zone .zt-branch[data-lv="0"] > .zt-head .zt-caret{color:var(--mz-accent)}',
    '#side-zone .zt-branch[data-lv="0"] > .zt-head .zt-move{opacity:.45}',
    '#side-zone .zt-branch[data-lv="0"] > .zt-head .zt-count{',
      'margin-left:auto;padding:0;background:transparent;color:var(--mz-accent);',
      'font-size:10.5px;font-weight:600;border:0}',
    '#side-zone .zt-branch[data-lv="0"] > .zt-head .zt-count::before{content:"共 "}',
    /* —— L2+ 子行 —— */
    '#side-zone .zt-branch:not([data-lv="0"]) > .zt-head .zt-lv{',
      'padding:1px 5px;border:1px solid var(--mz-line);border-radius:6px;',
      'background:transparent;color:var(--mz-tx-3);font-size:9.5px;font-weight:600}',
    '#side-zone .zt-branch:not([data-lv="0"]) > .zt-head .zt-name{',
      'color:var(--mz-tx);font-size:11.5px;font-weight:400}',
    '#side-zone .zt-branch:not([data-lv="0"]) > .zt-head .zt-name::before{',
      'content:"◆";margin-right:6px;font-size:9px;color:var(--mz-accent);opacity:.7}',
    '#side-zone .zt-branch[data-lv="2"] > .zt-head .zt-name::before,',
    '#side-zone .zt-branch[data-lv="3"] > .zt-head .zt-name::before,',
    '#side-zone .zt-branch[data-lv="4"] > .zt-head .zt-name::before{content:"·"}',
    '#side-zone .zt-branch:not([data-lv="0"]) > .zt-head .zt-count{',
      'padding:1px 6px;background:var(--mz-glass-2);color:var(--mz-tx-3);',
      'font-size:10px;font-weight:500;border:1px solid var(--mz-line)}',
    /* —— 通用零件 —— */
    '#side-zone .zt-caret{width:12px;flex:0 0 12px;text-align:center;',
      'color:var(--mz-tx-3);cursor:pointer;font-size:11px}',
    '#side-zone .zt-lv{font-variant-numeric:tabular-nums}',
    '#side-zone .zt-name{flex:1 1 auto;min-width:0;padding:0;',
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;',
      'border:0;background:transparent;color:var(--mz-tx);font:inherit;cursor:pointer}',
    '#side-zone .zt-move{width:17px;height:17px;flex:0 0 17px;',
      'border-radius:6px;background:var(--mz-glass-2);color:var(--mz-accent);',
      'font-size:10px;line-height:17px;text-align:center;cursor:pointer;',
      'opacity:.7;user-select:none}',
    '#side-zone .zt-move:hover{opacity:1;background:var(--mz-accent);color:#fff}',
    '#side-zone .zt-count{margin-left:auto;font-variant-numeric:tabular-nums}',
    /* —— 选中态（L1 保持分组带；L2 蓝描边 + 蓝徽标）—— */
    '#side-zone .zt-head.on{background:var(--mz-accent-soft);',
      'box-shadow:0 0 0 1.5px var(--mz-accent),var(--mz-shadow)}',
    '#side-zone .zt-branch[data-lv="0"] > .zt-head.on{',
      'background:linear-gradient(90deg,var(--mz-accent-soft),rgba(255,255,255,.18))}',
    '#side-zone .zt-head.on .zt-name{color:var(--mz-accent);font-weight:600}',
    '#side-zone .zt-branch:not([data-lv="0"]) > .zt-head.on .zt-name{',
      'color:var(--mz-accent);font-weight:600}',
    '#side-zone .zt-head.on .zt-lv{background:var(--mz-accent);color:#fff;',
      'border-color:var(--mz-accent)}',
    '#side-zone .zt-branch:not([data-lv="0"]) > .zt-head.on .zt-lv{',
      'background:var(--mz-accent);color:#fff;border-color:var(--mz-accent)}',
    '#side-zone .zt-empty{padding:12px;border-radius:12px;',
      'background:var(--mz-glass-2);font-size:11px;color:var(--mz-tx-2);text-align:center}',
    '#side-zone:empty::after{content:"点「知识点目录」查看背诵知识点";',
      'display:block;padding:14px 12px;border-radius:12px;',
      'background:var(--mz-glass);border:1px solid var(--mz-edge);',
      'box-shadow:var(--mz-shadow);font-size:11px;line-height:1.6;color:var(--mz-tx-2)}',
    /* 深色跟随宿主变量，仅补一层可读的玻璃底 */
    ':root[data-theme="dark"] #side-zone .zt-head{background:rgba(255,255,255,.06)}',
    ':root[data-theme="dark"] #side-zone .zt-branch[data-lv="0"] > .zt-head{',
      'background:linear-gradient(90deg,var(--mz-accent-soft),rgba(255,255,255,.04))}',
    ':root[data-theme="dark"] #side-zone .zt-head.on{background:var(--mz-accent-soft)}'
  ].join('');

  function zoneInst() { return global.MNZone && global.MNZone.inst ? global.MNZone.inst : null; }
  function zroot() { var z = zoneInst(); return z && z.root ? z.root : null; }

  function ensureZoneStyle() {
    var r = zroot();
    if (!r || !r.querySelector || !doc.createElement) return;
    if (r.querySelector('[data-mn-merge-style]')) return;
    var st = doc.createElement('style');
    try {
      st.setAttribute('data-mn-merge-style', '1');
      st.textContent = ZONE_HIDE_CSS;
      r.appendChild(st);
      MG.zStyle = st;
    } catch (e) { MG.zStyle = null; }
  }

  /* 宿主 document 内的镜像样式注入点。与 shadow 内的 zStyle 分开管理：
     只要 #side-zone 存在，这段样式就一定存在，不依赖外部 CSS 加载时序。 */
  function ensureHostStyle() {
    if (MG.hStyle && MG.hStyle.parentNode) return;
    var head = doc.head;
    if (!head && doc.getElementsByTagName) {
      try { head = doc.getElementsByTagName('head')[0]; } catch (e) { head = null; }
    }
    if (!head) head = doc.documentElement;
    if (!head || !doc.createElement) return;
    var st = doc.createElement('style');
    try {
      st.setAttribute('data-mn-merge-host-style', '1');
      st.textContent = MIRROR_CSS;
      head.appendChild(st);
      MG.hStyle = st;
    } catch (e) { MG.hStyle = null; }
  }

  /* 镜像内容：顶部全部选项 + 知识点目录树（含 ↑↓ / 折叠 / 重置 / 章节筛选）。
     镜像里重复的 .scope-bar 由 CSS 隐藏，避免两组来源按钮并存。 */
  function mirrorHtml() {
    var r = zroot();
    if (!r || !r.querySelector) return '';
    var ov = r.querySelector('[data-z]');
    if (!ov || !ov.querySelector) return '';
    var tb = ov.querySelector('.toolbar');
    var sb = ov.querySelector('.sidebar');
    if (!tb && !sb) return '';
    var html = '<div class="mnz-mirror">';
    html += tb ? (tb.outerHTML || '') : '';
    html += sb ? (sb.outerHTML || '') : '';
    html += '</div>';
    return html;
  }

  function syncMirror() {
    if (!MG.box) return;
    var h = mirrorHtml();
    if (h === MG.lastHtml) return;
    MG.lastHtml = h;
    try { MG.box.innerHTML = h; } catch (e) {}
    ensureZoneStyle();
    ensureHostStyle();
    syncMergeVisibility();
  }

  function attachZoneObserver() {
    var r = zroot();
    if (!r || !global.MutationObserver || !r.querySelector) return false;
    var ov = r.querySelector('[data-z]');
    if (!ov) return false;
    if (MG.zoneMo && MG.zoneNode === ov) return true;
    if (MG.zoneMo) { try { MG.zoneMo.disconnect(); } catch (e) {} }
    try {
      MG.zoneMo = new global.MutationObserver(function () { if (active) syncMirror(); });
      MG.zoneMo.observe(ov, { childList: true, subtree: true });
      MG.zoneNode = ov;
    } catch (e) { MG.zoneMo = null; MG.zoneNode = null; return false; }
    return true;
  }

  /* 镜像区 → shadow 内真实节点。属性顺序与分区 onZoneClick 的判定顺序一致。 */
  var FWD_ATTRS = ['data-mnr-blank', 'data-scope', 'data-tab', 'data-mode',
    'data-f', 'data-round', 'data-order-reset', 'data-move', 'data-fold',
    'data-branch', 'data-pick', 'data-g', 'data-act'];

  function fwdTarget(t) {
    var p = t, i;
    while (p && p !== MG.box) {
      if (p.getAttribute) {
        for (i = 0; i < FWD_ATTRS.length; i++) {
          if (p.getAttribute(FWD_ATTRS[i]) !== null) return { node: p, attr: FWD_ATTRS[i] };
        }
      }
      p = p.parentNode;
    }
    return null;
  }
  function shadowPeer(node, attr) {
    var r = zroot();
    if (!r || !r.querySelectorAll) return null;
    var val = str(node.getAttribute(attr)), list, i;
    try { list = r.querySelectorAll('[' + attr + ']'); } catch (e) { return null; }
    for (i = 0; i < list.length; i++) {
      if (str(list[i].getAttribute(attr)) !== val) continue;
      /* 上移 / 下移必须连 data-path 一起匹配，否则会点到另一层的同向按钮 */
      if (attr === 'data-move' &&
          str(list[i].getAttribute('data-path')) !== str(node.getAttribute('data-path'))) continue;
      return list[i];
    }
    return null;
  }
  function forwardClick(e) {
    if (!e || !e.target) return;
    var f = fwdTarget(e.target);
    if (!f) return;
    var peer = shadowPeer(f.node, f.attr);
    if (!peer || typeof peer.click !== 'function') return;
    try { if (e.preventDefault) e.preventDefault(); } catch (x) {}
    /* 真实节点派发的 click 冒泡到 shadow root，仍由分区 onZoneClick 处理；
       状态、偏好、重绘全部留在分区内部，镜像区只是「看得见的遥控器」。 */
    try { peer.click(); } catch (x) {}
  }
  function forwardChange(e) {
    var t = e && e.target;
    if (!t || !t.getAttribute || t.getAttribute('data-selset') === null) return;
    var inst = zoneInst();
    if (inst && typeof inst.selectTopic === 'function') {
      var label = '';
      try {
        var o = t.options && t.options[t.selectedIndex];
        label = str(o ? (o.textContent || o.text || '') : '').split(' · ')[0];
      } catch (x) {}
      try { inst.selectTopic(str(t.value), label); return; } catch (x) {}
    }
    /* 兜底：同步 shadow 内 select 的 value 并派发 change，仍走分区委托 */
    var r = zroot(), peer = r && r.querySelector ? r.querySelector('[data-selset]') : null;
    if (!peer) return;
    try {
      peer.value = str(t.value);
      var ev = doc.createEvent ? doc.createEvent('HTMLEvents') : null;
      if (ev) { ev.initEvent('change', true, false); peer.dispatchEvent(ev); }
    } catch (x) {}
  }

  function gotoRecite() {
    if (viewName() === 'recite') return;
    var tab = doc.querySelector ? doc.querySelector('.tab[data-view="recite"]') : null;
    if (tab && typeof tab.click === 'function') {
      try { tab.click(); return; } catch (e) {}
    }
    if (typeof global.showView === 'function') {
      try { global.showView('recite'); } catch (e) {}
    }
  }

  /* 宿主题目目录相关控件：knowledge 档必须退场。
     否则镜像目录与宿主题目目录上下并存，视觉上像「点了没反应、
     知识点目录跑到题目目录下面去了」。
     这里用内联 style 直接隐藏（不依赖 html[data-mn-ui] 属性链在真机
     是否正确落到 <html>），切走时按记录的旧值精确还原，避免与宿主
     自身的显示逻辑打架。 */
  /* 与 CSS 的 knowledge 档退场清单逐项对齐：#side-view（章节/顺序）、
     .toc-bar（筛选与搜索）、#toc-body（题目目录树）、.toc-sum（统计块）、
     #toc-md（Markdown 目录）。内联隐藏是对 CSS 属性链的独立兜底，
     即使真机上 html[data-mn-ui] 未落到 <html> 也保证只留一条目录。 */
  var HOST_TOC_SEL = ['#side-view', '.toc-bar', '#toc-body', '.toc-sum', '#toc-md'];
  function applyHostTocHidden(on) {
    var i, j, list, n, nodes = [];
    for (i = 0; i < HOST_TOC_SEL.length; i++) {
      list = null;
      try { list = doc.querySelectorAll(HOST_TOC_SEL[i]); } catch (e) { list = null; }
      if (!list) continue;
      for (j = 0; j < list.length; j++) {
        n = list[j];
        if (n && n.style) nodes.push(n);
      }
    }
    for (i = 0; i < nodes.length; i++) {
      n = nodes[i];
      try {
        if (on) {
          if (n.getAttribute('data-mn-toc-hidden') !== '1') {
            n.setAttribute('data-mn-toc-prev', n.style.display || '');
            n.setAttribute('data-mn-toc-hidden', '1');
          }
          n.style.display = 'none';
        } else if (n.getAttribute('data-mn-toc-hidden') === '1') {
          n.style.display = n.getAttribute('data-mn-toc-prev') || '';
          n.removeAttribute('data-mn-toc-prev');
          n.removeAttribute('data-mn-toc-hidden');
        }
      } catch (e) {}
    }
  }

  /* 宿主当前档位以 DOM 为准：只要「题目目录 / 错题目录」任一 tab 亮着，
     就说明用户不在知识点目录档。这是比内部 MG.mode 更权威的信号——
     即便某次点击没送到我们的委托，镜像也不可能偷偷显示出来。 */
  function hostActiveMode() {
    if (!MG.modes || !MG.modes.querySelectorAll) return '';
    var list = null, i, v;
    try { list = MG.modes.querySelectorAll('[data-sidemode]'); } catch (e) { list = null; }
    if (!list) return '';
    for (i = 0; i < list.length; i++) {
      v = str(list[i].getAttribute('data-sidemode'));
      if ((v === 'questions' || v === 'wrong') &&
          list[i].classList && list[i].classList.contains('on')) return v;
    }
    return '';
  }
  function knowledgeActive() {
    return MG.mode === 'knowledge' && !hostActiveMode();
  }

  /* v1.4.0：知识目录只在 knowledge 档显示。
     上一版只靠 html[data-mn-ui="on"] #side-zone[data-mn-visible] 的 CSS
     属性链，真机上该链未落到 <html> 时 #side-zone 就退化成普通 div，
     恒显示（用户反馈「切到题目目录时这些内容还在」）。
     这里改为：① 内联 style.display 直写（不受 CSS 作用域影响）；
     ② 显隐由 DOM 档位派生；③ 宿主目录控件与镜像二选一，同一真值源。 */
  function syncMergeVisibility() {
    if (!MG.box) return;
    var on = knowledgeActive();
    try {
      MG.box.setAttribute('data-mn-visible', on ? '1' : '0');
      MG.box.style.display = on ? '' : 'none';
    } catch (e) {}
    applyHostTocHidden(on);
  }

  /* tab 高亮被宿主改写时重新校准：knowledge 档内宿主若重新给自己的
     tab 挂 .on，立刻清掉并重算显隐；离开 knowledge 档后不干预宿主。 */
  function onTabClassChange() {
    if (!active) return;
    /* 只在宿主真的亮起了自己的 tab 才去清，清完 hostActiveMode() 为 ''，
       下一次回调变成纯 no-op，不会形成 MutationObserver 自激循环。 */
    if (MG.mode === 'knowledge' && hostActiveMode()) syncModeBtns('knowledge');
    syncMergeVisibility();
  }

  /* knowledge 档时宿主两个 tab 可能仍留着上一次的 .on（宿主
     syncSideModeBtns() 只认 [data-sidemode]，不认我们第三个 tab）。
     先记下宿主当前档位供 teardown 还原，再清掉宿主 .on；
     我方 tab 绝不挂 .on——CSS 里 .tbtn.on 的降级规则会压掉它的高亮。 */
  function syncModeBtns(m) {
    if (!MG.modes || !MG.modes.querySelectorAll) return;
    var list = null, i, v;
    try { list = MG.modes.querySelectorAll('[data-sidemode]'); } catch (e) { list = null; }
    if (!list) return;
    for (i = 0; i < list.length; i++) {
      v = str(list[i].getAttribute('data-sidemode'));
      try {
        if (list[i].classList) {
          /* 只在进入 knowledge 档时记录宿主原来的高亮，供 teardown 还原 */
          if (m === 'knowledge' && list[i].classList.contains('on')) {
            MG.hostOn = (v === 'wrong') ? 'wrong' : 'questions';
          }
          if (m === 'knowledge' || v !== m) list[i].classList.remove('on');
          else list[i].classList.add('on');
        }
      } catch (e) {}
    }
    if (MG.tab && MG.tab.classList) {
      try { MG.tab.classList.remove('on'); } catch (e) {}
    }
  }

  function setMode(m) {
    var prev = MG.mode;
    MG.mode = m;
    if (MG.side) { try { MG.side.setAttribute('data-mn-mode', m); } catch (e) {} }
    /* 布局总开关由 setMode 直接写，不依赖任何页签观察结果：
       上一版单侧栏「没成功」正是败在只靠间接属性，这里改成直写。 */
    var r = root();
    if (r) { try { r.setAttribute('data-mn-merge', m === 'knowledge' ? 'on' : 'off'); } catch (e) {} }
    if (m !== 'knowledge') MG.hostOn = (m === 'wrong') ? 'wrong' : 'questions';
    syncModeBtns(m);
    /* 宿主目录控件退场 / 还原统一交给 syncMergeVisibility()，
       与镜像显隐共用同一个真值，避免两套目录同时出现或同时消失。 */
    if (MG.applyTitle) { try { MG.applyTitle(); } catch (e) {} }
    if (m === 'knowledge') {
      /* 自身 onclick + 容器委托可能各触发一次；只有真正跨入 knowledge
         档才切页签，重复 setMode 不再重复 showView('recite')。 */
      if (prev !== 'knowledge') gotoRecite();
      attachZoneObserver();
      syncMirror();
    }
    syncMergeVisibility();
  }

  function onModeClick(e) {
    var t = e && e.target, m = '', v;
    while (t && t !== MG.modes) {
      if (t.getAttribute) {
        if (t.getAttribute('data-mn-sidemode') === 'knowledge') {
          /* 自身 onclick 已处理（setupMerge 里绑定），此处只做兜底，
             且必须幂等：setMode('knowledge') 重复执行无副作用。 */
          m = 'knowledge'; break;
        }
        v = t.getAttribute('data-sidemode');
        if (v === 'questions' || v === 'wrong') { m = v; break; }
      }
      t = t.parentNode;
    }
    if (!m) return;
    MG.userPicked = true;
    /* 宿主自己的 onclick 已先执行（目标阶段），这里只补合并态；
       标题被宿主改写后由 titleMo 按当前档位写回。 */
    setMode(m);
  }

  function setupMerge() {
    if (MG.ready) return true;
    var side = el('side'), modes = el('side-mode'), title = el('side-title');
    if (!side || !modes || !title || !doc.createElement) return false;
    MG.side = side; MG.modes = modes; MG.title = title;

    /* ① 标题：knowledge 档恒为「目录」；questions / wrong 档跟随宿主
       语义（题目目录 / 错题目录）。宿主 syncSideModeBtns() 会反复改写
       标题，这里用 MutationObserver 守住，避免与宿主打架。 */
    function titleFor(m) {
      if (m === 'knowledge') return '目录';
      return (m === 'wrong') ? '错题目录' : '题目目录';
    }
    function applyTitle() {
      if (!title) return;
      var want = titleFor(MG.mode);
      if (str(title.textContent) !== want) {
        try { title.textContent = want; } catch (x) {}
      }
    }
    MG.applyTitle = applyTitle;
    try { title.textContent = titleFor(MG.mode); } catch (e) {}
    if (global.MutationObserver) {
      try {
        MG.titleMo = new global.MutationObserver(function () {
          if (!active) return;
          applyTitle();
        });
        MG.titleMo.observe(title, { childList: true, characterData: true, subtree: true });
      } catch (e) { MG.titleMo = null; }
    }

    /* ② 第三个 tab：与题目目录 / 错题目录同一套 .tbtn 样式互相切换。
          故意不带 data-sidemode，避免宿主 querySelectorAll('[data-sidemode]')
          给它绑 onclick / 抢 .on 类；高亮由 #side[data-mn-mode] 决定。 */
    var tab = doc.createElement('button');
    tab.type = 'button';
    tab.className = 'tbtn';
    tab.setAttribute('data-mn-sidemode', 'knowledge');
    tab.setAttribute('title', '按知识点层级列出背诵对象（自动切到背诵页签）');
    tab.textContent = '知识点目录';
    /* 自身 onclick 与容器委托双保险：委托在某些 WebView 里可能因
       事件目标或合成事件差异漏判，自身 onclick 最直接可靠。 */
    tab.onclick = function (e) {
      MG.userPicked = true;
      setMode('knowledge');
      try { if (e && e.stopPropagation) e.stopPropagation(); } catch (x) {}
    };
    try { modes.appendChild(tab); } catch (e) {}
    MG.tab = tab;

    /* ③ 镜像容器：分区顶部选项与知识点目录树都放这里。
       位置必须紧跟在三个 tab 之后（而不是 append 到 #side 末尾）——
       追加到末尾时它会排在宿主题目目录树下面，视觉上就成了
       「知识点目录跑到题目目录和错题目录下面去了」。 */
    var box = doc.createElement('div');
    box.id = 'side-zone';
    box.className = 'side-zone';
    box.setAttribute('data-mn-visible', '0');
    var anchor = modes.nextSibling;
    try {
      if (anchor && anchor.parentNode === side) side.insertBefore(box, anchor);
      else side.appendChild(box);
    } catch (e) {}
    MG.box = box;

    try {
      /* 捕获阶段监听：宿主 b.onclick 若调用 stopPropagation()，
         冒泡委托仍会漏判；捕获发生在目标阶段之前，必达。
         冒泡那份保留作兜底，两者都幂等。 */
      modes.addEventListener('click', onModeClick, true);
      modes.addEventListener('click', onModeClick, false);
      box.addEventListener('click', forwardClick, false);
      box.addEventListener('change', forwardChange, false);
    } catch (e) {}
    if (global.MutationObserver) {
      try {
        MG.modeMo = new global.MutationObserver(onTabClassChange);
        MG.modeMo.observe(modes, {
          attributes: true, subtree: true, attributeFilter: ['class']
        });
      } catch (e) { MG.modeMo = null; }
    }
    /* 建档即先隐藏：不等 CSS、不等第一次 setMode，杜绝启动闪烁；
       视觉样式同步注入宿主 document，避免外部样式表未加载时变成裸 HTML */
    try { box.style.display = 'none'; } catch (e) {}
    ensureHostStyle();

    MG.ready = true;
    return true;
  }

  function onPageChange(page) {
    if (!MG.ready || page === MG.lastPage) {
      MG.lastPage = page;
      return;
    }
    MG.lastPage = page;
    /* 进入背诵页自动展示知识点目录；用户手动选过目录后尊重其选择 */
    if (!MG.userPicked) {
      if (page === 'recite' && MG.mode !== 'knowledge') setMode('knowledge');
      else if (page !== 'recite' && MG.mode === 'knowledge') setMode('questions');
    }
    attachZoneObserver();
    syncMirror();
  }

  function teardownMerge() {
    if (MG.zoneMo) { try { MG.zoneMo.disconnect(); } catch (e) {} MG.zoneMo = null; }
    if (MG.titleMo) { try { MG.titleMo.disconnect(); } catch (e) {} MG.titleMo = null; }
    if (MG.modeMo) { try { MG.modeMo.disconnect(); } catch (e) {} MG.modeMo = null; }
    if (MG.zStyle && MG.zStyle.parentNode) {
      try { MG.zStyle.parentNode.removeChild(MG.zStyle); } catch (e) {}
    }
    if (MG.hStyle && MG.hStyle.parentNode) {
      try { MG.hStyle.parentNode.removeChild(MG.hStyle); } catch (e) {}
    }
    MG.zStyle = null; MG.hStyle = null; MG.zoneNode = null;
    if (MG.tab && MG.tab.parentNode) {
      try { MG.tab.parentNode.removeChild(MG.tab); } catch (e) {}
    }
    if (MG.box && MG.box.parentNode) {
      try { MG.box.parentNode.removeChild(MG.box); } catch (e) {}
    }
    if (MG.side) { try { MG.side.removeAttribute('data-mn-mode'); } catch (e) {} }
    var rr = root();
    if (rr) { try { rr.removeAttribute('data-mn-merge'); } catch (e) {} }
    /* knowledge 档内联隐藏过的宿主控件必须精确还原，否则 disable 之后
       题目目录树会永久消失（宿主 renderToc() 只改 innerHTML，不会重建样式）。 */
    applyHostTocHidden(false);
    /* 先断开 titleMo，再恢复标题，否则会被观察器写回合并态文案。
       基线取宿主当前档位（进入 knowledge 前记在 MG.hostOn），
       不能再用旧的「探测 .on」——knowledge 档下 .on 已被我们主动清掉。 */
    if (MG.title && MG.modes) {
      var want = (MG.hostOn === 'wrong') ? '错题目录' : '题目目录';
      try { MG.title.textContent = want; } catch (e) {}
      /* 把宿主 tab 的高亮也还给宿主，避免 disable 后两个 tab 都不亮 */
      if (MG.modes.querySelectorAll) {
        var hl = null, k;
        try { hl = MG.modes.querySelectorAll('[data-sidemode]'); } catch (e2) { hl = null; }
        if (hl) for (k = 0; k < hl.length; k++) {
          try {
            if (str(hl[k].getAttribute('data-sidemode')) === MG.hostOn && hl[k].classList) {
              hl[k].classList.add('on');
            }
          } catch (e2) {}
        }
      }
    }
    MG.ready = false; MG.lastHtml = ''; MG.lastPage = '';
    MG.mode = 'questions'; MG.hostOn = 'questions'; MG.userPicked = false;
    MG.applyTitle = null;
    MG.side = null; MG.modes = null; MG.title = null;
    MG.box = null; MG.tab = null;
  }

  /* 分区 install() 可能晚于本模块；每次延迟都补挂观察并重取镜像 */
  function mergeRetry() {
    if (!active) return;
    setupMerge();
    attachZoneObserver();
    syncMirror();
  }

  /* ------------------------------------------------------------- apply */
  function apply() {
    if (!active || running) return;
    var box = el('quiz-body');
    if (!box) return;
    running = true;
    if (obs) { try { obs.disconnect(); } catch (e) {} }
    try {
      heightBand();
      pageBand();
      var q = box.querySelector('.q');
      if (!q) return;
      var type = qtype(q);
      if (type === 'choice' || type === 'judge') {
        box.setAttribute('data-mn-qtype', type);
        box.setAttribute('data-mn-qgroup', 'on');
        relocate(box, q);
        injectAnnotate(q, type);   /* 每次重绘重新解析 id，切题不会拿旧卡 */
      } else {
        box.removeAttribute('data-mn-qgroup');
        box.setAttribute('data-mn-qtype', type);
        var old = q.querySelector('.mn-annotate-wrap');
        if (old && old.parentNode) old.parentNode.removeChild(old);
      }
    } finally {
      running = false;
      if (obs && active) {
        try { obs.observe(box, { childList: true }); } catch (e) {}
      }
    }
  }

  function observe() {
    var box = el('quiz-body');
    if (!box) return false;
    if (global.MutationObserver) {
      try {
        obs = new global.MutationObserver(function () { if (!running) apply(); });
        obs.observe(box, { childList: true });
      } catch (e) { obs = null; }
    }
    if (!obs) bindResize();
    return true;
  }

  function enable() {
    if (active) return;
    if (!observe()) return;
    active = true;
    var r = root();
    if (r) { try { r.setAttribute('data-mn-ui', 'on'); } catch (e) {} }
    bindResize();
    bindClick();
    observePage();
    /* setupMerge 必须先于首次 pageBand()：onPageChange 依赖 MG.ready。
       若真机启动就停在背诵页签，晚建合并 DOM 会让这次页签判定早退，
       data-mn-merge 永远打不上（上一版「没成功」的同型缺口）。 */
    setupMerge();
    pageBand();
    apply();
    attachZoneObserver();
    syncMirror();
    /* zone 的 install() / showView() 可能晚于本模块；延迟补挂观察并再校准 */
    if (global.setTimeout) {
      global.setTimeout(function () {
        if (!active) return;
        observePage(); pageBand(); mergeRetry();
      }, 300);
      global.setTimeout(function () {
        if (!active) return;
        observePage(); pageBand(); mergeRetry();
      }, 1200);
      global.setTimeout(function () {
        if (!active) return;
        mergeRetry();
      }, 2600);
    }
  }

  function disable() {
    active = false;
    if (obs) { try { obs.disconnect(); } catch (e) {} obs = null; }
    if (pageObs) { try { pageObs.disconnect(); } catch (e) {} pageObs = null; }
    if (segObs) { try { segObs.disconnect(); } catch (e) {} segObs = null; }
    teardownMerge();
    /* 兜底：即使合并 DOM 从未建成，也确保没有遗留的内联隐藏 */
    applyHostTocHidden(false);
    var r = root();
    if (r) {
      try {
        r.removeAttribute('data-mn-ui');
        r.removeAttribute('data-mn-page');
        r.removeAttribute('data-mn-main-h');
        r.removeAttribute('data-mn-merge');
      } catch (e) {}
    }
    var box = el('quiz-body');
    if (box) {
      box.removeAttribute('data-mn-qgroup');
      box.removeAttribute('data-mn-qtype');
      var q = box.querySelector('.q');
      var cand = [box.querySelector('#ai-warn'), box.querySelector('.q-tools'), box.querySelector('#q-ai-out')];
      var i, n;
      for (i = 0; i < cand.length; i++) {
        n = cand[i];
        if (n && q && n.parentNode === box) q.appendChild(n);
      }
      var wrap = box.querySelector('.mn-annotate-wrap');
      if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
    }
    moved = [];
    customNoteId = '';
  }

  global.MNQuizUI = {
    version: VER,
    enable: enable,
    disable: disable,
    apply: apply,
    setNoteId: setNoteId,
    resolveNoteId: function () { return resolveNoteId(el('quiz-body'), null); },
    isActive: function () { return active; },
    /* 便于真机排查：只读返回当前侧栏档与镜像是否已取到分区内容 */
    sideMode: function () { return MG.mode; },
    mirrorReady: function () { return !!MG.lastHtml; },
    /* 供档位被宿主改写时手动重算显隐（DOM 派生，不写业务状态） */
    syncVisibility: syncMergeVisibility
  };

  /* 面板脚本在 </body> 前加载，DOM 已就绪；仍做一次延迟兜底 */
  try { enable(); } catch (e) {}
})(typeof window !== 'undefined' ? window : this);
