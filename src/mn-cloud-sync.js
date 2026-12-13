/* MN Hub Cloud Sync v1 · 给「数据中心」加的 iCloud 云同步
 * ---------------------------------------------------------------------------
 * 同步对象不是学习稿 / Pin 页面本身，而是数据中心承载的内容：
 *   ① MNCore 自有存储 mnhub.core.v1.store.*（注册表之外的索引、偏好、缓存）
 *   ② 镜像进数据中心的 studyhub.work.docs / pins / vault（学习稿 / Pin / 资料库）
 *
 * 两条通道，按可用性静默选择，绝不阻塞界面：
 *   A. 原生通道（自动）：MN 的 CloudKit 会同步卡片插件字段。用户显式绑定一张
 *      「同步锚点卡」并开启自动后，本模块把同步包分片写进该卡的 addonValues，
 *      另一台设备的中枢启动时静默拉回并按 id + updatedAt 合并。
 *      需要 MarginNote Max 写权限；不可用时自动降级，不反复重试、不弹窗。
 *   B. 文件通道（iCloud Drive / 隔空投送）：导出 .json → 存到 iCloud Drive，
 *      另一台设备从数据中心导入；面板 WKWebView 无权直接写 iCloud Drive，
 *      所以这一步由系统在「存储到文件」里完成，不假装是全自动。
 *
 * 只读 CloudKit 状态走 GET /sync/legacy/status（不需要 MAX），仅用于显示健康度。
 * 全程：不改 MN 卡片正文 / 标签 / 摘录，不调用主界面 render()，不抢焦点。
 * ---------------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  var VER = '1.0.0';
  var NS = 'cloudsync';
  var ADDON = 'com.allen.studyhub';
  var CHUNK = 40000;          /* 单个插件字段 40KB，48 片上限约 1.9MB */
  var MAX_CHUNKS = 48;
  var core = global.MNCore;
  var H = global.StudyHub;
  var doc = global.document;
  if (!core || !core.hub || !core.hub.isHub) return;   /* 只在中枢面板运行 */

  /* 0.8.0：统一数据安全内核 / 统一 API 层。二者由 build.py 排在总线与云同步之前加载；
   * 缺失时自动退回 0.7.12 行为，并明确标记降级，绝不假装校验通过。 */
  var Schema = global.MNSchema || null;
  var API = global.MNAPI || null;
  var TOMB_NS = 'studyhub', TOMB_KEY = 'tombstones.v2';
  var lastConflicts = 0;

  var note = '', timer = null, pushTimer = null, dirty = false, busy = false;

  function str(x) { return String(x == null ? '' : x); }
  function now() { return Date.now(); }
  function safe(fn, fb) { try { return fn(); } catch (e) { return fb; } }
  function cfg() {
    return core.store.get(NS, 'config', {}) || {};
  }
  function saveCfg(patch) {
    var c = cfg(), k;
    for (k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) c[k] = patch[k];
    core.store.set(NS, 'config', c);
    return c;
  }
  function state() {
    return core.store.get(NS, 'state', {}) || {};
  }
  function saveState(patch) {
    var s = state(), k;
    for (k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) s[k] = patch[k];
    core.store.set(NS, 'state', s);
    return s;
  }
  function tell(msg) {
    note = msg;
    saveState({ lastResult: msg, lastResultAt: now() });
    try { if (global.MNHubConsole) global.MNHubConsole.render(); } catch (e) {}
  }
  function hash(s) {
    var h = 2166136261, i;
    for (i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    return h.toString(16);
  }
  function device() {
    var c = cfg();
    if (!c.device) {
      c.device = 'hub-' + Math.random().toString(16).slice(2, 10) + '-' +
        Math.random().toString(16).slice(2, 6);
      saveCfg({ device: c.device });
    }
    return c.device;
  }
  function api(path, opts) {
    if (!global.mn || typeof global.mn.api !== 'function') {
      return global.Promise.resolve(null);
    }
    try { return global.Promise.resolve(global.mn.api(path, opts)); }
    catch (e) { return global.Promise.resolve(null); }
  }
  function payload(r) { return (r && r.data && typeof r.data === 'object') ? r.data : (r || {}); }

  /* ------------------------------------------------------------------ *
   * 一、把学习稿 / Pin / 资料库镜像进数据中心
   * ------------------------------------------------------------------ */
  var MIRROR = [
    ['docs', 'studyhub.work.docs.v1', 'docsLoad'],
    ['pins', 'studyhub.work.pins.v1', 'pinsLoad'],
    ['vault', 'studyhub.work.vault.v1', 'vaultLoad']
  ];
  function countOf(name, obj) {
    if (name === 'docs') return (obj.docs || []).length;
    if (name === 'pins') return (obj.pins || []).length;
    if (name === 'vault') return (obj.items || []).length;
    return 0;
  }
  function mirror() {
    var out = { docs: 0, pins: 0, vault: 0, at: now() };
    if (!H) return out;
    for (var i = 0; i < MIRROR.length; i++) {
      var m = MIRROR[i];
      var obj = safe(function () { return H[m[2]](); }, null);
      if (obj && typeof obj === 'object') {
        core.store.set('studyhub', m[0], obj);
        out[m[0]] = countOf(m[0], obj);
      }
    }
    core.store.set(NS, 'mirroredAt', out.at);
    return out;
  }
  /** 由中枢 workSave() 调用：保存即镜像，不等轮询、不重绘界面。 */
  function onWorkSave(key, obj) {
    var name = '';
    for (var i = 0; i < MIRROR.length; i++) if (key === MIRROR[i][1]) name = MIRROR[i][0];
    if (name && obj && typeof obj === 'object') {
      try { core.store.set('studyhub', name, obj); } catch (e) {}
    }
    if (!name) return;
    dirty = true;
    var c = cfg();
    if (c.auto && c.anchor) {
      if (pushTimer) global.clearTimeout(pushTimer);
      pushTimer = global.setTimeout(function () { pushNative(); }, 3000);
    } else {
      saveState({ pending: true });
    }
  }

  /* ------------------------------------------------------------------ *
   * 二、同步包：收集 / 合并 / 导出 / 导入
   * ------------------------------------------------------------------ */
  function collect() {
    mirror();
    scanDeletions();
    /* v=2 仍是同一 format，0.7.12 的 v1 包可以原样导入；新增字段只增不改语义。
       第五阶段：这里刻意不做整包脱敏 —— 云同步包是要回灌的，对 docs/pins/vault
       里的用户业务字段做泛化替换会破坏数据；store 部分已由
       core.store.exportAll() 按「存储键名」精确兜底，真正的明文密钥
       （com.allen.quiz.ai.v1 / vocab.recite.ai.custom）本就不在这两个命名空间。 */
    return {
      v: 2, format: 'mnhub.cloud', at: now(), device: device(),
      schemaVersion: Schema ? Schema.CURRENT_SCHEMA : 1,
      studyhub: {
        docs: safe(function () { return H && H.docsLoad(); }, null),
        pins: safe(function () { return H && H.pinsLoad(); }, null),
        vault: safe(function () { return H && H.vaultLoad(); }, null)
      },
      store: core.store.exportAll(),
      tombstones: tombs().records || {}
    };
  }
  function exportText() { return JSON.stringify(collect()); }

  function newer(a, b) {
    var ta = Date.parse(str(a && (a.updatedAt || a.createdAt))) || 0;
    var tb = Date.parse(str(b && (b.updatedAt || b.createdAt))) || 0;
    if (ta !== tb) return ta > tb;
    return (Number(a && a.order) || 0) > (Number(b && b.order) || 0);
  }
  function mergeArray(local, remote, name) {
    /* 0.8.0：走统一数据内核。六态冲突识别 + 删除墓碑 + 不静默丢弃并发修改；
     * 墓碑作为额外的远端记录参与合并，因此「本机已删、远端还留着」不会复活。 */
    if (Schema) {
      var r = Schema.mergeSets(local || [], (remote || []).concat(tombRecords(name || '')),
        { policy: 'newer' });
      var kept = [], i, rec;
      for (i = 0; i < r.records.length; i++) {
        rec = r.records[i];
        if (Schema.isDeleted(rec)) continue;                 /* 墓碑只同步、不进业务 UI */
        kept.push(Schema.isEnvelope(rec) ? rec.data : rec);  /* 信封还原成 0.7.12 业务对象 */
      }
      lastConflicts += r.conflicts.filter(function (c) { return c.requiresConfirmation; }).length;
      return kept;
    }
    /* 内核缺失时的 0.7.12 原行为（显式降级，不冒充已校验） */
    var map = Object.create(null), out = [], j, it, k;
    local = local || []; remote = remote || [];
    for (j = 0; j < local.length; j++) {
      it = local[j];
      if (it && it.id) map[str(it.id)] = it; else if (it) out.push(it);
    }
    for (j = 0; j < remote.length; j++) {
      it = remote[j];
      if (!it) continue;
      if (!it.id) { out.push(it); continue; }
      k = str(it.id);
      if (!map[k] || newer(it, map[k])) map[k] = it;
    }
    for (k in map) if (Object.prototype.hasOwnProperty.call(map, k)) out.push(map[k]);
    return out;
  }
  var ARRAY_KEYS = ['docs', 'pins', 'folders', 'groups', 'recycle', 'items'];
  function mergeObj(local, remote, name) {
    if (!remote || typeof remote !== 'object') return local;
    if (!local || typeof local !== 'object') local = {};
    var out = {}, k;
    for (k in local) if (Object.prototype.hasOwnProperty.call(local, k)) out[k] = local[k];
    for (k in remote) if (Object.prototype.hasOwnProperty.call(remote, k)) {
      if (ARRAY_KEYS.indexOf(k) >= 0 && Array.isArray(local[k]) && Array.isArray(remote[k])) {
        out[k] = mergeArray(local[k], remote[k], name);
      } else if (k !== 'ui' && k !== 'selected' && k !== 'anchor' && k !== 'auto') {
        out[k] = remote[k];
      }
    }
    return out;
  }
  var WRITERS = {
    docs: ['docsLoad', 'docsSave'],
    pins: ['pinsLoad', 'pinsSave'],
    vault: ['vaultLoad', 'vaultSave']
  };

  /* ------------------------------------------------------------------ *
   * 0.8.0 数据安全：墓碑账本 / 白名单 / 备份 / 回读验证
   * ------------------------------------------------------------------ */
  function tombs() {
    var t = core.store.get(TOMB_NS, TOMB_KEY, null);
    return (t && typeof t === 'object' && t.records) ? t : { v: 2, baseline: {}, records: {} };
  }
  function saveTombs(t) { core.store.set(TOMB_NS, TOMB_KEY, t); return t; }
  function idsOf(name, obj) {
    var arr = name === 'docs' ? (obj && obj.docs) :
      name === 'pins' ? (obj && obj.pins) : (obj && obj.items);
    var out = [], i, r, id;
    if (!Array.isArray(arr)) return out;
    for (i = 0; i < arr.length; i++) {
      r = arr[i] || {}; id = str(r.id || r.noteid || r.key);
      if (id) out.push(id);
    }
    return out;
  }
  /** 删除墓碑：对比「上次镜像快照」与「当前业务对象」，消失的 id 记墓碑。
   *  不侵入任何业务 UI —— 删除本来就发生在中枢页面，这里只在镜像时观测结果。 */
  function scanDeletions() {
    if (!Schema || !H) return 0;
    var t = tombs(), base = t.baseline || {}, cur = {}, added = 0, k, i;
    for (k in WRITERS) if (Object.prototype.hasOwnProperty.call(WRITERS, k)) {
      var obj = safe(function () { return H[WRITERS[k][0]](); }, null) || {};
      var ids = idsOf(k, obj), prev = base[k] || [], seen = {};
      for (i = 0; i < ids.length; i++) seen[ids[i]] = 1;
      for (i = 0; i < prev.length; i++) {
        var id = prev[i], tk = k + ':' + id;
        if (!seen[id] && !t.records[tk]) {
          t.records[tk] = Schema.tombstone(id, { deviceId: device() });
          added++;
        }
      }
      cur[k] = ids;
    }
    t.baseline = cur;
    /* 基线本身也必须持久化：否则进程重启 / 下次 collect 又从空基线开始，删除永远侦测不到 */
    saveTombs(t);
    return added;
  }
  /** 远端墓碑必须合并而不是整键覆盖，否则会丢掉本机自己的删除记录。 */
  function mergeTombs(remote) {
    if (!Schema) return { count: 0, conflicts: 0, pending: 0 };
    var t = tombs(), L = {}, R = {}, out = {}, k, i;
    /* 账本键形如 "docs:d1"，合并前写进信封 id；否则会被压成裸业务 id，
     * 后续 tombRecords('docs') 按命名空间查找就找不到了。 */
    function keyed(src, dst) {
      for (var key in src) if (Object.prototype.hasOwnProperty.call(src, key)) {
        var rec = Schema.normalize(src[key]);
        rec.id = key;
        dst[key] = rec;
      }
    }
    keyed(t.records || {}, L);
    keyed(remote || {}, R);
    var r = Schema.mergeSets(L, R, { policy: 'newer' });
    for (i = 0; i < r.records.length; i++) {
      var x = r.records[i];
      if (x && x.id) out[x.id] = Schema.normalize(x);
    }
    t.records = out;
    saveTombs(t);
    return { count: Object.keys(out).length, conflicts: r.conflicts.length, pending: r.pending.length };
  }
  function tombRecords(name) {
    if (!Schema) return [];
    var t = tombs().records || {}, out = [], key;
    for (key in t) if (Object.prototype.hasOwnProperty.call(t, key) &&
      key.indexOf(name + ':') === 0) {
      var rec = Schema.normalize(t[key]);
      rec.id = key.slice(name.length + 1);   /* 还原成业务 id 才能与数组记录对齐 */
      out.push(rec);
    }
    return out;
  }
  /** 命名空间白名单：不允许导入的键直接剔除，但返回清单，绝不静默丢弃。 */
  function sanitizePack(pack) {
    var skipped = [], clean = pack, d, ks, i;
    if (!Schema || !pack.store || !pack.store.data ||
      typeof pack.store.data !== 'object') return { pack: clean, skipped: skipped };
    d = {}; ks = Object.keys(pack.store.data);
    for (i = 0; i < ks.length; i++) {
      if (!Schema.allowed(ks[i])) { skipped.push(ks[i]); continue; }
      d[ks[i]] = pack.store.data[ks[i]];
    }
    clean = Object.assign({}, pack, {
      store: Object.assign({}, pack.store, { data: d })
    });
    return { pack: clean, skipped: skipped };
  }
  function backupKeys() {
    var out = [], s = null, i, k;
    try { s = global.localStorage; } catch (e) { return out; }
    if (!s) return out;
    for (i = 0; i < s.length; i++) {
      k = s.key(i);
      if (k && Schema && Schema.allowed(k)) out.push(k);
    }
    return out;
  }
  /** 写后独立回读：期望的每条业务记录都必须在重新读取的结果里。 */
  function verifyWrite(name, expect) {
    var got = safe(function () { return H && H[WRITERS[name][0]](); }, null);
    if (!got || typeof got !== 'object') return false;
    var ei = idsOf(name, expect), gi = idsOf(name, got), i, m = {};
    for (i = 0; i < gi.length; i++) m[gi[i]] = 1;
    for (i = 0; i < ei.length; i++) if (!m[ei[i]]) return false;
    return true;
  }

  /** 三路合并：校验 → 白名单 → 覆盖风险评估 → 备份 → 六态合并 → 回读验证 → 失败回滚。 */
  function merge(pack, opts) {
    opts = opts || {};
    if (!pack || pack.format !== 'mnhub.cloud') throw new Error('不是学习中枢云同步包');
    /* 第五阶段：脱敏包（含 __REDACTED__）不允许导入，避免占位符覆盖真实数据 */
    var DB = global.MNDataBoundary;
    if (DB && DB.privacy && typeof DB.privacy.isRedacted === 'function' &&
        DB.privacy.isRedacted(pack)) {
      var why = '同步包是脱敏导出，含 __REDACTED__ 占位符，本机数据未改动';
      tell(why);
      throw new Error(why);
    }
    var s = sanitizePack(pack), clean = s.pack, k;
    if (Schema) {
      var v = Schema.validatePackage(clean);
      if (!v.ok) {
        var why = '同步包校验失败，本机数据未改动：' + v.errors.slice(0, 3).join('；');
        tell(why);
        throw new Error(why);
      }
      if (v.warnings.length) saveState({ lastWarnings: v.warnings });
    }
    /* 0.8.0 第二阶段：导入覆盖风险评估（只算不改）。
       判定刻意保守：必须「包明确更旧」且「本机有更多 / 更新的业务数据」才拒绝，
       0.7.12 的 v1 兼容包在本机尚无业务数据时仍可正常导入。
       拒绝时本机一个字节都不改，也不会生成误导性的成功状态。 */
    var OS = global.MNObjectSchema;
    if (OS) {
      var risk = OS.assessImport(null, clean, { force: !!opts.force });
      if (risk.level === 'warn') saveState({ lastImportRisk: risk });
      if (risk.level === 'refuse') {
        var refuseWhy = '导入覆盖风险，本机数据未改动：' +
          risk.reasons.slice(0, 3).join('；') +
          '（确认无误可显式 force 覆盖，或先导出本机数据）';
        saveState({ lastImportAt: now(), pending: true, lastImportRisk: risk });
        tell(refuseWhy);
        throw new Error(refuseWhy);
      }
      if (risk.level === 'allow') saveState({ lastImportRisk: risk });
    }
    var bk = Schema ? Schema.backup(backupKeys(), 'cloud-sync-import') : null;
    lastConflicts = 0;
    var res = {
      docs: 0, pins: 0, vault: 0, store: 0, from: str(clean.device), at: clean.at,
      skipped: s.skipped, conflicts: 0, tombstones: null, verified: false,
      backup: bk && bk.ok ? bk.id : '', degraded: !Schema
    };
    try {
      if (Schema && clean.tombstones) res.tombstones = mergeTombs(clean.tombstones);
      var body = clean.studyhub || {};
      for (k in WRITERS) if (Object.prototype.hasOwnProperty.call(WRITERS, k)) {
        var remote = body[k];
        if (!remote || !H) continue;
        var local = safe(function () { return H[WRITERS[k][0]](); }, null);
        var merged = mergeObj(local, remote, k);
        var wrote = safe(function () {
          return H[WRITERS[k][1]](merged, 'cloud-sync-merge');
        }, false);
        if (wrote === false) throw new Error('写入 ' + k + ' 被拒绝');
        if (Schema && !verifyWrite(k, merged)) {
          throw new Error('写入 ' + k + ' 后独立回读不一致');
        }
        res[k] = countOf(k, merged) - countOf(k, local || {});
        if (res[k] < 0) res[k] = 0;
      }
      if (clean.store && clean.store.data) {
        res.store = safe(function () { return core.store.importAll(clean.store); }, 0);
      }
      mirror();
      res.conflicts = lastConflicts;
      res.verified = true;
      dirty = false;
      saveState({ lastImportAt: now(), pending: false,
        lastSkipped: res.skipped, lastConflicts: res.conflicts,
        lastResult: '已合并来自 ' + res.from + ' 的同步包：学习稿 +' + res.docs +
          ' / Pin +' + res.pins + ' / 资料 +' + res.vault + ' / 存储 ' + res.store + ' 键' +
          (res.skipped.length ? '；白名单跳过 ' + res.skipped.length + ' 键' : '') +
          (res.conflicts ? '；' + res.conflicts + ' 处冲突待人工确认（已保留本机数据）' : '') });
      return res;
    } catch (e) {
      var reason = str(e && e.message || e);
      var rb = bk && bk.ok && Schema ? Schema.restore(bk.id) : { ok: false };
      saveState({ lastImportAt: now(), pending: true, rollback: rb,
        lastResult: '导入失败已回滚：' + reason + '（本机数据保持导入前状态）' });
      tell('导入失败已回滚：' + reason);
      throw e;
    }
  }
  function importText(text, opts) {
    var pack;
    try { pack = JSON.parse(text); } catch (e) { throw new Error('JSON 格式不正确'); }
    return merge(pack, opts);
  }

  /* ------------------------------------------------------------------ *
   * 三、通道 B：iCloud Drive 文件（导出 / 导入）
   * ------------------------------------------------------------------ */
  function download() {
    var text = exportText();
    var name = '学习中枢-数据中心-' + new Date().toISOString().slice(0, 10) + '.json';
    var a = null, url = '', ok = false;
    try {
      if (global.Blob && global.URL && global.URL.createObjectURL) {
        url = global.URL.createObjectURL(new global.Blob([text], { type: 'application/json' }));
        a = doc.createElement('a');
        a.href = url; a.download = name;
        doc.body.appendChild(a); a.click(); doc.body.removeChild(a);
        global.setTimeout(function () { try { global.URL.revokeObjectURL(url); } catch (e) {} }, 4000);
        ok = true;
      }
    } catch (e) { ok = false; }
    if (!ok) {
      try {
        a = doc.createElement('a');
        a.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(text);
        a.download = name;
        doc.body.appendChild(a); a.click(); doc.body.removeChild(a);
        ok = true;
      } catch (e2) { ok = false; }
    }
    saveState({ lastExportAt: now(), lastSize: text.length });
    if (ok) tell('已导出 ' + text.length + ' 字符。在「存储到文件」里选 iCloud Drive，另一台设备用「从 iCloud 导入」即可。');
    else {
      note = text;   /* 降级：文本直接显示在数据中心里，可复制保存 */
      tell('当前环境不支持下载，同步包已显示在下方文本框，可复制后存进 iCloud Drive。');
    }
    return ok;
  }
  function pickFile(cb) {
    if (!doc || !doc.createElement) return false;
    var input = doc.createElement('input');
    input.type = 'file'; input.accept = '.json,application/json';
    input.style.display = 'none';
    input.addEventListener('change', function () {
      var f = input.files && input.files[0];
      if (!f) return;
      var fr = new global.FileReader();
      fr.onload = function () {
        try { var res = importText(str(fr.result)); tell('已从 iCloud 导入并合并：+' +
          res.docs + ' 篇学习稿 / +' + res.pins + ' 个 Pin / +' + res.vault + ' 条资料'); }
        catch (e) { tell('导入失败：' + str(e && e.message || e)); }
        try { doc.body.removeChild(input); } catch (e2) {}
        if (cb) cb();
      };
      fr.onerror = function () { tell('读取文件失败，请重试'); };
      fr.readAsText(f);
    });
    try { doc.body.appendChild(input); input.click(); return true; } catch (e) { return false; }
  }

  /* ------------------------------------------------------------------ *
   * 四、通道 A：MN 原生 CloudKit（自动，需显式绑定锚点卡 + MAX 写权限）
   * ------------------------------------------------------------------ */
  function cloudStatus() {
    return api('/sync/legacy/status', { method: 'GET' }).then(function (r) {
      var d = payload(r), c = d.cloudKit || {}, dm = d.documents || {};
      var st = {
        state: str(c.state || c.status || (r ? '未知' : 'Bridge 不可用')),
        attention: !!c.suspensionNeedsAttention,
        errorCount: Number(c.errorCount) || 0,
        documents: str(dm.state || '—')
      };
      saveState({ cloud: st, cloudAt: now() });
      return st;
    }, function () {
      var st = { state: '读取失败', attention: false, errorCount: 0, documents: '—' };
      saveState({ cloud: st, cloudAt: now() });
      return st;
    });
  }
  function bindAnchor(cb) {
    return api('/context', { method: 'GET' }).then(function (r) {
      var d = payload(r), id = '';
      /* 不同版本字段位置不同，逐个兜底；找不到就让用户在输入框里粘贴卡片 ID */
      var cands = [d.noteid, d.currentNoteid, d.selectedNoteid,
        d.currentCard && d.currentCard.noteid, d.selection && d.selection.noteid,
        d.selectedCard && d.selectedCard.noteid, d.card && d.card.noteid];
      for (var i = 0; i < cands.length; i++) if (cands[i]) { id = str(cands[i]); break; }
      if (!id) {
        tell('没能自动取到卡片 ID：请先在 MN 里选中一张专用空卡，或在下方输入卡片 ID 后点「绑定」。');
        if (cb) cb(false);
        return false;
      }
      saveCfg({ anchor: id });
      tell('已绑定同步锚点卡 ' + id + '。只写这张卡的插件字段，不动正文 / 标签 / 摘录。');
      if (cb) cb(true);
      return true;
    }, function () {
      tell('读取当前卡片失败，请在下方粘贴卡片 ID 后点「绑定」。');
      if (cb) cb(false);
      return false;
    });
  }
  function bindId(id) {
    id = str(id).trim();
    if (!id) { tell('请填写卡片 ID'); return false; }
    saveCfg({ anchor: id });
    tell('已绑定同步锚点卡 ' + id);
    return true;
  }
  function unbind() {
    saveCfg({ anchor: '', auto: false });
    stopTimer();
    tell('已解绑同步锚点卡并关闭自动同步，本机数据完整保留。');
    return true;
  }
  function setAuto(on) {
    var c = saveCfg({ auto: !!on });
    tell(!!on ? (c.anchor ? '自动云同步已开启：数据变更静默写入 MN，启动时自动拉取合并。'
                         : '自动云同步已开启，但还没绑定同步锚点卡；请先绑定。')
              : '自动云同步已关闭，仍可用文件方式同步到 iCloud Drive。');
    if (!!on && c.anchor) { startTimer(); pullNative(); }
    else stopTimer();
    return !!c.auto;
  }
  function pushNative(cb) {
    var c = cfg();
    if (!c.anchor) { tell('未绑定同步锚点卡：请先在 MN 里选中一张专用空卡并绑定，或用文件方式导出。'); if (cb) cb(false); return; }
    if (busy) { if (cb) cb(false); return; }
    busy = true;
    var text = exportText(), chunks = [], i;
    for (i = 0; i < text.length; i += CHUNK) chunks.push(text.slice(i, i + CHUNK));
    if (chunks.length > MAX_CHUNKS) {
      busy = false;
      tell('同步包 ' + text.length + ' 字符超出插件字段容量，请改用「导出到 iCloud」。');
      if (cb) cb(false); return;
    }
    var values = {
      mnhubSyncMeta: JSON.stringify({ v: 2, at: now(), device: device(),
        schemaVersion: Schema ? Schema.CURRENT_SCHEMA : 1,
        chunks: chunks.length, bytes: text.length, hash: hash(text) })
    };
    for (i = 0; i < chunks.length; i++) values['mnhubSync' + i] = chunks[i];
    /* 清掉上次多余的旧片，避免另一台设备按旧片数拼出尾部脏数据（单次 ≤50 键） */
    var prev = Number(state().lastChunks || 0), maxClr = Math.max(0, 49 - chunks.length);
    for (i = chunks.length; i < Math.min(prev, chunks.length + maxClr); i++) {
      values['mnhubSync' + i] = '';
    }

    function finish(ok, verified, msg) {
      busy = false; dirty = !ok;
      saveState({ lastPushAt: now(), pending: !ok, lastSize: text.length,
        lastChunks: chunks.length, nativeOk: ok, nativeVerified: verified, lastResult: msg });
      note = state().lastResult;
      try { if (global.MNHubConsole) global.MNHubConsole.render(); } catch (e) {}
      if (cb) cb(ok && verified);
    }
    /* 0.8.0：写成功只认 persisted:true，再做一次独立回读；两者都过才显示成功。
     * 官方文档明确 mn.api 失败不会 reject，错误落在 resolve 的响应体里。 */
    if (API) {
      /* addon 显式传插件公开 ID：Bridge 0.93 真机实测 /notes/addon-values 必填；
       * 面板内若由 MN 改写为 owner，值一致，不改变行为。 */
      API.setAddonValues([c.anchor], values, { addon: ADDON }).then(function (r) {
        if (!r || r.ok !== true || r.persisted !== true || r.error) {
          var code = r && r.error && r.error.code ? r.error.code : 'NOT_PERSISTED';
          finish(false, false, '原生写入未确认（' + code +
            '）：本机数据完整保留，请用「导出到 iCloud」。');
          return null;
        }
        return API.batchGet([c.anchor], { addons: ['*'] }).then(function (vr) {
          var d = vr && vr.data, body = (d && (d.data || d)) || {};
          var items = body.items || body.notes || [];
          var av = (items[0] && items[0].addonValues) || {};
          var vals = av[ADDON] || av;
          var match = !!(vals && vals.mnhubSyncMeta === values.mnhubSyncMeta);
          if (!match) {
            finish(true, false, '写入已持久化，但独立回读未通过，结果标记为待确认；请用「导出到 iCloud」兜底。');
          } else {
            finish(true, true, '已写入并回读验证 MN 同步锚点卡（' + chunks.length +
              ' 片），随 MarginNote 的 CloudKit 同步到其它设备。');
          }
        }, function (e) {
          finish(true, false, '写入已持久化，但回读失败（' + str(e && e.message || e) +
            '），结果标记为待确认；本机数据完整保留。');
        });
      }, function (e) {
        finish(false, false, '原生写入异常：' + str(e && e.message || e) + '，本机数据完整保留。');
      });
      return;
    }
    /* 统一 API 层缺失：退回 0.7.12 通道，但明确标注未经 persisted 校验 */
    api('/notes/addon-values', {
      method: 'POST', body: { addon: ADDON, noteIds: [c.anchor], values: values }
    }).then(function (r) {
      var ok = !!r && r.error === undefined && r.ok !== false && !(payload(r).error);
      finish(ok, false, ok
        ? '已写入 MN 同步锚点卡（降级通道，未经 persisted 校验，建议升级到完整 0.8.0 包）。'
        : '原生写入不可用（通常需要 MarginNote Max 写权限），已保留本机数据，请用「导出到 iCloud」。');
    }, function () {
      finish(false, false, '原生写入失败，已保留本机数据，请用「导出到 iCloud」。');
    });
  }
  function pullNative(cb) {
    var c = cfg();
    if (!c.anchor) { if (cb) cb(false); return; }
    api('/notes/batch-get', {
      method: 'POST', body: { noteIds: [c.anchor], addons: ['*'] }
    }).then(function (r) {
      var d = payload(r), items = d.items || d.notes || [];
      var it = items[0] || {};
      var av = it.addonValues || {};
      var vals = av[ADDON] || av;
      var meta = vals.mnhubSyncMeta;
      if (!meta) { saveState({ lastPullAt: now(), lastResult: '锚点卡上还没有同步包，等待另一台设备写入。' }); if (cb) cb(false); return; }
      var m;
      try { m = JSON.parse(meta); }
      catch (e) { saveState({ lastResult: '锚点卡元数据损坏，已跳过，本机数据未改动。' }); if (cb) cb(false); return; }
      if (m.device === device()) { if (cb) cb(false); return; }  /* 自己写的不用拉回 */
      if (Schema && Number(m.schemaVersion || 1) > Schema.CURRENT_SCHEMA) {
        saveState({ lastResult: '远端同步包 schemaVersion ' + m.schemaVersion +
          ' 高于本机，拒绝导入（请先升级），本机数据未改动。' });
        if (cb) cb(false); return;
      }
      /* 分片缺片必须显式报错，不允许用空串补位蒙混过哈希 */
      var asm = Schema ? Schema.assembleShards(vals, m) : (function () {
        var t = '', j;
        for (j = 0; j < (Number(m.chunks) || 0); j++) t += str(vals['mnhubSync' + j]);
        return { ok: !!t, text: t };
      })();
      if (!asm.ok) {
        saveState({ lastResult: '同步包分片校验失败：' + str(asm.error || '包为空') +
          '，已跳过，本机数据未改动。' });
        if (cb) cb(false); return;
      }
      if (hash(asm.text) !== m.hash) {
        saveState({ lastResult: '同步包校验失败（哈希不一致），已跳过，本机数据未改动。' });
        if (cb) cb(false); return;
      }
      var res, pack;
      try { pack = JSON.parse(asm.text); res = merge(pack); }
      catch (e) {
        saveState({ lastResult: '同步包合并失败，本机数据未改动：' + str(e && e.message || e) });
        note = state().lastResult;
        try { if (global.MNHubConsole) global.MNHubConsole.render(); } catch (e2) {}
        if (cb) cb(false); return;
      }
      saveState({ lastPullAt: now(), lastResult: '已从另一台设备（' + str(m.device) +
        '）静默合并：学习稿 +' + res.docs + ' / Pin +' + res.pins + ' / 资料 +' + res.vault +
        (res.skipped.length ? '；白名单跳过 ' + res.skipped.length + ' 键' : '') });
      note = state().lastResult;
      try { if (global.MNHubConsole) global.MNHubConsole.render(); } catch (e3) {}
      if (cb) cb(true);
    }, function () {
      saveState({ lastResult: '读取锚点卡失败，本机数据未改动。' });
      if (cb) cb(false);
    });
  }
  function syncNow(cb) {
    var c = cfg();
    cloudStatus();
    if (c.auto && c.anchor) {
      pullNative(function () { pushNative(cb); });
    } else {
      tell('自动通道未开启：用「导出到 iCloud」把数据中心存进 iCloud Drive，另一台设备用「从 iCloud 导入」。');
      if (cb) cb(false);
    }
  }
  function startTimer() {
    if (timer) return;
    try {
      timer = global.setInterval(function () {
        cloudStatus();
        var c = cfg();
        if (c.auto && c.anchor) { pullNative(); if (dirty) pushNative(); }
      }, 60000);
    } catch (e) {}
  }
  function stopTimer() {
    if (timer) { try { global.clearInterval(timer); } catch (e) {} timer = null; }
  }

  /* ------------------------------------------------------------------ *
   * 五、对数据中心暴露的只读状态
   * ------------------------------------------------------------------ */
  function summary() {
    var c = cfg(), s = state(), m = core.store.get(NS, 'mirroredAt', 0);
    var names = ['studyhub.docs', 'studyhub.pins', 'studyhub.vault'];
    var counts = { docs: 0, pins: 0, vault: 0 }, i;
    for (i = 0; i < 3; i++) {
      var o = core.store.get('studyhub', ['docs', 'pins', 'vault'][i], null);
      if (o && typeof o === 'object') counts[['docs', 'pins', 'vault'][i]] = countOf(names[i].split('.')[1], o);
    }
    var su = core.store.usage();
    return {
      version: VER, auto: !!c.auto, anchor: str(c.anchor || ''), device: device(),
      counts: counts, storeKeys: su.keys, storeChars: su.chars,
      mirroredAt: Number(m) || 0, cloud: s.cloud || null,
      lastPushAt: s.lastPushAt || 0, lastPullAt: s.lastPullAt || 0,
      lastExportAt: s.lastExportAt || 0, lastImportAt: s.lastImportAt || 0,
      lastSize: s.lastSize || 0, pending: !!s.pending, nativeOk: !!s.nativeOk,
      nativeVerified: !!s.nativeVerified, lastSkipped: s.lastSkipped || [],
      lastConflicts: Number(s.lastConflicts) || 0, lastWarnings: s.lastWarnings || [],
      lastImportRisk: s.lastImportRisk || null,
      schemaVersion: Schema ? Schema.CURRENT_SCHEMA : 1,
      apiVersion: API ? API.version : null,
      lastResult: str(s.lastResult || '尚未同步'), message: note
    };
  }

  /** 冲突合并预览：只算不改，供数据中心「导入前预览」与自动化测试使用。 */
  function preview(pack) {
    if (!Schema || !pack || !pack.studyhub) return null;
    var out = {}, k;
    for (k in WRITERS) if (Object.prototype.hasOwnProperty.call(WRITERS, k)) {
      var remote = pack.studyhub[k];
      if (!remote || !H) continue;
      var local = safe(function () { return H[WRITERS[k][0]](); }, null) || {};
      var arrKey = k === 'vault' ? 'items' : k;
      out[k] = Schema.previewMerge(local[arrKey] || [], remote[arrKey] || [], { policy: 'newer' });
    }
    return out;
  }

  global.MNCloud = {
    version: VER, summary: summary, mirror: mirror, onWorkSave: onWorkSave,
    collect: collect, exportText: exportText, importText: importText,
    merge: merge, preview: preview, download: download, pickFile: pickFile,
    cloudStatus: cloudStatus, bindAnchor: bindAnchor, bindId: bindId, unbind: unbind,
    setAuto: setAuto, syncNow: syncNow, pushNative: pushNative, pullNative: pullNative,
    /* 0.8.0 数据安全对外接口 */
    validate: function (pack) {
      return Schema ? Schema.validatePackage(sanitizePack(pack || {}).pack)
        : { ok: true, degraded: true, errors: [], warnings: ['数据安全内核未加载，未做校验'], stats: {} };
    },
    backups: function () { return Schema ? Schema.listBackups() : []; },
    restore: function (id) { return Schema ? Schema.restore(id) : { ok: false, error: '内核未加载' }; },
    usage: function () { return Schema ? Schema.usage() : { ok: false, total: 0, namespaces: {} }; },
    tombstones: function () { return tombs().records; },
    schemaVersion: Schema ? Schema.CURRENT_SCHEMA : 1,
    apiVersion: API ? API.version : null,
    message: function () { return note; },
    /* 0.8.0 第二阶段：业务对象数据安全接口。
       assess / objects / objectScan / objectPlan / objectIssues 全部只读；
       只有显式调用 migrateObjects / recoverObjects 才会落盘，且自带备份与回读。 */
    assess: function (pack, opts) {
      var O = global.MNObjectSchema;
      return O ? O.assessImport(null, pack || {}, opts || {})
        : { level: 'warn', degraded: true, evidence: {},
            reasons: ['业务对象数据安全层未加载，未做覆盖风险评估'] };
    },
    objects: function () {
      var O = global.MNObjectSchema;
      return O ? O.objects.map(function (o) {
        return { key: o.key, name: o.name, kind: o.kind, owner: o.owner };
      }) : [];
    },
    objectScan: function () { return global.MNObjectSchema ? global.MNObjectSchema.scan(null) : null; },
    objectPlan: function () { return global.MNObjectSchema ? global.MNObjectSchema.plan(null) : null; },
    objectIssues: function () { return global.MNObjectSchema ? global.MNObjectSchema.lastIssues() : []; },
    objectBackups: function () { return global.MNObjectSchema ? global.MNObjectSchema.backups(null) : []; },
    migrateObjects: function (opts) {
      var O = global.MNObjectSchema;
      return O ? O.apply(null, null, opts || {})
        : { ok: false, degraded: true, error: '业务对象数据安全层未加载' };
    },
    recoverObjects: function (opts) {
      var O = global.MNObjectSchema;
      return O ? O.recover(null, opts || {})
        : { ok: false, degraded: true, error: '业务对象数据安全层未加载' };
    },
    objSchema: global.MNObjectSchema ? global.MNObjectSchema.OBJ_SCHEMA : 0
  };

  /* 启动：镜像一次 + 只读查一次 CloudKit 状态；自动通道开启才静默拉取 */
  function install() {
    mirror();
    cloudStatus();
    var c = cfg();
    if (c.auto && c.anchor) { startTimer(); pullNative(); }
    try {
      global.addEventListener('storage', function (e) {
        if (e && e.key && e.key.indexOf('mnhub.core.v1.store.cloudsync') === 0) {
          /* 同一设备其它面板改了同步配置：只读刷新，不重绘主界面 */
          cloudStatus();
        }
      });
    } catch (e2) {}
  }
  if (doc && doc.readyState === 'loading') {
    try { doc.addEventListener('DOMContentLoaded', install); } catch (e) { install(); }
  } else install();

})(typeof window !== 'undefined' ? window : this);
