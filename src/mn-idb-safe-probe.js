/* =====================================================================
 * mn-idb-safe-probe.js — 阶段 0「安全版」IndexedDB 真机兼容探针 v1.0.0
 *
 * 背景：0.9.0 统一 IndexedDB 存储架构任务书第一阶段。此模块只做真机兼容性
 *       验证，**不修改任何业务存储逻辑、不迁移任何业务数据、不删除任何旧数据**。
 *
 * 与旧 mn-idb-probe.js 的区别（旧探针停止注入，源码保留不删）：
 *   ① 分级写入 1KB→1MB，累计硬上限 2 MiB（旧探针累计约 86 MiB 且含 50MB 级）
 *   ② 用固定 1KB chunk 循环拼接字符串，绝不用旧探针那种「按长度建大数组再
 *      拼接」的写法（旧探针在 50MB 级会先造约 500 万元素数组，有 OOM 风险）
 *   ③ 注入全部三个插件，验证「能否共享同一个数据库」（旧探针只在刷题）
 *   ④ 独立测试库 mnhub.probe.v1，与未来正式业务库 mnhub.study.v1 完全隔离
 *   ⑤ storage.estimate / persisted 结果 chain 进最终报告并落盘
 *   ⑥ 显式 cleanup() 只删测试库与探针自身结果键，绝不触碰业务键
 *   ⑦ 结果写入共享 localStorage 的 mnhub.probe.v1.result.<id>，任一插件面板
 *      可汇总三个插件的结果 —— Bridge 无端点读插件 WebView 存储，这是最省力
 *      且可判定的回传方式（一次复制即可，无需三个面板分别截图）
 *
 * 决定性判定（本探针最核心的一条）：
 *   三插件共享 localStorage 已由 Star-Relay 证明。若 LS 里已有 >=2 个插件的
 *   探针结果，而 IndexedDB 里只看得到自己 1 条心跳 → 判定 isolated（隔离确证），
 *   按任务书必须暂停业务迁移。若只有自己跑过 → pending（还没打开其它面板），
 *   不能误判成失败。
 *
 * 约束：全 ES5 语法；零外部网络地址；无身份占位符（运行时从 MNMesh.id 读），
 *       因此三插件产物字节完全一致，登记为 sharedIdenticalModules。
 *       任何异常都就地收口，宿主插件不受影响。
 * ===================================================================== */

(function (root) {
  'use strict';
  var G = root;

  var VER = '1.0.0';
  var SCHEMA = 1;
  var DB_NAME = 'mnhub.probe.v1';            /* 与正式业务库 mnhub.study.v1 隔离 */
  var UPGRADE_DB = 'mnhub.probe.upgrade.v1'; /* 升级 / blocked 测试专用，测完删除 */
  var DB_VERSION = 1;
  var STORES = ['heartbeat', 'payload', 'meta'];
  var DEFAULT_PEERS = ['com.allen.studyhub', 'com.allen.quiz', 'vocab.recite'];
  var SIZES = [1024, 4096, 16384, 65536, 262144, 1048576];
  var LABELS = ['1KB', '4KB', '16KB', '64KB', '256KB', '1MB'];
  var MAX_TOTAL = 2 * 1024 * 1024;          /* 每个插件累计写入硬上限 2 MiB */
  var LS_PREFIX = 'mnhub.probe.v1.';
  var RESULT_PREFIX = LS_PREFIX + 'result.';
  var RUN_PREFIX = LS_PREFIX + 'run.';
  var CHUNK = (function () {
    var s = '', i;
    for (i = 0; i < 1024; i++) s += 'x';
    return s;
  })();

  /* ---------------------------------------------------------------- 基础 */
  function nowMs() {
    try { return (G.performance && G.performance.now) ? G.performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  }
  function iso() { try { return new Date().toISOString(); } catch (e) { return String(Date.now()); } }
  function ls() { try { return G.localStorage || null; } catch (e) { return null; } }
  function lsGet(k) { var s = ls(); try { return s ? s.getItem(k) : null; } catch (e) { return null; } }
  function lsSet(k, v) { var s = ls(); try { if (s) s.setItem(k, v); } catch (e) {} }
  function idb() { try { return G.indexedDB || null; } catch (e) { return null; } }

  function selfId() {
    try { if (G.MNMesh && G.MNMesh.id) return String(G.MNMesh.id); } catch (e) {}
    try { if (G.MNSafeProbeSelfId) return String(G.MNSafeProbeSelfId); } catch (e) {}
    return 'unknown';
  }
  function peers() {
    try {
      if (G.MNMesh && G.MNMesh.peers && G.MNMesh.peers.length) {
        return G.MNMesh.peers.slice(0);
      }
    } catch (e) {}
    return DEFAULT_PEERS.slice(0);
  }
  function env() {
    var e = { indexedDB: !!idb(), origin: '', href: '', ua: '', appVersion: '' };
    try { e.origin = String((G.location && (G.location.origin || G.location.protocol)) || ''); } catch (x) {}
    try { e.href = String((G.location && G.location.href) || '').slice(0, 240); } catch (x) {}
    try { e.ua = String((G.navigator && G.navigator.userAgent) || '').slice(0, 240); } catch (x) {}
    try { e.appVersion = String((G.MNMesh && G.MNMesh.version) || ''); } catch (x) {}
    return e;
  }
  function errName(e) {
    try {
      var er = e && e.target && e.target.error;
      if (er && er.name) return er.name;
      if (e && e.name) return e.name;
      if (e && e.message) return String(e.message).slice(0, 80);
    } catch (x) {}
    return 'unknown';
  }
  function baseResult(id) {
    return {
      schema: SCHEMA, probeVersion: VER, at: iso(), self: id, peers: peers(),
      environment: env(),
      checks: {
        open: null, shared: null, persistence: null, tieredWrites: null,
        transaction: null, rollback: null, concurrency: null,
        upgrade: null, estimate: null
      },
      errors: [], conclusion: 'PENDING', summary: null
    };
  }

  /* ------------------------------------------------------- IDB Promise 封装 */
  function reqP(req) {
    return new Promise(function (res, rej) {
      req.onsuccess = function (e) { res(e.target.result); };
      req.onerror = function (e) { rej({ name: errName(e) }); };
    });
  }
  function txP(tx) {
    return new Promise(function (res, rej) {
      tx.oncomplete = function () { res(true); };
      tx.onerror = function (e) { rej({ name: errName(e) }); };
      tx.onabort = function (e) { rej({ name: errName(e) || 'abort' }); };
    });
  }
  function openP(name, version, onUpgrade) {
    return new Promise(function (res, rej) {
      var d = idb();
      if (!d) { rej({ name: 'no_indexeddb' }); return; }
      var r;
      try { r = d.open(name, version); } catch (e) { rej({ name: 'open_throw' }); return; }
      var blocked = false, up = null;
      r.onupgradeneeded = function (e) {
        var db = e.target.result, i;
        up = { from: e.oldVersion || 0, to: version, created: [] };
        try {
          for (i = 0; i < STORES.length; i++) {
            if (!db.objectStoreNames.contains(STORES[i])) {
              db.createObjectStore(STORES[i], { keyPath: STORES[i] === 'meta' ? 'key' : 'id' });
              up.created.push(STORES[i]);
            }
          }
          if (onUpgrade) onUpgrade(e, up);
        } catch (x) { up.error = String(x); }
      };
      /* 明确登记 onblocked，不静默吞掉版本升级冲突 */
      r.onblocked = function () { blocked = true; };
      r.onsuccess = function (e) {
        var db = e.target.result;
        db.__probeBlocked = blocked;
        db.__probeUpgrade = up;
        res(db);
      };
      r.onerror = function (e) { rej({ name: errName(e) }); };
    });
  }
  function closeDB(db) { try { if (db && db.close) db.close(); } catch (e) {} }
  function deleteDB(name) {
    return new Promise(function (res) {
      var d = idb();
      if (!d) { res({ ok: false, error: 'no_indexeddb' }); return; }
      var r;
      try { r = d.deleteDatabase(name); } catch (e) { res({ ok: false, error: 'delete_throw' }); return; }
      r.onsuccess = function () { res({ ok: true }); };
      r.onerror = function (e) { res({ ok: false, error: errName(e) }); };
      r.onblocked = function () { res({ ok: false, error: 'blocked' }); };
    });
  }
  function readAll(db, name) {
    return new Promise(function (res, rej) {
      var tx, os, rq, out = [];
      try { tx = db.transaction([name], 'readonly'); os = tx.objectStore(name); }
      catch (e) { rej({ name: 'tx_throw' }); return; }
      try {
        if (typeof os.getAll === 'function') {
          rq = os.getAll();
          rq.onsuccess = function (e) { out = e.target.result || []; };
        } else {
          rq = os.openCursor();
          rq.onsuccess = function (e) {
            var c = e.target.result;
            if (c) { out.push(c.value); c.continue(); }
          };
        }
      } catch (e) { rej({ name: 'read_throw' }); return; }
      txP(tx).then(function () { res(out); }, rej);
    });
  }
  function writeRec(db, storeName, rec) {
    return new Promise(function (res, rej) {
      var tx;
      try { tx = db.transaction([storeName], 'readwrite'); }
      catch (e) { rej({ name: 'tx_throw' }); return; }
      try { tx.objectStore(storeName).put(rec); }
      catch (e) { rej({ name: 'put_throw' }); return; }
      txP(tx).then(function () { res(true); }, rej);
    });
  }

  /* --------------------------------------------------------- 各项验证 */
  function bigString(n) {
    var out = '', left = n;
    while (left > 0) {
      var take = left > CHUNK.length ? CHUNK.length : left;
      out += take === CHUNK.length ? CHUNK : CHUNK.slice(0, take);
      left -= take;
    }
    return out;
  }
  function tieredWrites(db, id) {
    var total = 0, items = [], capped = false;
    function step(i) {
      if (i >= SIZES.length || capped) {
        return Promise.resolve({ ok: items.every(function (x) { return x.ok !== false; }),
          capBytes: MAX_TOTAL, totalBytes: total, capped: capped, items: items });
      }
      var n = SIZES[i];
      if (total + n > MAX_TOTAL) {
        capped = true;
        items.push({ label: LABELS[i], bytes: n, ok: false, error: 'cap_reached' });
        return step(i + 1);
      }
      return new Promise(function (res) {
        var tx, t0 = nowMs(), data;
        try { data = bigString(n); tx = db.transaction(['payload'], 'readwrite'); }
        catch (e) { items.push({ label: LABELS[i], bytes: n, ok: false, error: 'build_throw' }); return res(step(i + 1)); }
        try {
          tx.objectStore('payload').put({ id: 'tier:' + id + ':' + LABELS[i], bytes: n, data: data, at: iso() });
        } catch (e) { items.push({ label: LABELS[i], bytes: n, ok: false, error: 'put_throw' }); return res(step(i + 1)); }
        txP(tx).then(function () {
          total += n;
          items.push({ label: LABELS[i], bytes: n, ok: true, ms: Math.round(nowMs() - t0) });
          res(step(i + 1));
        }, function (er) {
          items.push({ label: LABELS[i], bytes: n, ok: false, error: er.name });
          res(step(i + 1));
        });
      });
    }
    return step(0);
  }
  function txAtomic(db, id) {
    var prefix = 'tx:' + id + ':';
    return new Promise(function (res) {
      var tx;
      try { tx = db.transaction(['meta'], 'readwrite'); }
      catch (e) { res({ ok: false, error: 'tx_throw' }); return; }
      try {
        var os = tx.objectStore('meta');
        os.put({ key: prefix + '1', v: 1 });
        os.put({ key: prefix + '2', v: 2 });
        os.put({ key: prefix + '3', v: 3 });
      } catch (e) { res({ ok: false, error: 'put_throw' }); return; }
      txP(tx).then(function () {
        readAll(db, 'meta').then(function (all) {
          var hit = all.filter(function (x) { return x.key && x.key.indexOf(prefix) === 0; });
          res({ ok: hit.length === 3, count: hit.length, note: '单事务 3 次 put 完成后独立回读' });
        }, function (er) { res({ ok: false, error: er.name }); });
      }, function (er) { res({ ok: false, error: er.name }); });
    });
  }
  function txRollback(db, id) {
    var key = 'rb:' + id;
    return writeRec(db, 'meta', { key: key, v: 'original' }).then(function () {
      return new Promise(function (res) {
        var tx;
        try { tx = db.transaction(['meta'], 'readwrite'); }
        catch (e) { res({ ok: false, error: 'tx_throw' }); return; }
        try {
          var os = tx.objectStore('meta');
          os.put({ key: key, v: 'changed' });
          os.add({ key: key, v: 'duplicate' });   /* 重复主键 → ConstraintError → 事务整体回滚 */
        } catch (e) { res({ ok: false, error: 'put_throw' }); return; }
        txP(tx).then(function () {
          res({ ok: false, error: 'no_error_raised', note: '重复主键未触发错误，无法证明回滚' });
        }, function (er) {
          /* 事务已 abort：回读必须仍是 original */
          readAll(db, 'meta').then(function (all) {
            var rec = null, i;
            for (i = 0; i < all.length; i++) if (all[i].key === key) rec = all[i];
            res({ ok: !!rec && rec.v === 'original', errorName: er.name,
              readBack: rec ? rec.v : null, note: '事务内重复主键触发错误后，前一次 put 应被回滚' });
          }, function (e2) { res({ ok: false, error: e2.name }); });
        });
      });
    }, function (er) { return { ok: false, error: er.name }; });
  }
  function concurrency(db, id) {
    var ps = [], i;
    for (i = 0; i < 3; i++) ps.push(writeRec(db, 'meta', { key: 'cc:' + id + ':' + i, v: i }));
    return Promise.all(ps).then(function () {
      return readAll(db, 'meta').then(function (all) {
        var hit = all.filter(function (x) { return x.key && x.key.indexOf('cc:' + id + ':') === 0; });
        return { ok: hit.length === 3, count: hit.length, note: '3 个并发写事务全部完成并回读' };
      }, function (er) { return { ok: false, error: er.name }; });
    }, function (er) { return { ok: false, error: er.name }; });
  }
  function estimate() {
    return new Promise(function (res) {
      var out = { ok: false, available: false };
      try {
        var st = G.navigator && G.navigator.storage;
        if (st && typeof st.estimate === 'function') {
          out.available = true;
          st.estimate().then(function (e) {
            out.ok = true; out.quota = e && e.quota; out.usage = e && e.usage;
            if (typeof st.persisted === 'function') {
              st.persisted().then(function (p) { out.persisted = !!p; res(out); },
                function () { res(out); });
            } else { res(out); }
          }, function (er) { out.error = String(er); res(out); });
        } else { out.error = 'unavailable'; res(out); }
      } catch (e) { out.error = String(e); res(out); }
    });
  }
  /* 升级 / 旧连接冲突：全部在独立库进行，绝不改变共享测试库的版本 */
  function upgradeTest() {
    var info = { ok: false, from: null, to: null, preserved: false, blockedHandled: false };
    var db1 = null, db2 = null;
    return deleteDB(UPGRADE_DB).then(function () {
      return openP(UPGRADE_DB, 1);
    }).then(function (db) {
      db1 = db;
      return writeRec(db, 'meta', { key: 'origin', v: 'v1' });
    }).then(function () {
      closeDB(db1);
      return openP(UPGRADE_DB, 2, function (e, up) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains('upgradeProof')) {
          db.createObjectStore('upgradeProof', { keyPath: 'id' });
        }
        up.extraStore = 'upgradeProof';
      });
    }).then(function (db) {
      db2 = db;
      var up = db.__probeUpgrade || {};
      info.from = up.from; info.to = up.to;
      return readAll(db, 'meta').then(function (all) {
        info.preserved = all.some(function (x) { return x.key === 'origin' && x.v === 'v1'; });
        /* 保持 v2 连接不关，再请求 v3：应触发 onblocked 而不是静默挂死。
           加超时兜底：个别 WebKit 在 blocked 后不自动续跑，不能让探针卡死。 */
        var higher = openP(UPGRADE_DB, 3);
        var timer = G.setTimeout ? G.setTimeout(function () { closeDB(db2); }, 400) : null;
        var guard = new Promise(function (g) {
          if (G.setTimeout) G.setTimeout(function () { g({ timeout: true }); }, 1200);
        });
        return Promise.race([higher.then(function (db3) { return { db: db3 }; }), guard])
          .then(function (out) {
            if (timer && G.clearTimeout) G.clearTimeout(timer);
            if (out && out.db) {
              info.blockedHandled = !!out.db.__probeBlocked || !!out.db.__probeUpgrade;
              closeDB(out.db);
            } else {
              info.blockedHandled = 'timeout_after_blocked';
              closeDB(db2);
            }
            return true;
          }, function (er) {
            if (timer && G.clearTimeout) G.clearTimeout(timer);
            closeDB(db2);
            info.error = er && er.name ? er.name : String(er);
            return true;
          });
      });
    }).then(function () {
      closeDB(db2);
      info.ok = !!(info.preserved && info.to === 2);
      return deleteDB(UPGRADE_DB).then(function () { return info; });
    }, function (er) {
      closeDB(db1); closeDB(db2);
      info.error = er && er.name ? er.name : String(er);
      return deleteDB(UPGRADE_DB).then(function () { return info; });
    });
  }

  /* ------------------------------------------------------------ 结果汇总 */
  function resultKeys() {
    var s = ls(), out = [], i, k;
    if (!s) return out;
    try {
      for (i = 0; i < s.length; i++) {
        k = s.key(i);
        if (k && k.indexOf(RESULT_PREFIX) === 0) out.push(k.slice(RESULT_PREFIX.length));
      }
    } catch (e) {}
    return out;
  }
  function results() {
    var s = ls(), out = {}, ks = resultKeys(), i;
    if (!s) return out;
    for (i = 0; i < ks.length; i++) {
      try { out[ks[i]] = JSON.parse(s.getItem(RESULT_PREFIX + ks[i])); } catch (e) {}
    }
    return out;
  }
  function finish(R) {
    var c = R.checks, keys = ['open', 'persistence', 'transaction', 'rollback',
      'concurrency', 'upgrade'], i, passed = 0, failed = [];
    for (i = 0; i < keys.length; i++) {
      if (c[keys[i]] && c[keys[i]].ok) passed++; else failed.push(keys[i]);
    }
    if (c.tieredWrites) {
      if (c.tieredWrites.ok) passed++; else failed.push('tieredWrites');
    }
    var lsPeers = resultKeys().length;   /* 含本插件刚写入的那一条 */
    var sh = c.shared || {};
    if (!c.open || !c.open.ok) R.conclusion = 'FAIL';
    else if (sh.status === 'isolated') R.conclusion = 'SHARING_FAILED';
    else if (sh.status === 'pending') R.conclusion = 'PENDING';
    else if (failed.length) R.conclusion = 'PARTIAL';
    else R.conclusion = 'PASS';
    R.summary = { passed: passed, failed: failed, lsProbePeers: lsPeers,
      note: sh.status === 'isolated'
        ? '共享 localStorage 已证明其它插件运行过，但共享库里看不到它们的心跳 → IndexedDB 被隔离，必须暂停业务迁移'
        : (sh.status === 'pending' ? '还需在另外两个插件面板各打开一次，再回来看汇总' : '') };
    try { lsSet(RESULT_PREFIX + R.self, JSON.stringify(R)); } catch (e) {}
    try { render(R); } catch (e) {}
    return R;
  }

  /* ------------------------------------------------------------------ 主流程 */
  function run(opts) {
    opts = opts || {};
    var full = !!opts.full, id = selfId(), R = baseResult(id), db = null, t0 = nowMs();
    if (!idb()) {
      R.checks.open = { ok: false, error: 'no_indexeddb' };
      R.errors.push('indexedDB 不存在');
      return Promise.resolve(finish(R));
    }
    return openP(DB_NAME, DB_VERSION).then(function (d) {
      db = d;
      var stores = [], i;
      try { for (i = 0; i < db.objectStoreNames.length; i++) stores.push(db.objectStoreNames[i]); } catch (e) {}
      R.checks.open = { ok: true, version: db.version, stores: stores, ms: Math.round(nowMs() - t0) };
      return readAll(db, 'heartbeat');
    }).then(function (hbs) {
      var mine = null, i;
      for (i = 0; i < hbs.length; i++) if (hbs[i].id === id) mine = hbs[i];
      var first = mine && mine.firstSeenAt ? mine.firstSeenAt : iso();
      var age = mine && mine.firstSeenAt ? Date.now() - Date.parse(mine.firstSeenAt) : 0;
      R.checks.persistence = { ok: !!mine, firstSeenAt: first, ageMs: age,
        note: mine ? '重新打开面板后读到上轮心跳，数据保留' : '首次运行，无历史心跳（需重开一次才能判定持久性）' };
      return writeRec(db, 'heartbeat', { id: id, ts: iso(), firstSeenAt: first,
        probeVersion: VER, href: env().href.slice(0, 160) });
    }).then(function () {
      return readAll(db, 'heartbeat');
    }).then(function (hbs) {
      var seen = [], i;
      for (i = 0; i < hbs.length; i++) if (seen.indexOf(hbs[i].id) < 0) seen.push(hbs[i].id);
      /* 决定性判定：结合共享 localStorage 里已有几个插件跑过探针 */
      var status;
      if (seen.length >= 2) status = 'confirmed';
      else if (countOtherResults(id) >= 1) status = 'isolated';
      else status = 'pending';
      R.checks.shared = { ok: status === 'confirmed', status: status,
        seen: seen, expected: peers(), lsProbePeers: resultKeys(),
        note: status === 'confirmed' ? '共享库里读到 ' + seen.length + ' 个插件的心跳，跨插件读写成立'
          : (status === 'isolated' ? '其它插件已跑过探针却读不到它们的心跳 → IndexedDB 隔离'
            : '仅本插件，需打开另外两个插件面板后再汇总') };
      return full ? tieredWrites(db, id) : Promise.resolve(null);
    }).then(function (tw) {
      if (tw) R.checks.tieredWrites = tw;
      return txAtomic(db, id);
    }).then(function (v) { R.checks.transaction = v; return txRollback(db, id); })
      .then(function (v) { R.checks.rollback = v; return concurrency(db, id); })
      .then(function (v) { R.checks.concurrency = v; return upgradeTest(); })
      .then(function (v) { R.checks.upgrade = v; return estimate(); })
      .then(function (v) { R.checks.estimate = v; closeDB(db); return finish(R); })
      .catch(function (er) {
        /* 任务书要求保留完整错误日志：错误名 + 原始 message 都记下来 */
        R.errors.push('run: ' + (er && er.name ? er.name : String(er)) +
          (er && er.message ? ' :: ' + er.message : ''));
        closeDB(db);
        return finish(R);
      });
  }
  function countOtherResults(id) {
    var ks = resultKeys(), n = 0, i;
    for (i = 0; i < ks.length; i++) if (ks[i] !== id) n++;
    return n;
  }

  /* ------------------------------------------------------------------ 清理 */
  function cleanup() {
    return Promise.all([deleteDB(DB_NAME), deleteDB(UPGRADE_DB)]).then(function (rs) {
      var s = ls(), removed = [], i, k;
      if (s) {
        try {
          for (i = s.length - 1; i >= 0; i--) {
            k = s.key(i);
            if (k && (k.indexOf(RESULT_PREFIX) === 0 || k.indexOf(RUN_PREFIX) === 0)) {
              s.removeItem(k); removed.push(k);
            }
          }
        } catch (e) {}
      }
      return { ok: !!rs[0].ok && !!rs[1].ok, databases: [DB_NAME, UPGRADE_DB],
        removedKeys: removed,
        note: '只删除探针测试库与探针自身结果键；业务 localStorage / 原生笔记一个字节未动' };
    });
  }

  /* -------------------------------------------------------------------- UI */
  function hasDOM() {
    try { return !!(G.document && G.document.createElement && G.document.body); } catch (e) { return false; }
  }
  function el(tag, css, text) {
    var d = G.document, n = d.createElement(tag);
    if (css) n.style.cssText = css;
    if (text != null) n.textContent = text;
    return n;
  }
  function brief(R) {
    if (!R) return '（无结果）';
    var c = R.checks || {}, bits = [];
    bits.push(R.conclusion);
    bits.push('共享=' + ((c.shared && c.shared.status) || '?'));
    bits.push('持久=' + (c.persistence && c.persistence.ok ? 'Y' : 'N'));
    bits.push('事务=' + (c.transaction && c.transaction.ok ? 'Y' : 'N'));
    bits.push('回滚=' + (c.rollback && c.rollback.ok ? 'Y' : 'N'));
    bits.push('并发=' + (c.concurrency && c.concurrency.ok ? 'Y' : 'N'));
    bits.push('升级=' + (c.upgrade && c.upgrade.ok ? 'Y' : 'N'));
    return bits.join(' | ');
  }
  function copyText(t) {
    return new Promise(function (res) {
      try {
        if (G.navigator && G.navigator.clipboard && G.navigator.clipboard.writeText) {
          G.navigator.clipboard.writeText(t).then(function () { res(true); },
            function () { res(fallbackCopy(t)); });
          return;
        }
      } catch (e) {}
      res(fallbackCopy(t));
    });
  }
  function fallbackCopy(t) {
    try {
      var d = G.document, ta = d.createElement('textarea');
      ta.value = t;
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
      d.body.appendChild(ta); ta.select();
      var ok = d.execCommand && d.execCommand('copy');
      d.body.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }

  var chip = null, panel = null, cleanArmed = false;
  function render(R) {
    if (!hasDOM()) return;
    var d = G.document, all = results(), ids = [], k;
    if (R && R.self) all[R.self] = R;
    for (k in all) if (Object.prototype.hasOwnProperty.call(all, k)) ids.push(k);
    ids.sort();
    if (!chip) {
      chip = el('button', 'position:fixed;right:8px;bottom:8px;z-index:2147483500;' +
        'border:1px solid rgba(60,110,180,.5);border-radius:12px;padding:4px 9px;' +
        'background:rgba(245,250,255,.96);color:#1d4ed8;font:11px/1.3 -apple-system,sans-serif;' +
        'cursor:pointer;box-shadow:0 2px 8px rgba(20,40,80,.16);', 'IDB 探针');
      chip.setAttribute('type', 'button');
      chip.setAttribute('data-mn-safe-probe', 'chip');
      chip.onclick = function () { if (panel) panel.style.display = panel.style.display === 'none' ? 'block' : 'none'; };
      d.body.appendChild(chip);
    }
    if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
    panel = el('div', 'position:fixed;right:8px;bottom:38px;width:min(420px,92vw);max-height:70vh;' +
      'overflow:auto;z-index:2147483500;box-sizing:border-box;padding:10px 12px;' +
      'border:1px solid rgba(60,110,180,.5);border-radius:10px;background:rgba(250,253,255,.99);' +
      'color:#16202c;font:11px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;' +
      'box-shadow:0 8px 26px rgba(20,40,80,.22);');
    panel.setAttribute('data-mn-safe-probe', 'panel');
    var head = el('div', 'font-weight:700;color:#1d4ed8;margin-bottom:6px;',
      '阶段 0 · 安全版 IndexedDB 探针 v' + VER);
    panel.appendChild(head);
    panel.appendChild(el('div', 'margin-bottom:4px;',
      '本机: ' + selfId() + '   origin: ' + env().origin + '   DB: ' + DB_NAME));
    var e0 = env();
    panel.appendChild(el('div', 'margin-bottom:6px;color:#52606d;',
      'UA: ' + e0.ua.slice(0, 120) + '   分级上限: ' + Math.round(MAX_TOTAL / 1024) + ' KiB'));
    var list = el('div', 'margin-bottom:6px;');
    for (k = 0; k < ids.length; k++) {
      list.appendChild(el('div', 'padding:3px 0;border-top:1px solid rgba(60,110,180,.14);' +
        (ids[k] === selfId() ? 'font-weight:600;' : ''),
        '● ' + ids[k] + '  ' + brief(all[ids[k]])));
    }
    if (!ids.length) list.appendChild(el('div', '', '（尚无可汇总的结果）'));
    panel.appendChild(list);
    var hint = el('div', 'margin:6px 0;color:#8a4b00;',
      '依次打开三个插件面板 → 汇总里出现 confirmed 才算共享成功；' +
      '若出现 isolated，按任务书必须暂停业务迁移。');
    panel.appendChild(hint);

    var ta = el('textarea', 'width:100%;height:96px;box-sizing:border-box;font:10px/1.3 monospace;' +
      'border:1px solid rgba(60,110,180,.3);border-radius:5px;');
    ta.setAttribute('readonly', 'readonly');
    ta.value = JSON.stringify({ collectedAt: iso(), environment: e0, plugins: all }, null, 1);
    panel.appendChild(ta);

    var row = el('div', 'margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;');
    var btnCss = 'border:1px solid rgba(60,110,180,.45);border-radius:5px;padding:4px 8px;' +
      'background:#fff;color:#1d4ed8;font:11px/1.2 -apple-system,sans-serif;cursor:pointer;';
    var bCopy = el('button', btnCss, '复制全部结果');
    bCopy.setAttribute('type', 'button');
    bCopy.onclick = function () {
      copyText(ta.value).then(function (ok) { bCopy.textContent = ok ? '已复制 ✓' : '请手动选中复制'; });
    };
    var bRun = el('button', btnCss, '重跑完整测试');
    bRun.setAttribute('type', 'button');
    bRun.onclick = function () {
      bRun.textContent = '运行中…';
      run({ full: true }).then(function () { bRun.textContent = '重跑完整测试'; });
    };
    var bClean = el('button', btnCss, '清理测试数据');
    bClean.setAttribute('type', 'button');
    bClean.onclick = function () {
      if (!cleanArmed) { cleanArmed = true; bClean.textContent = '再点一次确认清理'; return; }
      cleanArmed = false;
      bClean.textContent = '清理中…';
      cleanup().then(function (r) {
        bClean.textContent = r.ok ? '已清理 ✓' : '清理失败';
        /* cleanup 已删除 RUN_PREFIX 键，下次打开面板会重新跑一次完整测试；
           这里不写回任何标记，也不要触发自动重跑，清理动作保持纯粹。 */
      });
    };
    var bClose = el('button', btnCss, '收起');
    bClose.setAttribute('type', 'button');
    bClose.onclick = function () { panel.style.display = 'none'; };
    row.appendChild(bCopy); row.appendChild(bRun); row.appendChild(bClean); row.appendChild(bClose);
    panel.appendChild(row);
    panel.appendChild(el('div', 'margin-top:6px;color:#52606d;',
      '测试库与正式业务库隔离；清理只删 mnhub.probe.v1 / mnhub.probe.upgrade.v1 与探针结果键。'));
    d.body.appendChild(panel);
  }

  /* ------------------------------------------------------------------ 导出 */
  G.MNSafeProbe = {
    version: VER,
    dbName: DB_NAME,
    upgradeDbName: UPGRADE_DB,
    maxBytes: MAX_TOTAL,
    tiers: SIZES.slice(0),
    run: run,
    results: results,
    cleanup: cleanup,
    render: render,
    self: selfId,
    peers: peers
  };

  function boot() {
    var key = RUN_PREFIX + selfId();
    var first = !lsGet(key);
    run({ full: first }).then(function () { lsSet(key, iso()); });
  }
  /* Node VM / 无 DOM 环境不自动启动；测试可显式置 __MNSAFE_PROBE_NO_AUTOBOOT__ */
  if (!G.__MNSAFE_PROBE_NO_AUTOBOOT__ && hasDOM() && idb() &&
      G.document.addEventListener) {
    if (G.document.readyState === 'loading') {
      G.document.addEventListener('DOMContentLoaded', boot);
    } else { boot(); }
  }

})(typeof window !== 'undefined' ? window
  : (typeof self !== 'undefined' ? self : this));
