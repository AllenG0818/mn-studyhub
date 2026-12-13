/* ============================================================
   IndexedDB 真机可行性探针 (路径 B 验证)
   用途：确认 mnpanel://panel WKWebView 环境下 IndexedDB 的
         可用性、配额上限、持久性、跨面板共享。

   运行方式（选一）：
   A) macOS MarginNote：
      Safari → 开发 → 显示 Web 检查器 → 选中 MarginNote 面板 WebView
      → Console 标签页 → 粘贴本文件全部内容 → 回车
   B) iPhone/iPad 连接 Mac：
      Safari → 开发 → [设备名] → MarginNote → 选面板 WebView
      → Console → 粘贴并运行
   C) 集成进背诵助手面板（下一版做）：
      把本脚本内容加入 mn-storage-probe.js 模块，构建后导入

   结果写进 localStorage['mnhub.probe.idb']，可反复刷新读取；
   控制台同时打印结果对象。
   ============================================================ */

(function() {
  'use strict';
  var results = {
    _ts: new Date().toISOString(),
    _origin: location.origin || location.protocol,
    _href: (location.href || '').slice(0, 120),
    ua: (navigator.userAgent || '').slice(0, 200),
  };

  function log(k, v) { results[k] = v; console.log('[probe]', k, '=', v); }
  function ms(t0) { return Math.round(performance.now() - t0); }

  /* ---- 1) 存在性检查 ---- */
  log('hasIndexedDB', typeof indexedDB !== 'undefined');
  log('hasLocalStorage', typeof localStorage !== 'undefined');
  log('lsUsageBytes', (function() {
    try {
      var n = 0;
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        n += (localStorage.getItem(k) || '').length + k.length;
      }
      return n;
    } catch (e) { return -1; }
  })());

  /* Storage Estimate API（如有） */
  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then(function(est) {
      log('storageEstimate', { quota: est.quota, usage: est.usage });
      save();
    }).catch(function() { log('storageEstimate', 'N/A'); });
  } else {
    log('storageEstimate', 'N/A');
  }

  if (!results.hasIndexedDB) {
    log('_conclusion', 'FAIL: indexedDB 不存在于当前 JS 环境，路径 B 不可行');
    save();
    console.log('[probe] FULL RESULT:', results);
    return;
  }

  /* ---- 2) 打开数据库 ---- */
  var DB_NAME = 'mnhub.idb.probe';
  var STORE = 'catalog';
  var openT0 = performance.now();

  var openReq = indexedDB.open(DB_NAME, 1);
  openReq.onupgradeneeded = function(e) {
    var db = e.target.result;
    if (!db.objectStoreNames.contains(STORE)) {
      db.createObjectStore(STORE, { keyPath: 'key' });
    }
  };
  openReq.onerror = function(e) {
    log('dbOpenError', String(e.target.error && e.target.error.name || e));
    log('_conclusion', 'FAIL: 无法打开 IndexedDB: ' + results.dbOpenError);
    save();
  };
  openReq.onsuccess = function(e) {
    var db = e.target.result;
    log('dbOpenMs', ms(openT0));
    log('dbVersion', db.version);
    log('dbObjectStores', Array.from(db.objectStoreNames));

    /* 持久性检查：上一轮探针留下的标记 */
    var readTx = db.transaction(STORE, 'readonly');
    var prevMarker = null;
    readTx.objectStore(STORE).get('_marker').onsuccess = function(ev) {
      prevMarker = ev.target.result;
    };
    readTx.oncomplete = function() {
      if (prevMarker) {
        log('persistence', 'PASS (marker from ' + prevMarker.ts + ')');
      } else {
        log('persistence', 'FIRST_RUN (下一轮再验)');
      }
    };

    /* 逐级写入测试 */
    var sizes = [
      { label: '1KB', bytes: 1024 },
      { label: '1MB', bytes: 1024 * 1024 },
      { label: '5MB', bytes: 5 * 1024 * 1024 },
      { label: '10MB', bytes: 10 * 1024 * 1024 },
      { label: '20MB', bytes: 20 * 1024 * 1024 },
      { label: '50MB', bytes: 50 * 1024 * 1024 },
    ];
    var sizeIdx = 0;

    function tryWrite() {
      if (sizeIdx >= sizes.length) { finish(); return; }
      var sz = sizes[sizeIdx];
      var blob = new Array(Math.ceil(sz.bytes / 10)).join('x').slice(0, sz.bytes);
      var rec = { key: 'size_' + sz.label, data: blob, ts: new Date().toISOString() };
      var t0 = performance.now();
      var tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(rec);
      tx.oncomplete = function() {
        log('write_' + sz.label + '_Ms', ms(t0));
        log('write_' + sz.label + '_result', 'OK');
        sizeIdx++;
        tryWrite();
      };
      tx.onerror = function(e) {
        var errName = e.target.error && e.target.error.name || 'unknown';
        var errMsg = e.target.error && e.target.error.message || '';
        log('write_' + sz.label + '_result', 'FAIL: ' + errName);
        log('write_' + sz.label + '_error', errMsg.slice(0, 200));
        sizeIdx++;
        tryWrite();
      };
      tx.onabort = function(e) {
        log('write_' + sz.label + '_result', 'ABORT: ' + (e.target.error ? e.target.error.name : 'abort'));
        sizeIdx++;
        tryWrite();
      };
    }
    tryWrite();

    function finish() {
      /* 写持久性标记 */
      var markerTx = db.transaction(STORE, 'readwrite');
      markerTx.objectStore(STORE).put({ key: '_marker', ts: new Date().toISOString() });
      markerTx.oncomplete = function() {
        log('_markerWritten', new Date().toISOString());
        save();
      };

      /* 5) 容量结论 */
      var lastOk = null;
      var firstFail = null;
      for (var i = 0; i < sizes.length; i++) {
        var r = results['write_' + sizes[i].label + '_result'];
        if (r === 'OK') lastOk = sizes[i].label;
        else if (!firstFail && r && r !== 'OK') firstFail = sizes[i].label;
      }
      log('_lastOkWrite', lastOk);
      log('_firstFailWrite', firstFail);
      if (lastOk && parseInt(lastOk) >= 20) {
        log('_conclusion', 'PASS: IndexedDB 可用，容量 ≥ ' + lastOk + '，远超 5MB localStorage');
      } else if (lastOk && parseInt(lastOk) >= 5) {
        log('_conclusion', 'PARTIAL: IndexedDB 可用，容量 ' + lastOk + '，与 localStorage 相当');
      } else {
        log('_conclusion', 'FAIL: IndexedDB 容量不足 (' + lastOk + ')');
      }
      save();
    }
  };

  /* ---- 写入 localStorage 便于回读 ---- */
  function save() {
    try {
      localStorage.setItem('mnhub.probe.idb', JSON.stringify(results));
    } catch (e) {}
  }

  save();
  console.log('[probe] 初始化完成，写入测试进行中…');
  console.log('[probe] 完成后运行: JSON.parse(localStorage.getItem("mnhub.probe.idb")) 查看全部结果');
})();