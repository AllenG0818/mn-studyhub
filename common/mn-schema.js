/* =====================================================================
 * mn-schema.js · 统一数据结构版本 / 删除墓碑 / 冲突合并 / 备份恢复（0.8.0）
 * ---------------------------------------------------------------------
 * 唯一主源码：common/mn-schema.js。三插件字节一致。
 *
 * 设计目标（对应任务书 §3 / §4 / §12）：
 *   - 记录信封 {schemaVersion,id,createdAt,updatedAt,deviceId,revision,
 *              deletedAt,data}，删除用墓碑而不是物理删除，删除可同步。
 *   - 不只用 updatedAt：revision + deviceId + base 三方比较识别并发修改；
 *     并发冲突不静默丢弃任何一侧，进入 preview 由策略或人工决定。
 *   - 明确区分 本地更新 / 远端更新 / 双方同时更新 / 本地删除 / 远端删除 /
 *     删除与修改冲突 六种状态。
 *   - 导入前自动备份、导入后读取验证、失败回滚；旧版本数据自动迁移。
 *   - 同步包校验：版本、schemaVersion、分片数、总长度、数据结构、
 *     命名空间白名单、单条记录大小、单字段长度。
 *
 * 兼容：0.7.12 及以前是「裸记录」（无信封）。normalize() 识别为
 * schemaVersion 1 并原地包装，migrate() 升到 2；整个过程可回滚。
 * ===================================================================== */
(function (global) {
  'use strict';

  var VER = '3.0.0';
  var CUR = 2;                       /* 当前 schemaVersion */
  var MAX_RECORD = 256 * 1024;       /* 单条记录上限（字符） */
  var MAX_FIELD = 64 * 1024;         /* 单字段上限（字符） */
  var MAX_PACKAGE = 8 * 1024 * 1024; /* 同步包总长上限 */
  var MAX_SHARDS = 64;
  var BACKUP_PREFIX = 'mnhub.core.v3.backup.';
  var BACKUP_MAX = 6;
  var ENVELOPE_KEYS = ['schemaVersion', 'id', 'createdAt', 'updatedAt', 'deviceId', 'revision', 'deletedAt', 'data'];

  /* 允许导入的命名空间白名单。绝不能「符合前缀就允许覆盖」。
   * deny 中的键即便落在 allow 前缀内也拒绝（例如同步配置、密钥）。 */
  var ALLOW_NS = [
    'mnhub.core.v1.store.studyhub.docs',
    'mnhub.core.v1.store.studyhub.pins',
    'mnhub.core.v1.store.studyhub.vault',
    'mnhub.core.v1.store.studyhub.work',
    'mnhub.core.v1.store.studyhub.tombstones',
    'studyhub.work.docs.v1',
    'studyhub.work.pins.v1',
    'studyhub.work.vault.v1',
    'mnhub.mesh.v2.recite.catalog',
    'mnhub.mesh.v2.recite.mastery',
    'mnhub.mesh.v2.recite.wrong',
    'mnhub.mesh.v2.ai.match',
    'mnhub.mesh.v2.quiz.exercise.bank'
  ];
  var DENY_NS = [
    'cloudsync.config', 'cloudsync.state', 'anchor', 'apiKey', 'api_key',
    'token', 'cliToken', 'com.allen.quiz.ai.v1', 'vocab.recite.ai.custom',
    'mnhub.core.v3.backup.', 'mnhub.mesh.v2.presence.', 'mnhub.mesh.v2.registry',
    'mnhub.mesh.v2.out.', 'mnhub.mesh.v2.in.', 'mnhub.mesh.v2.seen.'
  ];
  /* 绝不允许自动删除的用户正式数据命名空间（清理缓存时必须避开） */
  var USER_DATA_NS = ALLOW_NS.slice();

  function now() { return Date.now(); }
  function str(x) { return x == null ? '' : String(x); }
  function num(x, d) { var n = Number(x); return isFinite(n) ? n : (d || 0); }
  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function clone(x) { try { return JSON.parse(JSON.stringify(x)); } catch (e) { return null; } }
  function size(x) { try { return JSON.stringify(x).length; } catch (e) { return Infinity; } }
  /* 第五阶段（B11）：无 id 记录原来用「时间 + 随机数」生成 id，两台设备
     对同一条内容各生成一个 id，合并时无限累积。改为对内容做稳定哈希：
     递归按键名排序、剔除时间 / 设备 / 版本等易变字段，再用双 FNV-1a
     （32 位非加密哈希，只用于去重，不用于安全，见审计报告 R11）。 */
  var VOLATILE_KEYS = { at: 1, createdAt: 1, updatedAt: 1, deviceId: 1,
    device: 1, by: 1, via: 1, revision: 1, schemaVersion: 1, deletedAt: 1 };
  function stableStringify(x) {
    if (x === null || typeof x !== 'object') return JSON.stringify(x === undefined ? null : x);
    if (Array.isArray(x)) {
      var arr = [], i;
      for (i = 0; i < x.length; i++) arr.push(stableStringify(x[i]));
      return '[' + arr.join(',') + ']';
    }
    var ks = Object.keys(x).filter(function (k) { return !VOLATILE_KEYS[k]; }).sort(), out = [], j;
    for (j = 0; j < ks.length; j++)
      out.push(JSON.stringify(ks[j]) + ':' + stableStringify(x[ks[j]]));
    return '{' + out.join(',') + '}';
  }
  function contentId(data) {
    var s = stableStringify(data), h1 = 0x811c9dc5, h2 = 0x01000193, i;
    for (i = 0; i < s.length; i++) {
      h1 = Math.imul(h1 ^ s.charCodeAt(i), 0x01000193) >>> 0;
      h2 = Math.imul(h2 + s.charCodeAt(i) + i, 0x85ebca6b) >>> 0;
    }
    return 'cid-' + ('00000000' + h1.toString(16)).slice(-8) +
      ('00000000' + h2.toString(16)).slice(-8);
  }
  /* 0.7.12 的旧记录用 ISO 字符串时间（"2026-11-10T00:00:00Z"）。
   * 直接 Number() 会得到 NaN 并退化成 now()，让旧记录看起来比新墓碑还新，
   * 删除同步因此失效 —— 这里统一把字符串时间解析成毫秒时间戳。 */
  function ts(x) {
    if (typeof x === 'number' && isFinite(x) && x > 0) return x;
    if (typeof x === 'string' && x) {
      var n = Number(x);
      if (isFinite(n) && n > 0) return n;
      var p = Date.parse(x);
      if (isFinite(p)) return p;
    }
    return now();
  }

  function deviceId(seed) {
    if (seed) return str(seed);
    try {
      var k = 'mnhub.core.v3.deviceId';
      var v = global.localStorage && global.localStorage.getItem(k);
      if (v) return v;
      var id = 'dev-' + now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      if (global.localStorage) global.localStorage.setItem(k, id);
      return id;
    } catch (e) { return 'dev-unknown'; }
  }

  /* ------------------------- 记录信封 ------------------------- */
  function isEnvelope(rec) {
    return isObj(rec) && has(rec, 'schemaVersion') && has(rec, 'data') && has(rec, 'id');
  }

  function normalize(raw, meta) {
    meta = meta || {};
    if (isEnvelope(raw)) {
      var e = clone(raw);
      e.schemaVersion = num(e.schemaVersion, 1);
      e.revision = num(e.revision, 1);
      e.createdAt = num(e.createdAt, now());
      e.updatedAt = num(e.updatedAt, e.createdAt);
      e.deviceId = str(e.deviceId || meta.deviceId || deviceId());
      return e;
    }
    var id = str((isObj(raw) && (raw.id || raw.noteid || raw.key)) || meta.id || '');
    /* 稳定内容哈希：同内容在任意设备、任意时刻都生成同一个 id（B11） */
    if (!id) id = contentId(isObj(raw) ? raw : { value: raw });
    var t = ts(isObj(raw) ? (raw.updatedAt || raw.createdAt || raw.at) : null);
    return {
      schemaVersion: 1,
      id: id,
      createdAt: t,
      updatedAt: t,
      deviceId: str(meta.deviceId || deviceId()),
      revision: 1,
      deletedAt: 0,
      data: clone(raw) || {}
    };
  }

  function migrate(rec, target) {
    target = num(target, CUR);
    var r = normalize(rec);
    if (r.schemaVersion === target) return { ok: true, record: r, migrated: false };
    if (r.schemaVersion === 1 && target === 2) {
      var n = clone(r);
      n.schemaVersion = 2;
      n.revision = Math.max(1, num(r.revision, 1));
      n.deletedAt = num(r.deletedAt, 0);
      n.deviceId = str(r.deviceId || deviceId());
      n.createdAt = num(r.createdAt, now());
      n.updatedAt = Math.max(n.createdAt, num(r.updatedAt, n.createdAt));
      return { ok: true, record: n, migrated: true, from: 1, to: 2 };
    }
    return { ok: false, record: r, error: { code: 'NO_MIGRATION_PATH', message: '不支持从 schemaVersion ' + r.schemaVersion + ' 迁移到 ' + target } };
  }

  function tombstone(id, meta) {
    meta = meta || {};
    return {
      schemaVersion: CUR, id: str(id),
      createdAt: num(meta.createdAt, now()), updatedAt: now(),
      deviceId: str(meta.deviceId || deviceId()),
      revision: num(meta.revision, 1) + 1,
      deletedAt: now(), data: {}
    };
  }
  function isDeleted(rec) { return !!rec && (num(rec.deletedAt, 0) > 0 || (rec.data && rec.data.__deleted === true)); }

  function touch(rec, data, meta) {
    meta = meta || {};
    var r = normalize(rec, meta);
    r.data = clone(data) || {};
    r.updatedAt = now();
    r.revision = num(r.revision, 0) + 1;
    r.deviceId = str(meta.deviceId || deviceId());
    r.schemaVersion = CUR;
    r.deletedAt = 0;
    return r;
  }

  /* ------------------------- 冲突识别 -------------------------
   * 六态：local-only / remote-only / local-newer / remote-newer /
   *       concurrent（双方同时更新）/ delete-vs-modify / both-deleted
   * 判据优先级：deletedAt（墓碑）> revision > updatedAt > deviceId 稳定裁决
   * 不用 updatedAt 独断：revision 相同但 deviceId 不同且 base 不同 -> concurrent
   * ------------------------------------------------------------ */
  function classify(local, remote, base) {
    var L = local ? normalize(local) : null;
    var R = remote ? normalize(remote) : null;
    var B = base ? normalize(base) : null;
    if (!L && !R) return 'none';
    if (!L) return isDeleted(R) ? 'remote-deleted' : 'remote-only';
    if (!R) return isDeleted(L) ? 'local-deleted' : 'local-only';

    var ld = isDeleted(L), rd = isDeleted(R);
    if (ld && rd) return 'both-deleted';
    if (ld !== rd) return 'delete-vs-modify';

    var lr = num(L.revision, 1), rr = num(R.revision, 1);
    var lu = num(L.updatedAt, 0), ru = num(R.updatedAt, 0);
    var ldev = str(L.deviceId), rdev = str(R.deviceId);

    if (B) {
      var br = num(B.revision, 1);
      var lch = lr > br || lu > num(B.updatedAt, 0);
      var rch = rr > br || ru > num(B.updatedAt, 0);
      if (lch && rch && (lr !== rr || ldev !== rdev)) return 'concurrent';
      if (lch && !rch) return 'local-newer';
      if (!lch && rch) return 'remote-newer';
      return 'identical';
    }
    if (lr !== rr) return lr > rr ? 'local-newer' : 'remote-newer';
    if (lu !== ru) return lu > ru ? 'local-newer' : 'remote-newer';
    if (ldev !== rdev) return 'concurrent';   /* 同版本同时间但不同设备 = 并发，不静默裁决 */
    return 'identical';
  }

  function sameData(a, b) {
    try { return JSON.stringify(normalize(a).data) === JSON.stringify(normalize(b).data); }
    catch (e) { return false; }
  }

  /* ------------------------- 合并 -------------------------
   * policy: 'newer' | 'keep-local' | 'keep-remote' | 'manual' | 'union-fields'
   * 返回 { record, conflicts[], applied, strategy }；manual 时冲突不落库。
   * 绝不静默丢弃数据：concurrent 且无明确策略时保留本地 + 把远端放入 conflicts
   * 供 UI 预览 / 人工确认。
   * -------------------------------------------------------- */
  function mergeOne(local, remote, opts) {
    opts = opts || {};
    var policy = opts.policy || 'newer';
    var kind = classify(local, remote, opts.base);
    var conflict = {
      id: str((remote && (remote.id || remote.data && remote.data.id)) || (local && local.id) || ''),
      kind: kind,
      local: local ? { revision: num(normalize(local).revision, 1), updatedAt: num(normalize(local).updatedAt, 0), deviceId: str(normalize(local).deviceId), deleted: isDeleted(local) } : null,
      remote: remote ? { revision: num(normalize(remote).revision, 1), updatedAt: num(normalize(remote).updatedAt, 0), deviceId: str(normalize(remote).deviceId), deleted: isDeleted(remote) } : null,
      requiresConfirmation: false, chosen: null
    };

    if (kind === 'none') return { record: null, conflict: null, applied: false, strategy: 'none' };
    if (kind === 'local-only') { conflict.chosen = 'local'; return { record: normalize(local), conflict: conflict, applied: true, strategy: 'local-only' }; }
    if (kind === 'remote-only') { conflict.chosen = 'remote'; return { record: normalize(remote), conflict: conflict, applied: true, strategy: 'remote-only' }; }
    if (kind === 'identical') { conflict.chosen = 'local'; return { record: normalize(local), conflict: conflict, applied: true, strategy: 'identical' }; }
    if (kind === 'both-deleted') { conflict.chosen = 'tombstone'; return { record: normalize(remote), conflict: conflict, applied: true, strategy: 'both-deleted' }; }

    if (kind === 'local-deleted') {
      /* 本地删了，远端没有 -> 保留墓碑，阻止复活 */
      conflict.chosen = 'local';
      return { record: normalize(local), conflict: conflict, applied: true, strategy: 'keep-tombstone' };
    }
    if (kind === 'remote-deleted') {
      conflict.chosen = 'remote';
      return { record: normalize(remote), conflict: conflict, applied: true, strategy: 'propagate-tombstone' };
    }
    if (kind === 'delete-vs-modify') {
      /* 删除与修改冲突：默认「保留被修改的数据 + 标记需人工确认」，绝不静默丢弃 */
      conflict.requiresConfirmation = true;
      var mod = isDeleted(local) ? normalize(remote) : normalize(local);
      if (policy === 'keep-remote') { mod = normalize(remote); conflict.chosen = 'remote'; }
      else if (policy === 'keep-local') { mod = normalize(local); conflict.chosen = 'local'; }
      else if (policy === 'newer') {
        var lr2 = normalize(local), rr2 = normalize(remote);
        mod = num(rr2.updatedAt, 0) > num(lr2.updatedAt, 0) ? rr2 : lr2;
        conflict.chosen = mod === rr2 ? 'remote' : 'local';
        if (isDeleted(mod)) conflict.requiresConfirmation = true;
      } else { conflict.chosen = 'pending'; return { record: null, conflict: conflict, applied: false, strategy: 'manual' }; }
      return { record: mod, conflict: conflict, applied: true, strategy: 'delete-vs-modify:' + conflict.chosen };
    }
    if (kind === 'concurrent') {
      conflict.requiresConfirmation = true;
      if (policy === 'manual') return { record: null, conflict: conflict, applied: false, strategy: 'manual' };
      if (policy === 'keep-local') { conflict.chosen = 'local'; return { record: normalize(local), conflict: conflict, applied: true, strategy: 'keep-local' }; }
      if (policy === 'keep-remote') { conflict.chosen = 'remote'; return { record: normalize(remote), conflict: conflict, applied: true, strategy: 'keep-remote' }; }
      if (policy === 'union-fields') {
        var merged = normalize(local), rd = normalize(remote).data;
        for (var k in rd) if (has(rd, k) && !has(merged.data, k)) merged.data[k] = rd[k];
        merged.revision = Math.max(num(normalize(local).revision, 1), num(normalize(remote).revision, 1)) + 1;
        merged.updatedAt = now();
        conflict.chosen = 'union';
        return { record: merged, conflict: conflict, applied: true, strategy: 'union-fields' };
      }
      /* newer 策略下遇到并发：保留本地，把远端完整放进 conflict 供预览，等待确认 */
      conflict.chosen = 'pending';
      conflict.remoteData = clone(normalize(remote).data);
      return { record: normalize(local), conflict: conflict, applied: false, strategy: 'concurrent:pending-review' };
    }
    if (kind === 'local-newer') { conflict.chosen = 'local'; return { record: normalize(local), conflict: conflict, applied: true, strategy: 'local-newer' }; }
    conflict.chosen = 'remote';
    return { record: normalize(remote), conflict: conflict, applied: true, strategy: 'remote-newer' };
  }

  /* 合并两个集合（数组或 {id:record}）。墓碑保留，删除不会被远端复活。 */
  function mergeSets(localList, remoteList, opts) {
    opts = opts || {};
    var L = {}, R = {}, i, rec;
    var la = Array.isArray(localList) ? localList : Object.keys(isObj(localList) ? localList : {}).map(function (k) { return localList[k]; });
    var ra = Array.isArray(remoteList) ? remoteList : Object.keys(isObj(remoteList) ? remoteList : {}).map(function (k) { return remoteList[k]; });
    for (i = 0; i < la.length; i++) { rec = normalize(la[i]); L[rec.id] = rec; }
    for (i = 0; i < ra.length; i++) { rec = normalize(ra[i]); R[rec.id] = rec; }
    var ids = {}, out = [], conflicts = [], pending = [], applied = 0;
    for (var k in L) ids[k] = 1;
    for (var j in R) ids[j] = 1;
    var keys = Object.keys(ids).sort();
    for (i = 0; i < keys.length; i++) {
      var id = keys[i];
      var m = mergeOne(L[id] || null, R[id] || null, opts);
      if (m.conflict) { conflicts.push(m.conflict); if (m.conflict.requiresConfirmation && !m.applied) pending.push(m.conflict); }
      if (m.applied && m.record) { out.push(m.record); applied++; }
      else if (!m.applied && L[id]) out.push(L[id]);          /* 待确认时保留本地，不丢 */
      else if (!m.applied && m.record) out.push(m.record);   /* manual 未落库也保留候选记录 */
    }
    return { records: out, conflicts: conflicts, pending: pending, applied: applied,
      tombstones: out.filter(isDeleted).length, total: out.length };
  }

  function previewMerge(localList, remoteList, opts) {
    var r = mergeSets(localList, remoteList, Object.assign({}, opts, { policy: opts && opts.policy || 'newer' }));
    return {
      total: r.total, applied: r.applied,
      conflicts: r.conflicts.filter(function (c) { return c.kind !== 'identical' && c.kind !== 'local-only' && c.kind !== 'remote-only'; }),
      pending: r.pending,
      summary: {
        localOnly: r.conflicts.filter(function (c) { return c.kind === 'local-only'; }).length,
        remoteOnly: r.conflicts.filter(function (c) { return c.kind === 'remote-only'; }).length,
        localNewer: r.conflicts.filter(function (c) { return c.kind === 'local-newer'; }).length,
        remoteNewer: r.conflicts.filter(function (c) { return c.kind === 'remote-newer'; }).length,
        concurrent: r.conflicts.filter(function (c) { return c.kind === 'concurrent'; }).length,
        deleteVsModify: r.conflicts.filter(function (c) { return c.kind === 'delete-vs-modify'; }).length,
        tombstones: r.tombstones
      }
    };
  }

  /* ------------------------- 备份 / 恢复 ------------------------- */
  function ls() { try { return global.localStorage || null; } catch (e) { return null; } }

  function backup(keys, label) {
    var s = ls(); if (!s) return { ok: false, error: 'localStorage 不可用' };
    try {
      var snap = { v: 1, at: now(), label: str(label || 'auto'), device: deviceId(), keys: {} };
      for (var i = 0; i < keys.length; i++) {
        var k = str(keys[i]);
        if (!allowed(k)) continue;
        var v = s.getItem(k);
        if (v !== null) snap.keys[k] = v;
      }
      var id = BACKUP_PREFIX + snap.at + '-' + Math.random().toString(36).slice(2, 6);
      s.setItem(id, JSON.stringify(snap));
      /* 只保留最近 BACKUP_MAX 份备份，备份本身不算用户正式数据 */
      var all = [];
      for (var q = 0; q < s.length; q++) { var kk = s.key(q); if (kk && kk.indexOf(BACKUP_PREFIX) === 0) all.push(kk); }
      all.sort();
      while (all.length > BACKUP_MAX) { s.removeItem(all.shift()); }
      return { ok: true, id: id, at: snap.at, keys: Object.keys(snap.keys).length, bytes: size(snap) };
    } catch (e) { return { ok: false, error: str(e && e.message || e) }; }
  }

  function listBackups() {
    var s = ls(); if (!s) return [];
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var k = s.key(i);
      if (!k || k.indexOf(BACKUP_PREFIX) !== 0) continue;
      try { var b = JSON.parse(s.getItem(k) || '{}'); out.push({ id: k, at: num(b.at), label: str(b.label), keys: Object.keys(b.keys || {}).length }); } catch (e) {}
    }
    return out.sort(function (a, b) { return b.at - a.at; });
  }

  function verifyBackup(id, keys) {
    var s = ls(); if (!s) return { ok: false, error: 'localStorage 不可用' };
    try {
      var b = JSON.parse(s.getItem(id) || 'null');
      if (!b || !b.keys) return { ok: false, error: '备份不存在或结构损坏' };
      var bad = [];
      for (var i = 0; i < keys.length; i++) {
        var k = str(keys[i]);
        if (!has(b.keys, k)) continue;
        if (s.getItem(k) !== b.keys[k]) bad.push(k);
      }
      return { ok: bad.length === 0, mismatch: bad, checked: keys.length };
    } catch (e) { return { ok: false, error: str(e && e.message || e) }; }
  }

  function restore(id) {
    var s = ls(); if (!s) return { ok: false, error: 'localStorage 不可用' };
    try {
      var b = JSON.parse(s.getItem(id) || 'null');
      if (!b || !b.keys) return { ok: false, error: '备份不存在或结构损坏' };
      var ks = Object.keys(b.keys), n = 0;
      for (var i = 0; i < ks.length; i++) { if (!allowed(ks[i])) continue; s.setItem(ks[i], b.keys[ks[i]]); n++; }
      var v = verifyBackup(id, ks);
      return { ok: v.ok, restored: n, mismatch: v.mismatch || [], error: v.error || null };
    } catch (e) { return { ok: false, error: str(e && e.message || e) }; }
  }

  /* ------------------------- 命名空间与安全校验 ------------------------- */
  function allowed(key) {
    var k = str(key);
    if (!k) return false;
    for (var i = 0; i < DENY_NS.length; i++) if (k.indexOf(DENY_NS[i]) >= 0) return false;
    for (var j = 0; j < ALLOW_NS.length; j++) if (k.indexOf(ALLOW_NS[j]) === 0) return true;
    return false;
  }

  function checkStringLengths(v, path, errors, depth) {
    depth = depth || 0;
    if (depth > 12) { errors.push(path + ': 嵌套过深'); return; }
    if (typeof v === 'string') { if (v.length > MAX_FIELD) errors.push(path + ': 字段长度 ' + v.length + ' 超过 ' + MAX_FIELD); return; }
    if (Array.isArray(v)) { for (var i = 0; i < v.length; i++) checkStringLengths(v[i], path + '[' + i + ']', errors, depth + 1); return; }
    if (isObj(v)) { for (var k in v) if (has(v, k)) checkStringLengths(v[k], path + '.' + k, errors, depth + 1); }
  }

  /* 同步包全量校验。返回 {ok, errors[], warnings[], stats{}} */
  function validatePackage(pack, opts) {
    opts = opts || {};
    var errors = [], warnings = [], stats = { keys: 0, records: 0, bytes: 0, shards: 0 };
    if (!isObj(pack)) return { ok: false, errors: ['同步包不是对象'], warnings: warnings, stats: stats };
    if (str(pack.format) !== 'mnhub.cloud') errors.push('format 不是 mnhub.cloud');
    if (num(pack.v, 0) !== 1 && num(pack.v, 0) !== 2) errors.push('包版本 pack.v 缺失或不支持：' + str(pack.v));
    if (num(pack.schemaVersion, 0) > CUR) errors.push('schemaVersion ' + pack.schemaVersion + ' 高于本机 ' + CUR + '，拒绝导入（请先升级）');
    else if (num(pack.schemaVersion, 0) > 0 && num(pack.schemaVersion, 0) < CUR) warnings.push('同步包 schemaVersion=' + pack.schemaVersion + '，导入时将自动迁移到 ' + CUR);
    if (pack.schemaVersion === undefined) warnings.push('同步包缺少 schemaVersion，按旧版 v1 处理');
    if (!isObj(pack.studyhub)) errors.push('studyhub 段缺失或不是对象');
    if (pack.store && !isObj(pack.store)) errors.push('store 段不是对象');

    var sh = isObj(pack.studyhub) ? pack.studyhub : {};
    ['docs', 'pins', 'vault'].forEach(function (name) {
      if (sh[name] === undefined) return;
      if (!isObj(sh[name])) { errors.push('studyhub.' + name + ' 不是对象'); return; }
      ['docs', 'pins', 'folders', 'groups', 'recycle', 'items'].forEach(function (f) {
        if (sh[name][f] !== undefined && !Array.isArray(sh[name][f])) errors.push('studyhub.' + name + '.' + f + ' 不是数组');
      });
      ['docs', 'pins', 'items'].forEach(function (f) {
        var arr = sh[name][f];
        if (!Array.isArray(arr)) return;
        stats.records += arr.length;
        arr.forEach(function (rec, i) {
          if (size(rec) > MAX_RECORD) errors.push('studyhub.' + name + '.' + f + '[' + i + '] 单条记录超过 ' + MAX_RECORD);
          checkStringLengths(rec, 'studyhub.' + name + '.' + f + '[' + i + ']', errors);
        });
      });
    });

    if (pack.store && isObj(pack.store.data)) {
      var ks = Object.keys(pack.store.data);
      stats.keys = ks.length;
      ks.forEach(function (k) {
        if (!allowed(k)) { errors.push('命名空间白名单拒绝：' + k); return; }
        var v = pack.store.data[k], sv = size(v);
        stats.bytes += sv;
        if (sv > MAX_RECORD) errors.push(k + ': 单条记录超过 ' + MAX_RECORD);
        checkStringLengths(v, k, errors);
      });
    }
    if (pack.meta) {
      var m = pack.meta;
      if (num(m.chunks, 0) > MAX_SHARDS) errors.push('分片数 ' + m.chunks + ' 超过上限 ' + MAX_SHARDS);
      if (num(m.chunks, 0) < 0) errors.push('分片数为负');
      stats.shards = num(m.chunks, 0);
      if (m.bytes !== undefined && num(m.bytes, 0) < 0) errors.push('总长度为负');
      if (m.schemaVersion !== undefined && num(m.schemaVersion, 0) > CUR) errors.push('meta.schemaVersion 高于本机');
    }
    var total = size(pack);
    if (total > MAX_PACKAGE) errors.push('同步包总长 ' + total + ' 超过 ' + MAX_PACKAGE);
    if (opts.expectBytes !== undefined && num(opts.expectBytes, -1) !== total && opts.expectBytes !== null) {
      errors.push('总长度不符：声明 ' + opts.expectBytes + '，实际 ' + total);
    }
    if (opts.expectShards !== undefined && num(opts.expectShards, -1) !== stats.shards) {
      errors.push('分片数不符：声明 ' + opts.expectShards + '，实际 ' + stats.shards);
    }
    stats.totalBytes = total;
    return { ok: errors.length === 0, errors: errors, warnings: warnings, stats: stats };
  }

  /* 分片一致性：缺片必须显式报错，不允许用空串补位蒙混过哈希 */
  function assembleShards(vals, meta) {
    var n = num(meta && meta.chunks, 0);
    if (n <= 0 || n > MAX_SHARDS) return { ok: false, error: '分片数非法：' + n };
    var parts = [], missing = [];
    for (var i = 0; i < n; i++) {
      var k = 'mnhubSync' + i;
      var v = vals ? vals[k] : undefined;
      if (typeof v !== 'string' || !v.length) missing.push(i);
      else parts.push(v);
    }
    if (missing.length) return { ok: false, error: '缺少分片：' + missing.join(','), missing: missing };
    var text = parts.join('');
    if (meta && meta.bytes !== undefined && num(meta.bytes, -1) !== text.length) {
      return { ok: false, error: '总长度不符：声明 ' + meta.bytes + '，实际 ' + text.length };
    }
    return { ok: true, text: text, shards: n, bytes: text.length };
  }

  function usage() {
    var s = ls(); if (!s) return { ok: false, total: 0, namespaces: {} };
    var out = { ok: true, total: 0, keys: 0, namespaces: {}, userData: 0, caches: 0 };
    for (var i = 0; i < s.length; i++) {
      var k = s.key(i); if (!k) continue;
      var v = ''; try { v = s.getItem(k) || ''; } catch (e) {}
      var b = k.length + v.length;
      out.total += b; out.keys++;
      var ns = k.split('.').slice(0, 4).join('.');
      out.namespaces[ns] = (out.namespaces[ns] || 0) + b;
      if (isUserKey(k)) out.userData += b; else out.caches += b;
    }
    return out;
  }
  function isUserKey(k) {
    for (var i = 0; i < USER_DATA_NS.length; i++) if (k.indexOf(USER_DATA_NS[i]) === 0) return true;
    return false;
  }
  function isCacheKey(k) { return !isUserKey(k); }

  var api = {
    version: VER,
    CURRENT_SCHEMA: CUR,
    MAX_RECORD: MAX_RECORD, MAX_FIELD: MAX_FIELD, MAX_PACKAGE: MAX_PACKAGE, MAX_SHARDS: MAX_SHARDS,
    ALLOW_NS: ALLOW_NS.slice(), DENY_NS: DENY_NS.slice(), USER_DATA_NS: USER_DATA_NS.slice(),
    deviceId: deviceId,
    isEnvelope: isEnvelope, normalize: normalize, migrate: migrate, touch: touch,
    contentId: contentId, stableStringify: stableStringify,
    tombstone: tombstone, isDeleted: isDeleted,
    classify: classify, mergeOne: mergeOne, mergeSets: mergeSets, previewMerge: previewMerge,
    backup: backup, listBackups: listBackups, verifyBackup: verifyBackup, restore: restore,
    allowed: allowed, validatePackage: validatePackage, assembleShards: assembleShards,
    usage: usage, isUserKey: isUserKey, isCacheKey: isCacheKey
  };
  global.MNSchema = api;
})(typeof window !== 'undefined' ? window : this);
