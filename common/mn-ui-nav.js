/* ============================================================
   MN UI 0.8.0 · 第六阶段第二步：导航 / 右栏只读脚本（零业务侵入）
   ------------------------------------------------------------
   四项设计决策对应的职责：
   1. 收纳清单：高频常显不动；低频按钮只打「视觉分组」标记 data-mn-tier，
      不移动、不折叠、不删除任何一个既有入口。
   2. A 零侵入：只接管现有节点并补视觉 / 无障碍属性；不移动按钮、
      不改事件绑定与业务逻辑；不引入 DOM 观察器、不做 DOM 重新包装。
      业务 renderSide() 重绘后，用「冒泡阶段点击后延迟重扫」补齐新按钮
      的说明属性（只读补属性，不包裹、不重建节点）。
   3. 860 图标化：给既有按钮补 title / aria-label / data-mn-tip，
      与 mn-ui-nav.css 的 60px 图标列和悬停提示配合，文字始终留在 DOM。
   4. 右栏数据：只呈现当前视图与标签；读不到显示精简空态。
      不计算 / 不编造统计数字，不读写任何业务数据、存储或同步逻辑。

   绝对不做（可自动扫描）：
   · 不写 data-act / id / class / 按钮文本，不写业务 DOM（#main / #side 内容）；
   · 不注册 capture、不调用 preventDefault / stopPropagation；
   · 不覆盖全局变量、不读写 localStorage、不发网络请求、不改窗口尺寸；
   · 不读写 Star-Relay 任何消息 / 存储键，不参与通信协议；
   · 除下列属性外不写任何既有节点属性：title / aria-label /
     data-mn-tip / data-mn-tier（均为视觉与无障碍说明）。
   ============================================================ */
(function () {
  'use strict';
  var root = document.documentElement;
  /* 真机反馈修复：开发期说明文字会整片显示在面板上，这里改为极简空态。 */
  var EMPTY = '暂无内容';
  var LOW = { 'win-open-settings': true, 'tutorial': true };

  function label(el) {
    if (!el) return '';
    var t = (el.textContent || '').trim();
    return t || el.getAttribute('aria-label') || el.getAttribute('title') || '';
  }

  function setText(id, value) {
    var el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  /* ---- 决策 2 / 3：既有节点只补视觉与无障碍说明 ---- */
  function syncA11y() {
    var nodes = document.querySelectorAll('#side button[data-act], #tabs button[data-tab]');
    for (var i = 0; i < nodes.length; i++) {
      var b = nodes[i], text = label(b);
      if (!text) continue;
      if (!b.getAttribute('title')) b.setAttribute('title', text);
      if (!b.getAttribute('aria-label')) b.setAttribute('aria-label', text);
      if (!b.getAttribute('data-mn-tip')) b.setAttribute('data-mn-tip', text);
      if (!b.getAttribute('data-mn-tier')) {
        b.setAttribute('data-mn-tier', LOW[b.getAttribute('data-act')] ? 'low' : 'high');
      }
    }
  }

  /* ---- 三栏 / 抽屉自适应：不改动任何既有容器 ---- */
  function initLayout() {
    var grid = document.querySelector('.body-grid');
    var tabs = document.getElementById('tabs');
    if (!grid || !tabs) {
      root.setAttribute('data-mn-layout', 'drawer');
      if (root.getAttribute('data-mn-ctx') === null) {
        root.setAttribute('data-mn-ctx', 'off');   /* 抽屉默认不出现 */
      }
    } else if (root.getAttribute('data-mn-ctx') === null) {
      root.setAttribute('data-mn-ctx', 'on');
    }
  }

  /* ---- 决策 4：只读镜像 + 精简空态 ---- */
  function mirror() {
    var ctx = document.getElementById('mn-ctx');
    if (!ctx) return;
    var on = document.querySelector('#tabs button.on[data-tab]');
    setText('mn-mirror-view', label(on) || EMPTY);

    var heads = document.querySelectorAll('#main h3, #main .today-head .tt, #main .card h3');
    var names = [];
    for (var i = 0; i < heads.length && names.length < 3; i++) {
      var t = label(heads[i]);
      if (t && names.indexOf(t) < 0) names.push(t);
    }
    setText('mn-mirror-blocks', names.length ? names.join(' / ') : EMPTY);

    var box = document.getElementById('mn-mirror-chips');
    if (box) {
      while (box.firstChild) box.removeChild(box.firstChild);
      var tabs = document.querySelectorAll('#tabs button[data-tab]');
      var providers = document.querySelectorAll('.side-provider .sp-n');
      var src = tabs.length ? tabs : providers;
      var n = Math.min(3, src.length);
      for (var j = 0; j < n; j++) {
        var chip = document.createElement('span');
        chip.className = 'mn-chip' + (j === 0 ? ' is-accent' : '');
        chip.textContent = label(src[j]);
        box.appendChild(chip);
      }
      if (!n) {
        var empty = document.createElement('span');
        empty.className = 'mn-empty-mini';
        empty.textContent = EMPTY;
        box.appendChild(empty);
      }
    }
    /* 次要信息 3 块在注入的 HTML 里是固定空状态：
       不读取业务数据、不计算任何数值，数据中心完成后再接真实上下文。 */
  }

  /* ---- 新增节点的开关 / 折叠：只改新增节点自身属性 ---- */
  function bindUi() {
    document.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target : null;
      if (el && el.closest) {
        var toggle = el.closest('[data-mn-toggle]');
        if (toggle) {
          var v = toggle.getAttribute('data-mn-toggle');
          if (v === 'ctx-on') root.setAttribute('data-mn-ctx', 'on');
          else if (v === 'ctx-off') root.setAttribute('data-mn-ctx', 'off');
        }
        var fold = el.closest('[data-mn-fold]');
        if (fold) {
          var key = fold.getAttribute('data-mn-fold');
          var box = document.getElementById('mn-fold-' + key);
          var open = fold.getAttribute('aria-expanded') !== 'true';
          fold.setAttribute('aria-expanded', open ? 'true' : 'false');
          if (box) box.hidden = !open;
        }
      }
      /* 冒泡阶段只读重扫：不拦截、不截断任何基线事件 */
      setTimeout(syncA11y, 0);
      setTimeout(mirror, 0);
    });
  }

  function init() {
    initLayout();
    syncA11y();
    mirror();
    bindUi();
    /* 业务首屏渲染晚于本脚本时，补两次只读同步（不使用 DOM 观察器） */
    setTimeout(function () { syncA11y(); mirror(); }, 0);
    window.addEventListener('load', function () { syncA11y(); mirror(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
