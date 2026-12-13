/* MN Data Boundary v1 · 第五阶段：容量管理 / 写入治理 / 隐私边界（0.8.0）
 * ---------------------------------------------------------------------------
 * 由 build.py 依 config/plugins.json 注入三个插件，排在 mn-card-color.js 之后、
 * 业务模块之前。三插件共用一份主源码，无身份占位符，字节必须完全一致。
 *
 * 定位（对应审计报告 C22 / C23 / F32 / F33 / F34 / F35 / R1 / R9 / R12）：
 *   ① 容量：usage() 统计本机 localStorage 占用、predict() 写前预测、
 *      health() 汇总告警；写入失败 / 目录降级 / 分片缺片统一进台账，
 *      不再「静默失败还显示成功」。所有记录都带原因，可查可清。
 *   ② 隐私：明确列出保存明文密钥的键与字段；redact() 对导出值脱敏、
 *      redactBundle() 对整包递归脱敏、scanSecrets() 只列键名不列值、
 *      clearSecrets() 提供三插件通用的清除入口（背诵助手原本没有）。
 *      脱敏占位符 __REDACTED__ 的包禁止回灌本机（importAll 侧拦截）。
 *   ③ 外部服务边界：EXTERNAL 表逐项列明「发给谁 / 发什么 / 何时触发 /
 *      默认是否开启 / 用户怎么关」，供文档中心与隐私章节消费，不再让
 *      「不发外部请求」与 r.jina.ai / MyMemory / 自定义 AI 并存矛盾。
 *
 * 硬约束：只做记录、告警、脱敏与文档数据，绝不改业务数据结构 / 事件 /
 * 内联 JS / Star-Relay 协议；不主动拦截既有写入路径（避免改变 2842 条
 * 分片落盘等已验证行为）。真机配额与帧率仍需人工验证，本模块不冒充。
 */
(function (global) {
  'use strict';

  var QKEY = 'mnhub.mesh.v2.data.quota';
  var REDACTED = '__REDACTED__';
  /* 保守估算：localStorage 常见配额 5MB。这里是字符数上限，不是设备实测值，
     真机可能更小；health() 会把「估算」二字写进报告口径。 */
  var DEFAULT_LIMIT = 5 * 1024 * 1024;
  var MAX_EVENTS = 40;
  var SENSITIVE_KEY_RE = /(?:^|[.])ai[.]v\d+$|^vocab\.recite\.ai\.|api[_-]?key|secret|token|password|credential|密钥/i;
  var EXACT_SECRET_KEYS = ['com.allen.quiz.ai.v1', 'vocab.recite.ai.custom'];
  var SECRET_FIELDS = ['key', 'apiKey', 'apikey', 'api_key', 'token', 'cliToken',
    'accessToken', 'access_token', 'secret', 'clientSecret', 'password', 'passwd',
    'authorization', 'auth', 'credential', 'credentials'];

  function str(x) { return String(x == null ? '' : x); }
  function num(x) { x = Number(x); return isFinite(x) ? x : 0; }
  function now() { return Date.now(); }
  function ls() { try { return global.localStorage; } catch (e) { return null; } }
  function get(key, fb) {
    var s = ls();
    if (!s) return fb;
    try { var v = s.getItem(key); return v == null ? fb : JSON.parse(v); } catch (e) { return fb; }
  }
  function put(key, val) {
    var s = ls();
    if (!s) return false;
    try { s.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; }
  }
  function bus() { return global.MNMesh || null; }
  function publish(topic, data) { try { var b = bus(); if (b) b.publish(topic, data || {}); } catch (e) {} }

  /* 外部请求边界（审计 F33）：域名不写协议，避免构建期「可执行代码无外部地址」误判。
     这些服务由业务面板在用户主动触发时调用，本模块不发起任何网络请求。 */
  var EXTERNAL = [
    { service: 'r.jina.ai', purpose: '阅读代理：把公开网页转成可摘录文本',
      sends: '用户手动输入的公开网址', trigger: '用户在阅读代理里点「抓取」',
      defaultOn: false, userControl: '不输入网址即不触发；无全局开关' },
    { service: 'Google / Bing News RSS', purpose: '资讯流',
      sends: '聚合新闻源地址（不含本机学习数据）', trigger: '用户打开资讯页',
      defaultOn: false, userControl: '关闭资讯页即停止' },
    { service: 'api.mymemory.translated.net', purpose: '中文翻译（MyMemory）',
      sends: '文章正文段落切片，每片不超过 450 字符',
      trigger: '打开「中文翻译」开关后会批量联网',
      defaultOn: true, userControl: '关闭「中文翻译」开关；注意 autoTranslate 默认 true' },
    { service: '自定义 OpenAI 兼容接口', purpose: 'AI 造句 / 讲解 / 比对',
      sends: '刷题：题面 + 答案 + 错题记录；背诵：词头 + 释义 / 选中词 + 原句 / 段落',
      trigger: '用户在设置里选择「自定义 AI」并发起调用',
      defaultOn: false, userControl: '不配置 endpoint / 密钥即不触发；可随时清除密钥' },
    { service: 'CLI · 127.0.0.1', purpose: '本地命令行桥接',
      sends: '用户选中的文本，仅发往本机回环地址',
      trigger: '用户在设置里选择「CLI」并发起调用',
      defaultOn: false, userControl: '本机地址，不出网；不启用即不触发' }
  ];

  /* ------------------------------------------------------------ 容量台账 */
  /* 配额耗尽时，台账本身也写不进 localStorage —— 内存台账始终保留本次会话的
     失败记录，落盘尽力而为。health() 读的是合并后的视图，绝不因写失败而失忆。 */
  var memLedger = { v: 1, at: 0, failures: [], events: [] };
  function readLedger() {
    var l = get(QKEY, null);
    if (l && typeof l === 'object') {
      l.failures = Array.isArray(l.failures) ? l.failures : [];
      l.events = Array.isArray(l.events) ? l.events : [];
    } else l = { v: 1, at: 0, failures: [], events: [] };
    /* 内存台账里尚未落盘成功的记录合并进来（按 at + key + code 去重） */
    var seen = Object.create(null), i, r;
    for (i = 0; i < l.failures.length; i++) {
      r = l.failures[i]; seen['f' + r.at + r.key + r.code] = 1;
    }
    for (i = 0; i < l.events.length; i++) {
      r = l.events[i]; seen['e' + r.at + r.key + r.code] = 1;
    }
    for (i = 0; i < memLedger.failures.length; i++) {
      r = memLedger.failures[i];
      if (!seen['f' + r.at + r.key + r.code]) l.failures.push(r);
    }
    for (i = 0; i < memLedger.events.length; i++) {
      r = memLedger.events[i];
      if (!seen['e' + r.at + r.key + r.code]) l.events.push(r);
    }
    return l;
  }
  function writeLedger(l) {
    l.v = 1; l.at = now();
    if (l.failures.length > MAX_EVENTS) l.failures = l.failures.slice(-MAX_EVENTS);
    if (l.events.length > MAX_EVENTS) l.events = l.events.slice(-MAX_EVENTS);
    if (put(QKEY, l)) return true;
    /* 落盘失败（配额满）：退一步只写最近 5 条、去掉 detail / 长 reason */
    var slim = { v: 1, at: l.at,
      failures: l.failures.slice(-5).map(function (f) {
        return { at: f.at, kind: f.kind, key: f.key, code: f.code, reason: str(f.reason).slice(0, 80) };
      }), events: [] };
    if (put(QKEY, slim)) return true;
    return false;   /* 内存台账仍在，health() 不会失忆 */
  }
  function errCode(e) {
    var n = e && (e.name || e.code || '');
    var m = str(e && e.message || e);
    /* 调用方传来的语义码（QUOTA_PREDICTED / NO_STORAGE …）优先采用，
       不要因为里面含 "quota" 就误判成原生 QuotaExceededError */
    if (/^[A-Z][A-Z_0-9]{2,}$/.test(str(n))) return str(n);
    if (/quota|exceed|22|1014/i.test(str(n) + ' ' + m)) return 'QUOTA_EXCEEDED';
    if (!n && !m) return 'UNKNOWN';
    return n ? str(n) : m.slice(0, 60);
  }
  function note(kind, key, extra) {
    var l = readLedger();
    var rec = { at: now(), kind: kind, key: str(key), reason: str(extra && extra.reason || ''),
      code: str(extra && extra.code || ''), detail: extra && extra.detail };
    if (kind === 'write_failed') { l.failures.push(rec); memLedger.failures.push(rec); }
    else { l.events.push(rec); memLedger.events.push(rec); }
    if (l.failures.length > MAX_EVENTS) l.failures = l.failures.slice(-MAX_EVENTS);
    if (l.events.length > MAX_EVENTS) l.events = l.events.slice(-MAX_EVENTS);
    memLedger = l;
    writeLedger(l);
    publish('mesh.dataBoundary', { kind: kind, key: str(key), code: rec.code, at: rec.at });
    return rec;
  }
  function noteFailure(key, err) {
    return note('write_failed', key, { code: errCode(err), reason: str(err && err.message || err) });
  }
  function noteDegraded(kind, info) {
    return note('degraded', kind, { code: 'DEGRADED', detail: info || {} });
  }
  function noteIncomplete(kind, info) {
    return note('incomplete', kind, { code: 'INCOMPLETE', detail: info || {} });
  }
  function noteTruncated(kind, info) {
    return note('truncated', kind, { code: 'TRUNCATED', detail: info || {} });
  }

  /* 单次分组扫描 + 节流缓存：避免每次渲染都全量枚举 localStorage（R4 同口径） */
  var usageCache = { at: 0, value: null };
  var USAGE_TTL = 3000;
  function usage(opts) {
    opts = opts || {};
    var limit = num(opts.limit) > 0 ? num(opts.limit) : DEFAULT_LIMIT;
    if (!opts.refresh && usageCache.value && now() - usageCache.at < USAGE_TTL &&
        usageCache.value.limit === limit) return usageCache.value;
    var s = ls(), chars = 0, keys = 0, byPrefix = Object.create(null), largest = { key: '', chars: 0 };
    if (s) {
      try {
        for (var i = 0; i < s.length; i++) {
          var k = s.key(i);
          if (k == null) continue;
          var v = null;
          try { v = s.getItem(k); } catch (e) {}
          var n = v ? v.length : 0;
          chars += n; keys++;
          var p = str(k).split('.').slice(0, 2).join('.');
          byPrefix[p] = (byPrefix[p] || 0) + n;
          if (n > largest.chars) largest = { key: str(k), chars: n };
        }
      } catch (e) {}
    }
    var value = { keys: keys, chars: chars, limit: limit, free: Math.max(0, limit - chars),
      ratio: limit ? chars / limit : 0,
      level: chars / limit >= 0.95 ? 'critical' : chars / limit >= 0.8 ? 'warn' : 'ok',
      largest: largest, byPrefix: byPrefix, estimated: true, legacy: true, unit: 'characters', at: now() };
    usageCache = { at: now(), value: value };
    return value;
  }

  /* getStats uses a read-only transaction and includes the WebView estimate.
     If the database is closed, keep the estimate independent of row counts. */
  async function usageIDB() {
    var result = { scope: 'origin', unit: 'bytes', estimated: true, available: false,
      usage: null, quota: null, free: null, persistent: null, stores: null, code: 'NO_STORE' };
    var store = global.MNStore;
    if (!store) return result;
    var info, stats;
    if (typeof store.getStats === 'function') {
      try {
        stats = await store.getStats();
        if (stats && stats.ok && stats.data) {
          result.stores = stats.data.stores || null;
          info = stats.data.storage;
        }
      } catch (e) {}
    }
    if (!info && typeof store.storageInfo === 'function') {
      try { info = await store.storageInfo(); } catch (e) {}
    }
    if (!info || !info.available || !Number.isFinite(info.usage) || info.usage < 0 ||
        !Number.isFinite(info.quota) || info.quota <= 0) {
      result.code = 'ESTIMATE_UNAVAILABLE';
      return result;
    }
    result.available = true;
    result.usage = info.usage;
    result.quota = info.quota;
    result.free = Math.max(0, info.quota - info.usage);
    result.persistent = typeof info.persisted === 'boolean' ? info.persisted : null;
    result.code = '';
    return result;
  }

  /* 写前预测：只给结论，不拦截写入。调用方（数据中心 / 新代码）可据此决定是否降级 */
  function predict(key, val, opts) {
    var txt;
    try { txt = JSON.stringify(val); } catch (e) { return { ok: false, code: 'UNSERIALIZABLE' }; }
    if (txt == null) return { ok: false, code: 'UNSERIALIZABLE' };
    var s = ls();
    if (!s) return { ok: false, code: 'NO_STORAGE' };
    var old = null;
    try { old = s.getItem(key); } catch (e) {}
    var u = usage(opts);
    var after = u.chars + txt.length - (old ? old.length : 0);
    var ratio = u.limit ? after / u.limit : 0;
    var recoveryJournal = key === 'mnhub.store.v1.journal' && Array.isArray(val) &&
      val.length <= 64 && txt.length <= 4096;
    var fits = after <= u.limit || recoveryJournal;
    return { ok: fits, code: fits ? '' : 'QUOTA_PREDICTED',
      key: str(key), bytes: txt.length, used: u.chars, after: after, limit: u.limit,
      ratio: ratio, level: ratio >= 0.95 ? 'critical' : ratio >= 0.8 ? 'warn' : 'ok',
      estimated: true };
  }

  /* 显式安全写入（供总线动作与新代码使用）：预测 → 写 → 失败留痕 */
  function guardedPut(key, val, opts) {
    var p = predict(key, val, opts);
    if (!p.ok) { noteFailure(key, { code: p.code, message: '写前容量预测未通过' }); return p; }
    var s = ls();
    try { s.setItem(key, JSON.stringify(val)); }
    catch (e) { noteFailure(key, e); return { ok: false, code: errCode(e), key: str(key) }; }
    usageCache.at = 0;
    return { ok: true, key: str(key), bytes: p.bytes, after: p.after, level: p.level };
  }

  /* F32：静默裁尾统一标记（只加元数据，不改列表本身的长度语义） */
  function markTruncated(obj, kept, total, field) {
    if (!obj || typeof obj !== 'object') return obj;
    obj.truncated = kept < total;
    obj.truncatedCount = Math.max(0, total - kept);
    obj.originalCount = total;
    if (field) obj.truncatedField = str(field);
    if (obj.truncated) noteTruncated(str(field || 'list'), { kept: kept, total: total });
    return obj;
  }

  /* R12：分片缺片时目录 complete:false，这里补一条可查告警，UI 是否渲染由业务决定 */
  function checkCatalog(c) {
    if (!c || typeof c !== 'object') return { ok: true };
    if (c.sharded && c.complete === false) {
      noteIncomplete('catalog', { count: num(c.count), shards: num(c.shards),
        items: Array.isArray(c.items) ? c.items.length : 0 });
      return { ok: false, code: 'INCOMPLETE', count: num(c.count) };
    }
    return { ok: true };
  }

  function health(opts) {
    var l = readLedger(), u = usage(opts);
    var last = l.failures.length ? l.failures[l.failures.length - 1] : null;
    return { ok: u.level !== 'critical' && !l.failures.length, level: u.level,
      usage: u, legacy: u, failures: l.failures.slice(), events: l.events.slice(),
      lastFailure: last, at: l.at, estimated: true };
  }
  async function healthWithIDB(opts) {
    var indexedDB = await usageIDB();
    var status = health(opts);
    status.indexedDB = indexedDB;
    return status;
  }
  function clearLedger() {
    usageCache = { at: 0, value: null };
    memLedger = { v: 1, at: 0, failures: [], events: [] };
    try { var s = ls(); if (s) s.removeItem(QKEY); } catch (e) {}
    return { ok: true };
  }

  /* ------------------------------------------------------------ 缓存清理（0.8.3）
     真机「435 / 4932」二次复发后的对症修复：0.8.1 遗留的目录残片，加上中枢
     快照 / 镜像里的旧目录，把 WKWebView localStorage ~5MB 占满，连 0.8.2
     瘦身后的 2.82MB 目录都写不进去，界面就一直停在 435 条。

     这里只删「可从 MN 原生重建」的缓存键，白名单之外一律不碰 ——
     背诵进度、错题标注、题库、备份、台账、密钥、消息队列、窗口设置
     都是删了不能重建的用户业务数据。不做泛化通配，避免误伤。 */
  var CACHE_EXACT = [
    'mnhub.mesh.v2.recite.catalog',              /* 三面板共享目录主键 */
    'mnhub.core.v1.snapshot.recite.catalog',     /* 中枢托管快照 */
    'mnhub.core.v1.hub.mirror.recite.catalog',   /* 中枢在线指针 */
    'mnhub.core.v1.native.recite.catalog'        /* 中枢原生缓存 */
  ];
  var CACHE_PREFIXES = [
    'mnhub.mesh.v2.recite.catalog.shard.',       /* 目录分片（含 0.8.1 遗留残片） */
    'mnhub.mesh.v2.seen.',                       /* 运行期去重，会话内可重建 */
    'mnhub.core.v1.snapshot.recite.catalog.',
    'mnhub.core.v1.native.recite.catalog.'
  ];
  /* 明确受保护的前缀：供自检与界面说明，防止后人误加宽泛通配 */
  var CACHE_PROTECTED = [
    'mnhub.mesh.v2.recite.mastery', 'mnhub.mesh.v2.recite.wrong',
    'vocab.recite.recite.deck', 'mnhub.mesh.v2.quiz.exercise.bank',
    'mnhub.core.v3.backup.', 'mnhub.mesh.v2.objschema.backup.',
    'mnhub.core.v1.store.', 'mnhub.mesh.v2.in.', 'mnhub.mesh.v2.out.',
    'mnhub.cloud', 'vocab.recite.ai.', 'vocab.recite.zone.',
    'vocab.windowSize', 'mn.quiz.recite.'
  ];
  function isCacheKey(k) {
    k = str(k);
    if (CACHE_EXACT.indexOf(k) >= 0) return true;
    for (var i = 0; i < CACHE_PREFIXES.length; i++)
      if (k.indexOf(CACHE_PREFIXES[i]) === 0) return true;
    return false;
  }
  function isProtectedKey(k) {
    k = str(k);
    for (var i = 0; i < CACHE_PROTECTED.length; i++)
      if (k.indexOf(CACHE_PROTECTED[i]) === 0) return true;
    return false;
  }
  function isCleanupBlocked() {
    // During L2, the legacy catalog and its derivatives stay available for
    // rollback. The legacy list also includes Star-Relay receipts.
    return global.MNStudyL2Enabled === true || !!global.MNStoreBridge;
  }
  /* 只扫描不删除：供界面二次确认时如实展示「将删几个键、释放多少」 */
  function scanCaches(opts) {
    opts = opts || {};
    var s = ls(), keys = [], chars = 0, i, k, v;
    var blocked = isCleanupBlocked();
    if (s && !blocked) {
      try {
        for (i = 0; i < s.length; i++) {
          k = s.key(i);
          if (k == null || !isCacheKey(k)) continue;
          try { v = s.getItem(k); } catch (e) { v = null; }
          keys.push(str(k));
          chars += (v ? v.length : 0) + str(k).length;
        }
      } catch (e) {}
    }
    var before = usage({ refresh: true, limit: opts.limit });
    return { ok: true, blocked: blocked, keys: keys, count: keys.length, chars: chars,
      before: { keys: before.keys, chars: before.chars, free: before.free,
        limit: before.limit, ratio: before.ratio, level: before.level },
      protected: CACHE_PROTECTED.slice(), estimated: true };
  }
  /* 执行清理：逐键 removeItem，异常跳过不中断；清用量缓存、留痕、发总线事件 */
  function clearCaches(opts) {
    var scan = scanCaches(opts), s = ls(), removed = 0, freed = 0, i, k, v;
    if (scan.blocked) {
      return { ok: false, code: 'LEGACY_DATA_PROTECTED', removed: 0, freed: 0,
        count: 0, before: scan.before, after: scan.before, keys: [], protected: scan.protected };
    }
    if (s) {
      for (i = 0; i < scan.keys.length; i++) {
        k = scan.keys[i];
        try {
          v = s.getItem(k);
          s.removeItem(k);
          removed++;
          freed += (v ? v.length : 0) + k.length;
        } catch (e) {}
      }
    }
    usageCache = { at: 0, value: null };
    var after = usage({ refresh: true, limit: opts && opts.limit });
    var info = { removed: removed, freed: freed, keys: scan.keys.length,
      beforeChars: scan.before.chars, afterChars: after.chars };
    note('cache_cleared', 'catalog', { code: 'CACHE_CLEARED', detail: info });
    publish('mesh.cacheCleared', info);
    return { ok: true, removed: removed, freed: freed, count: scan.keys.length,
      before: scan.before,
      after: { keys: after.keys, chars: after.chars, free: after.free,
        limit: after.limit, ratio: after.ratio, level: after.level },
      keys: scan.keys, protected: CACHE_PROTECTED.slice() };
  }
  var cache = {
    exact: CACHE_EXACT, prefixes: CACHE_PREFIXES, protected: CACHE_PROTECTED,
    isCacheKey: isCacheKey, isProtectedKey: isProtectedKey,
    scan: scanCaches, clear: clearCaches, isCleanupBlocked: isCleanupBlocked
  };

  var quota = {
    key: QKEY, usage: usage, usageIDB: usageIDB, predict: predict, put: guardedPut,
    noteFailure: noteFailure, noteDegraded: noteDegraded, noteIncomplete: noteIncomplete,
    noteTruncated: noteTruncated, markTruncated: markTruncated, checkCatalog: checkCatalog,
    health: health, healthWithIDB: healthWithIDB, clear: clearLedger, limit: DEFAULT_LIMIT,
    /* 供增强层 put() 直接调用：只留痕，不改变写入成败语义 */
    onWriteFailed: noteFailure
  };

  /* ------------------------------------------------------------ 隐私边界 */
  function isSecretKey(key) {
    var k = str(key);
    if (EXACT_SECRET_KEYS.indexOf(k) >= 0) return true;
    return SENSITIVE_KEY_RE.test(k);
  }
  function isSecretField(name) {
    return SECRET_FIELDS.indexOf(str(name)) >= 0 || /api[_-]?key|token|secret|password/i.test(str(name));
  }
  function maskValue(v) {
    /* 不保留任何明文片段：只留长度指纹，便于人工判断是否曾配置过密钥 */
    var n = str(v).length;
    return { value: REDACTED, had: !!v, chars: n };
  }
  function redactObject(o, depth) {
    if (!o || typeof o !== 'object' || depth > 6) return { value: o, count: 0, fields: [] };
    var out = Array.isArray(o) ? o.slice() : {}, count = 0, fields = [], i, k;
    var ks = Object.keys(o);
    for (i = 0; i < ks.length; i++) {
      k = ks[i];
      if (isSecretField(k) && (typeof o[k] === 'string' || typeof o[k] === 'number')) {
        var m = maskValue(o[k]);
        out[k] = m.value;
        if (m.had) count++;
        fields.push(k);
        continue;
      }
      if (o[k] && typeof o[k] === 'object') {
        var sub = redactObject(o[k], depth + 1);
        out[k] = sub.value; count += sub.count;
        for (var j = 0; j < sub.fields.length; j++) fields.push(k + '.' + sub.fields[j]);
      } else out[k] = o[k];
    }
    return { value: out, count: count, fields: fields };
  }
  /* 单值脱敏：返回 {value, changed, fields}。
     敏感键里的 JSON 配置只替换密钥字段，保留 provider / model / endpoint 等非敏感设置。 */
  function redact(key, value) {
    if (!isSecretKey(key)) return { value: value, changed: false, fields: [] };
    if (value == null) return { value: value, changed: false, fields: [] };
    if (typeof value === 'object') {
      var o = redactObject(value, 0);
      return { value: o.value, changed: o.count > 0, fields: o.fields };
    }
    var s = str(value);
    var parsed = null;
    if (s.charAt(0) === '{' || s.charAt(0) === '[') {
      try { parsed = JSON.parse(s); } catch (e) { parsed = null; }
    }
    if (parsed && typeof parsed === 'object') {
      var r = redactObject(parsed, 0);
      return { value: JSON.stringify(r.value), changed: r.count > 0, fields: r.fields,
        redactedFields: r.fields };
    }
    /* 非结构化敏感值：整体替换，绝不保留明文 */
    return { value: s.length ? REDACTED : '', changed: s.length > 0, fields: ['*'] };
  }
  function redactValue(key, value) { return redact(key, value).value; }

  /* 整包递归脱敏：支持 {data:{键:值}}、{items:[{key,value}]} 与其它嵌套形态 */
  function redactBundle(bundle) {
    if (!bundle || typeof bundle !== 'object') return { value: bundle, redacted: [], count: 0 };
    var list = [], count = 0;
    function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 7) return node;
      var out = Array.isArray(node) ? [] : {}, ks = Object.keys(node), i, k;
      var pairHandled = false;
      for (i = 0; i < ks.length; i++) {
        k = ks[i];
        var v = node[k];
        if (k === 'key' && typeof v === 'string' && typeof node.value === 'string' &&
            isSecretKey(v)) {
          var rr = redact(v, node.value);
          out[k] = v;
          out.value = rr.value;
          out.redacted = rr.changed;
          pairHandled = true;      /* 后面遍历到 value 键时跳过，别用明文覆盖脱敏结果 */
          if (rr.changed) { count += rr.fields.length; list.push(v); }
          continue;
        }
        if (pairHandled && k === 'value') continue;
        /* 对象字段名本身是密钥字段时，连同字符串值一起替换（数据中心自有存储兜底）。
           但 {key, value} 快照结构里的 key 是「存储键名」而非密钥值，不能替换。 */
        if (isSecretField(k) && !(k === 'key' && Object.prototype.hasOwnProperty.call(node, 'value')) &&
            (typeof v === 'string' || typeof v === 'number')) {
          var mm = maskValue(v);
          out[k] = mm.value;
          if (mm.had) { count++; list.push(k); }
          continue;
        }
        if (typeof v === 'string' && isSecretKey(k) && depth <= 7) {
          var rs = redact(k, v);
          out[k] = rs.value;
          if (rs.changed) { count += rs.fields.length; list.push(k); }
          continue;
        }
        if (v && typeof v === 'object') out[k] = walk(v, depth + 1);
        else out[k] = v;
      }
      return out;
    }
    var value = walk(bundle, 0);
    return { value: value, redacted: list, count: count };
  }
  function isRedacted(v) {
    if (v == null) return false;
    if (typeof v === 'string') return v === REDACTED || v.indexOf(REDACTED) >= 0;
    if (typeof v === 'object') {
      try { return JSON.stringify(v).indexOf(REDACTED) >= 0; } catch (e) { return false; }
    }
    return false;
  }
  /* 只列键名，绝不返回值（供数据中心提示 / 审计） */
  function scanSecrets() {
    var s = ls(), out = [];
    if (!s) return out;
    try {
      for (var i = 0; i < s.length; i++) {
        var k = s.key(i);
        if (k != null && isSecretKey(k)) out.push(str(k));
      }
    } catch (e) {}
    return out;
  }
  /* 三插件通用清除入口：背诵助手业务面板原本没有「清除密钥」按钮（F34） */
  function clearSecrets() {
    var keys = scanSecrets(), s = ls(), removed = [];
    if (!s) return { ok: false, code: 'NO_STORAGE', removed: removed };
    for (var i = 0; i < keys.length; i++) {
      try { s.removeItem(keys[i]); removed.push(keys[i]); } catch (e) {}
    }
    usageCache = { at: 0, value: null };
    publish('mesh.secretsCleared', { removed: removed, at: now() });
    return { ok: true, removed: removed, count: removed.length };
  }

  /* F35：独立隐私章节（纯文本数据，供文档中心 / 报告消费；不发任何网络请求） */
  var PRIVACY_SECTIONS = [
    { t: '本机存储', b: '学习数据只存在本机 localStorage 与 MN 原生只读接口；中枢的「自有存储」只存 MN 无法承载的数据，不复制卡片正文。' },
    { t: 'API 密钥', b: '自定义 AI 的密钥保存在本机（com.allen.quiz.ai.v1 / vocab.recite.ai.custom）。刷题面板有「清除密钥」，中枢「数据中心 → 清除本机 AI 密钥」可一次清除三插件全部密钥；导出 / 快照 / 同步包会把密钥字段替换为 __REDACTED__，含该占位符的包不允许回灌本机。' },
    { t: '外部请求', b: '页面加载时不自动联网。仅当用户主动使用阅读代理、资讯页、中文翻译、自定义 AI 或本地 CLI 时，才会向对应服务发送数据；逐项边界见「外部请求边界」表。' },
    { t: '备份与恢复', b: '数据中心可导出自有存储 / 生成分析快照 / 导出到 iCloud；导入前会做包校验、命名空间白名单、覆盖风险评估与全量备份，失败逐键回滚。导出内容已脱敏，不能作为密钥备份；需要保留密钥请另行记录后再清除。' }
  ];
  function privacyText() {
    var lines = ['# 隐私与数据边界', ''];
    for (var i = 0; i < PRIVACY_SECTIONS.length; i++)
      lines.push('## ' + PRIVACY_SECTIONS[i].t, '', PRIVACY_SECTIONS[i].b, '');
    lines.push('## 外部请求边界', '');
    for (var j = 0; j < EXTERNAL.length; j++) {
      var e = EXTERNAL[j];
      lines.push('- **' + e.service + '**：' + e.purpose + '；发送：' + e.sends +
        '；触发：' + e.trigger + '；默认' + (e.defaultOn ? '开启' : '关闭') +
        '；控制：' + e.userControl);
    }
    return lines.join('\n');
  }

  var privacy = {
    REDACTED: REDACTED, EXTERNAL: EXTERNAL, PRIVACY_SECTIONS: PRIVACY_SECTIONS,
    isSecretKey: isSecretKey, isSecretField: isSecretField,
    redact: redact, redactValue: redactValue, redactBundle: redactBundle,
    isRedacted: isRedacted, scanSecrets: scanSecrets, clearSecrets: clearSecrets,
    privacyText: privacyText
  };

  /* ------------------------------------------------------------ 总线动作 */
  function registerActions() {
    var b = bus();
    if (!b || !b.action) return false;
    b.action('data.quota.health', function (p) { return health(p || {}); });
    b.action('data.quota.predict', function (p) {
      p = p || {}; return predict(p.key, p.value, p);
    });
    b.action('data.quota.clear', function () { return clearLedger(); });
    /* 0.8.3：缓存白名单扫描 / 清理。UI 层负责二次确认，动作本身只按白名单执行 */
    b.action('data.cache.scan', function () { return scanCaches({}); });
    b.action('data.cache.clear', function () { return clearCaches({}); });
    b.action('data.privacy.scan', function () { return { ok: true, keys: scanSecrets() }; });
    b.action('data.privacy.clear', function () { return clearSecrets(); });
    b.action('data.privacy.redact', function (p) {
      p = p || {}; return redact(p.key, p.value);
    });
    b.action('data.privacy.external', function () {
      return { ok: true, services: EXTERNAL, privacy: privacyText() };
    });
    return true;
  }
  var booted = false;
  function boot() {
    if (booted) return;
    if (!bus() || !bus().action) return;
    booted = true;
    try { registerActions(); } catch (e) {}
  }

  global.MNDataBoundary = {
    version: '1.0.0', key: QKEY, quota: quota, privacy: privacy, cache: cache,
    boot: boot, external: EXTERNAL
  };
  try { boot(); } catch (e) {}
  if (global.document && global.document.addEventListener) {
    try { global.document.addEventListener('DOMContentLoaded', boot); } catch (e) {}
  }
  try { global.setTimeout(boot, 600); } catch (e) {}
  try { global.setTimeout(boot, 2400); } catch (e) {}
})(typeof window !== 'undefined' ? window : this);
