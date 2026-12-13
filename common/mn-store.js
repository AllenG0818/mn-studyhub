/* MNStore 1.0.0 · 0.9.0 阶段 1：统一 IndexedDB 存储 API 层
 * ==========================================================================
 * 唯一主源码，三个插件产物逐字节一致（不含任何身份常量，构建期无需注入）。
 * 只提供能力，不接业务：本阶段不读写任何业务数据、不删除旧代码、不替换
 * 现有 localStorage 后端、不改 Star-Relay、不碰冻结内联 JS、不清理旧键。
 *
 * 设计依据：
 *   · 报告 23 §5.1 Object Store 划分 / §5.2 17 个 Promise API / §6 异步化影响面
 *   · 报告 26 真机验收：三插件共享同一个 IndexedDB 已确认（阶段 0 门禁 PASS），
 *     但 persisted=false —— 必须保留「读失败显式报错 + 旧 localStorage 回退」，
 *     open() 遇到 onblocked 明确返回 VERSION_BLOCKED，不静默等待。
 *   · 命名空间：数据库 mnhub.study.v1 独立，绝不落在通信键前缀下，避免被
 *     总线按前缀清理的例程误删。本模块不写任何 localStorage 键。
 *
 * 统一返回结构：Promise<{ ok, data, error, meta }>
 *   error = { code, message, name }
 *   meta  = { store, count, tookMs, txId, ... }
 *   读取失败一律 ok:false 并带错误，绝不静默降级成空数组或空值。
 *   「记录不存在」是正常结果，返回 ok:true 且 data:null。
 *
 * 迁移边界：migrate() 只做数据库结构版本升级；旧 localStorage 数据搬迁是
 * 独立模块 mn-store-migrate.js 的职责，本模块明确拒绝传入存储键映射。
 *
 * 加载期不做任何 IO：只把 MNStore 挂到全局，open() 由调用方显式触发，
 * 因此在没有 IndexedDB 的环境里加载本文件也不会抛错。
 */
(function (global) {
  'use strict';

  var DB_NAME = 'mnhub.study.v1';
  var DB_VERSION = 1;
  var MODULE_VER = '1.0.0';
  var MAX_PAGE = 500;
  var DEFAULT_BATCH = 200;
  var MAX_BATCH = 2000;

  /* keyPath / 索引来自报告 23 §5.1；字段级确认留待第二阶段。 */
  var SCHEMA = [
    { name: 'meta',      keyPath: 'key',    indexes: [] },
    { name: 'catalog',   keyPath: 'id',     indexes: [
      { name: 'byType', key: 'type' }, { name: 'byTopic', key: 'topic' },
      { name: 'byNoteid', key: 'noteid' }, { name: 'byScore', key: 'score' },
      { name: 'byUpdated', key: 'updatedAt' } ] },
    { name: 'mastery',   keyPath: 'itemId', indexes: [
      { name: 'byGrade', key: 'grade' }, { name: 'byUpdated', key: 'updatedAt' } ] },
    { name: 'quiz',      keyPath: 'id',     indexes: [
      { name: 'bySource', key: 'source' }, { name: 'byTag', key: 'tag' } ] },
    { name: 'attempts',  keyPath: 'id',     indexes: [
      { name: 'byQuestion', key: 'questionId' }, { name: 'byAt', key: 'at' } ] },
    { name: 'wrongbook', keyPath: 'id',     indexes: [
      { name: 'byNoteid', key: 'noteid' }, { name: 'byAt', key: 'at' } ] },
    { name: 'recite',    keyPath: 'itemId', indexes: [
      { name: 'byDue', key: 'due' }, { name: 'byUpdated', key: 'updatedAt' } ] },
    { name: 'vocab',     keyPath: 'wordId', indexes: [
      { name: 'byDue', key: 'due' }, { name: 'byDeck', key: 'deck' } ] },
    { name: 'docs',      keyPath: 'id',     indexes: [
      { name: 'byUpdated', key: 'updatedAt' }, { name: 'byDeleted', key: 'deletedAt' } ] },
    { name: 'pins',      keyPath: 'id',     indexes: [
      { name: 'byUpdated', key: 'updatedAt' }, { name: 'byDeleted', key: 'deletedAt' } ] },
    { name: 'vault',     keyPath: 'id',     indexes: [
      { name: 'byUpdated', key: 'updatedAt' }, { name: 'byDeleted', key: 'deletedAt' } ] },
    { name: 'journal',   keyPath: 'id',     indexes: [
      { name: 'byUpdated', key: 'updatedAt' }, { name: 'byDeleted', key: 'deletedAt' } ] },
    { name: 'tasks',     keyPath: 'id',     indexes: [
      { name: 'byUpdated', key: 'updatedAt' }, { name: 'byDeleted', key: 'deletedAt' } ] },
    { name: 'focus',     keyPath: 'id',     indexes: [
      { name: 'byUpdated', key: 'updatedAt' }, { name: 'byDeleted', key: 'deletedAt' } ] },
    { name: 'cache',     keyPath: 'key',    indexes: [] }
  ];

  var db = null;
  var opening = null;
  var closed = false;
  var inflight = {};
  var txSeq = 0;
  var lastUpgrade = null;

  /* ---------------------------------------------------------------- 工具 */
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function nowMs() { try { return Date.now(); } catch (e) { return +new Date(); } }
  function isArray(v) { return Object.prototype.toString.call(v) === '[object Array]'; }
  function clone(v) {
    if (v === undefined) return undefined;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }
  function idb() { return global.indexedDB || null; }
  function krange() { return global.IDBKeyRange || null; }

  function digest(v) {
    var s;
    try { s = (v === undefined) ? 'undefined' : JSON.stringify(v); }
    catch (e) { s = String(v); }
    if (s === undefined) s = 'undefined';
    var h = 2166136261, i;
    for (i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h * 16777619) >>> 0;
    }
    return (h >>> 0).toString(16);
  }

  function blankMeta(extra) {
    var m = { store: null, count: 0, tookMs: 0, txId: null }, k;
    if (extra) for (k in extra) if (has(extra, k)) m[k] = extra[k];
    return m;
  }
  function metaFor(store, count, started, txId, extra) {
    var m = blankMeta(extra);
    m.store = store || null;
    m.count = count || 0;
    m.tookMs = nowMs() - started;
    m.txId = txId || null;
    return m;
  }
  function fail(code, message, name, meta) {
    return { ok: false, data: null,
      error: { code: code, message: message, name: name || code },
      meta: meta || blankMeta() };
  }
  function succeed(data, meta) {
    return { ok: true, data: data, error: null, meta: meta || blankMeta() };
  }
  function failP(code, message, name, meta) {
    return Promise.resolve(fail(code, message, name, meta));
  }
  function nextTx(label) {
    txSeq++;
    return 'tx-' + label + '-' + txSeq + '-' + nowMs();
  }
  function storeNames() {
    var out = [], i;
    for (i = 0; i < SCHEMA.length; i++) out.push(SCHEMA[i].name);
    return out;
  }
  function schemaOf(name) {
    var i;
    for (i = 0; i < SCHEMA.length; i++) if (SCHEMA[i].name === name) return SCHEMA[i];
    return null;
  }
  function batchSize(v) {
    var n = Number(v) || DEFAULT_BATCH;
    if (n < 1) n = 1;
    if (n > MAX_BATCH) n = MAX_BATCH;
    return Math.floor(n);
  }
  function pageSize(v) {
    var n = Number(v) || 50;
    if (n < 1) n = 1;
    if (n > MAX_PAGE) n = MAX_PAGE;
    return Math.floor(n);
  }

  /* ------------------------------------------------------------ 事务封装 */
  /* runTx 把「在途事务」登记进 inflight：close() 时逐个 reject，绝不留下
     悬空 Promise。onabort 统一带完整错误与已执行操作数（st.ops）。      */
  function runTx(names, mode, work) {
    var started = nowMs(), txId = nextTx(mode || 'readonly'), i, tx, st, rec;
    if (!db || closed) {
      return failP('NOT_OPEN', 'MNStore 尚未打开数据库', 'InvalidStateError',
        metaFor(null, 0, started, txId));
    }
    if (!isArray(names) || !names.length) {
      return failP('INVALID_ARGUMENT', '事务需要至少一个 Object Store 名',
        'TypeError', metaFor(null, 0, started, txId));
    }
    for (i = 0; i < names.length; i++) {
      if (!schemaOf(names[i])) {
        return failP('STORE_NOT_FOUND', '未登记的 Object Store：' + names[i],
          'NotFoundError', metaFor(names[i], 0, started, txId));
      }
    }
    try { tx = db.transaction(names, mode); }
    catch (e) {
      return failP('TX_FAILED', '开启事务失败：' + (e && e.message || e),
        e && e.name || 'UnknownError', metaFor(names[0], 0, started, txId));
    }
    st = { data: null, ops: 0, error: null, extra: {} };
    rec = { reject: null, resolve: null };
    inflight[txId] = rec;

    var p = new Promise(function (resolve, reject) {
      rec.resolve = resolve;
      rec.reject = reject;
      tx.oncomplete = function () {
        delete inflight[txId];
        resolve(succeed(st.data, metaFor(names[0], st.ops, started, txId, st.extra)));
      };
      tx.onabort = function () {
        delete inflight[txId];
        var er = tx.error || st.error;
        resolve(fail('TX_ABORTED',
          '事务被中止：' + ((er && er.message) || (er && er.name) || '未知错误'),
          (er && er.name) || 'AbortError',
          metaFor(names[0], st.ops, started, txId, { aborted: true })));
      };
      tx.onerror = function () { st.error = tx.error || st.error; };
    });

    try { work(tx, st, txId); }
    catch (e) {
      try { tx.abort(); } catch (_) {}
      delete inflight[txId];
      rec.resolve(fail('TX_ABORTED', '事务内操作抛错：' + (e && e.message || e),
        e && e.name || 'UnknownError',
        metaFor(names[0], st.ops, started, txId, { aborted: true })));
    }
    return p;
  }

  /* ---------------------------------------------------------- 打开 / 升级 */
  function applyUpgrade(e, targetVersion) {
    var database = e.target.result, tx = e.target.transaction;
    var oldV = e.oldVersion || 0, added = [], indexes = [], i, j, s, os, ix;
    for (i = 0; i < SCHEMA.length; i++) {
      s = SCHEMA[i];
      if (database.objectStoreNames.contains(s.name)) {
        os = tx.objectStore(s.name);
      } else {
        os = database.createObjectStore(s.name, { keyPath: s.keyPath });
        added.push(s.name);
      }
      for (j = 0; j < s.indexes.length; j++) {
        ix = s.indexes[j];
        if (os.indexNames && os.indexNames.contains && os.indexNames.contains(ix.name)) continue;
        try {
          os.createIndex(ix.name, ix.key, { unique: !!ix.unique });
          indexes.push(s.name + '.' + ix.name);
        } catch (_) {}
      }
    }
    lastUpgrade = { from: oldV, to: targetVersion,
      addedStores: added, addedIndexes: indexes };
  }

  function open(opts) {
    opts = opts || {};
    var started = nowMs(), txId = nextTx('open'), engine = idb(), req, version;
    if (!engine || typeof engine.open !== 'function') {
      return failP('NO_INDEXEDDB', '当前 WebView 不支持 IndexedDB',
        'NotSupportedError', metaFor(null, 0, started, txId));
    }
    if (db && !closed) {
      if (opts.version && Number(opts.version) > db.version) {
        return migrate(opts.version, opts);
      }
      return Promise.resolve(succeed({ name: DB_NAME, version: db.version,
        stores: storeNames(), cached: true },
        metaFor(null, 0, started, txId)));
    }
    if (opening) return opening;
    version = Number(opts.version) || DB_VERSION;
    try { req = engine.open(DB_NAME, version); }
    catch (e) {
      return failP('OPEN_FAILED', '打开数据库失败：' + (e && e.message || e),
        e && e.name || 'UnknownError', metaFor(null, 0, started, txId));
    }
    opening = new Promise(function (resolve) {
      var settled = false, blocked = false;
      function finish(r) {
        if (settled) return;
        settled = true; opening = null; resolve(r);
      }
      req.onupgradeneeded = function (e) { applyUpgrade(e, version); };
      req.onblocked = function () {
        blocked = true;
        /* 真机阶段 0 证实 onblocked 必须被显式处理：不静默等待旧连接。 */
        finish(fail('VERSION_BLOCKED',
          '其它连接仍占用旧版本，升级被阻塞；请关闭其它面板后重试',
          'VersionError', metaFor(null, 0, started, txId, { blocked: true })));
      };
      req.onerror = function () {
        var er = req.error || {};
        finish(fail('OPEN_FAILED', '打开数据库失败：' + (er.message || er.name || ''),
          er.name || 'UnknownError', metaFor(null, 0, started, txId)));
      };
      req.onsuccess = function () {
        if (blocked) { try { req.result.close(); } catch (_) {} return; }
        db = req.result;
        closed = false;
        db.onversionchange = function () {
          try { db.close(); } catch (_) {}
          db = null;
        };
        finish(succeed({ name: DB_NAME, version: db.version,
          stores: storeNames(), upgrade: lastUpgrade },
          metaFor(null, 0, started, txId)));
      };
    });
    return opening;
  }

  function close() {
    var started = nowMs(), txId = nextTx('close');
    var ids = Object.keys(inflight), i, n = 0;
    for (i = 0; i < ids.length; i++) {
      try {
        inflight[ids[i]].reject(fail('CLOSED',
          '数据库已关闭，在途事务被拒绝，不允许悬空 Promise',
          'InvalidStateError', metaFor(null, 0, started, txId)));
      } catch (_) {}
      delete inflight[ids[i]];
      n++;
    }
    if (db) { try { db.close(); } catch (_) {} }
    db = null; closed = true; opening = null;
    return Promise.resolve(succeed({ closed: true, rejected: n },
      metaFor(null, n, started, txId)));
  }

  /* migrate 只做数据库结构升级；旧存储键搬迁属于独立模块，明确拒绝。 */
  function migrate(target, opts) {
    opts = opts || {};
    var started = nowMs(), txId = nextTx('migrate');
    if (opts.localStorage || opts.fromLocalStorage || opts.keys || opts.keyMap) {
      return failP('INVALID_ARGUMENT',
        '旧 localStorage 数据迁移属于独立模块 mn-store-migrate.js；' +
        'MNStore.migrate 只负责数据库 schema 版本升级',
        'TypeError', metaFor(null, 0, started, txId));
    }
    var to = Number(target) || DB_VERSION;
    var from = db ? db.version : (lastUpgrade ? lastUpgrade.to : 0);
    if (to <= from) {
      return failP('INVALID_ARGUMENT',
        '目标版本 ' + to + ' 必须高于当前版本 ' + from,
        'VersionError', metaFor(null, 0, started, txId, { from: from, to: to }));
    }
    lastUpgrade = null;
    return close().then(function () {
      return open({ version: to });
    }).then(function (r) {
      if (!r.ok) return r;
      r.data.migration = lastUpgrade ||
        { from: from, to: to, addedStores: [], addedIndexes: [] };
      r.meta.txId = txId;
      r.meta.tookMs = nowMs() - started;
      return r;
    });
  }

  /* ------------------------------------------------------------- 基础读写 */
  function ensureStore(store, started) {
    var txId = nextTx('validate');
    if (!store || !schemaOf(store)) {
      return fail('STORE_NOT_FOUND', '未登记的 Object Store：' + store,
        'NotFoundError', metaFor(store, 0, started, txId));
    }
    return null;
  }

  function get(store, key, opts) {
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    if (key === undefined || key === null) {
      return failP('INVALID_ARGUMENT', 'get 需要主键', 'TypeError',
        metaFor(store, 0, started, nextTx('get')));
    }
    return runTx([store], 'readonly', function (tx, st) {
      var r = tx.objectStore(store).get(key);
      st.ops++;
      r.onsuccess = function () { st.data = (r.result === undefined ? null : clone(r.result)); };
      r.onerror = function () { st.error = r.error; };
    });
  }

  function put(store, value, opts) {
    opts = opts || {};
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    if (!value || typeof value !== 'object') {
      return failP('INVALID_ARGUMENT', 'put 需要一条对象记录', 'TypeError',
        metaFor(store, 0, started, nextTx('put')));
    }
    var rec = clone(value), kp = schemaOf(store).keyPath;
    var key = rec[kp];
    return runTx([store], 'readwrite', function (tx, st) {
      var r = tx.objectStore(store).put(rec);
      st.ops++;
      r.onsuccess = function () { st.data = { key: (key === undefined ? r.result : key), value: rec }; };
      r.onerror = function () { st.error = r.error; };
    }).then(function (r) {
      if (!r.ok || !opts.verify) return r;
      return readVerify(store, key, rec, started).then(function (v) {
        if (!v.ok) return v;
        r.meta.verified = true;
        return r;
      });
    });
  }

  // Compare the complete record and replace it in the same transaction.
  // A stale reader cannot overwrite a newer update from another panel.
  function compareAndSwap(store, key, expected, replacement) {
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    var keyPath = schemaOf(store).keyPath, expectedJSON, next;
    function valid(row) {
      return row === null || (row && typeof row === 'object' && !isArray(row) && row[keyPath] === key);
    }
    function invalid() {
      return failP('INVALID_ARGUMENT', 'compareAndSwap 需要同一字符串主键和可序列化记录',
        'TypeError', metaFor(store, 0, started, nextTx('cas')));
    }
    if (typeof key !== 'string' || !key || !valid(expected) || !valid(replacement)) return invalid();
    try {
      expectedJSON = JSON.stringify(expected);
      next = JSON.parse(JSON.stringify(replacement));
      if (!valid(next) || (next === null && replacement !== null) ||
          (expected !== null && (expectedJSON === 'null' || !valid(JSON.parse(expectedJSON))))) return invalid();
    } catch (e) { return invalid(); }
    return runTx([store], 'readwrite', function (tx, st) {
      var os = tx.objectStore(store), read = os.get(key);
      read.onerror = function () { st.error = read.error; };
      read.onsuccess = function () {
        try {
          var current = read.result === undefined ? null : read.result;
          st.ops++;
          if (JSON.stringify(current) !== expectedJSON) {
            st.data = { applied: false };
            return;
          }
          var write = next === null ? os.delete(key) : os.put(next);
          write.onsuccess = function () { st.ops++; st.data = { applied: true, value: next }; };
          write.onerror = function () { st.error = write.error; };
        } catch (e) {
          st.error = e;
          tx.abort();
        }
      };
    }).then(function (result) {
      if (!result.ok || result.data.applied) return result;
      return fail('RECORD_CONFLICT', '记录已有更新，请读取后重试', 'ConflictError', result.meta);
    });
  }

  function readVerify(store, key, expected, started) {
    if (key === undefined || key === null) {
      return failP('VERIFY_FAILED', '无法回读：记录缺少主键 ' + schemaOf(store).keyPath,
        'DataError', metaFor(store, 0, started, nextTx('verify')));
    }
    var want = digest(expected);
    return runTx([store], 'readonly', function (tx, st) {
      var r = tx.objectStore(store).get(key);
      st.ops++;
      r.onsuccess = function () { st.data = { verified: digest(r.result) === want }; };
      r.onerror = function () { st.error = r.error; };
    }).then(function (r) {
      if (!r.ok) return r;
      if (!r.data.verified) {
        return fail('VERIFY_FAILED', '写入后独立只读事务回读，内容摘要不一致',
          'DataError', metaFor(store, 1, started, nextTx('verify')));
      }
      return r;
    });
  }

  function remove(store, key, opts) {
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    if (key === undefined || key === null) {
      return failP('INVALID_ARGUMENT', 'delete 需要主键', 'TypeError',
        metaFor(store, 0, started, nextTx('delete')));
    }
    return runTx([store], 'readwrite', function (tx, st) {
      var r = tx.objectStore(store).delete(key);
      st.ops++;
      r.onsuccess = function () { st.data = { key: key }; };
      r.onerror = function () { st.error = r.error; };
    });
  }

  function getAll(store, opts) {
    opts = opts || {};
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    var limit = Number(opts.limit) || 0;
    return runTx([store], 'readonly', function (tx, st) {
      var out = [], os = tx.objectStore(store), r;
      st.data = out;
      if (typeof os.openCursor !== 'function') {
        r = os.getAll();
        r.onsuccess = function () {
          var all = clone(r.result) || [], i;
          for (i = 0; i < all.length && (!limit || out.length < limit); i++) out.push(all[i]);
          st.ops = out.length;
        };
        r.onerror = function () { st.error = r.error; };
        return;
      }
      r = os.openCursor();
      r.onsuccess = function (e) {
        var cur = e.target.result;
        if (!cur) return;
        if (!limit || out.length < limit) { out.push(clone(cur.value)); st.ops++; }
        if (limit && out.length >= limit) return;
        cur.continue();
      };
      r.onerror = function () { st.error = r.error; };
    });
  }

  function count(store, opts) {
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    return runTx([store], 'readonly', function (tx, st) {
      var os = tx.objectStore(store), r, out = { count: 0 };
      st.data = out;
      if (typeof os.count === 'function') {
        r = os.count();
        r.onsuccess = function () { out.count = r.result || 0; st.ops = out.count; };
        r.onerror = function () { st.error = r.error; };
      } else {
        r = os.openCursor();
        r.onsuccess = function (e) {
          var cur = e.target.result;
          if (!cur) return;
          out.count++; st.ops++; cur.continue();
        };
        r.onerror = function () { st.error = r.error; };
      }
    });
  }

  function makeRange(spec) {
    var K = krange();
    if (!spec || !K) return null;
    if (has(spec, 'only')) return K.only(spec.only);
    if (has(spec, 'lower') && has(spec, 'upper')) {
      return K.bound(spec.lower, spec.upper, !!spec.lowerOpen, !!spec.upperOpen);
    }
    if (has(spec, 'lower')) return K.lowerBound(spec.lower, !!spec.lowerOpen);
    if (has(spec, 'upper')) return K.upperBound(spec.upper, !!spec.upperOpen);
    return null;
  }

  function query(store, opts) {
    opts = opts || {};
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    var spec = opts.range || null, rg = null;
    if (spec && !krange()) {
      return failP('RANGE_UNSUPPORTED', '当前环境缺少 IDBKeyRange，无法执行范围查询',
        'NotSupportedError', metaFor(store, 0, started, nextTx('query')));
    }
    if (spec) rg = makeRange(spec);
    var limit = Number(opts.limit) || 0;
    var filter = typeof opts.filter === 'function' ? opts.filter : null;
    return runTx([store], 'readonly', function (tx, st) {
      var out = [], os = tx.objectStore(store);
      var source = (opts.index && typeof os.index === 'function') ? os.index(opts.index) : os;
      var r = rg ? source.openCursor(rg) : source.openCursor();
      st.data = out;
      r.onsuccess = function (e) {
        var cur = e.target.result, v;
        if (!cur) return;
        if (!limit || out.length < limit) {
          v = clone(cur.value);
          if (!filter || filter(v)) { out.push(v); st.ops++; }
        }
        if (limit && out.length >= limit) return;
        cur.continue();
      };
      r.onerror = function () { st.error = r.error; };
    });
  }

  /* 分页用游标 advance，绝不先取全量再切片。 */
  function paginate(store, opts) {
    opts = opts || {};
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    var page = Math.max(1, Number(opts.page) || 1);
    var size = pageSize(opts.pageSize);
    var offset = (page - 1) * size;
    var spec = opts.range || null, rg = null;
    if (spec && !krange()) {
      return failP('RANGE_UNSUPPORTED', '当前环境缺少 IDBKeyRange，无法执行范围分页',
        'NotSupportedError', metaFor(store, 0, started, nextTx('paginate')));
    }
    if (spec) rg = makeRange(spec);
    return runTx([store], 'readonly', function (tx, st) {
      var items = [], seen = 0, advanced = false, done = false;
      var os = tx.objectStore(store);
      var source = (opts.index && typeof os.index === 'function') ? os.index(opts.index) : os;
      var r = rg ? source.openCursor(rg) : source.openCursor();
      st.data = { items: items, page: page, pageSize: size, hasMore: false };
      r.onsuccess = function (e) {
        var cur = e.target.result;
        if (!cur || done) return;
        if (!advanced && offset > 0 && typeof cur.advance === 'function') {
          advanced = true; seen = offset; cur.advance(offset); return;
        }
        if (seen < offset) { seen++; cur.continue(); return; }
        if (items.length >= size) { st.data.hasMore = true; done = true; return; }
        items.push(clone(cur.value)); st.ops++;
        cur.continue();
      };
      r.onerror = function () { st.error = r.error; };
    });
  }

  /* ------------------------------------------------------------- 批量写入 */
  function batchPut(store, values, opts) {
    opts = opts || {};
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    if (!isArray(values)) {
      return failP('INVALID_ARGUMENT', 'batchPut 需要记录数组', 'TypeError',
        metaFor(store, 0, started, nextTx('batchPut')));
    }
    var size = batchSize(opts.batchSize), i = 0, total = 0;
    function step() {
      if (i >= values.length) {
        return Promise.resolve(succeed({ count: total },
          metaFor(store, total, started, nextTx('batchPut'))));
      }
      var slice = values.slice(i, i + size);
      i += size;
      return runTx([store], 'readwrite', function (tx, st, txId) {
        var out = { count: 0 }, j, req;
        st.data = out;
        for (j = 0; j < slice.length; j++) {
          req = tx.objectStore(store).put(clone(slice[j]));
          (function (rq) {
            rq.onsuccess = function () { out.count++; st.ops++; };
            rq.onerror = function () { st.error = rq.error; };
          })(req);
        }
      }).then(function (r) {
        if (!r.ok) return r;
        total += r.data.count;
        return step();
      });
    }
    return step();
  }

  function batchDelete(store, keys, opts) {
    opts = opts || {};
    var started = nowMs(), bad = ensureStore(store, started);
    if (bad) return Promise.resolve(bad);
    if (!isArray(keys)) {
      return failP('INVALID_ARGUMENT', 'batchDelete 需要主键数组', 'TypeError',
        metaFor(store, 0, started, nextTx('batchDelete')));
    }
    var size = batchSize(opts.batchSize), i = 0, total = 0;
    function step() {
      if (i >= keys.length) {
        return Promise.resolve(succeed({ count: total },
          metaFor(store, total, started, nextTx('batchDelete'))));
      }
      var slice = keys.slice(i, i + size);
      i += size;
      return runTx([store], 'readwrite', function (tx, st) {
        var out = { count: 0 }, j, req;
        st.data = out;
        for (j = 0; j < slice.length; j++) {
          req = tx.objectStore(store).delete(slice[j]);
          (function (rq) {
            rq.onsuccess = function () { out.count++; st.ops++; };
            rq.onerror = function () { st.error = rq.error; };
          })(req);
        }
      }).then(function (r) {
        if (!r.ok) return r;
        total += r.data.count;
        return step();
      });
    }
    return step();
  }

  /* 显式事务：一次 readwrite / readonly 执行一组操作，失败带已执行操作数。 */
  function transaction(stores, mode, operations, opts) {
    var started = nowMs();
    if (!isArray(stores)) stores = [stores];
    if (!isArray(operations)) {
      return failP('INVALID_ARGUMENT', 'transaction 需要操作数组', 'TypeError',
        metaFor(null, 0, started, nextTx('transaction')));
    }
    var m = (mode === 'readwrite') ? 'readwrite' : 'readonly';
    return runTx(stores, m, function (tx, st) {
      var results = [], i, o, os, req;
      st.data = results;
      for (i = 0; i < operations.length; i++) {
        o = operations[i] || {};
        os = tx.objectStore(o.store);
        if (o.op === 'put') req = os.put(clone(o.value));
        else if (o.op === 'add') req = os.add(clone(o.value));
        else if (o.op === 'get') req = os.get(o.key);
        else if (o.op === 'getAll' && m === 'readonly') req = os.getAll();
        else if (o.op === 'delete') req = os.delete(o.key);
        else if (o.op === 'count') req = os.count();
        else throw new Error('不支持的事务操作：' + o.op);
        (function (idx, rq, op) {
          rq.onsuccess = function () {
            results[idx] = { op: op, value: (rq.result === undefined ? null : clone(rq.result)) };
            st.ops++;
          };
          rq.onerror = function () { st.error = rq.error; };
        })(i, req, o.op);
      }
    });
  }

  /* ------------------------------------------------------- 统计 / 容量 */
  function storageInfo() {
    return new Promise(function (resolve) {
      var out = { supported: false, available: false, persisted: false };
      try {
        var st = global.navigator && global.navigator.storage;
        if (st && typeof st.estimate === 'function') {
          out.supported = true;
          st.estimate().then(function (e) {
            out.available = true;
            out.quota = e && e.quota;
            out.usage = e && e.usage;
            if (typeof st.persisted === 'function') {
              st.persisted().then(function (p) { out.persisted = !!p; resolve(out); },
                function () { resolve(out); });
            } else { resolve(out); }
          }, function () { resolve(out); });
        } else { resolve(out); }
      } catch (e) { out.error = String(e); resolve(out); }
    });
  }

  function getStats(opts) {
    opts = opts || {};
    var started = nowMs(), txId = nextTx('stats');
    var names = isArray(opts.stores) && opts.stores.length ? opts.stores : storeNames();
    var ver = db ? db.version : 0;
    return runTx(names, 'readonly', function (tx, st) {
      var out = {}, i, os, req;
      st.data = { name: DB_NAME, version: ver, stores: out };
      for (i = 0; i < names.length; i++) {
        os = tx.objectStore(names[i]);
        if (typeof os.count !== 'function') continue;
        req = os.count();
        (function (n, rq) {
          rq.onsuccess = function () { out[n] = rq.result || 0; st.ops++; };
          rq.onerror = function () { st.error = rq.error; };
        })(names[i], req);
      }
    }).then(function (r) {
      return storageInfo().then(function (info) {
        if (!r.ok) return r;
        r.data.storage = info;
        r.meta.txId = txId;
        r.meta.tookMs = nowMs() - started;
        return r;
      });
    });
  }

  function capabilities() {
    var st = global.navigator && global.navigator.storage;
    return Promise.resolve(succeed({
      indexedDB: !!idb(),
      IDBKeyRange: !!krange(),
      storageEstimate: !!(st && typeof st.estimate === 'function'),
      persistedApi: !!(st && typeof st.persisted === 'function'),
      persistApi: !!(st && typeof st.persist === 'function'),
      dbName: DB_NAME,
      dbVersion: DB_VERSION,
      moduleVersion: MODULE_VER,
      stores: storeNames(),
      opened: !!db && !closed
    }, metaFor(null, 0, nowMs(), nextTx('capabilities'))));
  }

  /* 真机阶段 0 读回 persisted=false：提供显式申请入口，失败不静默。 */
  function requestPersistence() {
    var started = nowMs(), txId = nextTx('persist');
    try {
      var st = global.navigator && global.navigator.storage;
      if (!st || typeof st.persist !== 'function') {
        return failP('UNSUPPORTED', '当前环境不支持申请持久化存储',
          'NotSupportedError', metaFor(null, 0, started, txId));
      }
      return st.persist().then(function (p) {
        return succeed({ persisted: !!p }, metaFor(null, 0, started, txId));
      }, function (e) {
        return fail('PERSIST_FAILED', '申请持久化存储失败：' + (e && e.message || e),
          e && e.name || 'UnknownError', metaFor(null, 0, started, txId));
      });
    } catch (e) {
      return failP('PERSIST_FAILED', '申请持久化存储抛错：' + (e && e.message || e),
        e && e.name || 'UnknownError', metaFor(null, 0, started, txId));
    }
  }

  /* ------------------------------------------------------- 导出 / 导入 */
  /* export 只返回分批数据，绝不把整库序列化写进 localStorage。 */
  function exportStore(name, size, onBatch, all) {
    return runTx([name], 'readonly', function (tx, st) {
      var buf = [], idx = all.length, os = tx.objectStore(name), req;
      st.data = { exported: 0 };
      function flush() {
        if (!buf.length) return;
        var batch = { store: name, index: idx++, items: buf.slice(0) };
        all.push(batch);
        if (typeof onBatch === 'function') { try { onBatch(batch); } catch (_) {} }
        buf.length = 0;
      }
      req = os.openCursor();
      req.onsuccess = function (e) {
        var cur = e.target.result;
        if (!cur) { flush(); return; }
        buf.push(clone(cur.value));
        st.ops++;
        st.data.exported++;
        if (buf.length >= size) flush();
        cur.continue();
      };
      req.onerror = function () { st.error = req.error; };
    });
  }

  function exportData(opts) {
    opts = opts || {};
    var started = nowMs(), txId = nextTx('export');
    var names = isArray(opts.stores) && opts.stores.length ? opts.stores : storeNames();
    var size = batchSize(opts.batchSize), i;
    var all = [], chain = Promise.resolve(null);
    for (i = 0; i < names.length; i++) {
      if (!schemaOf(names[i])) {
        return failP('STORE_NOT_FOUND', '未登记的 Object Store：' + names[i],
          'NotFoundError', metaFor(names[i], 0, started, txId));
      }
    }
    (function (list) {
      for (var j = 0; j < list.length; j++) {
        (function (n) {
          chain = chain.then(function () { return exportStore(n, size, opts.onBatch, all); });
        })(list[j]);
      }
    })(names);
    return chain.then(function () {
      var total = 0, k;
      for (k = 0; k < all.length; k++) total += all[k].items.length;
      return succeed({ format: 'mnhub.store.export/1', db: DB_NAME,
        version: db ? db.version : 0, batchSize: size,
        batches: all, total: total }, metaFor(null, total, started, txId));
    });
  }

  function importData(payload, opts) {
    opts = opts || {};
    var started = nowMs(), txId = nextTx('import');
    var batches = null, i, chain = Promise.resolve(null), total = 0, stop = null;
    if (payload && isArray(payload.batches)) batches = payload.batches;
    else if (payload && payload.stores) {
      batches = [];
      for (i = 0; i < storeNames().length; i++) {
        var n = storeNames()[i];
        if (isArray(payload.stores[n])) {
          batches.push({ store: n, items: payload.stores[n] });
        }
      }
    }
    if (!batches) {
      return failP('INVALID_ARGUMENT', 'import 需要 batches 或 stores 数据',
        'TypeError', metaFor(null, 0, started, txId));
    }
    for (i = 0; i < batches.length; i++) {
      (function (b) {
        chain = chain.then(function () {
          if (stop) return stop;
          if (!b || !isArray(b.items)) {
            stop = fail('INVALID_ARGUMENT', '导入批次缺少 items 数组',
              'TypeError', metaFor(null, total, started, txId));
            return stop;
          }
          return batchPut(b.store, b.items, { batchSize: opts.batchSize || DEFAULT_BATCH })
            .then(function (r) {
              if (!r.ok) { stop = r; return r; }
              total += r.data.count;
              return r;
            });
        });
      })(batches[i]);
    }
    return chain.then(function () {
      if (stop) return stop;
      return succeed({ imported: total, batches: batches.length },
        metaFor(null, total, started, txId));
    });
  }

  /* ------------------------------------------------------------ 全局导出 */
  var api = {
    version: MODULE_VER,
    dbName: DB_NAME,
    dbVersion: DB_VERSION,
    stores: storeNames,
    schema: function () { return clone(SCHEMA); },
    digest: digest,
    open: open,
    close: close,
    get: get,
    put: put,
    compareAndSwap: compareAndSwap,
    delete: remove,
    getAll: getAll,
    query: query,
    batchPut: batchPut,
    batchDelete: batchDelete,
    count: count,
    paginate: paginate,
    transaction: transaction,
    getStats: getStats,
    export: exportData,
    import: importData,
    migrate: migrate,
    capabilities: capabilities,
    requestPersistence: requestPersistence,
    storageInfo: storageInfo
  };
  global.MNStore = api;
})(typeof window !== 'undefined' ? window : this);
