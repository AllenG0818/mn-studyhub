/* MN Study Zone v1 · 知识点背诵分区
 * ---------------------------------------------------------------------------
 * 0.8.8：知识点背诵整体迁入 com.allen.quiz（刷题）面板，vocab.recite 只留英语。
 *   产物里本模块只注入刷题，排在 mn-study-enhance.js 之后；背诵助手 HTML 不再加载。
 *   同一份主源码按宿主身份（ctx.ids.self）分两种呈现，互不干扰：
 *     · 刷题宿主：默认收起，点刷题面板「📖 背诵知识点」才展开全屏分区；
 *       没有英语分区切换；✕ 只收起覆盖层，绝不调用 mn.close() 关掉刷题面板；
 *       不注入会误伤刷题工具栏的英语分区 CSS，不自绘 resize 手柄。
 *     · 旧背诵助手宿主：保留原来「英语 / 知识点」双分区行为，仅供单装旧包
 *       与无头回归测试覆盖，产物中不再出现该组合。
 *   偏好 / 已选学习集沿用历史键 vocab.recite.zone.*，迁移后设置与目录都不丢。
 *
 * 原设计说明（0.7.12 及之前，刷题宿主下知识点部分全部保留）：
 * 只注入背诵助手面板，排在 mn-study-enhance.js 之后。
 * v2：复用英语分区真实样式表（THEME_CSS），知识点与英语同一个设计系统；
 *     读取改走 MNCore（中枢镜像 → 共享快照 → MN 原生），不再等子插件在线。
 * 增强层 boot 时若发现 window.MNZone，就调用 install(zoneCtx()) 接管背诵 UI；
 * 单装旧包时自动退回 v2 浮层，互不影响。
 *
 * 解决截图里的六个问题：
 *   ① 英语背诵 / 知识点背诵彻底分开：知识点是有目录、层级、学习概览、
 *      分析总览、本轮范围、背诵卡片的完整页面，不再是盖在主界面上的小弹窗。
 *   ② 顶部可「选择刷题的学习集」：实时读 /library/study-sets，失败用包内快照；
 *      选中的集不在共享目录里时，直接读该集 tree 自建知识点目录。
 *   ③ 定位原卡：传 {noteid, topicid} 走增强层修复后的 focusCard，并把结果显示在卡片上。
 *   ④ 划重点识别：交给 MNRich v2（多标记、去噪、多空填空），展示时一次挖掉全部重点。
 *   ⑤ 背诵卡加标题（卡片标题 + 章/节路径），可切「划重点填空 / 背诵全文」。
 *   ⑥ 右上角：✕ 关闭面板、⚙ 收纳窗口尺寸与目录宽（间距）调节、分区切换。
 *
 * v1.1（0.7.11）：
 *   ⑦ 知识点分区不再吞掉原生 resize 手柄：宿主不接事件、覆盖层右下角让位，
 *      并在阴影根里自绘一个等位手柄，pointer 拖拽直接调 mn.size() 与原生同款持久化。
 *   ⑧ 背诵知识点分「脑图全部知识点 / 错题标注的知识点」两套独立来源，
 *      顶部与侧栏各一个双按钮切换，两个计数常显；目录树 / 统计 / 队列一起跟着切。
 *
 * v1.2（0.7.12）：
 *   ⑨ 「概览」与「分析总览」合并成一个「总览 · 分析」页：一排 KPI + 紧凑图表卡，
 *      章节排行默认只画 6 条、可展开；统计一次聚合复用，不再两页各算一遍。
 *   ⑩ 侧边栏对齐刷题：只留来源切换 + 铺满的 L1/L2/L3 目录树，
 *      「必背目录 / 本轮范围 / 来源 / 学习集清单」等堆叠统计卡片全部收起。
 *   ⑪ 窗口缩放修复：去掉会触发 WKWebView 蒙版残留的 clip-path（自绘手柄已能
 *      完整替代原生 resize），覆盖层显式 100vw/100vh + 独立合成层，resize 时
 *      强制重绘并防抖重排，800×775 等自由尺寸下内容随窗口走、不再留黑块 / 空白。
 *
 * 所有数据只在本机 localStorage + MN 只读接口；不改 MN 笔记、不发外部请求。
 */
(function (global) {
  'use strict';

  /* 0.8.9：知识点分区从「盖在刷题界面上的全屏覆盖层」改成刷题顶部第 8 个
     原生页签里的内嵌视图。宿主身份 / 是否内嵌都在 install() 时确定，
     旧背诵助手（无 view-recite 容器）自动退回原覆盖层形态。 */
  var ZONE_VER = '1.4.0';
  var QUIZ_ID = 'com.allen.quiz';
  /* 0.8.8：宿主身份在 install() 时确定。刷题宿主 = 知识点背诵的新家。 */
  var QUIZ_HOST = false;
  var EMBEDDED = false;       /* 0.8.9：刷题宿主且找到 #mnz-slot 时为真 */
  function quizHost() { return QUIZ_HOST; }
  function embedded() { return EMBEDDED; }
  /* 历史键保持不动：真机上已选学习集、每轮张数、视图等偏好平滑带进刷题。 */
  var SET_KEY = 'vocab.recite.zone.topic.v1';
  var PREFS_KEY = 'vocab.recite.zone.prefs.v1';
  var WRONG_KEY = 'mnhub.mesh.v2.recite.wrong';  /* 增强层写出的错题知识点索引 */
  /* 构建脚本注入：包内 study-sets.json 快照（离线兜底，运行时优先读实时清单） */
  var FALLBACK_SETS = __STUDY_SETS__;

  var ctx = null, doc = null, R = null;
  var catalogRequest = 0;
  function useL2Catalog() { return global.MNStudyL2Enabled === true || !!global.MNStoreBridge; }
  /* 真机反馈修复：MN 原生卡片颜色识别（三插件共享的只读模块，缺席时全部回退中性样式） */
  var CC = global.MNCardColor || null;
  var host = null, root = null, overlay = null, tools = null, settingsPanel = null;
  var reciteSlot = null;      /* 0.8.9：#view-recite 内的挂载点（刷题内嵌模式） */
  var grip = null;
  var styleDone = false, toolsStamp = '';
  var resizeTimer = null, repaintBound = false;

  var S = {
    zone: 'english',            /* english | knowledge（刷题宿主恒为 knowledge） */
    open: false,                /* 0.8.8：刷题宿主下覆盖层是否展开；不持久化，每次开面板默认收起 */
    /* 0.7.12：overview 与 analysis 合并，analysis 只作为旧偏好的兼容别名 */
    tab: 'overview',            /* overview(含分析) | catalog | study */
    scope: 'all',               /* all 脑图全部知识点 | wrong 错题标注的知识点 */
    sets: [], setsSource: '', setsError: '',
    topicid: '', topicTitle: '',
    branch: '', collapsed: {},   /* 侧栏层级树的折叠状态（按分支路径） */
    order: {},                   /* 目录层级手动顺序：path -> rank，只影响展示不改数据 */
    mode: 'cloze',  /* cloze | full */
    revealed: false, revealedBlanks: {},
    filter: 'all', dueOnly: false, priH: true, priW: true,
    roundSize: 20, group: 'type',
    more: false,                /* 0.7.12：章节排行「显示更多」 */
    focusMsg: '', syncMsg: '', loading: false,
    settingsOpen: false, toast: '',
    cacheArmed: false        /* 0.8.3：清理缓存需两段式确认，避免误删 */
  };

  function str(x) { return String(x == null ? '' : x); }
  function num(x) { x = Number(x); return isFinite(x) ? x : 0; }
  function esc(x) { return R && R.esc ? R.esc(x) : str(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  function now() { return Date.now(); }

  /* ------------------------------------------------------------ 配置 */
  function loadPrefs() {
    var p = ctx.get(PREFS_KEY, {}) || {};
    if (p && typeof p === 'object') {
      /* 刷题宿主没有英语分区，忽略旧偏好里的 zone；其它偏好照常继承 */
      S.zone = quizHost() ? 'knowledge' : (p.zone === 'knowledge' ? 'knowledge' : 'english');
      S.mode = p.mode === 'full' ? 'full' : 'cloze';
      /* 0.7.12：旧偏好里的 analysis 直接归一到合并后的「总览 · 分析」 */
      S.tab = /^(overview|catalog|analysis|study)$/.test(p.tab)
        ? (p.tab === 'analysis' ? 'overview' : p.tab) : 'overview';
      S.scope = p.scope === 'wrong' ? 'wrong' : 'all';
      S.roundSize = Math.max(5, Math.min(100, num(p.roundSize) || 20));
      S.group = p.group === 'branch' ? 'branch' : 'type';
      S.branch = str(p.branch || '');
      if (p.collapsed && typeof p.collapsed === 'object') S.collapsed = p.collapsed;
      if (p.order && typeof p.order === 'object') S.order = p.order;
    }
    var t = ctx.get(SET_KEY, {}) || {};
    S.topicid = str(t.topicid || ''); S.topicTitle = str(t.topicTitle || '');
    /* 刷题面板打开时永远先露出刷题界面，不因上次退出前开着知识点而抢占全屏 */
    if (quizHost()) S.open = false;
  }
  /* 覆盖层是否可见：刷题看 open，旧背诵助手看 zone */
  function visible() { return quizHost() ? S.open : S.zone === 'knowledge'; }
  function savePrefs() {
    ctx.put(PREFS_KEY, {
      zone: S.zone, mode: S.mode, tab: S.tab, scope: S.scope,
      roundSize: S.roundSize, group: S.group,
      branch: S.branch, collapsed: S.collapsed, order: S.order
    });
  }
  function saveSet() {
    ctx.put(SET_KEY, { topicid: S.topicid, topicTitle: S.topicTitle });
  }

  /* ------------------------------------------------------------ 主文档样式 */
  var MAIN_CSS = [
    /* 把窗口尺寸 / 目录宽度（间距）两组档位从工具栏收起来，按钮保留在 DOM 里供代理点击 */
    '.toolbar .tb-scroll .seg.small{position:absolute!important;left:-99999px!important;',
    'width:1px!important;height:1px!important;overflow:hidden!important;opacity:0!important;',
    'pointer-events:none!important}',
    /* 独立于 React 工具栏的悬浮条：知识点分区是全屏覆盖层，若把按钮塞进 .toolbar 会被盖住 */
    '#mnz-tools{position:fixed;top:8px;right:10px;z-index:2147483400;display:inline-flex;',
    'align-items:center;gap:4px;padding:3px;border-radius:10px;white-space:nowrap;',
    'background:rgba(255,255,255,.94);border:1px solid rgba(127,127,127,.28);',
    'box-shadow:0 5px 20px rgba(0,0,0,.15);font:11px/1.3 -apple-system,"PingFang SC",sans-serif}',
    '@media (prefers-color-scheme:dark){#mnz-tools{background:rgba(29,34,43,.94)}}',
    '#mnz-tools button{font:11px/1.3 -apple-system,"PingFang SC",sans-serif;cursor:pointer;',
    'border:1px solid rgba(127,127,127,.36);background:transparent;color:inherit;',
    'border-radius:7px;padding:4px 7px;opacity:.8}',
    '#mnz-tools button:hover{opacity:1;border-color:#2f6fd0}',
    '#mnz-tools button.on{background:#2f6fd0;color:#fff;border-color:#2f6fd0;opacity:1}',
    '#mnz-tools button.mnz-x{font-size:13px;padding:3px 8px}',
    '#mnz-settings{position:fixed;top:44px;right:10px;z-index:2147483500;width:228px;',
    'background:#fff;color:#1c2027;border:1px solid #e5e7eb;border-radius:12px;',
    'box-shadow:0 14px 42px rgba(0,0,0,.24);padding:12px;',
    'font:12px/1.5 -apple-system,"PingFang SC",sans-serif}',
    '@media (prefers-color-scheme:dark){#mnz-settings{background:#1d222b;color:#eef1f5;border-color:#343c49}}',
    '#mnz-settings h4{margin:0 0 8px;font-size:12px}',
    '#mnz-settings .mnz-lab{color:#6b7280;font-size:10px;margin:9px 0 4px}',
    '#mnz-settings .mnz-row{display:flex;gap:4px;flex-wrap:wrap}',
    '#mnz-settings button{font:11px/1.3 inherit;background:#f4f6fa;color:inherit;',
    'border:1px solid #e5e7eb;border-radius:7px;padding:4px 8px;cursor:pointer}',
    '@media (prefers-color-scheme:dark){#mnz-settings button{background:#252b35;border-color:#343c49}}',
    '#mnz-settings button.on{background:#2f6fd0;color:#fff;border-color:#2f6fd0}',
    '#mnz-settings .mnz-tip{color:#6b7280;font-size:10px;margin-top:9px;line-height:1.5}',
    '#mnz-settings .mnz-top{display:flex;justify-content:space-between;align-items:center}'
  ].join('');

  function injectStyle() {
    if (styleDone || !doc || !doc.head) return;
    var st = doc.createElement('style');
    st.id = 'mnz-style';
    /* 第一条规则是为背诵助手「英语分区」工具栏写的；刷题有自己的 .toolbar，
       注入过去会误藏刷题的窗口 / 间距控件，刷题宿主下剥掉，其余样式照旧。 */
    var css = MAIN_CSS;
    if (quizHost() && css.indexOf('.toolbar .tb-scroll .seg.small') === 0) {
      var end = css.indexOf('}');
      if (end > 0) css = css.slice(end + 1);
    }
    st.textContent = css;
    try { doc.head.appendChild(st); } catch (e) {}
    styleDone = true;
  }

  /* ------------------------------------------------------------ 右上角工具条 */
  function toolHtml() {
    if (quizHost()) {
      /* 0.8.9：刷题没有英语分区；✕ 切回「刷题」页签（不关面板）。
         顶部页签本身也能直接切走，这里只是给内嵌视图留一个顺手的出口。 */
      return '<button type="button" data-tools="settings" title="窗口 / 间距设置">⚙</button>' +
        '<button type="button" data-tools="close" class="mnz-x" title="切回刷题页（也可点顶部页签）">✕</button>';
    }
    return '<button type="button" data-zone="english" title="英语背诵分区" class="' +
      (S.zone === 'english' ? 'on' : '') + '">英语</button>' +
      '<button type="button" data-zone="knowledge" title="知识点背诵分区：目录 / 层级 / 学习概览 / 分析总览" class="' +
      (S.zone === 'knowledge' ? 'on' : '') + '">知识点</button>' +
      '<button type="button" data-tools="settings" title="窗口 / 间距设置">⚙</button>' +
      '<button type="button" data-tools="close" class="mnz-x" title="关闭背诵助手面板">✕</button>';
  }
  function hideTools() {
    if (tools && tools.parentNode) {
      try { tools.parentNode.removeChild(tools); } catch (e) {}
    }
    toolsStamp = '';
  }
  /* 0.8.9：内嵌模式把工具条挂进背诵页签容器（absolute 定位），而不是 body
     右上角的 fixed 悬浮条 —— 后者会盖住刷题顶部导航与侧栏控件。 */
  function toolsParent() {
    return (EMBEDDED && reciteSlot) ? reciteSlot : (doc && doc.body);
  }
  function ensureTools() {
    if (!doc || !doc.body) return;
    /* 刷题宿主下覆盖层收起时，右上角不留任何常驻悬浮条，不打扰刷题界面 */
    if (quizHost() && !S.open) { hideTools(); return; }
    if (!tools) {
      tools = doc.createElement('div');
      tools.id = 'mnz-tools';
      tools.innerHTML = toolHtml();
      tools.addEventListener('click', onToolsClick);
    }
    if (EMBEDDED) {
      tools.style.cssText = 'position:absolute;top:6px;right:8px;z-index:6;';
    }
    var tp = toolsParent();
    if (tp && tools.parentNode !== tp) {
      try { tp.appendChild(tools); } catch (e) {}
    }
    /* 只在状态变化时重写，避免定时器刷新 innerHTML 打断正在进行的点击 */
    var stamp = (quizHost() ? 'quiz' : S.zone) + '|' + (S.settingsOpen ? '1' : '0');
    if (toolsStamp !== stamp) {
      tools.innerHTML = toolHtml();
      toolsStamp = stamp;
    }
  }
  /* 0.8.9：刷题的 showView() 是「当前是哪一个页签」的唯一事实来源。
     分区自己只点页签、不直接改刷题状态；showView 再回调 onView() 同步 S.open。
     找不到页签（旧版刷题 / 回归沙箱）时退回 0.8.8 的 S.open 翻转路径。 */
  function clickTab(view) {
    if (!quizHost() || !doc || !doc.querySelector) return false;
    try {
      var t = doc.querySelector('.tab[data-view="' + view + '"]');
      if (t && typeof t.click === 'function') { t.click(); return true; }
    } catch (e) {}
    return false;
  }
  function closePanel() {
    /* 刷题宿主：只切回刷题页签。调用 mn.close() 会把整个刷题面板关掉。 */
    if (quizHost()) {
      clickTab('quiz');
      S.open = false; S.settingsOpen = false;
      render();
      return;
    }
    try {
      if (global.mn && typeof global.mn.close === 'function') { global.mn.close(); return; }
    } catch (e) {}
    S.toast = '当前版本没有面板关闭接口，已收起知识点分区';
    S.zone = 'english';
    render();
  }
  function proxyButtons() {
    if (!doc || !doc.querySelectorAll) return { side: [], win: [] };
    var out = { side: [], win: [] };
    try {
      var a = doc.querySelectorAll('.tb-scroll .seg.small[aria-label="目录宽度"] button');
      var b = doc.querySelectorAll('.tb-scroll .seg.small[aria-label="窗口尺寸"] button');
      var i;
      for (i = 0; i < a.length; i++) out.side.push(a[i]);
      for (i = 0; i < b.length; i++) out.win.push(b[i]);
    } catch (e) {}
    return out;
  }
  function settingsHtml() {
    var b = proxyButtons(), h = '';
    function row(label, list) {
      var s = '<div class="mnz-lab">' + label + '</div><div class="mnz-row">';
      if (!list.length) return s + '<span class="mnz-lab">' +
        (quizHost() ? '刷题面板无此档位控件' : '未找到原控件') + '</span></div>';
      for (var i = 0; i < list.length; i++) {
        var t = str(list[i].textContent || '').trim() || String(i);
        var on = list[i].className && /(?:\s|^)on(?:\s|$)/.test(list[i].className);
        s += '<button type="button" data-proxy="' + label + ':' + i + '" class="' + (on ? 'on' : '') + '">' +
          esc(t) + '</button>';
      }
      return s + '</div>';
    }
    h += '<div class="mnz-top"><h4>窗口 / 间距</h4>' +
      '<button type="button" data-tools="settings-close">✕</button></div>';
    h += row('side', b.side);
    h += row('win', b.win);
    h += '<div class="mnz-tip">' + (quizHost()
      ? '知识点背诵在刷题面板内展开，点 ✕ 或「返回刷题」即可收起，不影响刷题数据。'
      : '档位由顶部工具栏收进这里；点「自由 / 全屏」后，' +
        '直接拖面板<b>右下角 ↘ 手柄</b>就能改宽高，尺寸会记住。切换分区不影响这套设置。') +
      '</div>';
    return h;
  }
  function ensureSettings() {
    if (!S.settingsOpen) {
      if (settingsPanel && settingsPanel.parentNode) settingsPanel.parentNode.removeChild(settingsPanel);
      settingsPanel = null;
      return;
    }
    if (!settingsPanel) {
      settingsPanel = doc.createElement('div');
      settingsPanel.id = 'mnz-settings';
      settingsPanel.addEventListener('click', onSettingsClick);
      try { doc.body.appendChild(settingsPanel); } catch (e) { return; }
    }
    settingsPanel.innerHTML = settingsHtml();
  }
  function onToolsClick(e) {
    var t = e.target, p = t;
    while (p && p !== tools && !(p.getAttribute && (p.getAttribute('data-zone') || p.getAttribute('data-tools')))) {
      p = p.parentNode;
    }
    if (!p || !p.getAttribute) return;
    var z = p.getAttribute('data-zone'), a = p.getAttribute('data-tools');
    if (z) { S.zone = z; savePrefs(); render(); ensureTools(); return; }
    if (a === 'settings') { S.settingsOpen = !S.settingsOpen; ensureSettings(); ensureTools(); return; }
    if (a === 'close') { closePanel(); return; }
  }
  function onSettingsClick(e) {
    var t = e.target, p = t, key = '', q = t;
    while (q && q !== settingsPanel && !(q.getAttribute && q.getAttribute('data-tools'))) q = q.parentNode;
    var a = q && q.getAttribute ? str(q.getAttribute('data-tools') || '') : '';
    if (a === 'settings-close') { S.settingsOpen = false; ensureSettings(); return; }
    while (p && p !== settingsPanel && !(p.getAttribute && p.getAttribute('data-proxy'))) p = p.parentNode;
    if (p && p.getAttribute) key = str(p.getAttribute('data-proxy') || '');
    if (!key) return;
    var parts = key.split(':'), b = proxyButtons();
    var list = parts[0] === 'side' ? b.side : b.win;
    var btn = list[num(parts[1])];
    if (btn) {
      try { btn.click(); } catch (err) {}
      S.toast = '已应用「' + str(btn.textContent).trim() + '」';
    }
    ensureSettings();
    if (visible()) renderOverlay();
  }

  /* ------------------------------------------------------------ 阴影根 */
  /* 构建脚本注入：背诵助手英语分区的真实样式表，知识点分区共用同一套设计系统 */
  var THEME_CSS = __ZONE_THEME_CSS__;
  var ZONE_CSS = [
    ':host{all:initial}',
    /* 0.7.12：彻底去掉 .z 的 clip-path 蒙版。自绘 .mnz-grip 已经完整替代了原生
       resize-handle（同样的 mn.size + 同样的持久化），不再需要给右下角「挖洞」；
       WKWebView 在 mn.size() 改窗口后不会重算 polygon 蒙版，残留的蒙版层正是
       截图里那块黑 / 空白。改成显式 100vw × 100vh + 独立合成层，resize 时再
       主动强制重绘，任何自由尺寸下内容都铺满、跟着窗口走。 */
    '.z{position:fixed;inset:0;width:100vw;height:100vh;height:100dvh;',
    'box-sizing:border-box;z-index:2147483200;background:#f2f2f7;overflow:hidden;',
    'pointer-events:auto;transform:translateZ(0);-webkit-transform:translateZ(0);',
    'backface-visibility:hidden}',
    '@media (prefers-color-scheme:dark){.z{background:#101014}}',
    '.z .app{height:100%;max-height:100%;width:100%;max-width:100%;box-sizing:border-box;',
    'border-radius:0;box-shadow:none;padding-top:calc(var(--mn-drag-h,0px) + 10px)}',
    '.z .toolbar{padding-right:172px}',
    '@media (max-width:980px){.z .toolbar{padding-right:96px}}',
    '.z .main,.z .sidebar{overflow:auto;min-height:0}',
    /* 侧栏目录铺满可用高度，窗口变高 / 变矮都不留空块 */
    '.z .catalog{max-height:none;flex:1 1 auto;min-height:0;margin-bottom:0}',
    '.z .catalog .cat-scroll{flex:1 1 auto;overflow:auto}',
    '.z .pane-grid{gap:12px}.z .pane-section{margin:0}',
    '.z .filters,.z .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}',
    '.z select.sel{font:12px inherit;font-family:inherit;border:1px solid var(--hairline);',
    'border-radius:8px;padding:5px 8px;background:var(--card);color:var(--fg);max-width:210px}',
    '.z .tnode{display:flex;gap:5px;align-items:center;padding:5px 7px;border-radius:8px;',
    'cursor:pointer;font-size:12px;color:var(--fg)}',
    '.z .tnode:hover{background:var(--card-2)}.z .tnode.on{background:var(--accent);color:#fff}',
    '.z .tnode .n{margin-left:auto;opacity:.7;font-size:11px}',
    '.z .indent{padding-left:16px}.z .tree{margin-top:4px}',
    /* 0.7.9：侧栏层级树（沿用英语分区 .catalog 容器，行样式对齐刷题 L1/L2/L3） */
    /* 0.7.12：侧栏与刷题同款 —— 目录树铺满剩余高度，不再用 62vh 留一大截空白 */
    '.z .catalog{display:flex;flex-direction:column;min-height:0;max-height:none;',
    'flex:1 1 auto;margin-bottom:0;overflow:hidden}',
    '.z .catalog .cat-scroll{overflow:auto;flex:1 1 auto;min-height:0;padding:2px 4px 10px}',
    '.z .zt-branch{margin-left:8px;padding-left:8px;border-left:1px solid var(--hairline)}',
    '.z .zt-branch[data-lv="0"]{margin-left:0;padding-left:0;border-left:0}',
    '.z .zt-head{display:flex;align-items:center;gap:5px;padding:5px 6px;border-radius:8px;',
    'font-size:12px;color:var(--fg);cursor:pointer;min-width:0}',
    '.z .zt-head:hover{background:var(--card-2)}',
    '.z .zt-head.on{background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent)}',
    '.z .zt-caret{flex:0 0 12px;width:12px;text-align:center;color:var(--muted);font-size:10px}',
    '.z .zt-lv{flex:0 0 auto;font-size:9px;line-height:1;border-radius:4px;padding:2px 4px;',
    'background:var(--slot);color:var(--muted)}',
    '.z .zt-head.on .zt-lv{background:var(--accent);color:#fff}',
    '.z .zt-name{flex:1;min-width:0;border:0;background:transparent;color:inherit;',
    'font:12px inherit;font-family:inherit;text-align:left;cursor:pointer;padding:2px 0;',
    'overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.z .zt-count{flex:0 0 auto;margin-left:auto;font-size:10px;color:var(--muted);',
    'background:var(--slot);border-radius:999px;padding:1px 6px}',
    /* 手动顺序：两个极简箭头 + 恢复默认，不引入拖拽（iPad WebView 需单独验） */
    '.z .zt-move{flex:0 0 auto;font-size:11px;line-height:1;padding:2px 3px;',
    'border-radius:5px;color:var(--muted);cursor:pointer;user-select:none}',
    '.z .zt-move:hover{background:var(--card-2);color:var(--accent)}',
    '.z .zt-reset{flex:0 0 auto;font:10px inherit;font-family:inherit;border:0;',
    'background:transparent;color:var(--muted);cursor:pointer;padding:2px 4px}',
    '.z .zt-reset:hover{color:var(--accent)}',
    '.z .zt-empty{color:var(--muted);font-size:11px;padding:12px 6px;text-align:center}',
    '.z .zt-bar{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px}',
    '.z .li{border-top:1px solid var(--hairline);padding:9px 4px;cursor:pointer;font-size:12px;color:var(--fg)}',
    '.z .li:hover{background:var(--card-2)}.z .li b{font-weight:500}',
    '.z .li .p{display:block;color:var(--muted);font-size:11px;margin-top:3px}',
    '.z .tag{font-size:10px;border-radius:6px;padding:1px 6px;margin-right:5px;',
    'background:var(--slot);color:var(--accent)}',
    '.z .tag.w{background:rgba(255,59,48,.14);color:var(--again)}',
    '.z .tag.k{background:rgba(0,122,255,.12);color:var(--accent)}',
    '.z .empty{color:var(--muted);text-align:center;padding:24px 8px;font-size:12px}',
    '.z .muted,.z .note{color:var(--muted);font-size:11px;line-height:1.6;margin:8px 0 0}',
    '.z .dist{display:flex;align-items:center;gap:8px;margin:6px 0;font-size:11px;color:var(--fg)}',
    '.z .dist .nm{width:82px;flex:0 0 82px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.z .dist .tr{flex:1;height:8px;background:var(--slot);border-radius:999px;overflow:hidden}',
    '.z .dist .tr i{display:block;height:100%;background:var(--accent)}',
    '.z .dist .vl{width:38px;text-align:right;flex:0 0 38px}',
    '.z .trend{display:flex;align-items:flex-end;gap:4px;height:76px;margin-top:10px}',
    '.z .trend .d{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:3px}',
    '.z .trend .d i{display:block;width:100%;background:var(--accent);border-radius:3px 3px 0 0;min-height:2px}',
    '.z .trend .d span{font-size:9px;color:var(--muted);white-space:nowrap}',
    '.z .qhead{margin-bottom:10px}.z .qhead h2{margin:0 0 4px;font-size:17px;font-weight:500}',
    '.z .qhead .path{color:var(--muted);font-size:11px}',
    '.z .cue{background:var(--card-2);border:1px solid var(--hairline);border-radius:12px;',
    'padding:16px;margin:10px 0;font-size:14px;line-height:1.85;min-height:74px;',
    'white-space:pre-wrap;word-break:break-word;color:var(--fg)}',
    '.z .blank,.z .mnr-blank{background:rgba(0,122,255,.16);border-radius:4px;padding:0 3px;',
    'cursor:pointer;color:var(--accent);font-weight:500}',
    '.z .blank.open,.z .mnr-blank.open{background:rgba(255,149,0,.22);color:var(--hard)}',
    '.z .ans{border-top:1px solid var(--hairline);margin-top:10px;padding-top:10px;',
    'max-height:40vh;overflow:auto;font-size:13px;color:var(--fg)}',
    '.z .ans .mnr-rich{white-space:normal;line-height:1.62}',
    '.z .ans .mnr-rich p{margin:0 0 8px}',
    '.z .ans .mnr-rich table{border-collapse:collapse;width:100%;font-size:.94em}',
    '.z .ans .mnr-rich th,.z .ans .mnr-rich td{border:1px solid var(--hairline);padding:5px 7px;vertical-align:top}',
    '.z .ans .mnr-rich mark.mn-key{background:rgba(255,206,74,.55);padding:0 2px;border-radius:3px}',
    '.z .ans .mnr-rich h1,.z .ans .mnr-rich h2,.z .ans .mnr-rich h3{font-size:1.1em;margin:6px 0}',
    '.z .ans .mnr-rich ul,.z .ans .mnr-rich ol{padding-left:20px;margin:5px 0}',
    '.z .ops{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}',
    '.z .ops button{flex:1;min-width:88px;padding:9px 8px;font-size:12px;font-weight:500;',
    'font-family:inherit;border:1px solid var(--hairline);border-radius:9px;cursor:pointer;',
    'background:var(--card);color:var(--fg)}',
    '.z .ops button.got{background:var(--good);color:#fff;border-color:var(--good)}',
    '.z .ops button.hard{background:var(--hard);color:#fff;border-color:var(--hard)}',
    '.z .ops button.again{background:var(--again);color:#fff;border-color:var(--again)}',
    '.z .msg{font-size:11px;color:var(--muted);margin-top:8px;min-height:16px}',
    '.z .scope{font-size:11px;color:var(--muted);line-height:1.7}',
    '.z .scope b{color:var(--fg);font-size:15px;display:block}',
    '.z .toast{position:fixed;left:50%;transform:translateX(-50%);bottom:22px;background:#1c1c1e;',
    'color:#fff;border-radius:999px;padding:8px 18px;font-size:12px;z-index:2147483400}',
    '@media (max-width:820px){.z .toolbar{padding-top:42px;padding-right:10px}',
    '.z select.sel{max-width:150px}}',
    /* 0.7.11/12 自绘 resize 手柄：挂在阴影根上、独立于 .z，0.7.12 起是唯一入口 */
    '.mnz-grip{position:fixed;right:2px;bottom:2px;width:26px;height:26px;',
    'z-index:2147483600;pointer-events:auto;cursor:nwse-resize;touch-action:none;',
    'border:0;padding:0;background:transparent;opacity:.6}',
    '.mnz-grip:hover,.mnz-grip.on{opacity:1}',
    '.mnz-grip i{display:block;width:100%;height:100%;',
    'clip-path:polygon(100% 0,100% 100%,0 100%);',
    'background:repeating-linear-gradient(135deg,transparent 0 3px,#8e8e93 3px 4.5px,transparent 4.5px 7.5px)}',
    '@media (prefers-color-scheme:dark){.mnz-grip i{',
    'background:repeating-linear-gradient(135deg,transparent 0 3px,#c7c7cc 3px 4.5px,transparent 4.5px 7.5px)}}',
    /* 0.7.11 知识点双来源切换：两个计数常显，切换后整个目录跟着走 */
    '.z .scope-sw{display:inline-flex;gap:2px;align-items:center;flex-wrap:wrap;',
    'padding:2px;border-radius:9px;background:var(--slot);border:1px solid var(--hairline)}',
    '.z .scope-sw button{font:11px/1.3 inherit;font-family:inherit;border:0;',
    'background:transparent;color:var(--fg);border-radius:7px;padding:4px 8px;',
    'cursor:pointer;white-space:nowrap;min-width:0}',
    '.z .scope-sw button:hover{background:var(--card-2)}',
    '.z .scope-sw button.on{background:var(--accent);color:#fff}',
    '.z .scope-sw button.ex.on{background:#d68a2a;color:#fff}',
    '.z .scope-sw b{font-weight:600;opacity:.9;margin-left:3px}',
    '.z .scope-bar{display:flex;gap:6px;flex-wrap:wrap;align-items:center;',
    'margin-bottom:8px;font-size:11px;color:var(--muted)}',
    '.z .scope-note{font-size:10px;color:var(--muted);line-height:1.5;margin:6px 0 0}',
    /* 0.7.12「总览 · 分析」合并页：一排 KPI + 紧凑图表卡，按主区宽度自适应 */
    '.mz{display:flex;flex-direction:column;gap:10px;min-width:0}',
    '.mz-hero{display:flex;align-items:center;justify-content:space-between;gap:10px;',
    'flex-wrap:wrap;padding:13px 15px;border-radius:var(--r-card,14px);',
    'border:0.5px solid var(--hairline);background:linear-gradient(135deg,',
    'rgba(0,122,255,.10),rgba(94,92,230,.08))}',
    '.mz-hero h2{margin:0;font-size:17px;font-weight:650;color:var(--fg)}',
    '.mz-hero p{margin:4px 0 0;font-size:11px;color:var(--muted);line-height:1.6}',
    '.mz-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center}',
    '.mz-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(102px,1fr));gap:8px}',
    '.mz-kpi{background:var(--card);border:0.5px solid var(--hairline);border-radius:12px;',
    'padding:10px 11px;box-shadow:var(--shadow-soft);min-width:0}',
    '.mz-kpi .n{font-size:21px;font-weight:650;line-height:1.15;color:var(--fg);',
    'font-variant-numeric:tabular-nums}',
    '.mz-kpi .l{font-size:10.5px;color:var(--muted);margin-top:3px;white-space:nowrap;',
    'overflow:hidden;text-overflow:ellipsis}',
    '.mz-kpi .b{height:4px;border-radius:999px;background:var(--slot);margin-top:8px;overflow:hidden}',
    '.mz-kpi .b i{display:block;height:100%;border-radius:999px;background:var(--accent)}',
    '.mz-kpi.k-warn .n{color:var(--hard,#ff9500)}.mz-kpi.k-good .n{color:var(--good,#34c759)}',
    '.mz-kpi.k-wrong .n{color:var(--again,#ff3b30)}.mz-kpi.k-purple .n{color:var(--purple,#5e5ce6)}',
    '.mz-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(212px,1fr));',
    'gap:9px;align-content:start}',
    '.mz-card{background:var(--card);border:0.5px solid var(--hairline);border-radius:12px;',
    'padding:12px 13px;min-width:0;box-shadow:var(--shadow-soft)}',
    '.mz-card h3{margin:0 0 9px;font-size:12px;font-weight:650;color:var(--fg);',
    'display:flex;align-items:center;justify-content:space-between;gap:6px}',
    '.mz-card h3 small{font-weight:400;color:var(--muted);font-size:10px}',
    '.mz-row{display:grid;grid-template-columns:minmax(58px,auto) 1fr auto;gap:8px;',
    'align-items:center;margin:6px 0;font-size:11px;color:var(--fg);min-width:0}',
    '.mz-row .t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}',
    '.mz-row .v{font-variant-numeric:tabular-nums;font-weight:600;color:var(--fg);font-size:11px}',
    '.mz-bar{height:6px;border-radius:999px;background:var(--slot);overflow:hidden;min-width:0}',
    '.mz-bar i{display:block;height:100%;border-radius:999px;background:var(--accent)}',
    '.mz-note{font-size:10.5px;color:var(--muted);line-height:1.6;margin:8px 0 0}',
    '.mz-tools{display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding:10px 12px;',
    'background:var(--card);border:0.5px solid var(--hairline);border-radius:12px}',
    '.mz-tools .mz-lab{font-size:11px;color:var(--muted);margin-right:2px}',
    '.mz-ai{border-left:3px solid var(--purple,#5e5ce6);background:rgba(94,92,230,.06)}',
    '@media (max-width:640px){.mz-hero{padding:11px 12px}.mz-kpis{grid-template-columns:',
    'repeat(auto-fit,minmax(88px,1fr))}}',
    /* 真机反馈修复：MN 原生卡片颜色色标 + 背诵全文遮罩态标题 */
    '.z .mn-card-dot{display:inline-block;width:9px;height:9px;border-radius:50%;',
    'margin-right:5px;vertical-align:middle;border:1px solid rgba(0,0,0,.14);',
    'box-shadow:0 0 0 1px rgba(255,255,255,.65) inset;flex:none}',
    '.z .tag.c{background:transparent;border:1px solid var(--hairline);',
    'color:var(--muted);font-size:10px}',
    '.z .z-recite-title{font-size:16px;font-weight:650;color:var(--fg);',
    'line-height:1.5;margin:0 0 4px;word-break:break-word}',
    '.z .z-recite-path{font-size:11px;color:var(--muted);margin:0 0 10px;',
    'line-height:1.5;word-break:break-word}',
    '.z .z-recite-ask{font-size:13px;color:var(--muted);line-height:1.7}'
  ].join('');
  var CSS = THEME_CSS + ZONE_CSS;

  /* 0.8.9 刷题内嵌模式：.z 不再是 100vw × 100vh 的全屏覆盖层，而是
     #view-recite 里的一个普通块级视图。顶部导航栏 / 侧栏 / 底部控件完全
     留给刷题自己，点别的页签就能切走。只在 EMBEDDED=true 时追加，
     旧背诵助手宿主与「找不到 slot」的降级路径都保持原覆盖层字节不变。 */
  var EMBED_CSS = [
    '.z{position:relative;inset:auto;top:auto;left:auto;width:100%;height:100%;',
    'min-height:0;z-index:1;background:transparent;border-radius:12px;overflow:hidden}',
    '@media (prefers-color-scheme:dark){.z{background:transparent}}',
    '.z .app{height:100%;max-height:100%;padding-top:10px;border-radius:12px;box-shadow:none}',
    '.z .toolbar{padding-right:12px}',
    '@media (max-width:980px){.z .toolbar{padding-right:10px}}',
    '.z .toast{position:absolute}',
    '.mnz-grip{display:none!important}',
    /* UI 一致性：内嵌视图复用刷题模板的 --mn-* 设计变量（自定义属性
       可穿透 shadow DOM 继承），色彩 / 字阶 / 圆角与刷题侧栏同一套口径。
       只在 EMBEDDED 生效，旧背诵助手覆盖层保持原样。 */
    '.z{--accent:var(--mn-accent,#0a84ff);',
    '--card:var(--mn-surface,#fff);--card-2:var(--mn-surface-2,#f6f9ff);',
    '--fg:var(--mn-text,#1c2534);--muted:var(--mn-text-2,#5b6a80);',
    '--hairline:var(--mn-border,rgba(60,80,110,.14));',
    '--slot:var(--mn-surface-3,#eef2f7);--again:var(--mn-danger,#ff3b30);',
    'font-family:var(--mn-font,-apple-system,BlinkMacSystemFont,sans-serif)}',
    '.z .sidebar{border-radius:12px;border:1px solid var(--hairline)}',
    /* A 方案单侧栏：宿主「题目录」侧栏在背诵页签隐藏后，分区自己这条目录
       成为唯一左栏。宽度 / 圆角 / 玻璃底对齐刷题 .side，并铺满可用高度；
       只追加，不动 THEME_CSS 里已有的 flex 基础布局。 */
    '.z .app{padding-top:6px;gap:10px}',
    '.z .main{gap:10px}',
    '.z .sidebar{flex:0 0 clamp(200px,24%,var(--side-w,252px));',
    'width:clamp(200px,24%,var(--side-w,252px));max-width:300px;',
    'border-radius:14px;border:1px solid var(--hairline);',
    'background:var(--mn-surface-2,rgba(246,249,255,.72))}',
    '.z .catalog{flex:1 1 auto;min-height:0}'
  ].join('');

  /* 0.7.12：窗口尺寸变化后主动让 WKWebView 丢弃旧合成层并重排。
     mn.size() 改的是原生面板，WebView 有时只重绘旧尺寸区域、新区域留黑 / 空白；
     这里先切一次 3D transform 强制重绘，再防抖重跑一次 renderOverlay，
     让 100vw/100vh、媒体查询、目录树高度、KPI 网格一起跟着新尺寸走。 */
  function onViewportResize() {
    if (!overlay) return;
    try {
      overlay.style.transform = 'translateZ(1px)';
      void overlay.offsetWidth;                 /* 强制同步回流，触发重绘 */
    } catch (e) {}
    try {
      if (global.requestAnimationFrame) {
        global.requestAnimationFrame(function () {
          if (overlay) overlay.style.transform = 'translateZ(0)';
        });
      } else if (overlay) overlay.style.transform = 'translateZ(0)';
    } catch (e) { if (overlay) overlay.style.transform = 'translateZ(0)'; }
    try { global.clearTimeout(resizeTimer); } catch (e) {}
    resizeTimer = global.setTimeout(function () {
      resizeTimer = null;
      if (visible() && overlay) renderOverlay();
    }, 120);
  }

  function bindViewportResize() {
    if (repaintBound || !global.addEventListener) return;
    repaintBound = true;
    try { global.addEventListener('resize', onViewportResize, false); } catch (e) {}
    try {
      if (global.visualViewport && global.visualViewport.addEventListener) {
        global.visualViewport.addEventListener('resize', onViewportResize, false);
      }
    } catch (e) {}
    try { onViewportResize(); } catch (e) {}
  }

  /* 0.7.11：与英语分区原生 ResizeHandle 完全同款的逻辑（innerWidth 起点、
     mn.size(w,h) 改面板尺寸、vocab.windowSize.free 持久化），只是把按钮放到
     阴影根里。0.7.12 起覆盖层不再裁切让位，自绘手柄就是唯一的 resize 入口。 */
  function bindResize(g) {
    if (!g || !g.addEventListener) return;
    var st = null, last = { w: 0, h: 0 }, dragging = false;
    function down(e) {
      st = {
        x: num(e && e.clientX), y: num(e && e.clientY),
        w: num(global.innerWidth), h: num(global.innerHeight), last: 0
      };
      last = { w: st.w, h: st.h };
      dragging = true;
      try { g.classList.add('on'); } catch (err) {}
      try {
        if (g.setPointerCapture && e && e.pointerId != null) g.setPointerCapture(e.pointerId);
      } catch (err) {}
      try { if (e && e.preventDefault) e.preventDefault(); } catch (err) {}
    }
    function move(e) {
      if (!dragging || !st) return;
      var t = now();
      if (t - st.last < 70) return;   /* 与原生一致的 70ms 节流 */
      st.last = t;
      var sw = num(global.screen && global.screen.availWidth) || 1920;
      var sh = num(global.screen && global.screen.availHeight) || 1200;
      var w = Math.min(sw, Math.max(380, Math.round(st.w + num(e && e.clientX) - st.x)));
      var h = Math.min(sh, Math.max(320, Math.round(st.h + num(e && e.clientY) - st.y)));
      last = { w: w, h: h };
      try {
        if (global.mn && typeof global.mn.size === 'function') global.mn.size(w, h);
      } catch (err) {}
      try { onViewportResize(); } catch (err) {}   /* 0.7.12：每一帧都同步重绘 */
    }
    function up(e) {
      if (!dragging) return;
      dragging = false;
      try { g.classList.remove('on'); } catch (err) {}
      try {
        if (g.releasePointerCapture && e && e.pointerId != null) g.releasePointerCapture(e.pointerId);
      } catch (err) {}
      try {
        if (global.localStorage) {
          global.localStorage.setItem('vocab.windowSize.free', JSON.stringify(last));
          global.localStorage.setItem('vocab.windowSize', 'free');
        }
      } catch (err) {}
      S.toast = '面板已设为 ' + last.w + ' × ' + last.h + '，布局已随窗口重排';
      if (overlay) renderOverlay();
      try { onViewportResize(); } catch (err) {}
      try {
        global.setTimeout(function () {
          S.toast = '';
          if (overlay) renderOverlay();
        }, 2600);
      } catch (err) {}
    }
    g.addEventListener('pointerdown', down);
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', up);
    g.addEventListener('pointercancel', up);
  }

  function buildOverlay() {
    if (!doc || !doc.body) throw new Error('NO_BODY');
    /* 0.8.9：刷题宿主把分区挂进 #view-recite 里的 #mnz-slot，做成原生页签
       的内嵌视图；找不到容器（旧版刷题 / 无 DOM 的回归沙箱）时退回原覆盖层，
       保证 0.8.8 的全部行为与数据契约不变。 */
    reciteSlot = null;
    EMBEDDED = false;
    if (quizHost()) {
      try {
        reciteSlot = doc.getElementById
          ? (doc.getElementById('mnz-slot') || doc.getElementById('view-recite')) : null;
      } catch (e) { reciteSlot = null; }
      EMBEDDED = !!reciteSlot;
    }
    host = doc.createElement('div');
    host.id = 'mnz-host';
    if (EMBEDDED) {
      /* 内嵌：普通块级容器，宽高由 slot 决定；顶部导航 / 侧栏 / 底部控件
         完全留给刷题自己，点别的页签即可切走。 */
      host.style.cssText = 'position:relative;display:block;width:100%;height:100%;' +
        'min-height:0;z-index:1;pointer-events:auto;';
      try { reciteSlot.appendChild(host); } catch (e) { throw new Error('NO_APPEND'); }
    } else {
      /* pointer-events:none：宿主本身不吞任何事件，全部交给 .z 与独立手柄 */
      host.style.cssText = 'position:fixed;inset:0;z-index:2147483200;pointer-events:none;';
      try { doc.body.appendChild(host); } catch (e) { throw new Error('NO_APPEND'); }
    }
    if (!host.attachShadow) throw new Error('NO_SHADOW');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + (EMBEDDED ? EMBED_CSS : '') +
      '</style><div class="z" data-z></div>' +
      '<button type="button" class="mnz-grip" data-grip="1" ' +
      'title="拖动调整窗口大小（右下角）" aria-label="拖动调整窗口大小"><i></i></button>';
    overlay = root.querySelector('[data-z]');
    grip = root.querySelector('[data-grip]');
    bindResize(grip);
    bindViewportResize();
    root.addEventListener('click', onZoneClick);
    root.addEventListener('change', onZoneChange);
  }

  /* ------------------------------------------------------------ 学习集 */
  function normSets(items) {
    var out = [], seen = {}, i;
    for (i = 0; i < (items || []).length; i++) {
      var x = items[i] || {}, id = str(x.topicid || x.id || '').trim();
      if (!id || seen[id]) continue;
      seen[id] = 1;
      out.push({ topicid: id, title: str(x.title || x.name || '未命名学习集').trim(),
        noteCount: num(x.noteCount || x.count), documentCount: num(x.documentCount) });
    }
    return out;
  }
  function loadSets() {
    var c = ctx.catalog() || {};
    var base = normSets(FALLBACK_SETS);
    S.sets = base; S.setsSource = 'snapshot';
    if (c.topicid) {
      var has = false, i;
      for (i = 0; i < S.sets.length; i++) if (S.sets[i].topicid === c.topicid) has = true;
      if (!has) S.sets.unshift({ topicid: c.topicid, title: c.topicTitle || '当前刷题学习集', noteCount: 0, documentCount: 0 });
    }
    if (!S.topicid) { S.topicid = c.topicid || ''; S.topicTitle = c.topicTitle || ''; }
    var p = ctx.api('/library/study-sets');
    if (!p || typeof p.then !== 'function') { render(); return; }
    p.then(function (r) {
      var live = r && !r.error ? normSets(r.items) : [];
      if (live.length) { S.sets = live; S.setsSource = 'live'; }
      else S.setsError = r && r.error ? (r.error.code || 'READ_FAILED') : 'EMPTY';
      if (c.topicid) {
        var has2 = false, j;
        for (j = 0; j < S.sets.length; j++) if (S.sets[j].topicid === c.topicid) has2 = true;
        if (!has2) S.sets.unshift({ topicid: c.topicid, title: c.topicTitle || '当前刷题学习集', noteCount: 0, documentCount: 0 });
      }
      render();
    }).catch(function () { render(); });
  }
  function setById(id) {
    for (var i = 0; i < S.sets.length; i++) if (S.sets[i].topicid === id) return S.sets[i];
    return null;
  }

  /* 选中学习集：优先用共享目录；否则直接读该集脑图树自建目录（不依赖刷题面板开着） */
  function selectTopic(id, title) {
    id = str(id || '').trim();
    if (!id) return;
    if (useL2Catalog()) {
      catalogRequest++;
      S.loading = false;
    }
    S.topicid = id;
    S.topicTitle = title || (setById(id) ? setById(id).title : '');
    saveSet();
    var c = ctx.catalog() || {};
    if (c.topicid === id && c.items && c.items.length) {
      S.syncMsg = '已切到《' + S.topicTitle + '》，使用中枢 / 共享目录里的重点索引';
      ctx.refreshList(); render(); return;
    }
    buildFromStudySet(id, S.topicTitle);
  }

  function treeQuery(id, cursor) {
    var q = '/study-sets/' + encodeURIComponent(id) +
      '/tree?sort=document&fields=metadata,texts&limit=1200' +
      (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    return ctx.api(q);
  }
  function buildFromStudySet(id, title) {
    var guarded = useL2Catalog();
    var request = ++catalogRequest;
    var selected = S.topicid;
    var startingHead = guarded ? JSON.stringify(ctx.get(ctx.keys.catalog, null)) : null;
    var previous = guarded ? ctx.readCatalog() : null;
    function superseded() { return guarded && (request !== catalogRequest || selected !== S.topicid); }
    S.loading = true;
    S.syncMsg = '正在读取《' + (title || id.slice(0, 8)) + '》的脑图卡片…';
    render();
    var nodes = [], pages = 0, seenCursors = Object.create(null);
    var maxPages = guarded ? 32 : 5;
    function step(cursor) {
      if (superseded()) return global.Promise.resolve(null);
      var p = treeQuery(id, cursor);
      if (!p || typeof p.then !== 'function') return global.Promise.resolve(null);
      return p.then(function (r) {
        if (!r || r.error) return null;
        if (guarded && (!Array.isArray(r.nodes) || (r.nextCursor && !r.nodes.length))) return null;
        var list = r.nodes || [];
        if (guarded && nodes.length + list.length > 20000) return null;
        nodes = nodes.concat(list);
        pages++;
        if (r.nextCursor && list.length) {
          var next = String(r.nextCursor);
          if (guarded && (seenCursors[next] || pages >= maxPages)) return null;
          seenCursors[next] = true;
          if (pages < maxPages) return step(next);
        }
        return nodes;
      }).catch(function () { return null; });
    }
    return step('').then(function (list) {
      if (superseded()) return null;
      if (!list || !list.length) return fallbackSync(id, title, '树接口不可用或学习集为空');
      var loaded = guarded ? supplementNativeTexts(list, superseded) : fillTexts(list);
      return loaded.then(function (filled) {
        if (superseded()) return null;
        if (!filled || !filled.length) return fallbackSync(id, title, '原生卡片读取未完成');
        if (guarded && JSON.stringify(ctx.get(ctx.keys.catalog, null)) !== startingHead) {
          return fallbackSync(id, title, '读取期间共享目录已更新');
        }
        var cat = makeCatalog(id, title, filled);
        if (!cat.items.length) return fallbackSync(id, title, '该学习集的树未返回正文');
        if (guarded && startingHead !== 'null' && !coversSavedCatalog(cat, previous)) {
          return fallbackSync(id, title, '的新结果有 ' + cat.items.length +
            ' 个背诵对象，与原目录范围或条目不一致');
        }
        if (!storeCatalog(cat)) return fallbackSync(id, title, '新目录未能通过校验或保存');
        ctx.refreshList();
        S.loading = false;
        S.syncMsg = '已从《' + (title || '') + '》读取 ' + filled.length + ' 个节点，生成 ' + cat.items.length + ' 个背诵对象';
        ctx.publish('quiz.catalogUpdated', { at: cat.at, stats: cat.stats, topicid: id });
        render();
        return cat;
      });
    });
  }

  function coversSavedCatalog(next, previous) {
    if (!previous || previous.complete === false || !Array.isArray(previous.items) ||
        (previous.count !== undefined && previous.count !== previous.items.length)) return false;
    if (!previous.items.length) return true;
    if (!previous.topicid || previous.topicid !== next.topicid) return false;
    var nextIds = new Set(next.items.map(function (item) { return item.id; }));
    return previous.items.every(function (item) { return item && nextIds.has(item.id); });
  }

  /* items returned under a requested noteid can legitimately have no text.
     A missing item is different and must never replace the saved directory. */
  async function supplementNativeTexts(nodes, superseded) {
    var missing = Object.create(null), ids = [], index;
    for (index = 0; index < nodes.length; index++) {
      var node = nodes[index];
      if (!node || typeof node.noteid !== 'string' || !node.noteid || Array.isArray(node.texts)) continue;
      if (!missing[node.noteid]) { ids.push(node.noteid); missing[node.noteid] = []; }
      missing[node.noteid].push(node);
    }
    for (index = 0; index < ids.length; index += 200) {
      if (superseded()) return null;
      var chunk = ids.slice(index, index + 200), result;
      try {
        result = await ctx.api('/notes/batch-get', { method: 'POST', body: { noteIds: chunk, texts: true, addons: [] } });
      } catch (e) { return null; }
      if (!result || result.error || !Array.isArray(result.items)) return null;
      var returned = Object.create(null);
      for (var i = 0; i < result.items.length; i++) {
        var note = result.items[i], id = note && (note.noteid || note.id);
        if (!id || chunk.indexOf(id) < 0 || returned[id]) return null;
        returned[id] = true;
        missing[id].forEach(function (host) { applyNoteDetails(host, note); });
      }
      if (Object.keys(returned).length !== chunk.length) return null;
    }
    return nodes;
  }

  function applyNoteDetails(host, note) {
    if (Array.isArray(note.texts) && note.texts.length) host.texts = note.texts;
    else if (Array.isArray(note.parts) && note.parts.length) {
      host.texts = note.parts.filter(function (part) { return part && part.text && part.kind !== 'title'; });
    }
    if (note.title && !host.title) host.title = note.title;
    if (note.hasInk) host.hasInk = true;
    if (note.metadata) host.metadata = note.metadata;
  }

  /* 部分版本面板的 tree 不返回 texts：用 /notes/batch-get 只读补正文 / 摘录 / 手写标记。
     一次 200 张，最多 1200 张；不改任何 MN 笔记。 */
  function fillTexts(nodes) {
    var ids = [], i, missing = 0, withText = 0;
    for (i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!n || !n.noteid) continue;
      if (n.texts && n.texts.length) withText++;
      else { missing++; ids.push(str(n.noteid)); }
    }
    if (withText > 0 || !missing) return global.Promise.resolve(nodes);
    ids = ids.slice(0, 1200);
    var byId = {};
    for (i = 0; i < nodes.length; i++) {
      if (nodes[i] && nodes[i].noteid) byId[nodes[i].noteid] = nodes[i];
    }
    var chain = global.Promise.resolve(), k;
    for (k = 0; k < ids.length; k += 200) {
      (function (chunk) {
        chain = chain.then(function () {
          var p = ctx.api('/notes/batch-get', {
            method: 'POST', body: { noteIds: chunk, texts: true, addons: [] }
          });
          if (!p || typeof p.then !== 'function') return null;
          return p.then(function (r) {
            var its = (r && r.items) || [], j;
            for (j = 0; j < its.length; j++) {
              var c = its[j], host = c && byId[c.noteid || c.id];
              if (!host || !c) continue;
              applyNoteDetails(host, c);
            }
            return null;
          }).catch(function () { return null; });
        });
      })(ids.slice(k, k + 200));
    }
    return chain.then(function () { return nodes; });
  }
  /* 稳定读取：中枢镜像 → 共享快照 → MN 原生，全程不等任何子插件响应。
     后台重建完成后静默刷新，用户不需要点同步、也不会看到面板不在线的报错。 */
  function refreshCatalog(done, opts) {
    opts = opts || {};
    if (useL2Catalog()) {
      // MNCore.read does not expose snapshot integrity metadata and may
      // write a snapshot during rebuild. Use the legacy authority directly.
      var current = ctx.loadCatalog() || {};
      var id = S.topicid || current.topicid;
      if (opts.force && id) {
        buildFromStudySet(id, S.topicid ? S.topicTitle : current.topicTitle);
        done({ rebuilding: true });
      } else {
        done({ ok: true, source: 'legacy' });
      }
      return;
    }
    var core = ctx.core ? ctx.core() : null;
    if (core && typeof core.read === 'function') {
      /* 0.8.3：force 时给中枢传 refresh:true，强制走 MN 原生 rebuild，
         不再复用「435 条」的旧快照 / 旧共享键。 */
      var r = core.read('recite.catalog', {
        refresh: !!opts.force,
        rebuild: function () {
          return S.topicid ? buildFromStudySet(S.topicid, S.topicTitle) : null;
        },
        onDone: function (res) {
          if (res && res.data && res.data.items && res.data.items.length) {
            storeCatalog(res.data);
            ctx.refreshList();
            var c = ctx.catalog() || {};
            var cnt = (c.items && c.items.length) || 0;
            S.syncMsg = '已从 MN 原生刷新 ' + res.data.items.length + ' 个知识点' +
              (c.complete === false || c.truncated ?
                '（存储余量仍不足，仅保留 ' + cnt + ' 条）' : '（目录已完整）');
            renderOverlay();
          }
        }
      });
      /* 0.8.3：清理缓存后若把同步返回的旧快照再写回目录，刚释放的配额会
         立刻被旧残片占满，异步重建的结果又会被覆盖 —— 这正是真机反复点
         「↻ 重新读取」仍停在 435 的堵点之一。force 时跳过这次写回。 */
      if (!opts.force && r && r.data && r.data.items && r.data.items.length) {
        storeCatalog(r.data);
        S.topicid = r.data.topicid || S.topicid;
        S.topicTitle = r.data.topicTitle || S.topicTitle;
        saveSet();
      }
      done(r);
      return;
    }
    /* 没有中枢内核时也不发请求：直接读本机共享目录 */
    ctx.loadCatalog(); ctx.refreshList();
    done({ ok: true, source: 'snapshot' });
  }
  function fallbackSync(id, title, why) {
    S.loading = false;
    var c = ctx.catalog() || {};
    var cnt = (c.items && c.items.length) || 0;
    S.syncMsg = '《' + (title || str(id).slice(0, 8)) + '》' + why +
      '；已保留现有目录 ' + cnt + ' 个背诵对象，可换一个学习集或稍后再试。';
    render();
    return global.Promise.resolve(null);
  }

  function isDocumentItem(it) { return str(it.id).indexOf('doc:') === 0 || it.source === 'document'; }

  /* 原生解析结果只更新当前面板中的预览。未核对到原文时保留已有数据。 */
  function fillRaw(it, done) {
    try {
      if (!it) { done && done(); return; }
      if ((it.raw || '').length >= (it.rawLen || 0)) { done && done(); return; }
      var p;
      if (isDocumentItem(it)) {
        if (!ctx.readDocExcerpt) { done && done(); return; }
        var current = ctx.catalog() || {};
        p = ctx.readDocExcerpt(it, it.topicid || current.topicid);
      } else {
        if (!it.noteid) { done && done(); return; }
        p = ctx.api('/notes/batch-get', { method: 'POST', body: { noteIds: [it.noteid], texts: true, addons: [] } }).then(function (r) {
          var arr = (r && r.items) || [], c = arr[0];
          if (!c || (c.noteid || c.id) !== it.noteid) return null;
          if (c.texts && c.texts.length) return c.texts.map(function (t) { return t.text || ''; }).join('\n\n');
          if (c.parts && c.parts.length) return c.parts.filter(function (x) { return x && x.text && x.kind !== 'title'; }).map(function (x) { return x.text || ''; }).join('\n\n');
          return null;
        });
      }
      if (!p || typeof p.then !== 'function') { done && done(); return; }
      p.then(function (full) {
        if (typeof full === 'string' && full) {
          it.raw = full; it.rawLen = full.length;
          if (R && R.plain) it.plain = str(R.plain(full)).slice(0, 300);
          var cz = null;
          try { cz = (R && R.cloze) ? R.cloze(full) : null; } catch (e2) {}
          if (cz && cz.count) {
            it.clozeText = str(cz.text).slice(0, 160);
            it.blanks = (cz.blanks || []).slice(0, 6);
            it.hint = str(cz.text).slice(0, 80);
            if (cz.html) it.clozeHtml = cz.html;
          } else if (R && R.maskSentence) {
            it.hint = str(R.maskSentence(full, it.title)).slice(0, 80);
          }
          if (!it.cardTitle) it.cardTitle = str(it.title).slice(0, 40);
        }
        done && done();
      }).catch(function () { done && done(); });
    } catch (e) { done && done(); }
  }

  /* 划重点填空渲染兜底：目录不再存 clozeHtml，揭示取不到 MN 原生 html 时，
     用 【____】 重建可点击空位，视觉与旧版一致。 */
  function renderCloze(clozeText, blanks) {
    var s = str(clozeText || '');
    if (!s) return '';
    var safe = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    safe = safe.replace(/【____】/g, '<span class="mn-blank" data-blank="1" title="点此揭开">【____】</span>');
    return '<div class="mnr-rich"><p>' + safe + '</p></div>';
  }

  /* 从 tree 节点生成与增强层同构的目录项 */
  function makeCatalog(id, title, nodes) {
    var byId = {}, i, j;
    for (i = 0; i < nodes.length; i++) if (nodes[i] && nodes[i].noteid) byId[nodes[i].noteid] = nodes[i];
    /* 0.7.11：背诵助手自己从 tree 建目录时也要带上「错题标注的知识点」。
       增强层在刷题侧把 mindCounts()/kpCardIds() 聚合成共享索引，这里按 noteid 补。 */
    var wrongByNote = {};
    try {
      var wi = ctx.get(WRONG_KEY, null);
      if (wi && wi.byNote && typeof wi.byNote === 'object') wrongByNote = wi.byNote;
    } catch (e) {}
    function wrongOf(nid) {
      var v = wrongByNote[nid];
      if (!v) return { linkedWrong: 0, wrongTotal: 0 };
      if (typeof v === 'number') return { linkedWrong: num(v), wrongTotal: num(v) };
      return { linkedWrong: num(v.linkedWrong), wrongTotal: num(v.wrongTotal) };
    }
    /* 习题分支（【XX习题】/ 题库 / 2000题 及其全部后代）不生成知识点背诵对象 */
    var EX = (R && R.exerciseMap) ? R.exerciseMap(nodes)
      : { ids: {}, sources: [], branches: {}, count: 0, branchCount: 0 };
    function branchOf(n) {
      var out = [], cur = n, guard = 0, seen = {};
      while (cur && cur.parent && guard++ < 10 && !seen[cur.parent]) {
        seen[cur.parent] = 1;
        var p = byId[cur.parent];
        if (!p) break;
        var t = str(p.title || p.preview || '').trim();
        if (t) out.unshift(t.slice(0, 60));
        cur = p;
      }
      return out;
    }
    var items = [], stats = { kp: 0, highlight: 0, ink: 0, document: 0, wrongLinked: 0, cards: 0,
      exerciseFiltered: 0, exerciseSources: EX.sources.length, dupSkipped: 0 };
    /* 真机反馈修复：背诵助手自建目录原先在 700 条处停止扫描、再裁到 600 条，
       与脑图里 2725 个知识点对不上。这里与增强层同口径：全量扫描，
       落盘交给 saveCatalog() 的单键 / 自动分片，不再按条数硬截断。 */
    /* 重复读取修复：tree 分页（limit=1200 最多 5 页）可能返回重叠节点 /
       同一 noteid 因多个子图或引用出现在多处。按 noteid 去重，保证目录项唯一，
       避免「背诵对象」出现同一卡片重复 N 次。 */
    var seenNid = Object.create(null), dupNid = 0;
    for (i = 0; i < nodes.length; i++) {
      var n = nodes[i], nid = str(n.noteid || '');
      if (!nid) continue;
      if (seenNid[nid]) { dupNid++; continue; }
      seenNid[nid] = 1;
      var texts = n.texts || [], parts = [], excerpt = false;
      for (j = 0; j < texts.length; j++) {
        if (texts[j] && texts[j].text) parts.push(str(texts[j].text));
        if (texts[j] && texts[j].excerpt) excerpt = true;
      }
      var body = parts.join('\n\n');
      var t = str(n.title || n.preview || '').trim() || '未命名卡片';
      var cardTitle = R && R.titleOf ? R.titleOf(body, t) : t;
      var branch = branchOf(n);
      var path = branch.join(' / ');
      var marks = R && R.highlightCandidates ? R.highlightCandidates(body) : [];
      var clo = R && R.cloze ? R.cloze(body) : null;
      var ink = !!n.hasInk;
      if ((R && R.exerciseIn) ? R.exerciseIn(nid, EX) : false) {
        stats.exerciseFiltered++;
        continue;   /* 习题归题库，知识点目录 / 背诵对象都不收 */
      }
      var wo = wrongOf(nid);
      /* 与增强层同口径：没正文但被错题标注的知识卡片也要进「错题知识点」 */
      if (!body.trim() && !marks.length && !ink && !wo.linkedWrong) continue;
      stats.cards++;
      function push(type, key, ttl, plain, kind, mkCount) {
        /* 真机反馈修复：目录项不再存 4000 字全文，只存预览（rawLen 记原始长度）。
           背诵揭示时若原文被截断，fillRaw() 按 noteid 从 MN 原生补全文，保证「背诵全文」不丢字；
           同时每条目录体积骤降，2842 条知识点也能完整落盘、不再只剩 110 条可读。 */
        var raw = body;
        /* 二次容量修复：与增强层 mkItem() 同口径，4932 条目录可完整落盘。
           clozeHtml 不落盘，改由 clozeText（含【____】）+ blanks 揭示时重建。 */
        items.push({
          id: key, type: type, noteid: nid,
          title: str(ttl).slice(0, 60), path: str(path).slice(0, 100),
          raw: raw.slice(0, 120), rawLen: raw.length,
          plain: str(plain).slice(0, 80),
          hint: str(clo && clo.count ? clo.text : (R ? R.maskSentence(body, plain) : plain)).slice(0, 80),
          kind: kind || '', marks: mkCount || 0, ink: ink, excerpt: excerpt,
          colorIndex: n.metadata ? n.metadata.colorIndex : null,
          /* 归一后的 MN 原生卡片颜色：hex / key / label，旧版目录只有 colorIndex 也能读 */
          cardColor: CC ? CC.read(n) : null,
          linkedWrong: wo.linkedWrong, wrongTotal: wo.wrongTotal,
          source: 'mindmap', page: null,
          bookmd5: '', pin: false, score: 0,
          cardTitle: str(cardTitle).slice(0, 40), branch: branch.slice(0, 4),
          blanks: (clo && clo.count ? clo.blanks : []).slice(0, 6),
          clozeText: clo && clo.count ? clo.text.slice(0, 160) : '',
          /* clozeHtml 揭示时按 noteid 取全文经 MN 原生 R.cloze 重建（见 fillRaw），不落盘 */
          clozeHtml: '',
          topicid: id, topicTitle: str(title).slice(0, 32)
        });
        if (type === 'highlight') stats.highlight++;
        else if (type === 'ink') stats.ink++;
        else stats.kp++;
        if (wo.linkedWrong) stats.wrongLinked++;
      }
      if (body.trim() || wo.linkedWrong) push('kp', 'kp:' + nid, cardTitle.slice(0, 60), R ? R.plain(body).slice(0, 300) : body, '', marks.length);
      for (j = 0; j < marks.length && j < 8; j++) {
        push('highlight', 'hl:' + nid + ':' + j, marks[j].text.slice(0, 60), marks[j].text, marks[j].kind, 1);
      }
      if (ink && !marks.length && body.trim()) {
        push('ink', 'ink:' + nid, cardTitle.slice(0, 60), R ? R.plain(body).slice(0, 300) : body, '', 0);
      }
    }
    for (i = 0; i < items.length; i++) {
      items[i].score = R ? R.priority(items[i], { priorityHighlight: true, priorityWrong: true }) : 0;
    }
    items.sort(function (a, b) { return b.score - a.score; });
    stats.dupSkipped = dupNid;   /* 去重掉多少重复 noteid，供核对「重复读取」是否还有 */
    /* 真机反馈修复：去掉 600 条硬截断。全量条目原样进目录；
       容量问题交给增强层 saveCatalog（单键直写 / 超配额自动分片），
       分片读回由 readCatalog() 透明拼装，界面看到的是完整知识点总数。 */
    var cat = {
      v: 3, at: now(), from: ctx.ids.self, topicid: id, topicTitle: title,
      items: items, stats: stats, totalScanned: nodes.length, source: 'zone-tree',
      exercise: { sources: EX.sources.length, filtered: stats.exerciseFiltered }
    };
    /* 只构造不落盘：统一由 storeCatalog() 写一次，避免重复分片 / 重复清片。 */
    return cat;
  }

  /* 全量目录落盘的唯一入口：优先增强层 saveCatalog（单键 / 自动分片），
     旧增强层缺席时退回单键写。返回 cat 供界面立即使用。 */
  function storeCatalog(cat) {
    if (!cat) return null;
    var guarded = useL2Catalog();
    try {
      if (guarded) {
        var bridge = global.MNStoreBridge;
        if (!bridge || typeof bridge.assertCatalog !== 'function' ||
            !ctx.saveCatalog || !bridge.assertCatalog(cat).ok) return null;
      }
      if (ctx.saveCatalog) {
        var saved = ctx.saveCatalog(cat);
        if (guarded && (!saved || saved.complete !== true)) return null;
        cat.complete = !saved || saved.complete !== false;
      } else {
        ctx.put(ctx.keys.catalog, cat);
      }
    } catch (e) { if (guarded) return null; }
    ctx.setCatalog(cat);
    return cat;
  }

  /* ------------------------------------------------------------ 统计 */
  /* 0.7.11：两套来源共用同一份目录，只在读取时切分，互不写对方数据。
     all = 脑图全部知识点；wrong = 被错题标注（linkedWrong > 0）的知识点。 */
  function rawItems() { var c = ctx.catalog(); return (c && c.items) || []; }
  function inScope(it) { return S.scope !== 'wrong' || num(it && it.linkedWrong) > 0; }
  function allItems() { return rawItems().filter(inScope); }
  function scopeCounts() {
    var all = rawItems(), w = 0, i;
    for (i = 0; i < all.length; i++) if (num(all[i].linkedWrong) > 0) w++;
    return { all: all.length, wrong: w };
  }
  function scopeHtml() {
    var c = scopeCounts();
    return '<div class="scope-sw" aria-label="知识点来源切换">' +
      '<button type="button" data-scope="all" class="' + (S.scope === 'all' ? 'on' : '') +
      '" title="脑图中的所有知识点">◆ 全部知识点 <b>' + c.all + '</b></button>' +
      '<button type="button" data-scope="wrong" class="ex ' + (S.scope === 'wrong' ? 'on' : '') +
      '" title="只背错题标注到的知识点">⚑ 错题知识点 <b>' + c.wrong + '</b></button>' +
      '</div>';
  }
  function computeStats() {
    var items = allItems(), d = ctx.deck() || {}, o = {
      total: items.length, kp: 0, highlight: 0, ink: 0, document: 0,
      wrongLinked: 0, due: 0, fresh: 0, learning: 0, solid: 0, lapsed: 0,
      byBranch: {}, byType: {}, bySource: {}, byDay: {}, scoreBands: [0, 0, 0, 0]
    }, i, ids = {};
    for (i = 0; i < items.length; i++) {
      var it = items[i];
      ids[it.id] = 1;
      o.byType[it.type] = (o.byType[it.type] || 0) + 1;
      o.bySource[it.source || 'mindmap'] = (o.bySource[it.source || 'mindmap'] || 0) + 1;
      if (it.type === 'kp') o.kp++;
      if (it.type === 'highlight') o.highlight++;
      if (it.type === 'ink') o.ink++;
      if (it.source === 'document') o.document++;
      if (it.linkedWrong) o.wrongLinked++;
      var key = (it.branch && it.branch[0]) || (it.path ? it.path.split('/')[0].trim() : '') || '未分层';
      o.byBranch[key] = (o.byBranch[key] || 0) + 1;
      var sc = num(it.score);
      o.scoreBands[sc >= 150 ? 0 : sc >= 110 ? 1 : sc >= 60 ? 2 : 3]++;
    }
    var keys = Object.keys(d);
    for (i = 0; i < keys.length; i++) {
      /* 复习进度也按当前来源口径统计，切到错题知识点时不会被全部知识点带偏 */
      if (S.scope === 'wrong' && !ids[keys[i]]) continue;
      var s = d[keys[i]] || {};
      if (s.due && s.due <= now()) o.due++;
      if (num(s.lapses) >= 2) o.lapsed++;
      if (num(s.reps) >= 3) o.solid++;
      else if (num(s.reps) > 0) o.learning++;
      else o.fresh++;
      if (s.at) {
        var day = new Date(num(s.at)).toISOString().slice(5, 10);
        o.byDay[day] = (o.byDay[day] || 0) + 1;
      }
    }
    return o;
  }
  function queue() { return (ctx.state && ctx.state.list) || []; }
  function currentItem() { var q = queue(); return q[(ctx.state && ctx.state.idx) || 0] || null; }

  function bars(map, max) {
    var keys = Object.keys(map || {}), out = '', i;
    keys.sort(function (a, b) { return map[b] - map[a]; });
    var top = keys.slice(0, max || 8), hi = 1;
    for (i = 0; i < top.length; i++) hi = Math.max(hi, map[top[i]]);
    for (i = 0; i < top.length; i++) {
      var k = top[i], v = map[k];
      out += '<div class="dist"><span class="nm" title="' + esc(k) + '">' + esc(k) + '</span>' +
        '<span class="tr"><i style="width:' + Math.round(100 * v / hi) + '%"></i></span>' +
        '<span class="vl">' + v + '</span></div>';
    }
    return out || '<div class="empty">暂无数据</div>';
  }
  function trendHtml(byDay) {
    var out = '', i, days = [];
    for (i = 13; i >= 0; i--) {
      var d = new Date(now() - i * 86400000).toISOString().slice(5, 10);
      days.push({ d: d, v: byDay[d] || 0 });
    }
    var hi = 1;
    for (i = 0; i < days.length; i++) hi = Math.max(hi, days[i].v);
    for (i = 0; i < days.length; i++) {
      out += '<div class="d" title="' + days[i].d + '：' + days[i].v + ' 次">' +
        '<i style="height:' + Math.max(2, Math.round(56 * days[i].v / hi)) + 'px"></i>' +
        '<span>' + (i % 3 === 0 ? days[i].d.slice(3) : '') + '</span></div>';
    }
    return '<div class="trend">' + out + '</div>';
  }

  /* ------------------------------------------------------------ 渲染：头部 */
  function headHtml() {
    var opts = '', i;
    for (i = 0; i < S.sets.length; i++) {
      var s = S.sets[i];
      opts += '<option value="' + esc(s.topicid) + '"' + (s.topicid === S.topicid ? ' selected' : '') + '>' +
        esc(s.title.slice(0, 28)) + (s.noteCount ? ' · ' + s.noteCount : '') + '</option>';
    }
    if (!opts) opts = '<option value="">（未读取到学习集）</option>';
    /* 0.7.12：概览 + 分析总览合成一页，避免同一批数据算两遍、来回切页 */
    var tabs = [['overview', '总览 · 分析'], ['catalog', '目录 · 层级'], ['study', '开始背诵']];
    var th = '';
    for (i = 0; i < tabs.length; i++) {
      th += '<button type="button" role="tab" data-tab="' + tabs[i][0] + '" class="seg-item' +
        (S.tab === tabs[i][0] ? ' on' : '') + '">' + tabs[i][1] + '</button>';
    }
    return '<div class="toolbar">' +
      '<div class="tb-side"><div class="seg" role="tablist" aria-label="主区视图">' + th + '</div></div>' +
      '<div class="tb-scroll">' +
        '<span class="tb-brand">' + (quizHost() ? '刷题 · 知识点背诵' : '背诵助手 · 知识点') +
          '</span><span class="tb-divider"></span>' +
        '<select class="sel" data-selset title="选择刷题的学习集">' + opts + '</select>' +
        '<button type="button" class="ghost" data-act="resync" title="经中枢 / 共享快照 / MN 原生重新读取">↻ 重新读取</button>' +
        '<button type="button" class="ghost" data-act="clearcache" title="只清理可重建的目录缓存，释放存储配额；背诵进度 / 错题 / 题库 / 备份 / 设置 / 密钥不会删除">' +
          (S.cacheArmed ? '⚠ 确认清理？' : '清理缓存') + '</button>' +
        '<button type="button" class="ghost" data-act="due">仅待复习</button>' +
      '</div>' +
      '<div class="tb-side">' + scopeHtml() +
      '<span class="tb-badge" title="当前来源的知识点数">知识点 ' + allItems().length + '</span></div>' +
      '</div>';
  }

  /* ------------------------------------------------------------ 渲染：侧栏
     0.7.12：与刷题「题目目录」同款 —— 侧栏只放来源切换 + 铺满的 L1/L2/L3 树。
     「必背目录 / 本轮范围 / 来源 / 学习集清单」这些堆叠统计卡全部收起，
     数字统一挪到合并后的「总览 · 分析」页，一屏就能看全。 */
  function sideHtml(st) {
    var h = '<div class="scope-bar">' + scopeHtml() + '</div>';
    h += '<p class="scope-note">' +
      (S.scope === 'wrong' ? '⚑ 只显示被错题标注的知识点' : '◆ 显示脑图全部知识点') +
      ' · 目录树 / 统计 / 队列随来源一起切换</p>';
    h += '<div class="catalog">' + treeHtml() + '</div>';
    /* 一行极简脚注代替原来四张卡，保留「读取是否完整」这个关键提示 */
    var cat = ctx.catalog() || {};
    var got = (cat.items && cat.items.length) || 0;
    var orig = num(cat.originalCount) || num(cat.count) || got;
    /* 二次容量修复：配额不足时落的是「已按优先级保留」的精简目录，
       不再显示「435 / 4932」这种把「保留数」误写成「读全数」的错乱提示。 */
    var trimmed = !!cat.truncated && orig > got;
    var incomplete = (cat.complete === false && !trimmed) ||
      (cat.sharded && cat.count && got < num(cat.count));
    h += '<div class="scope-note" style="border-top:0.5px solid var(--hairline);padding:7px 4px 0">' +
      (trimmed ? '⚠ 设备存储余量不足：已按优先级保留 ' + num(got) + ' / ' + num(orig) +
          ' 条，点顶部「清理缓存」释放空间后会自动重读' :
        (incomplete ? '⚠ 目录未读全（' + got + ' / ' + num(cat.count) +
          '）：设备存储余量不足，点顶部「清理缓存」释放空间后会自动重读' :
          '共 ' + st.total + ' 条 · 已完整读取')) +
      ' · ' + esc(sourceLabel()) + '</div>';
    return h;
  }
  function filterLabel() {
    var m = { all: '全部', highlight: '仅划重点', 'long-document': '原生长摘录',
      wrong: '仅错题关联', ink: '仅手写圈注' };
    return (S.scope === 'wrong' ? '⚑ 错题知识点' : '◆ 全部知识点') + ' / ' +
      (m[S.filter] || '全部') + (S.dueOnly ? ' · 仅待复习' : '');
  }

  /* 0.7.9 侧栏层级树：按脑图祖先路径的完整 N 层构建。
     L1/L2/L3 徽标 + 蓝色选中高亮 + 折叠 + 每层计数，与刷题 / 英语分区同款。
     折叠状态存 S.collapsed，避免 renderOverlay 全量重绘后丢失。 */
  function treeData() {
    var items = allItems(), root = { n: 0, kids: Object.create(null) }, i, d;
    for (i = 0; i < items.length; i++) {
      var b = (items[i].branch && items[i].branch.length) ? items[i].branch : ['未分层'];
      root.n++;
      var cur = root;
      for (d = 0; d < b.length && d < 5; d++) {
        var k = str(b[d] || '未分层').trim().slice(0, 30) || '未分层';
        if (!cur.kids[k]) cur.kids[k] = { n: 0, kids: Object.create(null) };
        cur = cur.kids[k]; cur.n++;
      }
    }
    return root;
  }
  function pathOf(prefix, k) { return prefix ? prefix + ' / ' + k : k; }
  function lastPart(path) {
    var i = path.lastIndexOf(' / ');
    return i >= 0 ? path.slice(i + 3) : path;
  }
  /* 手动顺序优先：有自定义 rank 的同级节点排在前面并按 rank 升序；
     其余节点仍按原来的「计数降序 + 名称升序」。只改展示顺序，不动目录数据。 */
  function cmpKeys(node, a, b, prefix) {
    var pa = pathOf(prefix, a), pb = pathOf(prefix, b);
    var ha = Object.prototype.hasOwnProperty.call(S.order, pa);
    var hb = Object.prototype.hasOwnProperty.call(S.order, pb);
    if (ha && hb) return num(S.order[pa]) - num(S.order[pb]);
    if (ha) return -1;
    if (hb) return 1;
    return (node.kids[b].n - node.kids[a].n) || (a < b ? -1 : (a > b ? 1 : 0));
  }
  function moveBranch(path, dir) {
    var parts = path.split(' / '), node = treeData(), i;
    for (i = 0; i < parts.length - 1; i++) {
      if (!node.kids[parts[i]]) return;
      node = node.kids[parts[i]];
    }
    var prefix = parts.length > 1 ? parts.slice(0, -1).join(' / ') : '';
    var paths = Object.keys(node.kids).map(function (k) { return pathOf(prefix, k); });
    paths.sort(function (a, b) { return cmpKeys(node, lastPart(a), lastPart(b), prefix); });
    var idx = paths.indexOf(path), j = idx + (dir === 'up' ? -1 : 1);
    if (idx < 0 || j < 0 || j >= paths.length) return;
    var tmp = paths[idx]; paths[idx] = paths[j]; paths[j] = tmp;
    for (i = 0; i < paths.length; i++) S.order[paths[i]] = i;
    savePrefs(); renderOverlay();
  }
  function branchHtml(node, depth, prefix) {
    var keys = Object.keys(node.kids), h = '', i;
    keys.sort(function (a, b) { return cmpKeys(node, a, b, prefix); });
    for (i = 0; i < keys.length && i < 60; i++) {
      var k = keys[i], path = pathOf(prefix, k);
      var child = node.kids[k], on = S.branch === path, folded = !!S.collapsed[path];
      var kids = Object.keys(child.kids), hasKids = kids.length > 0;
      h += '<div class="zt-branch" data-lv="' + depth + '">' +
        '<div class="zt-head' + (on ? ' on' : '') + '">' +
        '<span class="zt-caret" data-fold="' + esc(path) + '">' +
        (hasKids ? (folded ? '▸' : '▾') : '·') + '</span>' +
        '<span class="zt-lv">L' + (depth + 1) + '</span>' +
        '<button type="button" class="zt-name" data-branch="' + esc(path) + '">' +
        esc(k) + '</button>' +
        '<span class="zt-move" data-move="up" data-path="' + esc(path) +
          '" title="上移这一层">↑</span>' +
        '<span class="zt-move" data-move="down" data-path="' + esc(path) +
          '" title="下移这一层">↓</span>' +
        '<span class="zt-count">' + child.n + '</span></div>';
      if (!folded && hasKids && depth < 4) h += branchHtml(child, depth + 1, path);
      h += '</div>';
    }
    return h;
  }
  function treeHtml() {
    var t = treeData(), keys = Object.keys(t.kids);
    var h = '<div class="side-head"><h2 class="side-title">目录 · 层级</h2>' +
      '<span class="side-count">' + t.n + '</span>' +
      '<button type="button" class="zt-reset" data-order-reset="1" ' +
        'title="恢复默认排序">↺ 默认顺序</button>' +
      '<button type="button" class="side-close" data-branch="" title="清除章节筛选">×</button></div>';
    h += '<div class="cat-scroll">' +
      (keys.length ? branchHtml(t, 0, '') : '<div class="zt-empty">目录为空</div>') +
      '</div>';
    return h;
  }

  /* ------------------------------------------------------------ 合并页
     0.7.12：「概览」+「分析总览」合并。所有数字都来自 computeStats() 的一次
     聚合，图表卡按需渲染，章节排行默认 6 条（可展开），避免两页各算一遍、也
     避免 2725 个知识点时把整页撑成长列表。 */
  function mzKpi(n, label, pctv, cls) {
    var p = Math.max(0, Math.min(100, num(pctv)));
    return '<div class="mz-kpi ' + (cls || '') + '"><div class="n">' + n + '</div>' +
      '<div class="l">' + esc(label) + '</div>' +
      '<div class="b"><i style="width:' + p + '%"></i></div></div>';
  }
  function mzRow(label, v, hi, color) {
    var p = hi ? Math.max(2, Math.round(100 * num(v) / hi)) : 0;
    return '<div class="mz-row"><span class="t" title="' + esc(label) + '">' + esc(label) + '</span>' +
      '<span class="mz-bar"><i style="width:' + p + '%' +
      (color ? ';background:' + color : '') + '"></i></span>' +
      '<span class="v">' + v + '</span></div>';
  }
  function mzCard(title, body, note, right) {
    return '<div class="mz-card"><h3>' + esc(title) +
      (right ? '<small>' + esc(right) + '</small>' : '') + '</h3>' + body +
      (note ? '<p class="mz-note">' + esc(note) + '</p>' : '') + '</div>';
  }
  function mzRows(map, limit, hiOverride) {
    var keys = Object.keys(map || {}), hi = num(hiOverride) || 1, i, out = '';
    keys.sort(function (a, b) { return map[b] - map[a] || (a < b ? -1 : 1); });
    for (i = 0; i < keys.length; i++) hi = Math.max(hi, num(map[keys[i]]));
    for (i = 0; i < keys.length && i < (limit || 6); i++) out += mzRow(keys[i], map[keys[i]], hi);
    return out || '<p class="mz-note">暂无数据</p>';
  }

  function overviewHtml(st) {
    var c = ctx.catalog() || {};
    var total = st.total, learned = st.fresh + st.learning + st.solid;
    var mastered = total ? Math.round(100 * st.solid / total) : 0;
    var ai = null;
    try { ai = ctx.get('mnhub.mesh.v2.ai.match', null); } catch (e) {}
    var aiStats = (ai && ai.stats) || {};
    var h = '<section class="pane mz">';

    /* 顶部：一句话说明 + 三个最常用动作，取代旧版两页各自的重复工具栏 */
    h += '<div class="mz-hero"><div><h2>知识点 · 总览与分析</h2>' +
      '<p>学习集 <b>' + esc(S.topicTitle || '未选择') + '</b> · ' +
      (S.scope === 'wrong' ? '⚑ 错题标注知识点' : '◆ 脑图全部知识点') +
      ' · ' + esc(sourceLabel()) + '<br>' +
      '知识卡片、划重点、手写圈注与错题关联统一汇总；进度只写本机，不联网。</p></div>' +
      '<div class="mz-actions">' +
      '<button type="button" class="ghost" data-act="resync">↻ 重新读取</button>' +
      '<button type="button" class="ghost" data-act="clearcache" title="只清理可重建的目录缓存，释放存储配额；背诵进度 / 错题 / 题库 / 备份 / 设置 / 密钥不会删除">' +
        (S.cacheArmed ? '⚠ 确认清理？' : '清理缓存') + '</button>' +
      '<button type="button" class="chip' + (S.dueOnly ? ' on' : '') + '" data-act="due">仅待复习</button>' +
      '<button type="button" class="primary" data-act="start">开始背诵</button>' +
      '</div></div>';

    /* 一排 KPI 把两页原本分散的数字一次给全 */
    h += '<div class="mz-kpis">' +
      mzKpi(total, '知识点总数', 100, '') +
      mzKpi(st.kp, '知识卡片', pct(st.kp, total), '') +
      mzKpi(st.highlight, '★ 划重点', pct(st.highlight, total), 'k-purple') +
      mzKpi(st.wrongLinked, '⚑ 错题关联', pct(st.wrongLinked, total), 'k-wrong') +
      mzKpi(st.due, '待复习', pct(st.due, total), 'k-warn') +
      mzKpi(mastered + '%', '已掌握占比', mastered, 'k-good') +
      '</div>';

    /* 本轮范围：一行紧凑控件，不再单独占一张大卡 */
    h += '<div class="mz-tools"><span class="mz-lab">本轮范围</span>' +
      fbtn('all', '全部') + fbtn('highlight', '★ 划重点') +
      fbtn('long-document', '原生长摘录') +
      fbtn('wrong', '⚑ 错题关联') + fbtn('ink', '✎ 手写') +
      '<span class="mz-lab" style="margin-left:6px">分组</span>' +
      '<button type="button" class="chip' + (S.group === 'type' ? ' on' : '') + '" data-act="gtype">按类型</button>' +
      '<button type="button" class="chip' + (S.group === 'branch' ? ' on' : '') + '" data-act="gbranch">按章节</button>' +
      '<span class="mz-lab" style="margin-left:6px">每轮</span>' +
      '<button type="button" class="ghost" data-round="-5">−</button><b>' + S.roundSize +
      '</b><button type="button" class="ghost" data-round="5">＋</button>' +
      '<span class="mz-lab">当前队列 ' + queue().length + ' 条</span></div>';

    /* 图表卡：一次 computeStats 的结果复用，按主区宽度自动 1~3 列 */
    h += '<div class="mz-grid">';
    h += mzCard('掌握程度', mzRows({
      '已掌握': st.solid, '学习中': st.learning, '易忘': st.lapsed,
      '未学': Math.max(0, total - st.fresh - st.learning - st.solid)
    }, 4), '评分后掌握度与颜色同步回脑图；已学 ' + learned + ' 条。', '已掌握 ' + mastered + '%');
    h += mzCard('重要度分布', mzRows({
      '红 · 最高': st.scoreBands[0], '橙 · 中高': st.scoreBands[1],
      '黄 · 中': st.scoreBands[2], '一般': st.scoreBands[3]
    }, 4), '★ 划重点 +120、✎ 手写 +95、◆ 普通知识点 +30；关联错题最多 +80。');
    h += mzCard('按类型 / 来源', mzRows({
      '脑图知识点': st.kp, '划重点': st.highlight, '手写圈注': st.ink,
      '原生文档': st.document
    }, 4), '脑图卡片 ' + (st.bySource.mindmap || 0) + ' · 原生文档 ' + (st.bySource.document || 0) + '。');
    var branchKeys = Object.keys(st.byBranch || {}).length;
    h += mzCard('章节分布', mzRows(st.byBranch, S.more ? 16 : 6) +
      (branchKeys > 6 ? '<div style="margin-top:8px"><button type="button" class="ghost" data-act="more-branch">' +
        (S.more ? '收起' : '显示更多 · 共 ' + branchKeys + ' 个章节') + '</button></div>' : ''),
      '点左侧目录树可精确筛到某个章节。', 'Top ' + (S.more ? 16 : 6));
    h += mzCard('近 14 天复习', trendHtml(st.byDay), '按复习记录时间统计，只在本机。');
    h += mzCard('排序权重', '<p class="mz-note" style="margin:0">逾期 +60，置顶 +200；' +
      '连续记住 3 次以上自动降级。与英语背诵、中枢分析同一套口径。</p>' +
      '<p class="mz-note">目录完整读取：' +
      (c.complete === false ? '⚠ 未读全，请点「清理缓存」释放空间后再「↻ 重新读取」' :
        (c.sharded ? '分片存储 · ' + num(c.shards) + ' 片 · ' + total + ' 条全部可读' :
          '单键直读 · ' + total + ' 条')) + '</p>');
    h += '</div>';

    /* AI 错题知识点比对结果：与中枢「知识点」分析用同一个共享索引 */
    if (ai && (num(aiStats.matched) || num(aiStats.wrong))) {
      h += '<div class="mz-card mz-ai"><h3>✦ AI 错题知识点比对' +
        '<small>' + esc(str(ai.at ? new Date(num(ai.at)).toLocaleString() : '')) + '</small></h3>' +
        '<div class="mz-kpis" style="grid-template-columns:repeat(auto-fit,minmax(96px,1fr))">' +
        mzKpi(num(aiStats.wrong), '错题总数', 100, '') +
        mzKpi(num(aiStats.matched), '已匹配知识点', pct(num(aiStats.matched), num(aiStats.wrong)), 'k-good') +
        mzKpi(num(aiStats.fallback), '本地兜底匹配', 100, 'k-purple') +
        mzKpi(num(aiStats.unmatched), '待确认', 100, 'k-warn') + '</div>' +
        '<p class="mz-note">结果已写回刷题的知识卡片关联，并汇入「⚑ 错题知识点」来源；' +
        '在学习中枢「分析总览 → 知识点」里可查看完整明细。</p></div>';
    }

    if (!total) {
      h += '<div class="mz-card"><div class="empty">还没有知识点。选一个刷题学习集，' +
        '或点「↻ 重新读取」从 MN 原生脑图建立完整目录。</div></div>';
    }
    h += '</section>';
    return h;
  }

  /* 旧入口保留为兼容别名：历史偏好 / 自动化里 fireTab('analysis') 仍落到合并页 */
  function analysisHtml(st) { return overviewHtml(st); }

  function distItem(label, v, dot) {
    return '<div class="dist-item"><span class="dot ' + dot + '"></span>' +
      '<span class="dist-label">' + label + '</span><span class="dist-value">' + v + '</span></div>';
  }
  function pct(a, b) { return b ? Math.round(100 * a / b) : 0; }
  function stat(v, label) {
    return '<div class="metric"><span class="metric-value">' + v +
      '</span><span class="metric-label">' + label + '</span></div>';
  }
  function fbtn(v, label) {
    return '<button type="button" class="chip' + (S.filter === v ? ' on' : '') +
      '" data-f="' + v + '">' + label + '</button>';
  }

  /* ------------------------------------------------------------ 渲染：目录 */
  function catalogHtml(st) {
    /* 0.7.9：层级树已搬进左侧栏，主区只留筛选状态条 + 背诵对象列表 */
    var h = '<div class="pane-section inset"><div class="zt-bar">' +
      '<button type="button" class="chip' + (S.branch ? '' : ' on') + '" data-branch="">全部章节</button>' +
      '<span class="note">目录层级在左侧栏 · ' +
      (S.scope === 'wrong' ? '⚑ 错题标注知识点' : '◆ 脑图全部知识点') +
      ' · 共 ' + st.total + ' 条 · 当前：' + esc(S.branch || '全部') + '</span></div></div>';
    var items = allItems(), out = '', n = 0, i;
    for (i = 0; i < items.length && n < 160; i++) {
      var it = items[i];
      if (!inBranch(it)) continue;
      out += '<div class="li" data-pick="' + i + '">' + badge(it) + '<b>' +
        esc(str(it.cardTitle || it.title).slice(0, 52)) + '</b>' +
        '<span class="p">' + esc((it.branch || []).join(' › ') || it.path || '') + ' · ' +
        num(it.score) + ' 分' + (it.blanks && it.blanks.length ? ' · ' + it.blanks.length + ' 空' : '') + '</span></div>';
      n++;
    }
    var empty = S.scope === 'wrong' && st.total === 0
      ? '还没有读到「错题标注的知识点」。<br>在刷题里把错题绑定到知识点卡片，' +
        '或点「↻ 重新读取」；也可先切回「◆ 全部知识点」。'
      : (S.scope === 'wrong' && !out ? '这个分支下没有被错题标注的知识点，换个章节或切回全部。'
        : '该分支下暂无内容');
    h += '<div class="pane-section inset"><h3 class="sub-title">背诵对象（' + n + '）</h3><div class="list">' +
      (out || '<div class="empty">' + empty + '</div>') + '</div></div>';
    return h;
  }
  function inBranch(it) {
    if (!S.branch) return true;
    var parts = S.branch.split(' / '), b = it.branch || [], i;
    if (b.length) {
      /* 支持侧栏完整 N 层路径，不再只认前两级 */
      for (i = 0; i < parts.length; i++) if (str(b[i]) !== parts[i]) return false;
      return true;
    }
    return str(it.path || '').indexOf(parts[0]) === 0;
  }
  function badge(it) {
    var b = '';
    /* MN 原生卡片颜色：色点 + 颜色名，无颜色时不渲染任何标记 */
    var col = CC ? CC.read(it) : null;
    if (col) {
      b += '<span class="mn-card-dot" style="background:' + col.hex +
        '" title="MN 原生卡片颜色：' + col.label + '"></span>' +
        '<span class="tag c">' + esc(col.label) + '</span>';
    }
    if (it.type === 'highlight') b += '<span class="tag">★ 划重点' +
      (it.source === 'document' ? ' · 原生文档' : '') + '</span>';
    else if (it.type === 'ink') b += '<span class="tag">✎ 手写圈注</span>';
    else b += '<span class="tag k">◆ 知识点卡片</span>';
    if (it.linkedWrong) b += '<span class="tag w">⚑ 错题 ' + it.linkedWrong + '</span>';
    return b;
  }

  /* 0.7.12：原「分析总览」独立页已并入 overviewHtml()，此处不再重复实现。 */

  /* ------------------------------------------------------------ 渲染：背诵卡片 */
  function studyHtml() {
    var it = currentItem(), q = queue(), idx = num(ctx.state && ctx.state.idx);
    var h = '<section class="pane"><div class="filters" style="justify-content:space-between">' +
      '<div class="filters">' +
      '<button type="button" class="chip ' + (S.mode === 'cloze' ? 'on' : '') + '" data-mode="cloze">划重点填空</button>' +
      '<button type="button" class="chip ' + (S.mode === 'full' ? 'on' : '') + '" data-mode="full">背诵全文</button>' +
      '</div><span class="msg" style="margin:0">第 ' + (q.length ? idx + 1 : 0) + ' / ' + q.length + ' 条</span></div>';
    h += '<div class="progress-track"><div class="progress-fill" style="width:' +
      (q.length ? Math.round(100 * idx / q.length) : 0) + '%"></div></div>';
    if (!it) {
      var why = S.scope === 'wrong'
        ? '当前来源「⚑ 错题知识点」还没有可背的内容。<br>在刷题里把错题绑定到知识点卡片，' +
          '或点「↻ 重新读取」；也可切回「◆ 全部知识点」。'
        : '本轮已背完，或目录里还没有内容。<br><br>选一个刷题学习集，或点「↻ 重新读取」经中枢 / MN 原生建立目录。';
      return h + '<div class="pane-section inset"><div class="empty">' + why + '</div>' +
        '<div class="filters"><button type="button" class="ghost" data-act="reset">重新开始</button>' +
        '<button type="button" class="ghost" data-act="resync">↻ 重新读取</button></div></div></section>';
    }
    var ttl = str(it.cardTitle || it.title || '未命名知识点');
    var documentItem = isDocumentItem(it);
    var documentPreview = documentItem && str(it.raw).length < num(it.rawLen);
    var path = (it.branch && it.branch.length) ? it.branch.join(' › ') : (it.path || '');
    h += '<div class="pane-section inset"><div class="qhead"><h2>' + esc(ttl.slice(0, 80)) + '</h2>' +
      '<div class="path">' + badge(it) + esc(str(path).slice(0, 120)) +
      (it.source === 'document' && it.page != null ? ' · p.' + (num(it.page) + 1) : '') + '</div></div>';
    var clozeText = str(it.clozeText || it.hint || '');
    var hasCloze = S.mode === 'cloze' && clozeText && clozeText.indexOf('【____】') >= 0;
    if (S.mode === 'cloze' && !hasCloze) {
      h += '<p class="muted">这条没有识别到划重点，已自动按「背诵全文」显示。</p>';
    }
    if (S.mode === 'full' || !hasCloze) {
      if (!S.revealed) {
        /* 真机反馈修复：「背诵全文」遮罩态也要能看见卡片标题与章节路径，
           否则只剩一句「请回忆《…》」的提示词，不知道在背哪张卡。 */
        h += '<div class="cue"><div class="z-recite-title">' + esc(ttl.slice(0, 80)) + '</div>' +
          '<div class="z-recite-path">' + esc(str(path).slice(0, 120) || '知识点卡片') + '</div>' +
          '<div class="z-recite-ask">请回忆这张知识点卡片的完整内容…（点下方「显示卡片原文」核对）</div></div>';
      } else {
        var heading = documentItem ? (documentPreview ? '摘录预览 · 《' : '文档摘录原文 · 《') : '卡片原文 · 《';
        h += '<div class="ans"><b>' + heading + esc(ttl.slice(0, 60)) + '》</b>' +
          (R ? R.render(it.raw || it.plain || it.title) :
            '<div class="mnr-rich"><p>' + esc(it.plain || it.title) + '</p></div>') + '</div>';
      }
    } else {
      var html = str(it.clozeHtml || renderCloze(clozeText, it.blanks));
      h += '<div class="cue">' + html + '</div>';
      if ((it.blanks || []).length) {
        h += '<p class="muted">共 ' + it.blanks.length + ' 处重点被挖空；点蓝色空位可单独揭开核对。</p>';
      }
    }
    if (S.revealed) {
      if (S.mode === 'cloze' && hasCloze) {
        var seenB = {}, answers = [];
        for (var bi = 0; bi < (it.blanks || []).length; bi++) {
          var bv = str(it.blanks[bi]);
          if (bv && !seenB[bv]) { seenB[bv] = 1; answers.push(bv); }
        }
        h += '<div class="ans"><b>划重点答案（' + answers.length + ' 处）</b>' +
          '<div class="filters" style="margin:6px 0">' +
          answers.map(function (b) {
            return '<span class="tag">' + esc(String(b).slice(0, 40)) + '</span>';
          }).join('') + '</div>' +
          (R ? R.render(it.raw || it.plain || it.title) : '') + '</div>';
      } else if (S.mode === 'cloze') {
        h += '<div class="ans"><b>卡片原文</b>' +
          (R ? R.render(it.raw || it.plain || it.title) : '') + '</div>';
      }
    }
    h += '<div class="ops">';
    if (S.revealed) {
      h += '<button type="button" class="again" data-g="again">忘记了</button>' +
        '<button type="button" class="hard" data-g="hard">模糊</button>' +
        '<button type="button" class="got" data-g="good">记住了</button>';
    } else {
      h += '<button type="button" class="primary" data-act="reveal">▸ ' +
        (documentItem ? '读取文档摘录' : (S.mode === 'full' || !hasCloze ? '显示卡片原文' : '显示重点答案')) + '</button>';
    }
    h += '<button type="button" class="ghost" data-act="pin">' + (it.pin ? '★ 已置顶' : '☆ 置顶') + '</button>';
    if (it.noteid) h += '<button type="button" class="ghost" data-act="focus">↗ ' +
      (documentItem ? '定位关联卡片' : '定位原卡') + '</button>';
    h += '<button type="button" class="ghost" data-act="skip">跳过</button></div>';
    h += '<div class="msg">' + esc(S.focusMsg || S.syncMsg || '') + '</div></div></section>';
    return h;
  }

  /* ------------------------------------------------------------ 渲染入口 */
  /* 旧背诵助手跟随英语分区亮 / 暗主题；刷题宿主读 html[data-theme] / mn.theme */
  function themeClass() {
    if (quizHost()) {
      try {
        var de = doc.documentElement;
        var dt = de && de.getAttribute ? str(de.getAttribute('data-theme')) : '';
        var mt = global.mn ? str(global.mn.theme || '') : '';
        if (/dark/i.test(dt) || /dark/i.test(mt)) return 'theme-dark';
      } catch (e) {}
      return 'theme-light';
    }
    try {
      var a = doc.querySelector('#root .app') || doc.querySelector('.app');
      if (a && /(?:^|\s)theme-dark(?:\s|$)/.test(String(a.className || ''))) return 'theme-dark';
    } catch (e) {}
    return 'theme-light';
  }
  function sourceLabel() {
    var core = ctx.core ? ctx.core() : null;
    try {
      if (core && core.hub && core.hub.online && core.hub.online().online) return '中枢在线 · MN 原生直读';
    } catch (e) {}
    return '本机共享目录 + MN 原生';
  }
  function renderOverlay() {
    if (!overlay) return;
    applyFilters();
    /* 目录里选了章节 / 设了每轮张数，就把它作用到本轮队列（对齐英语背诵的「本轮范围」） */
    if (S.branch) {
      var qf = (ctx.state.list || []).filter(inBranch);
      ctx.state.list = qf;
      if (ctx.state.idx >= qf.length) ctx.state.idx = 0;
    }
    if (S.tab === 'study' && ctx.state.list && ctx.state.list.length > S.roundSize) {
      ctx.state.list.length = S.roundSize;
      if (ctx.state.idx >= S.roundSize) ctx.state.idx = 0;
    }
    if (S.pickId) {
      for (var z = 0; z < (ctx.state.list || []).length; z++) {
        if (ctx.state.list[z].id === S.pickId) { ctx.state.idx = z; break; }
      }
      S.pickId = '';
    }
    var st = computeStats();
    /* 0.7.12：overview / 旧 analysis 都渲染合并后的「总览 · 分析」，只算一次统计 */
    var body = (S.tab === 'overview' || S.tab === 'analysis') ? overviewHtml(st) :
      S.tab === 'catalog' ? catalogHtml(st) : studyHtml();
    overlay.innerHTML = '<div class="app ' + themeClass() + ' sb-regular">' +
      headHtml() +
      '<div class="layout">' +
        '<aside class="sidebar">' + sideHtml(st) + '</aside>' +
        '<main class="main">' + (S.syncMsg && S.tab !== 'study' ?
          '<div class="pane-section inset"><p class="muted">' + esc(S.syncMsg) + '</p></div>' : '') +
          body + '</main>' +
      '</div>' +
      '<footer class="ft"><span>' + (quizHost() ? 'com.allen.quiz · 知识点背诵' : 'vocab.recite · 知识点分区') + '</span>' +
        '<span>' + esc(sourceLabel()) + ' · 已选 ' + S.sets.length +
        ' 个学习集 · ' + (S.scope === 'wrong' ? '⚑ 错题知识点' : '◆ 全部知识点') +
        ' · ' + (EMBEDDED ? '点顶部页签切回刷题' : '右下角 ↘ 可拖动调整窗口') +
        '</span></footer>' +
      '</div>' +
      (S.toast ? '<div class="toast">' + esc(S.toast) + '</div>' : '');
  }
  function render() {
    if (!host || !overlay) return;
    host.style.display = visible() ? 'block' : 'none';
    /* 刷题面板自带原生 resize 手柄，覆盖层里不再叠一个自绘手柄 */
    if (grip) grip.style.display = quizHost() ? 'none' : '';
    if (quizHost() && !S.open) {
      hideTools();
      if (settingsPanel && settingsPanel.parentNode) {
        try { settingsPanel.parentNode.removeChild(settingsPanel); } catch (e) {}
      }
      S.settingsOpen = false;
      return;
    }
    ensureTools();
    ensureSettings();
    if (visible()) renderOverlay();
  }

  /* ------------------------------------------------------------ 事件 */
  function up(t, attr, stopAt) {
    var p = t;
    while (p && p !== stopAt && !(p.getAttribute && p.getAttribute(attr))) p = p.parentNode;
    return p && p.getAttribute && p.getAttribute(attr) ? p : null;
  }
  function applyFilters() {
    var s = ctx.state;
    s.filter = S.filter; s.dueOnly = S.dueOnly;
    s.priH = S.priH; s.priW = S.priW;
    /* 0.7.11：来源切分也交给增强层的队列构建，保证背诵序列与目录同一口径 */
    s.scope = S.scope;
    ctx.refreshList();
  }
  function finishReview(result, graded) {
    if (!result || typeof result.then !== 'function') {
      if (graded) S.revealed = false;
      S.focusMsg = '';
      renderOverlay();
      return;
    }
    S.reviewPending = true;
    S.focusMsg = '正在保存到 IndexedDB…';
    renderOverlay();
    result.then(function (saved) {
      if (saved.ok) {
        if (graded) S.revealed = false;
        S.focusMsg = '已保存到验收 IndexedDB';
      } else S.focusMsg = '保存失败，可重试（' + str(saved.code) + '）';
    }, function () { S.focusMsg = 'IndexedDB 保存失败，可重试'; }).then(function () {
      S.reviewPending = false;
      renderOverlay();
    });
  }
  function onZoneChange(e) {
    var t = e.target;
    if (t && t.getAttribute && t.getAttribute('data-selset') !== null) {
      var id = t.value;
      var s = setById(id);
      selectTopic(id, s ? s.title : '');
    }
  }
  function onZoneClick(e) {
    var t = e.target, a, el;
    /* 单独揭开某个空 */
    el = up(t, 'data-mnr-blank', root);
    if (el) {
      var ans = str(el.getAttribute('data-mnr-blank'));
      if (el.classList && el.classList.toggle) {
        el.classList.toggle('open');
        el.textContent = el.classList.contains('open') ? ans : '【____】';
      }
      return;
    }
    /* 0.7.11：两套背诵来源切换 —— 不清空另一套数据，只换读取口径 */
    el = up(t, 'data-scope', root);
    if (el) {
      var ns = str(el.getAttribute('data-scope') || '');
      if (ns === 'all' || ns === 'wrong') {
        S.scope = ns; S.pickId = ''; S.revealed = false;
        ctx.state.idx = 0;
        savePrefs(); applyFilters(); renderOverlay(); return;
      }
    }
    el = up(t, 'data-tab', root);
    if (el) {
      var tv = str(el.getAttribute('data-tab') || '');
      S.tab = tv === 'analysis' ? 'overview' : tv;   /* 0.7.12 兼容旧页签 */
      savePrefs(); renderOverlay(); return;
    }
    el = up(t, 'data-mode', root);
    if (el) { S.mode = el.getAttribute('data-mode'); S.revealed = false; savePrefs(); renderOverlay(); return; }
    el = up(t, 'data-f', root);
    if (el) { S.filter = el.getAttribute('data-f'); applyFilters(); renderOverlay(); return; }
    el = up(t, 'data-round', root);
    if (el) {
      S.roundSize = Math.max(5, Math.min(100, S.roundSize + num(el.getAttribute('data-round'))));
      savePrefs(); renderOverlay(); return;
    }
    /* 目录层级手动顺序：只写偏好里的展示顺序，不改任何目录 / 学习记录数据 */
    el = up(t, 'data-order-reset', root);
    if (el) { S.order = {}; savePrefs(); renderOverlay(); return; }
    el = up(t, 'data-move', root);
    if (el) {
      moveBranch(str(el.getAttribute('data-path') || ''),
        str(el.getAttribute('data-move') || ''));
      return;
    }
    /* 折叠只切状态，不改章节筛选；必须放在 data-branch 之前，避免冒泡串触发 */
    el = up(t, 'data-fold', root);
    if (el) {
      var fk = str(el.getAttribute('data-fold') || '');
      S.collapsed[fk] = !S.collapsed[fk];
      savePrefs(); renderOverlay(); return;
    }
    el = up(t, 'data-branch', root);
    if (el) { S.branch = str(el.getAttribute('data-branch') || ''); savePrefs(); renderOverlay(); return; }
    el = up(t, 'data-pick', root);
    if (el) {
      var items = allItems(), i = num(el.getAttribute('data-pick'));
      var it = items[i];
      if (it) {
        S.pickId = it.id;
        S.tab = 'study'; S.revealed = false; S.focusMsg = '';
        savePrefs(); renderOverlay();
      }
      return;
    }
    el = up(t, 'data-g', root);
    if (el) {
      var cur = currentItem();
      if (cur && !S.reviewPending) finishReview(ctx.grade(cur, el.getAttribute('data-g')), true);
      return;
    }
    el = up(t, 'data-act', root);
    if (!el) return;
    a = el.getAttribute('data-act');
    /* 0.8.3：点任何其它动作都取消「确认清理」状态，避免误觸执行 */
    if (a !== 'clearcache') S.cacheArmed = false;
    if (a === 'back') {
      /* 0.8.9：内嵌模式下「返回」走同一个切页签出口，不关刷题面板 */
      if (quizHost()) { closePanel(); return; }
      S.zone = 'english'; savePrefs(); render(); ensureTools(); return;
    }
    if (a === 'start') { S.tab = 'study'; S.revealed = false; applyFilters(); savePrefs(); renderOverlay(); return; }
    if (a === 'resync') {
      S.syncMsg = '正在读取…'; renderOverlay();
      refreshCatalog(function (r) {
        ctx.loadCatalog(); ctx.refreshList();
        var cnt = allItems().length;
        if (r && r.rebuilding) S.syncMsg = '正在从 MN 原生后台重建完整目录…';
        else if (r && r.source === 'hub-mirror') S.syncMsg = '已从中枢读取 ' + cnt + ' 个背诵对象';
        else if (r && r.source === 'native') S.syncMsg = '已从 MN 原生读取 ' + cnt + ' 个知识点';
        else S.syncMsg = '已读取本机共享目录 ' + cnt + ' 个背诵对象';
        renderOverlay();
      }, { force: true });
      return;
    }
    /* 0.8.3：清理可重建缓存并自动重读。两段式确认，不用 confirm 弹窗
       （WKWebView 里弹窗可能被宿主拦截），第一次只展示将删什么。 */
    if (a === 'clearcache') {
      if (useL2Catalog()) {
        S.cacheArmed = false;
        S.syncMsg = '目录仍使用本机存储，已保留目录和分片。'; renderOverlay(); return;
      }
      var DB = global.MNDataBoundary;
      if (!DB || !DB.cache) {
        S.syncMsg = '清理缓存不可用：容量管理模块未加载'; renderOverlay(); return;
      }
      if (!S.cacheArmed) {
        S.cacheArmed = true;
        var scan = DB.cache.scan();
        S.syncMsg = '将清理 ' + scan.count + ' 个可重建缓存键，释放约 ' +
          Math.round(scan.chars / 1024) + ' KB；背诵进度 / 错题 / 题库 / 备份 / 设置 / 密钥不会删除。' +
          '再点一次「⚠ 确认清理？」执行。';
        renderOverlay(); return;
      }
      S.cacheArmed = false;
      var cleared = DB.cache.clear();
      S.syncMsg = '已清理 ' + cleared.removed + ' 个缓存键，释放约 ' +
        Math.round(cleared.freed / 1024) + ' KB，正在重新读取完整目录…';
      renderOverlay();
      refreshCatalog(function () {
        ctx.loadCatalog(); ctx.refreshList(); renderOverlay();
      }, { force: true });
      return;
    }
    if (a === 'due') { S.dueOnly = !S.dueOnly; applyFilters(); renderOverlay(); return; }
    if (a === 'more-branch') { S.more = !S.more; savePrefs(); renderOverlay(); return; }
    if (a === 'gtype' || a === 'gbranch') { S.group = a === 'gbranch' ? 'branch' : 'type'; savePrefs(); renderOverlay(); return; }
    if (a === 'reveal') {
      S.revealed = true;
      /* 真机反馈修复：若本条目录只存了预览（rawLen 大于已存 raw），先按原卡 noteid 取全文，
         取回后再重绘，保证「背诵全文 / 划重点」展示完整内容，不依赖落盘的 320 字预览。 */
      var curR = currentItem();
      if (curR && (curR.noteid || isDocumentItem(curR)) && (curR.rawLen || 0) > (curR.raw ? curR.raw.length : 0)) {
        renderOverlay();
        fillRaw(curR, function () {
          if (currentItem() === curR && S.revealed && isDocumentItem(curR)) {
            S.focusMsg = str(curR.raw).length >= num(curR.rawLen) ?
              '已从 MarginNote 读回摘录原文' : '未能核对原生摘录，目前显示预览';
          }
          renderOverlay();
        });
        return;
      }
      renderOverlay(); return;
    }
    if (a === 'skip') { ctx.state.idx++; S.revealed = false; S.focusMsg = ''; renderOverlay(); return; }
    if (a === 'reset') { ctx.state.idx = 0; S.revealed = false; renderOverlay(); return; }
    if (a === 'pin') {
      var ci = currentItem();
      if (ci && !S.reviewPending) finishReview(ctx.pinRecite(ci), false);
      return;
    }
    if (a === 'focus') {
      var f = currentItem();
      if (!f || !f.noteid) { S.focusMsg = '这条没有关联原卡'; renderOverlay(); return; }
      S.focusMsg = '正在定位…'; renderOverlay();
      var b = ctx.bus();
      var fp = b && b.focusCard ? b.focusCard({
        noteid: f.noteid,
        topicid: f.topicid || S.topicid || (ctx.catalog() && ctx.catalog().topicid) || ''
      }) : null;
      if (!fp || typeof fp.then !== 'function') {
        S.focusMsg = '定位接口不可用'; renderOverlay(); return;
      }
      fp.then(function (r) {
        S.focusMsg = (r && r.note) || (r && r.ok ? '已发送定位请求' : '定位失败');
        renderOverlay();
      }).catch(function (err) {
        S.focusMsg = '定位异常：' + str(err && err.message || err); renderOverlay();
      });
      return;
    }
  }

  /* 0.8.9：刷题顶部「背诵」页签是主入口；这里保留程序化打开能力（跨面板
     消息 / 旧入口 / 回归）。点得到页签就交给 showView，点不到再降级翻转 S.open。 */
  function openKnowledge() {
    if (quizHost()) {
      S.zone = 'knowledge';
      if (clickTab('recite')) return;
      S.open = true;
      render(); ensureTools();
      return;
    }
    S.zone = 'knowledge'; savePrefs(); render(); ensureTools();
  }
  /* A 方案单侧栏：showView() 是「当前是哪一个页签」的唯一事实来源。
     这里只把结果写成一个宿主 html 视觉属性，供刷题 UI 增强模块切换
     单侧栏；分区绝不反向去改刷题的 .tab.on / .hidden，避免两套状态打架。
     只在 EMBEDDED 生效，旧背诵助手覆盖层与中枢宿主不受影响。 */
  function syncPageFlag(name) {
    if (!EMBEDDED || !doc || !doc.documentElement) return;
    var page = (name === 'recite') ? 'recite' : (name === 'quiz' ? 'quiz' : 'other');
    try {
      var r = doc.documentElement;
      if (r.getAttribute && r.getAttribute('data-mn-page') !== page) {
        r.setAttribute('data-mn-page', page);
      }
    } catch (e) {}
  }

  /* 刷题 showView(name) 的回调：唯一把「当前是哪一个页签」同步进 S.open 的入口。
     页签属性同步放在 S.open 早退之前，保证每次 showView 都刷新，不会因为
     S.open 已经等于目标值而漏写（这正是上一版目录没切换的原因之一）。 */
  function onView(name) {
    if (!quizHost()) return;
    syncPageFlag(name);
    var want = (name === 'recite');
    if (S.open === want) return;
    S.open = want;
    render();
    if (want && ctx.refreshReviewTrial) ctx.refreshReviewTrial();
    if (want) ensureTools();
  }

  /* ------------------------------------------------------------ 安装 */
  function install(c) {
    ctx = c; doc = c.doc; R = c.R;
    QUIZ_HOST = !!(c && c.ids && str(c.ids.self) === QUIZ_ID);
    if (!doc || !doc.createElement || !doc.body) throw new Error('NO_DOM');
    loadPrefs();
    injectStyle();
    buildOverlay();
    /* 0.8.9：若刷题在分区安装前就切到了「背诵」页签（例如面板恢复），补一次
       初始同步；默认页签是分析，绝大多数情况下这里不会改 S.open。 */
    if (quizHost()) {
      try {
        var on = doc.querySelector ? doc.querySelector('.tab.on') : null;
        var v0 = on && on.getAttribute ? on.getAttribute('data-view') : '';
        if (v0 === 'recite') S.open = true;
        syncPageFlag(v0);   /* 面板恢复到背诵页时，初始也把单侧栏开关对齐 */
      } catch (e) {}
    }
    loadSets();
    applyFilters();
    render();   /* 刷题下 render() 自行收起工具条 / 设置面板，不留常驻悬浮条 */
    /* 旧背诵助手的 React 重绘会冲掉悬浮条，需要自愈定时器；刷题入口由顶部
       原生页签提供，收起时不反复动 body。 */
    if (!quizHost()) {
      try { global.setInterval(function () { ensureTools(); }, 1600); } catch (e) {}
    }
    var api = {
      render: render, root: root, state: S, version: ZONE_VER,
      quizHost: quizHost, embedded: embedded, onView: onView,
      selectTopic: selectTopic,
      open: openKnowledge, openKnowledge: openKnowledge,
      close: closePanel, isOpen: visible,
      /* 0.7.11 便于回归 / 跨面板读取：两套来源可切换，计数常显 */
      setScope: function (v) {
        S.scope = v === 'wrong' ? 'wrong' : 'all';
        ctx.state.idx = 0; savePrefs(); applyFilters(); renderOverlay();
      },
      scopeCounts: scopeCounts,
      computeStats: computeStats
    };
    /* 刷题内联 showView() 通过 window.MNZone.inst.onView(name) 通知分区。
       这是构建期显式登记的一处补丁，模块缺席时刷题侧有 try/catch 兜底。 */
    try { if (global.MNZone) global.MNZone.inst = api; } catch (e) {}
    return api;
  }

  global.MNZone = { version: ZONE_VER, install: install };
})(typeof window !== 'undefined' ? window : this);
