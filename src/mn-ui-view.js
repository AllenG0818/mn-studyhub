/* ============================================================
   MN UI 0.8.0 · 第六阶段第一步：视觉作用域同步（只读，零业务侵入）
   ------------------------------------------------------------
   唯一职责：把当前 tab 写到 <html data-mn-view="…">，供 mn-ui-home.css
   限定第一步样式只在「学习中枢首页」生效，切到其它页面立即恢复 0.7.12 原样。

   功能性保护（用户要求「最终效果不能影响其功能性」）：
   · 不修改任何业务 JS、DOM 内容、文本、id / class / data-act / title；
   · 不注册 capture 拦截、不调用 preventDefault / stopPropagation；
   · 不覆盖任何全局变量、不读写 localStorage、不发起网络请求；
   · 除 data-mn-view 外不写任何属性；MutationObserver 不可用时退化为
     冒泡阶段的点击后同步（仍然只是读取，不干预事件）。
   ============================================================ */
(function () {
  'use strict';
  var root = document.documentElement;

  function currentView() {
    var tabs = document.getElementById('tabs');
    var on = tabs ? tabs.querySelector('button.on[data-tab]') : null;
    /* 第六阶段第二步：刷题 / 背诵助手没有 #tabs，不能默认成 dashboard，
       否则会误命中首页与三栏样式。缺 #tabs 一律视为「其它页面」。 */
    return on ? on.getAttribute('data-tab') : 'other';
  }

  function sync() {
    var v = currentView();
    if (root.getAttribute('data-mn-view') !== v) root.setAttribute('data-mn-view', v);
  }

  function closestTab(node) {
    while (node && node !== document) {
      if (node.getAttribute && node.getAttribute('data-act') === 'tab') return node;
      node = node.parentNode;
    }
    return null;
  }

  function init() {
    sync();
    var tabs = document.getElementById('tabs');
    if (tabs && typeof window.MutationObserver === 'function') {
      new MutationObserver(sync).observe(tabs, {
        subtree: true, attributes: true, attributeFilter: ['class']
      });
    }
    /* 兼容没有 MutationObserver 的 WebView；冒泡阶段读取，不截断事件 */
    document.addEventListener('click', function (e) {
      if (closestTab(e.target)) setTimeout(sync, 0);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
