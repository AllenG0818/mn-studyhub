/* 0.8.0 第二阶段 · 业务对象 schemaVersion / 迁移 / 导入覆盖保护 / 恢复策略
 * ==========================================================================
 * 唯一主源码，三个插件产物逐字节一致（不含任何身份占位符）。
 *
 * 背景（审计报告 F31 / B10 / B12 / B15 / B17）：
 *   第一阶段只解决了「记录信封」层面的 schemaVersion=2、墓碑、六态冲突、
 *   导入前备份与包校验；业务对象自身仍各写各的 v（1 / 2 / 3），读取端
 *   从不校验也不升级，导入时旧包可覆盖本机新数据，插件自有的存储键
 *   （背诵卡组 / 刷题置顶 / 摘录 / 扫描节流）还不在备份白名单内。
 *
 * 本模块补齐第二阶段剩余三项：
 *   ① 业务对象自身的 objSchema 版本标记 + 读取端只读校验 + 无损迁移；
 *   ② 导入覆盖风险评估（旧包覆盖新数据时拒绝，force 才能显式覆盖）；
 *   ③ 自建备份 / 恢复 / 独立回读验证，覆盖全部注册业务键与目录分片。
 *
 * 功能性零影响口径（与第六阶段一致）：
 *   · 默认路径绝不写回业务数据。readSafe() 只做结构校验并留痕，
 *     返回调用方传入的原值；只有显式 apply()/restore() 才落盘。
 *   · 版本标记放在独立 status 键，不往业务对象里塞字段 —— 背诵卡组、
 *     置顶、掌握度等是「字典型」对象，多一个键就会被业务当成一条记录。
 *   · 迁移只补容器字段与统一 v，不删除任何既有字段 / 条目；
 *     业务代码从不读取 v 字段，统一 v 不改变任何分支行为。
 *   · 迁移前强制备份、写后独立回读、任一步失败整体回滚到原字符串。
 *   · 不碰 DOM、不注册事件、不发请求、不改 Star-Relay 协议、不改业务 HTML。
 *
 * 运行：由 config/plugins.json 注册，在 mn-schema.js 之后、业务脚本之前加载。
 * 测试：node tests/stage2-recovery.test.js（隔离 mock storage 的恢复演练）。
 */
(function (global) {
  'use strict';

  var VER = '3.0.0';
  var OBJ_SCHEMA = 1;                    /* 业务对象 schema 版本，独立于记录信封的 2 */
  var STATUS_KEY = 'mnhub.mesh.v2.objschema.status';
  var BACKUP_PREFIX = 'mnhub.mesh.v2.objschema.backup.';
  var SHARD_PREFIX = 'mnhub.mesh.v2.recite.catalog.shard.';
  var BACKUP_MAX = 6;
  var MAX_VALUE = 256 * 1024;            /* 单个业务对象上限（字符） */
  var MAX_FIELD = 64 * 1024;             /* 单字段上限（字符） */
  var ISSUE_MAX = 50;                    /* 读取端留痕上限，避免内存膨胀 */

  /* ------------------------- 业务对象注册表 ------------------------- *
   * kind:
   *   record —— 带 v 的记录型对象，可统一 v、补齐容器字段；
   *   dict   —— 字典型（键即业务条目），严禁新增任何键；
   *   array  —— 数组型。
   * owner 只用于报告分组，不参与任何读写判定。
   */
  var OBJECTS = [
    { key: 'mnhub.mesh.v2.recite.catalog', name: '知识点目录', kind: 'record', v: 3,
      containers: { items: [], stats: {} }, owner: 'shared', sharded: true },
    { key: 'mnhub.mesh.v2.quiz.exercise.bank', name: '习题库', kind: 'record', v: 1,
      containers: { sources: [], questions: [], stats: {} }, owner: 'shared' },
    { key: 'mnhub.mesh.v2.recite.wrong', name: '错题索引', kind: 'record', v: 1,
      containers: { byNote: {}, noteIds: [], stats: {} }, owner: 'shared' },
    { key: 'mnhub.mesh.v2.recite.mastery', name: '共享掌握度', kind: 'record', v: 2,
      containers: { stats: {} }, owner: 'shared' },
    { key: 'mnhub.mesh.v2.ai.match', name: 'AI 比对结果', kind: 'record', v: 1,
      containers: { byQuestion: {}, stats: {} }, owner: 'shared' },
    { key: 'vocab.recite.recite.deck.v1', name: '背诵卡组', kind: 'dict', owner: 'vocab' },
    { key: 'mn.quiz.recite.docexcerpts.v1', name: '文档摘录', kind: 'array', owner: 'quiz' },
    { key: 'mn.quiz.recite.scanned.v1', name: '扫描节流', kind: 'dict', owner: 'quiz' },
    { key: 'mn.quiz.recite.pins.v1', name: '刷题置顶', kind: 'dict', owner: 'quiz' },
    { key: 'mn.quiz.recite.mastery.v1', name: '刷题掌握度', kind: 'dict', owner: 'quiz' },
    { key: 'mnhub.core.v1.store.studyhub.docs', name: '学习稿', kind: 'record', v: 1,
      containers: { docs: [], ui: {} }, owner: 'hub' },
    { key: 'mnhub.core.v1.store.studyhub.pins', name: 'Pin', kind: 'record', v: 1,
      containers: { pins: [], folders: [], groups: [], recycle: [], ui: {} }, owner: 'hub' },
    { key: 'mnhub.core.v1.store.studyhub.vault', name: '资料库', kind: 'record', v: 1,
      containers: { items: [], folders: [], ui: {} }, owner: 'hub' },
    { key: 'mnhub.core.v1.store.studyhub.work', name: '工作台数据', kind: 'dict', owner: 'hub' },
    { key: 'mnhub.core.v1.store.studyhub.tombstones', name: '删除墓碑', kind: 'dict', owner: 'hub' }
  ];
  var MAP = Object.create(null);
  for (var i = 0; i < OBJECTS.length; i++) MAP[OBJECTS[i].key] = OBJECTS[i];

  /* ------------------------- 基础工具 ------------------------- */
  function now() { return Date.now(); }
  function str(x) { return x == null ? '' : String(x); }
  function num(x, d) { var n = Number(x); return isFinite(n) ? n : (d || 0); }
  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function clone(x) { try { return JSON.parse(JSON.stringify(x)); } catch (e) { return null; } }
  function size(x) { try { return JSON.stringify(x).length; } catch (e) { return Infinity; } }
  function ls(storage) {
    if (storage) return storage;
    try { return global.localStorage || null; } catch (e) { return null; }
  }
  function rawOf(storage, key) {
    var s = ls(storage); if (!s) return null;
    try { return s.getItem(key); } catch (e) { return null; }
  }
  function parsedOf(storage, key) {
    var v = rawOf(storage, key);
    if (v == null) return null;
    try { return JSON.parse(v); } catch (e) { return undefined; }  /* undefined = 损坏 */
  }
  function putRaw(storage, key, text) {
    var s = ls(storage); if (!s) return false;
    try { s.setItem(key, text); return true; } catch (e) { return false; }
  }
  function putJSON(storage, key, value) {
    var t;
    try { t = JSON.stringify(value); } catch (e) { return false; }
    return putRaw(storage, key, t);
  }
  function removeKey(storage, key) {
    var s = ls(storage); if (!s) return;
    try { s.removeItem(key); } catch (e) {}
  }
  function allKeys(storage) {
    var s = ls(storage), out = [];
    if (!s) return out;
    try {
      for (var i = 0; i < s.length; i++) { var k = s.key(i); if (k) out.push(k); }
    } catch (e) {}
    return out;
  }
  function checkStringLengths(v, path, errors, depth) {
    depth = depth || 0;
    if (depth > 10) { errors.push(path + ': 嵌套过深'); return; }
    if (typeof v === 'string') {
      if (v.length > MAX_FIELD) errors.push(path + ': 字段长度超过 ' + MAX_FIELD);
      return;
    }
    if (Array.isArray(v)) {
      for (var i = 0; i < v.length; i++) checkStringLengths(v[i], path + '[' + i + ']', errors, depth + 1);
      return;
    }
    if (isObj(v)) for (var k in v) if (has(v, k)) checkStringLengths(v[k], path + '.' + k, errors, depth + 1);
  }

  var issues = [];
  function note(key, kind, detail) {
    issues.push({ key: key, kind: kind, detail: detail, at: now() });
    if (issues.length > ISSUE_MAX) issues.shift();
  }

  /* ------------------------- 读取端只读校验 ------------------------- *
   * 接入 mn-study-enhance.js 的 get()：默认返回调用方传入的原值，
   * 只做结构校验并留痕。非注册键零成本直接返回。
   * opts.normalize=true 时返回归一化副本，但绝不写回存储。
   */
  function readSafe(key, raw, fallback, opts) {
    var spec = MAP[key];
    if (!spec) return raw;
    /* 读取端是高频路径（目录 / 分片每次渲染都经过 get()），默认只做浅层
       结构校验；字段长度与总大小的深度扫描留给导入包校验与显式 scan()。
       这样接入读取端不会给大目录带来额外的整对象遍历开销。 */
    var v = validate(key, raw, { deep: false });
    if (!v.ok) {
      note(key, 'invalid', v.errors.slice(0, 3).join('；'));
      return fallback === undefined ? raw : fallback;
    }
    if (v.warnings.length) note(key, 'warning', v.warnings.slice(0, 3).join('；'));
    if (opts && opts.normalize) {
      var n = normalize(key, raw);
      return n.ok ? n.value : raw;
    }
    return raw;
  }

  function validate(key, value, opts) {
    var spec = MAP[key];
    if (!spec) return { ok: true, skipped: true, errors: [], warnings: [], bytes: 0, items: 0 };
    var deep = !opts || opts.deep !== false;
    var errors = [], warnings = [], bytes = 0, items = 0;
    if (value === undefined) return { ok: false, errors: ['值无法解析（JSON 损坏）'], warnings: warnings, bytes: 0, items: 0 };
    if (spec.kind === 'array') {
      if (!Array.isArray(value)) errors.push('应为数组，实际为 ' + (value === null ? 'null' : typeof value));
      else items = value.length;
    } else if (!isObj(value)) {
      errors.push('应为对象，实际为 ' + (value === null ? 'null' : typeof value));
    } else if (spec.kind === 'dict') {
      items = Object.keys(value).length;
      /* 字典型绝不增删键，只检查类型与大小 */
    } else {
      var cs = spec.containers || {};
      for (var k in cs) if (has(cs, k) && !has(value, k)) warnings.push('缺少容器字段 ' + k + '（迁移可补齐）');
      for (var f in spec.containers) if (has(spec.containers, f)) {
        var arr = value[f];
        if (Array.isArray(arr)) items += arr.length;
      }
      if (has(value, 'v') && num(value.v, 0) !== spec.v) warnings.push('v=' + str(value.v) + ' 与统一版本 ' + spec.v + ' 不一致');
    }
    if (deep) {
      bytes = size(value);
      if (bytes > MAX_VALUE) errors.push('对象长度 ' + bytes + ' 超过 ' + MAX_VALUE);
      checkStringLengths(value, key, errors);
    }
    return { ok: errors.length === 0, errors: errors, warnings: warnings, bytes: bytes, items: items };
  }

  /* 纯函数归一化：深拷贝后补容器字段、统一 v；字典 / 数组型不改键集合。 */
  function normalize(key, raw) {
    var spec = MAP[key];
    if (!spec) return { ok: false, error: '未注册的业务对象' };
    var out = clone(raw);
    if (out === null) return { ok: false, error: '对象不可序列化' };
    var changes = [];
    if (spec.kind === 'record' && isObj(out)) {
      var cs = spec.containers || {};
      for (var k in cs) if (has(cs, k) && !has(out, k)) {
        out[k] = clone(cs[k]);
        changes.push('补齐 ' + k);
      }
      if (!has(out, 'v') || num(out.v, 0) !== spec.v) {
        changes.push('v ' + str(out.v) + ' → ' + spec.v);
        out.v = spec.v;
      }
    }
    var v = validate(key, out);
    if (!v.ok) return { ok: false, error: v.errors.join('；'), changes: changes };
    return { ok: true, value: out, changes: changes, before: size(raw), after: size(out) };
  }

  /* ------------------------- 只读扫描 / 迁移计划 ------------------------- */
  function statusOf(storage) {
    var s = parsedOf(storage, STATUS_KEY);
    return isObj(s) ? s : null;
  }
  function versionOf(status, key) {
    if (!status || !isObj(status.objects) || !isObj(status.objects[key])) return 0;
    return num(status.objects[key].version, 0);
  }
  function scan(storage) {
    var s = ls(storage);
    var status = statusOf(storage);
    var objects = [], corrupt = [], legacy = [], missing = [], totalBytes = 0, present = 0;
    for (var i = 0; i < OBJECTS.length; i++) {
      var spec = OBJECTS[i], rawText = rawOf(storage, spec.key), parsed;
      if (rawText == null) {
        objects.push({ key: spec.key, name: spec.name, kind: spec.kind, owner: spec.owner,
          state: 'missing', present: false, version: 0, bytes: 0, items: 0, issues: [] });
        missing.push(spec.key);
        continue;
      }
      parsed = parsedOf(storage, spec.key);
      var v = validate(spec.key, parsed);
      present++; totalBytes += v.bytes;
      var version = versionOf(status, spec.key);
      var state = !v.ok ? 'corrupt' : (version >= OBJ_SCHEMA ? 'current' : 'legacy');
      if (state === 'corrupt') corrupt.push(spec.key);
      if (state === 'legacy') legacy.push(spec.key);
      objects.push({ key: spec.key, name: spec.name, kind: spec.kind, owner: spec.owner,
        state: state, present: true, version: version, bytes: v.bytes, items: v.items,
        issues: v.errors.concat(v.warnings), sharded: !!spec.sharded });
    }
    var shards = 0, shardBytes = 0;
    var ks = allKeys(storage);
    for (var j = 0; j < ks.length; j++) {
      if (ks[j].indexOf(SHARD_PREFIX) === 0) { shards++; shardBytes += str(rawOf(storage, ks[j])).length; }
    }
    var risks = [];
    if (corrupt.length) risks.push('存在 ' + corrupt.length + ' 个结构损坏的业务对象，迁移前需人工确认');
    if (legacy.length) risks.push('存在 ' + legacy.length + ' 个未标记 objSchema 的业务对象');
    if (!status) risks.push('尚未建立业务对象版本台账（status 键缺失）');
    return {
      ok: !!s, at: now(), current: OBJ_SCHEMA, status: status,
      objects: objects, shards: shards, shardBytes: shardBytes,
      summary: { total: OBJECTS.length, present: present, missing: missing.length,
        legacy: legacy.length, corrupt: corrupt.length, current: OBJECTS.length - legacy.length - corrupt.length - missing.length,
        bytes: totalBytes },
      lists: { legacy: legacy, corrupt: corrupt, missing: missing },
      risks: risks
    };
  }

  function backupKeysFor(storage) {
    var keys = [STATUS_KEY], i;
    for (i = 0; i < OBJECTS.length; i++) keys.push(OBJECTS[i].key);
    var ks = allKeys(storage);
    for (i = 0; i < ks.length; i++) if (ks[i].indexOf(SHARD_PREFIX) === 0) keys.push(ks[i]);
    return keys;
  }
  function plan(storage) {
    var sc = scan(storage);
    var targets = [], skip = [], i;
    for (i = 0; i < sc.objects.length; i++) {
      var o = sc.objects[i];
      if (!o.present) { skip.push({ key: o.key, reason: '本机不存在，无需迁移' }); continue; }
      if (o.state === 'corrupt') { skip.push({ key: o.key, reason: '结构损坏，拒绝自动迁移' }); continue; }
      if (o.state === 'current') { skip.push({ key: o.key, reason: '已是 objSchema ' + OBJ_SCHEMA }); continue; }
      targets.push({ key: o.key, name: o.name, from: o.version, to: OBJ_SCHEMA, bytes: o.bytes });
    }
    return { ok: sc.ok, at: sc.at, current: OBJ_SCHEMA, targets: targets, skip: skip,
      backupKeys: backupKeysFor(storage), risks: sc.risks, scan: sc };
  }

  /* ------------------------- 自建备份 / 恢复 ------------------------- *
   * 与 MNSchema.backup 的区别：后者只备份「允许导入」的白名单键，
   * 插件自有的卡组 / 置顶 / 摘录 / 扫描节流不在其中。本模块按注册表
   * 全量备份（含目录分片），并保存原始字符串，恢复可逐字节还原。
   */
  function backup(storage, keys, label) {
    var s = ls(storage);
    if (!s) return { ok: false, error: 'localStorage 不可用' };
    try {
      var snap = { v: 1, at: now(), label: str(label || 'auto'), keys: {}, missing: [] };
      for (var i = 0; i < keys.length; i++) {
        var k = str(keys[i]);
        if (k.indexOf(BACKUP_PREFIX) === 0) continue;
        var v = rawOf(storage, k);
        if (v === null) snap.missing.push(k); else snap.keys[k] = v;
      }
      var id = BACKUP_PREFIX + snap.at + '-' + Math.random().toString(36).slice(2, 7);
      if (!putJSON(storage, id, snap)) return { ok: false, error: '备份写入失败' };
      var existing = allKeys(storage), all = [];
      for (var j = 0; j < existing.length; j++) {
        var kk = existing[j];
        if (kk && kk.indexOf(BACKUP_PREFIX) === 0) all.push(kk);
      }
      all.sort();
      while (all.length > BACKUP_MAX) { removeKey(storage, all.shift()); }
      return { ok: true, id: id, at: snap.at, keys: Object.keys(snap.keys).length,
        missing: snap.missing.length, bytes: size(snap) };
    } catch (e) { return { ok: false, error: str(e && e.message || e) }; }
  }
  function backups(storage) {
    var ks = allKeys(storage), out = [];
    for (var i = 0; i < ks.length; i++) {
      if (ks[i].indexOf(BACKUP_PREFIX) !== 0) continue;
      var b = parsedOf(storage, ks[i]);
      if (isObj(b)) out.push({ id: ks[i], at: num(b.at), label: str(b.label),
        keys: isObj(b.keys) ? Object.keys(b.keys).length : 0,
        missing: Array.isArray(b.missing) ? b.missing.length : 0 });
    }
    return out.sort(function (a, b) { return b.at - a.at; });
  }
  /* 备份自身的结构完整性：只检查备份文件，不与「当前值」比对。
     备份是迁移前的快照，迁移后当前值必然不同，不能用它做恢复预检。 */
  function integrity(storage, id) {
    var s = ls(storage); if (!s) return { ok: false, error: 'localStorage 不可用' };
    var b = parsedOf(storage, id);
    if (!isObj(b) || !isObj(b.keys)) return { ok: false, error: '备份不存在或结构损坏' };
    if (!Array.isArray(b.missing)) return { ok: false, error: '备份缺少 missing 清单' };
    var ks = Object.keys(b.keys), bad = [];
    for (var i = 0; i < ks.length; i++) if (typeof b.keys[ks[i]] !== 'string') bad.push(ks[i]);
    return { ok: bad.length === 0 && num(b.at, 0) > 0,
      bad: bad, keys: ks.length, missing: b.missing.length,
      at: num(b.at), label: str(b.label),
      error: bad.length ? '备份含非字符串值' : (num(b.at, 0) > 0 ? null : '备份时间戳非法') };
  }
  /* 恢复后的独立回读：当前存储必须与备份快照逐字节一致。 */
  function verifyBackup(storage, id) {
    var s = ls(storage); if (!s) return { ok: false, error: 'localStorage 不可用' };
    var b = parsedOf(storage, id);
    if (!isObj(b) || !isObj(b.keys)) return { ok: false, error: '备份不存在或结构损坏' };
    var bad = [], ks = Object.keys(b.keys);
    for (var i = 0; i < ks.length; i++) if (rawOf(storage, ks[i]) !== b.keys[ks[i]]) bad.push(ks[i]);
    var miss = Array.isArray(b.missing) ? b.missing : [];
    for (var j = 0; j < miss.length; j++) if (rawOf(storage, miss[j]) !== null) bad.push(miss[j]);
    return { ok: bad.length === 0, mismatch: bad, checked: ks.length + miss.length,
      at: num(b.at), label: str(b.label) };
  }
  function restore(storage, id) {
    var s = ls(storage); if (!s) return { ok: false, error: 'localStorage 不可用' };
    var b = parsedOf(storage, id);
    if (!isObj(b) || !isObj(b.keys)) return { ok: false, error: '备份不存在或结构损坏' };
    try {
      var miss = Array.isArray(b.missing) ? b.missing : [], i;
      /* 先清掉备份时不存在、但迁移过程中新写入的键，避免残留脏数据 */
      for (i = 0; i < miss.length; i++) removeKey(storage, miss[i]);
      var ks = Object.keys(b.keys), n = 0;
      for (i = 0; i < ks.length; i++) { if (putRaw(storage, ks[i], b.keys[ks[i]])) n++; }
      var v = verifyBackup(storage, id);
      return { ok: v.ok, restored: n, mismatch: v.mismatch || [], error: v.error || null,
        verified: v.ok };
    } catch (e) { return { ok: false, error: str(e && e.message || e) }; }
  }

  /* ------------------------- 迁移执行 / 独立回读 ------------------------- */
  function verify(storage, pl) {
    var status = statusOf(storage), errors = [], checked = 0, i;
    for (i = 0; i < pl.targets.length; i++) {
      var key = pl.targets[i].key, parsed = parsedOf(storage, key), spec = MAP[key];
      checked++;
      var v = validate(key, parsed);
      if (!v.ok) { errors.push(key + ': ' + v.errors.join('；')); continue; }
      if (versionOf(status, key) < OBJ_SCHEMA) errors.push(key + ': 版本台账未更新');
      if (spec && spec.kind === 'record' && num(parsed && parsed.v, 0) !== spec.v) {
        errors.push(key + ': v 未统一到 ' + spec.v);
      }
    }
    if (!status || num(status.objSchema, 0) < OBJ_SCHEMA) errors.push('status.objSchema 未写入');
    return { ok: errors.length === 0, errors: errors, checked: checked };
  }

  function apply(storage, pl, opts) {
    opts = opts || {};
    pl = pl || plan(storage);
    if (!pl.targets.length) return { ok: true, noop: true, migrated: [], backupId: '', verified: true };
    var bk = backup(storage, pl.backupKeys, opts.label || 'stage2-object-migrate');
    if (!bk.ok) return { ok: false, error: '迁移前备份失败，本机数据未改动：' + bk.error, backupId: '' };
    var migrated = [], errors = [], i, failed = null;
    try {
      for (i = 0; i < pl.targets.length; i++) {
        var key = pl.targets[i].key;
        var before = parsedOf(storage, key);
        var m = normalize(key, before);
        if (!m.ok) { failed = key + ': ' + m.error; break; }
        if (!putJSON(storage, key, m.value)) { failed = key + ': 写入被拒绝'; break; }
        migrated.push({ key: key, from: pl.targets[i].from, to: OBJ_SCHEMA, changes: m.changes });
        /* 演练注入点：仅当显式传入 failAt 时模拟中途故障，生产路径不会触发 */
        if (opts.failAt === i + 1) { failed = key + ': 演练注入的写入后故障'; break; }
      }
      if (!failed) {
        var status = statusOf(storage) || { objSchema: OBJ_SCHEMA, at: now(), objects: {} };
        status.objSchema = OBJ_SCHEMA;
        status.at = now();
        status.objects = status.objects || {};
        status.backupId = bk.id;
        for (i = 0; i < migrated.length; i++) {
          status.objects[migrated[i].key] = {
            version: OBJ_SCHEMA, from: migrated[i].from, migratedAt: now(),
            name: (MAP[migrated[i].key] || {}).name || ''
          };
        }
        if (!putJSON(storage, STATUS_KEY, status)) failed = 'status 台账写入被拒绝';
      }
      if (!failed) {
        var v = verify(storage, pl);
        if (!v.ok) failed = '写后独立回读不一致：' + v.errors.slice(0, 3).join('；');
      }
    } catch (e) { failed = str(e && e.message || e); }
    if (failed) {
      var rb = restore(storage, bk.id);
      return { ok: false, error: failed, backupId: bk.id, migrated: [],
        rolledBack: rb.ok, rollback: rb, verified: false,
        reason: '迁移未完成，已按备份整体回滚到迁移前状态' };
    }
    return { ok: true, backupId: bk.id, migrated: migrated,
      verified: true, rolledBack: false, at: now() };
  }

  /* 一键恢复策略：列出备份 → 校验完整性 → 恢复指定 / 最新一份 → 独立回读。 */
  function recover(storage, opts) {
    opts = opts || {};
    var list = backups(storage), steps = [];
    steps.push({ step: 'list', count: list.length });
    if (!list.length) return { ok: false, error: '没有可用的业务对象备份', steps: steps, restored: 0 };
    var id = opts.id || list[0].id;
    var pre = integrity(storage, id);
    steps.push({ step: 'integrity', id: id, ok: pre.ok, keys: pre.keys || 0, bad: pre.bad || [] });
    if (!pre.ok && !opts.force) {
      return { ok: false, error: '备份结构完整性预检失败：' + (pre.error || '备份损坏'),
        steps: steps, restored: 0 };
    }
    var r = restore(storage, id);
    steps.push({ step: 'restore', ok: r.ok, restored: r.restored, mismatch: r.mismatch || [] });
    var post = verifyBackup(storage, id);
    steps.push({ step: 'readback', ok: post.ok, checked: post.checked });
    return { ok: r.ok && post.ok, id: id, steps: steps,
      restored: r.restored || 0, verified: post.ok,
      error: r.error || (post.ok ? null : '恢复后独立回读不一致') };
  }

  /* ------------------------- 导入覆盖风险评估 ------------------------- *
   * 只算不改。判定刻意保守：必须「包明确更旧」且「本机有更新数据」
   * 两个独立证据同时成立才 refuse，避免误伤 0.7.12 的 v1 兼容包。
   * level: allow / warn / refuse；opts.force 只能把 refuse 降到 warn。
   */
  function countPackRecords(pack) {
    if (!isObj(pack)) return 0;
    var n = 0, sh = isObj(pack.studyhub) ? pack.studyhub : {};
    ['docs', 'pins', 'vault'].forEach(function (k) {
      var seg = sh[k];
      if (!isObj(seg)) return;
      var arr = Array.isArray(seg[k]) ? seg[k] : (Array.isArray(seg.items) ? seg.items : null);
      if (arr) n += arr.length;
    });
    if (isObj(pack.store) && isObj(pack.store.data)) {
      var d = pack.store.data;
      for (var k in d) if (has(d, k)) {
        var v = d[k];
        if (Array.isArray(v)) n += v.length;
        else if (isObj(v)) n += Object.keys(v).length;
      }
    }
    return n;
  }
  function countLocalRecords(storage) {
    var n = 0;
    for (var i = 0; i < OBJECTS.length; i++) {
      var v = parsedOf(storage, OBJECTS[i].key);
      if (Array.isArray(v)) n += v.length;
      else if (isObj(v)) {
        ['items', 'docs', 'pins', 'questions', 'noteIds', 'sources', 'byNote', 'byQuestion'].forEach(function (f) {
          if (Array.isArray(v[f])) n += v[f].length;
        });
        if (OBJECTS[i].kind === 'dict') n += Object.keys(v).length;
      }
    }
    return n;
  }
  function assessImport(storage, pack, opts) {
    opts = opts || {};
    var Schema = global.MNSchema || null;
    var cur = Schema ? num(Schema.CURRENT_SCHEMA, 2) : 2;
    var reasons = [], evidence = {};
    if (!isObj(pack)) return { level: 'refuse', score: 99, reasons: ['同步包不是对象'],
      evidence: evidence, forced: false };

    var ps = num(pack.schemaVersion, 0);
    var pv = num(pack.v, 0);
    var po = num(pack.objSchema, 0);
    var oldPack = (ps > 0 && ps < cur) || (ps === 0 && pv === 1) ||
      (po > 0 && po < OBJ_SCHEMA);
    evidence.packSchemaVersion = ps;
    evidence.packVersion = pv;
    evidence.packObjSchema = po;
    evidence.currentSchema = cur;

    var status = statusOf(storage);
    var localAt = status ? num(status.at, 0) : 0;
    var packAt = num(pack.at, 0);
    var localRecords = countLocalRecords(storage);
    var packRecords = countPackRecords(pack);
    var newerByRecords = localRecords > packRecords && localRecords > 0;
    var newerByTime = localAt > 0 && packAt > 0 && (localAt - packAt > 60000);
    var localNewer = newerByRecords || newerByTime;
    evidence.localRecords = localRecords;
    evidence.packRecords = packRecords;
    evidence.localAt = localAt;
    evidence.packAt = packAt;
    evidence.newerByRecords = newerByRecords;
    evidence.newerByTime = newerByTime;

    if (oldPack) reasons.push('导入包版本低于本机（schemaVersion=' + str(ps) + ' / v=' + str(pv) + '）');
    if (newerByRecords) reasons.push('本机业务记录 ' + localRecords + ' 条多于导入包 ' + packRecords + ' 条');
    if (newerByTime) reasons.push('本机业务对象写入时间晚于导入包超过 60 秒');
    if (!localRecords) reasons.push('本机暂无业务记录，不构成覆盖风险');
    if (!po) reasons.push('导入包未携带 objSchema 台账（0.8.0 第二阶段之前的包）');

    var hasLocal = localRecords > 0;
    var refuse = oldPack && localNewer && hasLocal;
    var warn = !refuse && (oldPack || localNewer || !po);
    var level = refuse ? 'refuse' : (warn ? 'warn' : 'allow');
    if (opts.force && level === 'refuse') {
      level = 'warn';
      reasons.push('调用方显式 force=true，已放行但保留风险记录');
    }
    return {
      level: level, score: refuse ? 2 : (warn ? 1 : 0),
      oldPack: oldPack, localNewer: localNewer, hasLocal: hasLocal,
      reasons: reasons, evidence: evidence, forced: !!(opts.force && refuse),
      at: now(), recommendation: level === 'refuse'
        ? '拒绝导入：本机会被更旧的包覆盖。确认无误后可用 force 显式覆盖，或先导出本机数据。'
        : (level === 'warn' ? '可导入，但已在导入记录中标注风险。' : '未发现覆盖风险。')
    };
  }

  var api = {
    version: VER, OBJ_SCHEMA: OBJ_SCHEMA, STATUS_KEY: STATUS_KEY,
    BACKUP_PREFIX: BACKUP_PREFIX, SHARD_PREFIX: SHARD_PREFIX,
    objects: OBJECTS, keys: function () { return OBJECTS.map(function (o) { return o.key; }); },
    spec: function (key) { return MAP[key] || null; },
    isRegistered: function (key) { return !!MAP[key]; },
    readSafe: readSafe, validate: validate, normalize: normalize,
    scan: scan, plan: plan, apply: apply, verify: verify,
    backup: backup, backups: backups, integrity: integrity,
    verifyBackup: verifyBackup, restore: restore, recover: recover,
    assessImport: assessImport, countPackRecords: countPackRecords,
    countLocalRecords: countLocalRecords,
    lastIssues: function () { return issues.slice(); },
    clearIssues: function () { issues.length = 0; }
  };
  global.MNObjectSchema = api;
})(typeof window !== 'undefined' ? window : this);
