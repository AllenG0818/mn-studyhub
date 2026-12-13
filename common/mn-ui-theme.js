/* ============================================================
   MN UI 0.8.0 · 第六阶段第 6 步：背诵助手主题落 DOM（只读桥接）
   ------------------------------------------------------------
   问题：0.7.12 的背诵助手业务脚本把宿主 `mn.theme` 读进 React 的
   `theme` state，但从未把主题写到 DOM；样式表里 `.app.theme-dark`
   因此永不命中，深色实际不生效。
   本脚本不修改那段业务 JS（用户硬约束「最终效果不能影响其功能性」），
   只把**同一个宿主值**同步到 <html data-theme>，让 mn-ui-tokens.css
   的深浅色板与 mn-ui-vocab.css 的变量别名重映射接管视觉。

   功能性保护：
   · 除 `data-theme` 外不写任何属性、不写 DOM 内容、不增删节点；
   · 不注册 capture 拦截、不截断或改写任何事件；
   · 不读写本地存储、不发网络请求、不碰业务数据；
   · 不覆盖任何全局变量、不引入 DOM 观察器，只在 load / 可见性变化 /
     冒泡阶段点击后做一次读取与同步。
   ============================================================ */
(function () {
  'use strict';
  var root = document.documentElement;

  function hostTheme() {
    try {
      var m = window.mn;
      if (m && (m.theme === 'dark' || m.theme === 'light')) return m.theme;
    } catch (e) { /* 宿主未注入时忽略 */ }
    return null;
  }

  /* 业务若在某天自行写了主题类，以它为准，避免两套主题打架 */
  function appTheme() {
    var app = document.querySelector('#root .app');
    if (!app) return null;
    if (app.classList.contains('theme-dark')) return 'dark';
    if (app.classList.contains('theme-light')) return 'light';
    return null;
  }

  /* 首次默认：没有宿主主题、业务也没写类时，尊重系统深浅色偏好 */
  function systemTheme() {
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) return 'light';
    } catch (e) { /* 老 WebView 忽略 */ }
    return null;
  }

  function sync() {
    var v = hostTheme() || appTheme() || systemTheme();
    if (v && root.getAttribute('data-theme') !== v) root.setAttribute('data-theme', v);
  }

  function init() {
    sync();
    document.addEventListener('visibilitychange', sync);
    document.addEventListener('click', function () { setTimeout(sync, 0); });
    /* 业务首屏是 React 异步挂载，挂载后补一次同步；不观察 DOM、不轮询 */
    setTimeout(sync, 300);
    setTimeout(sync, 1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
