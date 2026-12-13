/* ============================================================
   mn-idb-probe.js — 背诵助手内置 IndexedDB 真机探针（临时诊断）

   用途：确认 mnpanel://panel WKWebView 环境下 IndexedDB 的
         可用性、容量上限、持久性。结果渲染进背诵助手面板，
         并存 localStorage['mnhub.probe.idb'] 供跨会话核对。

   纯新增、自包含、零外部网络地址；不触碰任何业务数据 /
   业务 HTML / 内联 JS；可逆摘除后行为与基线一致。

   这是真机诊断模块，不是交付能力。探针跑完后可整体移除。
   ============================================================ */

(function () {
  'use strict';
  /* 防御性降级：Node VM / 无 DOM / 无 window 环境（测试、语法检查）不执行。
     只有真实 WKWebView 面板才有 document / window / navigator / indexedDB。 */
  if (typeof document === 'undefined' || typeof window === 'undefined' ||
      typeof navigator === 'undefined' || !document.addEventListener) return;
  var R = { _ts: new Date().toISOString() };

  function log(k, v) { R[k] = v; }

  function save() {
    try { window.localStorage.setItem('mnhub.probe.idb', JSON.stringify(R)); } catch (e) {}
  }

  /* ---- 渲染：找到背诵助手 shadowRoot 就挂进去，否则挂 body 顶部 ---- */
  function render() {
    try {
      var doc = document, body = doc.body;
      if (!body) return;
      var existing = doc.getElementById('mn-idb-probe-card');
      if (existing) existing.parentNode.removeChild(existing);
      var card = doc.createElement('div');
      card.id = 'mn-idb-probe-card';
      card.setAttribute('data-mn-idb-probe', '1');
      /* 关键：z-index 必须高于背诵助手宿主(2147483200)，且 fixed 挂 body 最外层，
         否则会被 mn-study-zone 的 #mnz-host(inset:0, pointer-events:none) 覆盖而不可见。 */
      card.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483600;' +
        'margin:0;padding:10px 14px;' +
        'border-bottom:2px solid rgba(80,120,200,.55);' +
        'background:rgba(248,251,255,.99);color:#1c2733;' +
        'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;' +
        'max-height:46vh;overflow:auto;white-space:pre-wrap;word-break:break-all;' +
        'box-shadow:0 4px 18px rgba(20,40,80,.18);';
      var closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.setAttribute('data-mn-idb-close', '1');
      closeBtn.textContent = '× 关闭';
      closeBtn.style.cssText = 'position:absolute;top:6px;right:8px;cursor:pointer;' +
        'border:1px solid rgba(80,120,200,.4);border-radius:4px;background:#fff;' +
        'color:#2b6cb0;font:11px/1 -apple-system,sans-serif;padding:3px 7px;';
      closeBtn.onclick = function () { if (card.parentNode) card.parentNode.removeChild(card); };
      var title = doc.createElement('div');
      title.textContent = '【IndexedDB 探针】';
      title.style.cssText = 'font-weight:700;color:#2b6cb0;margin-bottom:4px;';
      var pre = doc.createElement('div');
      pre.textContent = JSON.stringify(R, null, 1);
      card.appendChild(closeBtn);
      card.appendChild(title);
      card.appendChild(pre);
      /* 直接挂 body 最外层，绝不进 shadowRoot，避免被宿主/主界面遮挡 */
      body.appendChild(card);
    } catch (e) {}
  }

  /* ---- 逐级写入测试 ---- */
  function run() {
    if (typeof indexedDB === 'undefined') {
      log('hasIndexedDB', false);
      log('_conclusion', 'FAIL: indexedDB 不存在，路径 B 不可行');
      save(); render();
      return;
    }
    log('hasIndexedDB', true);
    log('origin', (location.origin || location.protocol || '').slice(0, 80));
    log('href', (location.href || '').slice(0, 120));
    log('ua', (navigator.userAgent || '').slice(0, 180));

    var DB = 'mnhub.idb.probe', STORE = 'catalog', t0 = performance.now();
    var openReq = indexedDB.open(DB, 1);
    openReq.onupgradeneeded = function (e) {
      var db = e.target.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    openReq.onerror = function (e) {
      log('dbOpenMs', Math.round(performance.now() - t0));
      log('dbOpenError', String((e.target && e.target.error && e.target.error.name) || 'unknown'));
      log('_conclusion', 'FAIL: 无法打开 IndexedDB: ' + R.dbOpenError);
      save(); render();
    };
    openReq.onsuccess = function (e) {
      var db = e.target.result;
      log('dbOpenMs', Math.round(performance.now() - t0));
      log('dbVersion', db.version);
      var stores = [];
      try { for (var i = 0; i < db.objectStoreNames.length; i++) stores.push(db.objectStoreNames[i]); } catch (e2) {}
      log('dbObjectStores', stores.join(','));

      /* 持久性：读上一轮 marker */
      var prev = null;
      var rtx = db.transaction(STORE, 'readonly');
      rtx.objectStore(STORE).get('_marker').onsuccess = function (ev) { prev = ev.target.result; };
      rtx.oncomplete = function () {
        if (prev) log('persistence', 'PASS(prev=' + prev.ts + ')');
        else log('persistence', 'FIRST_RUN');
        writeLoop(db, 0);
      };

      function writeLoop(db, idx) {
        var sizes = [1024, 1048576, 5242880, 10485760, 20971520, 52428800];
        var labels = ['1KB', '1MB', '5MB', '10MB', '20MB', '50MB'];
        if (idx >= sizes.length) { finish(db); return; }
        var blob = new Array(Math.ceil(sizes[idx] / 10)).join('x').slice(0, sizes[idx]);
        var wt0 = performance.now();
        var tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put({ key: 'size_' + labels[idx], data: blob, ts: new Date().toISOString() });
        tx.oncomplete = function () {
          log('write_' + labels[idx] + '_ms', Math.round(performance.now() - wt0));
          log('write_' + labels[idx] + '_result', 'OK');
          writeLoop(db, idx + 1);
        };
        tx.onerror = function (e) {
          var en = (e.target && e.target.error && e.target.error.name) || 'unknown';
          log('write_' + labels[idx] + '_result', 'FAIL:' + en);
          writeLoop(db, idx + 1);
        };
        tx.onabort = function (e) {
          log('write_' + labels[idx] + '_result', 'ABORT');
          writeLoop(db, idx + 1);
        };
      }

      function finish(db) {
        try {
          var mtx = db.transaction(STORE, 'readwrite');
          mtx.objectStore(STORE).put({ key: '_marker', ts: new Date().toISOString() });
        } catch (e) {}
        var lastOk = null, firstFail = null;
        var labels = ['1KB', '1MB', '5MB', '10MB', '20MB', '50MB'];
        for (var i = 0; i < labels.length; i++) {
          var r = R['write_' + labels[i] + '_result'];
          if (r === 'OK') lastOk = labels[i];
          else if (!firstFail && r && r !== 'OK') firstFail = labels[i];
        }
        log('_lastOkWrite', lastOk);
        log('_firstFailWrite', firstFail);
        var num = parseInt(lastOk || '0', 10);
        if (num >= 20) log('_conclusion', 'PASS: IndexedDB 可用，容量≥' + lastOk + '，远超5MB');
        else if (num >= 5) log('_conclusion', 'PARTIAL: IndexedDB 可用，容量' + lastOk + '，约等5MB');
        else log('_conclusion', 'FAIL: IndexedDB 容量不足(' + lastOk + ')');
        save(); render();
      }
    };
  }

  try {
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(function (est) {
        log('storageQuota', est.quota); log('storageUsage', est.usage);
      }).catch(function () { log('storageEstimate', 'N/A'); });
    } else {
      log('storageEstimate', 'N/A');
    }
  } catch (e) { log('storageEstimate', 'N/A'); }

  /* 面板可能晚于本脚本加载，等 DOM ready 再跑 */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
})();
