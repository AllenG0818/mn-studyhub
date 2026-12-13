/* MN Study Enhance v1 · 三插件「划重点 / 富文本 / 知识点背诵」增强层
 * ---------------------------------------------------------------------------
 * 由 build.py 依 config/plugins.json 注入身份后，
 * 作为 /pkg/mn-study-enhance.js 注入每个面板（排在 mn-mesh-bus.js 之后）。
 *
 * 刷题 com.allen.quiz：
 *   - 页面里的 esc() 内容改走 MNRich.renderOr / cardHtml（Markdown + HTML 安全渲染）
 *   - 从 batch-get 原始 texts / excerpt / hasInk / colorIndex 与原生文档摘录
 *     构建「重点索引」，脑图行与小窗打★，导出到共享目录
 *   - 总线动作：recite.catalog.get / recite.scan / recite.mastery / quiz.highlights.get
 *
 * 背诵助手 vocab.recite（原背单词助手，addonid 保持不变）：
 *   - 独立 shadow DOM「知识点背诵」：从共享目录取知识点卡片与划重点
 *   - 划重点直接作为重点背诵对象；错题关联知识点加权优先
 *   - 三档自评 + 复习排程 + 掌握度回写刷题与中枢
 *
 * 学习中枢 com.allen.studyhub：订阅新事件、提供 recite.dashboard 汇总。
 *
 * 所有数据只在本机 localStorage；不写 MN 笔记、不发外部网络请求。
 */
(function (global) {
  'use strict';

  var SELF = '__SELF_ID__';
  var NAME = '__SELF_NAME__';
  var VERSION = '__SELF_VERSION__';
  var QUIZ = 'com.allen.quiz';
  var VOCAB = 'vocab.recite';
  var HUB = 'com.allen.studyhub';

  var CATALOG_KEY = 'mnhub.mesh.v2.recite.catalog';   /* 三面板共享：知识点 */
  var EXERCISE_KEY = 'mnhub.mesh.v2.quiz.exercise.bank'; /* 三面板共享：习题（与知识点分离） */
  var WRONG_KEY = 'mnhub.mesh.v2.recite.wrong';       /* 三面板共享：错题标注的知识点索引 */
  var MASTERY_KEY = 'mnhub.mesh.v2.recite.mastery';   /* 三面板共享 */
  var DECK_KEY = 'vocab.recite.recite.deck.v1';       /* 背诵助手自有 */
  var DOC_KEY = 'mn.quiz.recite.docexcerpts.v1';      /* 刷题自有 */
  var DOC_REF_KEY = 'mn.quiz.recite.documentrefs.v1';
  var SCAN_KEY = 'mn.quiz.recite.scanned.v1';         /* 刷题自有：自动扫描节流 */
  var PINS_KEY = 'mn.quiz.recite.pins.v1';            /* 刷题自有：置顶的重点 */
  var QUIZ_MASTERY_KEY = 'mn.quiz.recite.mastery.v1'; /* 刷题自有 */
  /* 0.7.12：完整知识点目录。旧版 MAX_ITEMS=600 + 1.2MB 裁尾会把 2725 个知识点
     砍成 600 个，背诵助手因此「读取不全」。现在不再按条数硬截断：
       ① 整个目录能一次写进共享键就直接写（单键读，最快）；
       ② 写不进去就自动分片：CATALOG_KEY 只留清单头，条目分散到
          mnhub.mesh.v2.recite.catalog.shard.<at>.<i>，读的时候按需拼回，
          既不丢知识点，也不会撑爆 localStorage 的单值配额。 */
  var MAX_ITEMS = 20000;             /* 只作极端防御，正常学习集远达不到 */
  var MAX_RAW = 4000;
  var MAX_CATALOG_CHARS = 2400000;   /* 单键直写的上限，超了走分片 */
  /* 2026-11-15 二次容量修复（真机 435 / 4932 复发）：
     上次把单条压到 ~1.4KB，2842 条 ≈ 3.8MB 刚好够；但一个知识点会拆成
     kp + 划重点 + 手写多条，4932 个背诵对象 × 1.4KB ≈ 6.9MB 再次超过
     WKWebView localStorage ~5MB 域配额。分片只是把同一份数据拆键，总量不变，
     仍会在第 1~2 片后 QuotaExceeded → break → 只落 435 条。
     目录项改为「索引 + 短预览」：长文本一律揭示时按 noteid 从 MN 原生补全
     （vocab 侧 fillRaw() 已实现），单条压到约 700 字符，5000+ 条可完整落盘。 */
  var SLIM = {
    raw: 120, plain: 80, hint: 80, clozeText: 160, clozeHtml: 0,
    path: 100, title: 60, cardTitle: 40, topicTitle: 32, blanks: 6, branch: 4
  };
  var SHARD_PREFIX = 'mnhub.mesh.v2.recite.catalog.shard.';
  var SHARD_MAX_CHARS = 320000;      /* 每片的目标字节，避免单片过大 */
  var catalogShards = 0;             /* 本次写入的分片数，供自检读取 */
  var shardCache = { key: '', items: null };   /* 分片拼装结果缓存，避免轮询反复解析几 MB */

  var R = global.MNRich;
  /* 真机反馈修复：MN 原生卡片颜色归一（三插件共享只读模块） */
  var CC = global.MNCardColor || null;
  var doc = global.document;
  var bus = null;
  var started = false;
  var catalog = null;
  var deck = {};
  var ui = null;
  /* 0.8.8：知识点背诵分区迁入刷题后的独立 UI 句柄，不与刷题原有 chip 混用 */
  var zoneUI = null;

  function str(x) { return String(x == null ? '' : x); }
  function num(x) { x = Number(x); return isFinite(x) ? x : 0; }
  /* 32 位 FNV-1a：给原生文档摘录生成「内容稳定 id」。
     旧 id = doc:<md5>:<pages>:<i>:<j> 依赖分页位置，同一句摘录被 MN 摘了多次
     就得到多个不同 id（真机《病理解剖学专升本上》261 条里 75 条同内容不同 id），
     按 id 去重完全拦不住。改成按内容哈希后，跨页 / 跨扫描的重复摘录 id 一致。 */
  function hash32(s) {
    var h = 5381, i;
    s = str(s);
    for (i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return ('00000000' + h.toString(16)).slice(-8);
  }
  function esc(x) { return R ? R.esc(x) : str(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  function now() { return Date.now(); }

  /* ------------------------------------------------------------ 本机存储 */
  // Opt-in for the isolated Stage 2B build. The installed release has no
  // setting for this switch. Communication and staged shards stay on LS.
  var l2 = null;
  var l2Booting = false;
  var l2Keys = [CATALOG_KEY, EXERCISE_KEY, WRONG_KEY, QUIZ_MASTERY_KEY];
  function useL2(key) { return l2 && l2Keys.indexOf(key) >= 0; }
  function ls() { try { return global.localStorage; } catch (e) { return null; } }
  function get(key, fb) {
    var s = ls();
    if (!s) return fb;
    var value = fb;
    if (useL2(key)) value = l2.readLegacy(key, fb);
    else {
      try { var v = s.getItem(key); value = v == null ? fb : JSON.parse(v); } catch (e) { value = fb; }
    }
    /* 0.8.0 第二阶段：业务对象读取端只做只读结构校验并留痕。
       默认原样返回调用方解析出的值，不改写、不写回、不改变任何分支行为；
       业务对象层未加载时与 0.7.12 的 get() 完全等价。 */
    var OS = global.MNObjectSchema;
    return OS ? OS.readSafe(key, value, fb) : value;
  }
  /* 第五阶段（C22）：所有 put() 失败统一留痕，不再「静默失败还显示成功」。
     返回布尔语义完全不变，失败原因写进 mnhub.mesh.v2.data.quota 台账并广播；
     数据边界模块未加载时与 0.7.12 行为逐字节等价。 */
  function put(key, val) {
    if (useL2(key)) return l2.trackPut(key, val, function () { return putLegacy(key, val); }).ok === true;
    return putLegacy(key, val);
  }
  function putLegacy(key, val) {
    var s = ls();
    if (!s) { failNote(key, { code: 'NO_STORAGE' }); return false; }
    try { s.setItem(key, JSON.stringify(val)); return true; }
    catch (e) { failNote(key, e); return false; }
  }
  function failNote(key, e) {
    var B = global.MNDataBoundary;
    try {
      if (B && B.quota && typeof B.quota.onWriteFailed === 'function')
        B.quota.onWriteFailed(key, e);
    } catch (e2) {}
  }
  function B() { return global.MNDataBoundary || null; }
  function bQuota(fn, a, b, c) {
    var m = B();
    try { if (m && m.quota && typeof m.quota[fn] === 'function') return m.quota[fn](a, b, c); }
    catch (e) {}
    return null;
  }
  /* 第五阶段（F32）：所有静默裁尾统一打标记，界面与报告可如实显示「被截断」 */
  function markTrunc(obj, kept, total, field) {
    if (!obj || typeof obj !== 'object') return obj;
    obj.truncated = kept < total;
    obj.truncatedCount = Math.max(0, total - kept);
    obj.originalCount = total;
    if (field) obj.truncatedField = str(field);
    if (obj.truncated) bQuota('noteTruncated', str(field || 'list'), { kept: kept, total: total });
    return obj;
  }
  function del(key) {
    function remove() {
      var s = ls();
      if (!s) return false;
      try { s.removeItem(key); return true; }
      catch (e) { return false; }
    }
    if (useL2(key)) l2.trackDelete(key, remove);
    else remove();
  }

  /* ------------------------------------------------------------ 目录分片
     读取口径统一收口到这里：单键目录原样返回；分片目录按清单头把碎片拼回，
     对上层（zone / dashboard / 中枢分析 / 总线动作）完全透明。 */
  function shardName(at, i) { return SHARD_PREFIX + at + '.' + i; }

  /* 0.8.7 决定性修复（真实数据量化结论）：
     真机病理学 4084 节点 → 3275 条目录，现状单条 ~937 字符 = 3,072,866 字符
     ≈ 5.86 MiB（UTF-16），超过 WKWebView 5 MiB 域配额 17%。分片写到第 9 片
     必然 QuotaExceeded → 清残片 → trimmed 降级，这就是「依然不够 / 读不全」。
     落盘统一转成「索引形态」：单条 ~313 字符，3275 条 ≈ 1.96 MiB，
     单键直写（< MAX_CATALOG_CHARS），不再分片、不再降级。长文本一律在揭示时
     由 zone.js fillRaw() 按 noteid 从 MN 原生重建，功能契约不变。 */
  /* 0.8.9：colorIndex 必须随目录落盘。0.8.7 索引化把它裁掉后，
     读回的目录项没有颜色，badge() / 背诵卡 / 分析页都渲染不出原生色标。
     只存一个整数（约 15 字符/条），由 MNCardColor.read() 重新归一，
     不存归一对象以省配额。 */
  var INDEX_KEEP = ['id', 'type', 'noteid', 'title', 'rawLen', 'score', 'pin',
    'linkedWrong', 'wrongTotal', 'ink', 'excerpt', 'colorIndex'];
  /* 原生文档摘录使用文档与学习集引用，宿主卡不能代替原文。 */
  var INDEX_DOC_EXTRA = ['page', 'bookmd5', 'source', 'kind', 'topicid'];
  function indexItem(it) {
    if (!it || typeof it !== 'object') return it;
    var o = Object.create(null), i, k, br;
    for (i = 0; i < INDEX_KEEP.length; i++) {
      k = INDEX_KEEP[i];
      if (reviewTrial && k === 'pin') continue;
      if (it[k] !== undefined) o[k] = it[k];
    }
    /* 分组目录树依赖 branch / path，压到 2 层 / 60 字 */
    br = Array.isArray(it.branch) ? it.branch : [];
    o.branch = [];
    for (i = 0; i < br.length && i < 2; i++) o.branch.push(str(br[i]).slice(0, 24));
    o.path = str(it.path || '').slice(0, 60);
    /* 留 64 字预览：增强层 shadow DOM 的列表 / 提示是同步渲染、不走 fillRaw，
       完全没有 raw 会退化成只显示标题。64 字不撑大配额（+0.4 MiB），
       揭示时 zone 侧仍因 raw.length < rawLen 触发按需补全全文。 */
    o.raw = str(it.raw || '').slice(0, 64);
    if (str(it.id).indexOf('doc:') === 0 || str(it.source) === 'document') {
      o.raw = str(it.raw || '').slice(0, 160);
      for (i = 0; i < INDEX_DOC_EXTRA.length; i++) {
        k = INDEX_DOC_EXTRA[i];
        if (it[k] === undefined) continue;
        o[k] = it[k];
      }
    }
    return o;
  }
  /* 只改「要写进 localStorage 的那一份」，不动内存里的目录对象：
     zone / buildQuizCatalog / 中枢镜像 / 总线动作仍拿到完整字段。 */
  function toDisk(cat) {
    if (!cat || !Array.isArray(cat.items)) return cat;
    var d = Object.create(null), k, i;
    for (k in cat) if (Object.prototype.hasOwnProperty.call(cat, k)) d[k] = cat[k];
    d.items = [];
    for (i = 0; i < cat.items.length; i++) d.items.push(indexItem(cat.items[i]));
    d.indexed = 3;   /* 落盘形态标记，供自检与日后迁移识别 */
    return d;
  }
  /* 重复读取根因修复：按 id 保序去重；生成端另按「内容指纹」去掉同内容不同 id。
     真机复现：刷题侧 fetchDocExcerpts() 的 doc: 条目 id 含 pages/i/j，
     同一句摘录被 MN 摘了多次就得到多个不同 id；真实《病理解剖学专升本上》
     261 条摘录里 75 条是同内容不同 id（「答案：D」出现 12 次），
     只按 id 去重（0.8.6）完全拦不住，这就是「依然重复」。
     指纹只在「未索引化的全字段目录」上使用，索引化后字段被裁掉会退化成
     同标题误删，因此 readCatalog() 只走 byId 分支。 */
  function contentKey(it) {
    function n(x) { return str(x).replace(/\s+/g, ' ').trim(); }
    /* 索引形态已把 plain / hint / clozeText 裁掉，此时算指纹会退化成
       「同标题即重复」而误删不同卡片。返回空串 = 只按 id 去重。 */
    if (it.plain === undefined && it.hint === undefined && it.clozeText === undefined) return '';
    return [n(it.type), n(it.title), n(it.plain), n(it.raw), n(it.hint)].join('␟');
  }
  function dedupItems(items, withContent) {
    if (!Array.isArray(items) || items.length < 2) return items;
    var seen = Object.create(null), seenC = Object.create(null),
      out = [], dup = 0, dupC = 0, i, it, ck;
    for (i = 0; i < items.length; i++) {
      it = items[i];
      if (!it || !it.id) { out.push(it); continue; }
      if (seen[it.id]) { dup++; continue; }
      if (withContent) {
        ck = contentKey(it);
        if (ck && seenC[ck]) { dupC++; continue; }
        if (ck) seenC[ck] = 1;
      }
      seen[it.id] = 1; out.push(it);
    }
    if (dup || dupC) {
      bQuota('noteDedup', 'catalog', { dup: dup, dupContent: dupC, total: items.length });
    }
    return out;
  }

  function readCatalog() {
    var c = get(CATALOG_KEY, null);
    if (!c || typeof c !== 'object') return null;
    if (!c.sharded) {
      /* 单键目录：读回后按 id 去重，清掉旧缓存固化的重复条目 */
      if (Array.isArray(c.items)) c.items = dedupItems(c.items);
      return c;
    }
    var key = c.at + ':' + c.shardAt + ':' + c.shards + ':' + c.count;
    if (shardCache.key === key && shardCache.items) {
      c.items = shardCache.items;
      c.complete = true;
      return c;
    }
    var items = [], i, sh, ok = true;
    for (i = 0; i < num(c.shards); i++) {
      sh = get(shardName(c.shardAt, i), null);
      if (!sh || !Array.isArray(sh.items)) { ok = false; break; }
      items = items.concat(sh.items);
    }
    /* 分片缺失时不静默假装完整：保留清单头里的 count，便于界面提示重读 */
    c.items = ok ? items : (items.length ? items : (Array.isArray(c.items) ? c.items : []));
    /* 分片拼回后同样按 id 去重 */
    c.items = dedupItems(c.items);
    c.complete = !!ok;
    if (ok) { shardCache.key = key; shardCache.items = c.items; }
    /* 第五阶段（R12）：缺片不再只是内存里 complete:false，写一条可查告警 */
    else bQuota('noteIncomplete', 'catalog', { count: num(c.count), shards: num(c.shards) });
    return c;
  }

  /* 按字符预算保留高优先级条目：调用方的 items 已按 score 降序排好。
     只用于「配额不足时退回单键精简目录」，正常路径不会触发。 */
  function fitBudget(items, budget) {
    var out = [], size = 0, i, len;
    for (i = 0; i < items.length; i++) {
      try { len = JSON.stringify(items[i]).length + 1; } catch (e) { len = 900; }
      if (size + len + 512 > budget) break;
      out.push(items[i]); size += len;
    }
    return { items: out, chars: size };
  }

  /* 保存目录：优先单键；超配额自动分片。返回 {mode, count, shards, complete} */
  function saveCatalog(cat) {
    cat = cat || catalog;
    if (!cat || !Array.isArray(cat.items)) return { mode: 'none', count: 0, shards: 0, complete: false };
    if (l2Booting) return { mode: 'boot-memory', count: cat.items.length, shards: 0, complete: false };
    var requireComplete = global.MNStudyL2Enabled === true || !!global.MNStoreBridge;
    var storage = ls(), previousRaw;
    try {
      if (!storage) throw new Error('NO_STORAGE');
      previousRaw = storage.getItem(CATALOG_KEY);
    } catch (e) {
      failNote(CATALOG_KEY, e);
      return { mode: 'failed', count: 0, shards: 0, complete: false };
    }

    function saveHead(head) {
      try {
        if (storage.getItem(CATALOG_KEY) !== previousRaw) return false;
      } catch (e) {
        failNote(CATALOG_KEY, e);
        return false;
      }
      return put(CATALOG_KEY, head);
    }
    function markSaved(shards, generation) {
      shardCache.key = ''; shardCache.items = null;
      catalogShards = shards;
      if (shards) {
        cat.sharded = true; cat.shards = shards; cat.shardAt = generation;
      } else {
        delete cat.sharded; delete cat.shards; delete cat.shardAt;
      }
      cat.complete = true;
    }
    function preservePrevious() {
      var previous = readCatalog();
      var count = previous && Array.isArray(previous.items) ? previous.items.length : 0;
      var shards = previous && previous.sharded ? num(previous.shards) : 0;
      bQuota('noteDegraded', 'catalog', { mode: 'preserved', count: count, shards: shards });
      return { mode: previous ? 'preserved' : 'failed', count: count, shards: shards, complete: false };
    }

    var fullFields = !cat.indexed && cat.items.length > 0 &&
      (cat.items[0].plain !== undefined || cat.items[0].hint !== undefined ||
       cat.items[0].clozeText !== undefined);
    cat.items = dedupItems(cat.items, !!fullFields);
    var origCount = cat.items.length;
    if (origCount > MAX_ITEMS) {
      cat.items = cat.items.slice(0, MAX_ITEMS);
      markTrunc(cat, cat.items.length, origCount, 'catalog.items');
    }
    var truncated = cat.truncated === true || Number(cat.truncatedCount) > 0 ||
      !!cat.truncatedField || !!(cat.stats &&
        (cat.stats.truncated === true || Number(cat.stats.truncatedCount) > 0));
    if (truncated && (requireComplete || previousRaw !== null)) return preservePrevious();
    if (!cat.at) cat.at = now();
    var disk = toDisk(cat), full;
    delete disk.sharded; delete disk.shards; delete disk.shardAt;
    disk.complete = true;
    try { full = JSON.stringify(disk).length; } catch (e) { return preservePrevious(); }
    if (full <= MAX_CATALOG_CHARS && saveHead(disk)) {
      markSaved(0);
      return { mode: 'single', count: cat.items.length, shards: 0,
        complete: !truncated, chars: full };
    }

    var chunks = [], cur = [], size = 0, i;
    for (i = 0; i < disk.items.length; i++) {
      var len = JSON.stringify(disk.items[i]).length;
      if (cur.length && size + len > SHARD_MAX_CHARS) {
        chunks.push(cur); cur = []; size = 0;
      }
      cur.push(disk.items[i]); size += len;
    }
    if (cur.length) chunks.push(cur);

    // Stage only new shard keys. The old directory remains readable until
    // its head is replaced by the new head in one localStorage write.
    var gen = String(now()) + String(Math.floor(100000000 + Math.random() * 900000000));
    var written = 0;
    try {
      for (i = 0; i < chunks.length; i++) {
        var key = shardName(gen, i);
        if (storage.getItem(key) !== null ||
            !put(key, { v: 3, gen: gen, i: i, items: chunks[i] })) break;
        written++;
      }
    } catch (e) { failNote(CATALOG_KEY, e); }

    if (written && written === chunks.length) {
      var head = {
        v: 3, at: cat.at, from: cat.from || QUIZ,
        topicid: cat.topicid || '', topicTitle: cat.topicTitle || '',
        totalScanned: cat.totalScanned || 0, stats: cat.stats || {},
        count: cat.items.length, sharded: true, shards: written,
        shardAt: gen, complete: true, items: []
      };
      if (cat.truncated) {
        head.truncated = true; head.truncatedCount = cat.truncatedCount;
        head.truncatedField = cat.truncatedField; head.originalCount = cat.originalCount;
      }
      if (saveHead(head)) {
        markSaved(written, gen);
        return { mode: 'sharded', count: cat.items.length, shards: written, complete: !truncated };
      }
    }

    // Only discard shards written by this attempt. An older saved catalog
    // takes precedence over any trimmed replacement.
    clearShards(gen, written);
    if (requireComplete || previousRaw !== null || !disk.items.length) return preservePrevious();
    var ratio = chunks.length ? written / chunks.length : 0;
    var guess = Math.max(60, Math.floor(disk.items.length * ratio * 0.8));
    var fit = fitBudget(disk.items.slice(0, guess), MAX_CATALOG_CHARS - 4096);
    var trimmed = {
      v: 3, at: cat.at, from: cat.from || QUIZ,
      topicid: cat.topicid || '', topicTitle: cat.topicTitle || '',
      totalScanned: cat.totalScanned || 0, stats: Object.assign({}, cat.stats || {}),
      items: fit.items, count: fit.items.length, indexed: 3, complete: true
    };
    markTrunc(trimmed, trimmed.count, origCount, 'catalog.items');
    trimmed.stats.total = trimmed.count;
    trimmed.stats.truncated = trimmed.truncated;
    trimmed.stats.truncatedCount = trimmed.truncatedCount;
    trimmed.stats.originalCount = origCount;
    if (!trimmed.count || !saveHead(trimmed)) return preservePrevious();
    markSaved(0);
    cat.items = trimmed.items; cat.count = trimmed.count;
    cat.originalCount = origCount; cat.truncated = trimmed.truncated;
    bQuota('noteDegraded', 'catalog', { mode: 'trimmed', kept: trimmed.count, dropped: origCount - trimmed.count });
    publish('mesh.catalogIncomplete', { at: cat.at, reason: 'quota',
      kept: trimmed.count, originalCount: origCount });
    return { mode: 'trimmed', count: trimmed.count, shards: 0, complete: !trimmed.truncated,
      truncated: trimmed.truncated, originalCount: origCount };
  }

  function clearShards(gen, n) {
    if (!gen || !n) return;
    for (var i = 0; i < n; i++) del(shardName(gen, i));
  }

  /* ------------------------------------------------------------ 桥接 API */
  function api(path, opts) {
    try {
      var p = (bus && bus.api) ? bus.api(path, opts)
        : (global.mn && global.mn.api ? global.mn.api(path, opts) : null);
      if (p && typeof p.then === 'function') return p;
    } catch (e) {}
    return (global.Promise ? global.Promise.resolve({ error: { code: 'NO_API' } }) : null);
  }
  function publish(topic, data) { try { if (bus) bus.publish(topic, data || {}); } catch (e) {} }
  function request(to, action, params, ms) {
    try { if (bus && bus.request) return bus.request(to, action, params || {}, ms || 10000); } catch (e) {}
    return null;
  }

  /* ============================================================ 刷题侧 */
  var docHighlights = [];
  var quizIndex = {};     /* noteid -> { marks, ink, linkedWrong, score } */

  function quizTitle(id) {
    try { if (global.nodeTitle) return str(global.nodeTitle(id)).trim(); } catch (e) {}
    var c = global.S && global.S.cards && global.S.cards[id];
    return str(c && (c.title || c.preview) || id).trim();
  }
  function quizPath(id) {
    try { if (global.peekPath) return str(global.peekPath(id)); } catch (e) {}
    return '';
  }

  function wrongStats() {
    var counts = {}, sums = {}, S = global.S;
    if (!S || !S.cards) return { counts: counts, sums: sums };
    try { if (global.mindCounts) counts = global.mindCounts() || {}; } catch (e) {}
    try {
      var base = global.wrongBase ? global.wrongBase() : [];
      for (var i = 0; i < base.length; i++) {
        var q = S.cards[base[i]], w = num(q && q.values && q.values.wrongCount);
        var ids = global.kpCardIds ? global.kpCardIds(base[i]) : [];
        for (var j = 0; j < ids.length; j++) sums[ids[j]] = (sums[ids[j]] || 0) + w;
      }
    } catch (e) {}
    return { counts: counts, sums: sums };
  }

  function mkItem(o) {
    /* 二次容量修复：目录只保留「索引 + 短预览」。4932 条实测可完整落盘。
       raw 仅存 120 字预览（rawLen 记原始长度），揭示时由 fillRaw() 按 noteid
       调 MN 原生 /notes/batch-get 取回全文；clozeHtml 不落盘，改由 clozeText
       （含【____】）+ blanks 在揭示时重建，视觉与功能契约不变。 */
    var raw = str(o.raw);
    return {
      id: o.id, type: o.type, noteid: o.noteid || '',
      title: str(o.title).slice(0, SLIM.title),
      path: str(o.path).slice(0, SLIM.path),
      raw: raw.slice(0, SLIM.raw),
      rawLen: Number.isFinite(o.rawLen) && o.rawLen >= raw.length ? o.rawLen : raw.length,
      plain: str(o.plain).slice(0, SLIM.plain),
      hint: str(o.hint || '').slice(0, SLIM.hint),
      kind: o.kind || '', marks: o.marks || 0, ink: !!o.ink,
      excerpt: !!o.excerpt, colorIndex: (o.colorIndex === undefined ? null : o.colorIndex),
      /* 归一后的 MN 原生卡片颜色：目录项自带，旧目录只有 colorIndex 时由 read() 兜底 */
      cardColor: o.cardColor || (CC ? CC.read(o) : null),
      linkedWrong: num(o.linkedWrong), wrongTotal: num(o.wrongTotal),
      source: o.source || 'mindmap', page: o.page == null ? null : o.page,
      bookmd5: o.bookmd5 || '', pin: false, score: 0,
      cardTitle: str(o.cardTitle || '').slice(0, SLIM.cardTitle),
      branch: (o.branch || []).slice(0, SLIM.branch),
      blanks: (o.blanks || []).slice(0, SLIM.blanks),
      clozeText: str(o.clozeText || '').slice(0, SLIM.clozeText),
      clozeHtml: str(o.clozeHtml || '').slice(0, SLIM.clozeHtml),
      topicid: o.topicid || '', topicTitle: str(o.topicTitle || '').slice(0, SLIM.topicTitle)
    };
  }

  /* 从脑图树还原「章 → 节 → 小节」层级；拿不到树时退回 peekPath 的分隔符 */
  function quizBranch(id) {
    var S = global.S, nodes = (S && S.nodes) || {}, out = [], cur = nodes[id], guard = 0;
    while (cur && cur.parent && guard++ < 12) {
      var p = nodes[cur.parent];
      if (!p) break;
      var t = str(p.title || p.preview || '').trim();
      if (t) out.unshift(t.slice(0, 60));
      cur = p;
    }
    if (!out.length) {
      var pp = quizPath(id);
      if (pp) out = pp.split(/\s*(?:\/|›|>|·|\||\\)\s*/).filter(Boolean).slice(0, 4);
    }
    return out;
  }

  function buildQuizCatalog() {
    var S = global.S;
    if (!S || !S.cards || !Object.keys(S.cards).length) return null;
    var cards = S.cards, nodes = S.nodes || {}, w = wrongStats();
    var pinSet = reviewTrial ? trialQuizPins : (get(PINS_KEY, {}) || {});
    /* 习题分支：来源节点（【XX习题】/题库/2000题）连同全部后代都不再是知识点 */
    var EX = (R && R.exerciseMap) ? R.exerciseMap(nodes)
      : { ids: {}, sources: [], branches: {}, count: 0, branchCount: 0 };
    var items = [], exerciseItems = [], index = {}, stats = {
      kp: 0, highlight: 0, ink: 0, wrongLinked: 0, document: 0, cards: 0,
      exerciseFiltered: 0, exerciseSources: EX.sources.length
    };

    Object.keys(cards).forEach(function (id) {
      var c = cards[id], raw = c.raw || {}, node = nodes[id] || {};
      var texts = raw.texts || [], content = [], excerpt = false;
      for (var t = 0; t < texts.length; t++) {
        var x = texts[t];
        if (x && x.text) content.push(str(x.text));
        if (x && x.excerpt) excerpt = true;
      }
      var body = content.join('\n\n');
      var title = quizTitle(id), path = quizPath(id);
      var cardTitle = R && R.titleOf ? R.titleOf(body, title || path) : title;
      var branch = quizBranch(id);
      var marks = R && R.highlightCandidates
        ? R.highlightCandidates(body + '\n' + str(raw.title || title))
        : (R ? R.extract(body + '\n' + str(raw.title || title)) : []);
      var clo = R && R.cloze ? R.cloze(body) : null;
      var clozeText = clo && clo.count ? clo.text : '';
      var clozeHtml = clo && clo.count ? clo.html : '';
      var blankList = clo && clo.count ? clo.blanks : [];
      var ink = !!(raw.hasInk || node.hasInk || c.hasInk);
      var ci = raw.metadata ? raw.metadata.colorIndex : (node.metadata && node.metadata.colorIndex);
      /* 颜色不只认 colorIndex：hex / rgb / 颜色名 / metadata 里的其它色值字段统一归一 */
      var cc = CC ? (CC.read(raw) || CC.read(node)) : null;
      if (raw.sourceAnchor && raw.sourceAnchor.hasExcerpt) excerpt = true;
      var linkedWrong = num(w.counts[id]), wrongTotal = num(w.sums[id]);
      var isQ = false;
      try { isQ = global.isQuestion ? !!global.isQuestion(c) : false; } catch (e) {}
      var inEx = (R && R.exerciseIn) ? !!R.exerciseIn(id, EX) : false;
      if (inEx) {
        stats.exerciseFiltered++;
        exerciseItems.push({ noteid: id, title: title, path: path,
          branch: branch, isQuestion: !!isQ, source: 'mindmap' });
      }
      stats.cards++;
      if (ink) stats.ink++;
      if (linkedWrong) stats.wrongLinked++;
      index[id] = {
        marks: marks.length, ink: ink, excerpt: excerpt,
        linkedWrong: linkedWrong, wrongTotal: wrongTotal, title: title
      };

      if (!isQ && !inEx && (body.trim() || marks.length || ink || linkedWrong)) {
        items.push(mkItem({
          id: 'kp:' + id, type: 'kp', noteid: id, title: title, path: path,
          raw: body || title,           plain: R ? R.plain(body || title) : title,
          marks: marks.length, ink: ink, excerpt: excerpt, colorIndex: ci, cardColor: cc,
          linkedWrong: linkedWrong, wrongTotal: wrongTotal,
          cardTitle: cardTitle, branch: branch,
          blanks: blankList, clozeText: clozeText, clozeHtml: clozeHtml,
          topicid: S.topicid || '', topicTitle: S.topicTitle || ''
        }));
        stats.kp++;
      }
      for (var h = 0; h < marks.length; h++) {
        if (inEx) break;   /* 习题卡上的划重点归题库，不进知识点目录 */
        var mk = marks[h];
        items.push(mkItem({
          id: 'hl:' + id + ':' + h, type: 'highlight', noteid: id,
          title: mk.text.slice(0, 60), path: path, raw: body,
          plain: mk.text, hint: R ? R.maskSentence(body, mk.text) : mk.text,
          kind: mk.kind, marks: 1, excerpt: excerpt, colorIndex: ci, cardColor: cc,
          linkedWrong: linkedWrong, wrongTotal: wrongTotal,
          cardTitle: cardTitle, branch: branch,
          blanks: blankList.length ? blankList : [mk.text],
          clozeText: clozeText, clozeHtml: clozeHtml,
          topicid: S.topicid || '', topicTitle: S.topicTitle || ''
        }));
        stats.highlight++;
      }
      if (ink && !marks.length && body.trim() && !isQ && !inEx) {
        items.push(mkItem({
          id: 'ink:' + id, type: 'ink', noteid: id, title: title, path: path,
          raw: body, plain: R ? R.plain(body).slice(0, 300) : title,
          ink: true, excerpt: excerpt, colorIndex: ci, cardColor: cc,
          linkedWrong: linkedWrong, wrongTotal: wrongTotal,
          cardTitle: cardTitle, branch: branch,
          blanks: blankList, clozeText: clozeText, clozeHtml: clozeHtml,
          topicid: S.topicid || '', topicTitle: S.topicTitle || ''
        }));
      }
    });

    /* 原生文档里画的划重点（可能还没做成脑图卡片），按 cardNoteId 挂回知识点 */
    for (var d = 0; d < docHighlights.length; d++) {
      var dh = docHighlights[d], host = dh.cardNoteId && index[dh.cardNoteId];
      if (dh.topicid && dh.topicid !== S.topicid) continue;
      items.push(mkItem({
        id: dh.id, type: 'highlight', noteid: dh.cardNoteId || '',
        title: dh.title, path: host ? (quizPath(dh.cardNoteId) || host.title)
          : '文档《' + (dh.bookTitle || '') + '》 p.' + (dh.page + 1),
        raw: dh.raw, rawLen: dh.rawLen, plain: dh.plain || dh.title, hint: dh.hint, kind: dh.kind || 'doc',
        marks: 1, excerpt: true, colorIndex: null,
        linkedWrong: host ? num(host.linkedWrong) : 0,
        wrongTotal: host ? num(host.wrongTotal) : 0,
        source: 'document', page: dh.page, bookmd5: dh.bookmd5,
        cardTitle: dh.cardTitle || dh.title, branch: dh.branch || [],
        blanks: dh.blanks || [], clozeText: dh.clozeText || dh.hint || '',
        clozeHtml: dh.clozeHtml || '',
        topicid: dh.topicid || S.topicid || '', topicTitle: dh.topicTitle || S.topicTitle || ''
      }));
      stats.highlight++; stats.document++;
    }

    items.forEach(function (it) {
      it.pin = !!pinSet[it.noteid];
      it.score = R ? R.priority(it, { priorityHighlight: true, priorityWrong: true }) : 0;
    });
    items.sort(function (a, b) { return b.score - a.score; });
    /* 0.7.12：不再按 600 条截断脑图知识点；只在极端异常规模下留一道防御 */
    var allItems = items.length;
    if (items.length > MAX_ITEMS) items.length = MAX_ITEMS;
    stats.total = items.length;
    /* F32：截断数与原始数一起写进 stats，界面/报告不再把「部分」当「全部」 */
    stats.truncated = items.length < allItems;
    stats.truncatedCount = Math.max(0, allItems - items.length);
    stats.originalCount = allItems;

    catalog = {
      v: 3, at: now(), from: QUIZ, topicid: S.topicid || '',
      topicTitle: S.topicTitle || '', items: items, stats: stats,
      totalScanned: Object.keys(cards).length, complete: true
    };
    quizIndex = index;
    /* 0.7.12：单键能装下就单键，装不下自动分片；两种写法 readCatalog() 都能读全 */
    var saved = saveCatalog(catalog);
    catalog.store = saved;
    /* C23：saveCatalog() 的降级 / 不完整结果不再只存内存不告警 */
    if (saved && (saved.mode === 'degraded' || saved.complete === false)) {
      bQuota('noteDegraded', 'catalog', { mode: saved.mode, count: saved.count,
        shards: saved.shards, complete: saved.complete });
      publish('mesh.catalogIncomplete', { at: catalog.at, store: saved });
    }
    /* 习题单独成库：刷题侧继续练这些题，背诵助手的知识点目录不再混入 */
    if (SELF === QUIZ) {
      var bank = {
        v: 1, at: now(), from: QUIZ,
        topicid: S.topicid || '', topicTitle: S.topicTitle || '',
        sources: EX.sources, questions: exerciseItems.slice(0, 2000),
        stats: {
          sources: EX.sources.length, questions: exerciseItems.length,
          kpItems: catalog.items.length, filtered: stats.exerciseFiltered
        }
      };
      /* F32：题库 2000 条上限如实标记 */
      markTrunc(bank.stats, bank.questions.length, exerciseItems.length, 'exercise.questions');
      put(EXERCISE_KEY, bank);
      try {
        if (global.MNCore && global.MNCore.snapshot) global.MNCore.snapshot('quiz.exercise', bank);
      } catch (e) {}
      try { publish('quiz.exerciseUpdated', { at: bank.at, sources: bank.stats.sources }); } catch (e) {}
      /* 0.7.11：把「错题标注的知识点」单独索引出来，供背诵助手两套来源切换。
         w.counts / w.sums 来自刷题的 mindCounts() 与 kpCardIds()，只做只读聚合。 */
      var byNote = {}, nIds = [], wTotal = 0;
      Object.keys(w.counts || {}).forEach(function (nid) {
        var n = num(w.counts[nid]);
        if (!nid || n <= 0) return;
        byNote[nid] = { linkedWrong: n, wrongTotal: num(w.sums && w.sums[nid]) };
        nIds.push(nid);
        wTotal += n;
      });
      var wrongIdx = {
        v: 1, at: now(), from: QUIZ, format: 'mnhub.recite.wrong',
        topicid: S.topicid || '', topicTitle: S.topicTitle || '',
        byNote: byNote, noteIds: nIds.slice(0, 2000),
        stats: { notes: nIds.length, wrongLinked: wTotal, kpItems: catalog.items.length }
      };
      /* F32：错题索引 2000 条上限如实标记 */
      markTrunc(wrongIdx.stats, wrongIdx.noteIds.length, nIds.length, 'wrong.noteIds');
      /* 第四阶段（E30）：AI 摘要不再被目录重建整键覆盖。wrongIdx 的统计字段
         （notes / wrongLinked / kpItems）永远是本次重建的新值；旧值里独有的
         字段（aiMatched / matched / written / writeFailed / pending 等 AI 口径）
         与 aiMatch 摘要原样保留，下次比对 commit 时才会更新。 */
      var prevWrong = get(WRONG_KEY, null);
      if (prevWrong && typeof prevWrong === 'object') {
        if (prevWrong.aiMatch && typeof prevWrong.aiMatch === 'object')
          wrongIdx.aiMatch = prevWrong.aiMatch;
        var pstats = prevWrong.stats;
        if (pstats && typeof pstats === 'object') {
          for (var pk in pstats) {
            if (Object.prototype.hasOwnProperty.call(pstats, pk) &&
                !Object.prototype.hasOwnProperty.call(wrongIdx.stats, pk))
              wrongIdx.stats[pk] = pstats[pk];
          }
        }
      }
      put(WRONG_KEY, wrongIdx);
      try {
        if (global.MNCore && global.MNCore.snapshot) global.MNCore.snapshot('recite.wrong', wrongIdx);
      } catch (e) {}
      try { publish('quiz.wrongUpdated', { at: wrongIdx.at, notes: nIds.length }); } catch (e) {}
    }
    return catalog;
  }

  function excerptQuery(bookmd5, topicid, cursor) {
    return '/documents/' + encodeURIComponent(bookmd5) +
      '/excerpts?pagination=1&studySet=' + encodeURIComponent(topicid) + '&limit=200' +
      (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
  }
  function excerptId(bookmd5, text, highlight) {
    return 'doc:' + bookmd5.slice(0, 8) + ':' + hash32(text + '␟' + highlight);
  }
  function excerptPicks(text) {
    if (text.length < 3 || !R) return [];
    var shortExcerpt = text.length <= 48 && text.indexOf('\n') < 0;
    if (!shortExcerpt && !(R.hasHighlight && R.hasHighlight(text))) return [];
    var marks = R.highlightCandidates ? R.highlightCandidates(text) : R.extract(text);
    return marks.length ? marks : shortExcerpt ? [{
      text: (R.cleanPhrase ? R.cleanPhrase(text) : text).slice(0, 120), kind: 'doc'
    }] : [];
  }

  // The host card can contain unrelated text. Resolve the original document
  // highlight by its existing content ID and verify the stored preview.
  async function readDocExcerpt(ref, topicid) {
    if (!ref || typeof ref.bookmd5 !== 'string' || !ref.bookmd5 || !topicid ||
        !/^doc:[^:]+:[0-9a-f]{8}$/.test(ref.id) || !ref.raw) return null;
    var cursors = Object.create(null), cursor = '';
    for (var page = 0; page < 32; page++) {
      var result;
      try { result = await api(excerptQuery(ref.bookmd5, topicid, cursor)); }
      catch (e) { return null; }
      if (!result || result.error || !Array.isArray(result.items)) return null;
      for (var i = 0; i < result.items.length; i++) {
        var item = result.items[i], text = str(item && item.text).trim();
        if (!item || text.indexOf(ref.raw) !== 0 ||
            (ref.page != null && (item.page == null || Number(item.page) !== ref.page))) continue;
        if (excerptPicks(text).slice(0, 4).some(function (pick) {
          return excerptId(ref.bookmd5, text, pick.text) === ref.id;
        })) return text;
      }
      if (!result.nextCursor || !result.items.length) return null;
      cursor = String(result.nextCursor);
      if (cursors[cursor]) return null;
      cursors[cursor] = true;
    }
    return null;
  }

  function fetchDocExcerpts(bookmd5, topicid, bookTitle) {
    var out = [], cursor = null, pages = 0;
    function step() {
      if (pages >= 3) return global.Promise.resolve(out);
      return api(excerptQuery(bookmd5, topicid, cursor)).then(function (r) {
        var list = (r && r.items) || [];
        for (var i = 0; i < list.length; i++) {
          var e = list[i], t = str(e && e.text).trim();
          /* 真机 1397 条摘录里混着空串与整段无标记正文：整句不当「划重点」。
             只收 ①有 **…** / <b> / ★★★ 等明确标记 ②短摘录（原生划的重点词）。 */
          var picked = excerptPicks(t);
          if (!picked.length) continue;
          var clo = R && R.cloze ? R.cloze(t) : null;
          var page = num(e.page);
          var cardTitle = (bookTitle || '原生文档') + ' · p.' + (page + 1);
          for (var j = 0; j < picked.length && j < 4; j++) {
            out.push({
              /* 内容稳定 id：不再依赖 pages / i / j 分页位置 */
              id: excerptId(bookmd5, t, picked[j].text),
              cardNoteId: str(e.cardNoteId || e.noteid || ''),
              title: picked[j].text.slice(0, 60), plain: picked[j].text,
              raw: t.slice(0, 1600), rawLen: t.length, kind: picked[j].kind,
              hint: clo && clo.count ? clo.text : (R ? R.maskSentence(t, picked[j].text) : ''),
              blanks: clo && clo.count ? clo.blanks : [picked[j].text],
              clozeText: clo && clo.count ? clo.text : '',
              clozeHtml: clo && clo.count ? clo.html : '',
              cardTitle: cardTitle, branch: [bookTitle || '原生文档'],
              topicid: topicid, topicTitle: bookTitle,
              page: page, bookmd5: bookmd5, bookTitle: bookTitle
            });
          }
        }
        pages++;
        if (r && r.nextCursor && list.length) { cursor = String(r.nextCursor); return step(); }
        return out;
      }).catch(function () { return out; });
    }
    return step();
  }

  function documentReference(item) {
    return {
      id: item.id, cardNoteId: item.cardNoteId, topicid: item.topicid, bookmd5: item.bookmd5, page: item.page,
      title: str(item.title).slice(0, SLIM.title), bookTitle: str(item.bookTitle).slice(0, SLIM.title),
      kind: item.kind, raw: str(item.raw).slice(0, SLIM.raw), rawLen: item.rawLen
    };
  }

  /* 打开学习集后自动扫一次原生文档划重点；同一学习集 12 小时内不重复，
     也可在「重点识别」面板里点按钮手动重扫。 */
  function maybeAutoScan() {
    var S = global.S, tid = S && S.topicid;
    if (!tid || !S.cards || !Object.keys(S.cards).length) return;
    var meta = get(SCAN_KEY, {}) || {};
    if (meta[tid] && now() - Number(meta[tid]) < 12 * 60 * 60 * 1000) return;
    meta[tid] = now();
    put(SCAN_KEY, meta);
    var p = scanDocs();
    if (p && typeof p.catch === 'function') p.catch(function () {});
  }

  function scanDocs() {
    var S = global.S, tid = S && S.topicid;
    if (!tid) return global.Promise.resolve({ ok: false, code: 'NO_TOPIC', message: '先打开一个学习集' });
    return api('/study-sets/' + encodeURIComponent(tid) + '/documents').then(function (r) {
      var docs = (r && r.items) || [], chain = global.Promise.resolve([]);
      docs.slice(0, 6).forEach(function (d) {
        chain = chain.then(function (acc) {
          return fetchDocExcerpts(d.bookmd5, tid, d.title || '').then(function (list) {
            return acc.concat(list);
          });
        });
      });
      return chain;
    }).then(function (all) {
      if (!global.S || global.S.topicid !== tid) return { ok: false, code: 'STALE_STUDY_SET' };
      /* 0.7.12：原生文档摘录同样不再按 600 条硬截断，与脑图知识点口径一致 */
      if (all.length > 6000) all.length = 6000;
      /* 0.8.7：扫描出口按「稳定 id + 内容指纹」去重。真机同一句摘录被 MN
         重复摘了多次（答案：D 出现 12 次），旧版全量写进 DOC_KEY 又全量
         push 进目录，同一份数据占两份配额、界面上还重复显示。 */
      if (!all.length) return { ok: true, scanned: 0, items: catalog ? catalog.items.length : 0 };
      docHighlights = dedupItems(all, true);
      put(DOC_REF_KEY, docHighlights.map(documentReference));
      var c = buildQuizCatalog();
      publish('quiz.highlightScanned', { count: all.length, total: c ? c.items.length : 0 });
      publish('quiz.catalogUpdated', { at: c ? c.at : now(), stats: c ? c.stats : {} });
      if (ui && ui.render) ui.render();
      return { ok: true, scanned: all.length, items: c ? c.items.length : 0 };
    }).catch(function (e) {
      return { ok: false, code: 'SCAN_FAILED', message: str(e && e.message || e) };
    });
  }

  /* 装饰脑图行 / 目录行：★N 表示该卡识别到 N 处划重点，✎ 表示手写圈注 */
  function decorateQuiz() {
    if (!doc || !doc.querySelectorAll) return;
    try {
      var list = doc.querySelectorAll('.mind-title[data-mind-jump], .toc-item[data-q]');
      for (var i = 0; i < list.length; i++) {
        var el = list[i], id = el.getAttribute('data-mind-jump') || el.getAttribute('data-q');
        var info = id && quizIndex[id];
        if (!info || (!info.marks && !info.ink && !info.linkedWrong)) continue;
        var holder = el.parentNode;
        if (!holder || holder.querySelector('.mnr-star')) continue;
        var s = doc.createElement('span');
        s.className = 'mnr-star';
        var n = info.marks ? '★' + info.marks : (info.ink ? '✎' : '⚑' + info.linkedWrong);
        s.textContent = n;
        s.title = '划重点 ' + info.marks + ' 处' + (info.ink ? ' · 有手写圈注' : '') +
          ' · 关联错题 ' + info.linkedWrong + ' 道（已汇入本机知识点目录）';
        holder.insertBefore(s, el.nextSibling);
      }
    } catch (e) {}
  }

  /* 小窗里追加重点徽标与「送去背诵」按钮 */
  function peekExtras(card) {
    if (!card || !catalog) return '';
    var id = card.noteid, info = quizIndex[id];
    if (!info) return '';
    var bits = [];
    if (info.marks) bits.push('★ 划重点 ' + info.marks);
    if (info.ink) bits.push('✎ 手写圈注');
    if (info.linkedWrong) bits.push('⚑ 错题关联 ' + info.linkedWrong);
    if (!bits.length) return '';
    return '<div class="mnr-chips">' + bits.map(function (x) {
      return '<span class="mnr-chip">' + esc(x) + '</span>';
    }).join('') + '<button class="mnr-btn" data-mnr-recite="' + esc(id) + '">送去背诵</button></div>';
  }

  function pinFromQuiz(noteid) {
    if (reviewTrial) {
      if (typeof noteid !== 'string' || !noteid) return global.Promise.resolve({ ok: false, code: 'NO_REVIEW_ID' });
      var key = 'quiz:' + noteid;
      return updateTrialRecord('pins', key, function () {
        return { id: key, ownerPlugin: QUIZ, noteid: noteid, at: now() };
      }).then(function (result) {
        if (!result.ok) return result;
        reviewEpoch++;
        trialQuizPins[noteid] = result.value.at;
        refreshList();
        if (zoneUI && zoneUI.render) zoneUI.render();
        return { ok: true, noteid: noteid };
      });
    }
    if (!catalog) buildQuizCatalog();
    if (!catalog) return { ok: false, message: '题库还没加载' };
    var n = 0;
    catalog.items.forEach(function (it) {
      if (it.noteid === noteid) { it.pin = true; n++; }
    });
    saveCatalog(catalog);
    try {
      if (global.MNCore && global.MNCore.snapshot) global.MNCore.snapshot('recite.catalog', toDisk(catalog));
    } catch (e) {}
    var pins = get(PINS_KEY, {}) || {};
    pins[noteid] = now();
    put(PINS_KEY, pins);
    publish('quiz.catalogUpdated', { at: catalog.at, pinned: noteid, count: n });
    /* 0.8.8：知识点背诵就在刷题本面板，Pin 已通过上面的事件刷新本面板目录，
       不再向 vocab.recite 发 recite.sync 请求白等超时。 */
    return { ok: true, noteid: noteid, pinned: n };
  }

  function quizMastery(p) {
    p = p || {};
    var m = get(QUIZ_MASTERY_KEY, {});
    if (!m || typeof m !== 'object') m = {};
    var id = str(p.itemId || p.noteid || '');
    if (!id) return { ok: false, code: 'NO_ID' };
    m[id] = { grade: str(p.grade || p.mastery || ''), noteid: str(p.noteid || ''), at: now() };
    var keys = Object.keys(m);
    if (keys.length > 1200) delete m[keys[0]];
    /* C22：put() 返回值必须检查 —— 写失败时不再返回 ok:true 假装成功 */
    var ok1 = put(QUIZ_MASTERY_KEY, m);
    var ok2 = put(MASTERY_KEY, { v: 2, at: now(), by: VOCAB, itemId: id, grade: m[id].grade });
    if (!ok1 || !ok2) return { ok: false, code: 'STORAGE_WRITE_FAILED',
      message: '掌握度写入本机存储失败，失败原因已记入数据边界台账' };
    publish('quiz.reciteMastery', m[id]);
    return { ok: true, itemId: id, total: Object.keys(m).length };
  }

  /* ============================================================ 背诵侧 */
  var reciteState = { filter: 'all', scope: 'all', priH: true, priW: true,
    dueOnly: false, idx: 0, revealed: false, list: [], view: 'study' };

  function loadCatalog() {
    /* 0.7.12：分片目录在这里拼回完整 items，背诵助手不再只看到 600 条 */
    var c = readCatalog();
    if (c && c.items && c.items.length) {
      catalog = c;
      /* 去重回收：readCatalog 已按 id 去重，若原始条数多于去重后条数，
         说明本地固化过重复数据（占配额）。把干净目录回写一次，
         真正释放那部分空间，避免「存储还是不足」反复出现。 */
      var head = get(CATALOG_KEY, null);
      if (global.MNStudyL2Enabled !== true && !global.MNStoreBridge && head && num(head.count) > c.items.length && !head.sharded) {
        try { saveCatalog(c); } catch (e) {}
      }
      return c;
    }
    if (c && c.sharded && c.count) { catalog = c; return c; }   /* 碎片缺失时保留计数提示 */
    catalog = catalog && catalog.items ? catalog
      : { v: 3, at: 0, items: [], stats: {}, topicTitle: '', complete: true };
    return catalog;
  }
  var reviewTrial = global.MNStudyReviewTrialStore;
  var formalReview = global.MNBusinessAuthority && global.MNBusinessAuthority.formal &&
    global.MNBusinessAuthority.target === reviewTrial && reviewTrial && reviewTrial.dbName === 'mnhub.study.v1';
  if (!reviewTrial || (!formalReview && !/^mnhub\.trial\.(?:review-state|business)\.[a-z0-9-]+$/.test(reviewTrial.dbName || '')) ||
      typeof reviewTrial.compareAndSwap !== 'function') reviewTrial = null;
  var reviewEpoch = 0;
  var trialQuizPins = Object.create(null);
  function loadDeck() {
    if (reviewTrial) return deck;
    var d = get(DECK_KEY, {});
    deck = (d && typeof d === 'object') ? d : {};
    return deck;
  }
  function saveDeck() { if (!reviewTrial) put(DECK_KEY, deck); }

  async function refreshReviewTrial() {
    var epoch = reviewEpoch;
    try {
      var opened = await reviewTrial.open();
      if (!opened.ok || opened.data.name !== reviewTrial.dbName) return false;
      var saved = await global.Promise.all([reviewTrial.getAll('recite'), reviewTrial.getAll('pins')]);
      if (epoch !== reviewEpoch || !saved.every(function (result) { return result.ok && Array.isArray(result.data); })) return false;
      var next = Object.create(null);
      saved[0].data.forEach(function (row) {
        if (row && typeof row.itemId === 'string') next[row.itemId] = row;
      });
      var pins = Object.create(null);
      saved[1].data.forEach(function (row) {
        if (row && row.ownerPlugin === QUIZ && typeof row.noteid === 'string') pins[row.noteid] = row.at;
      });
      deck = next;
      trialQuizPins = pins;
      refreshList();
      if (zoneUI && zoneUI.render) zoneUI.render();
      return true;
    } catch (e) { return false; }
  }

  async function updateTrialRecord(table, id, transform) {
    if (typeof id !== 'string' || !id) return { ok: false, code: 'NO_REVIEW_ID' };
    try {
      var opened = await reviewTrial.open();
      if (!opened.ok || opened.data.name !== reviewTrial.dbName) return { ok: false, code: 'REVIEW_OPEN_FAILED' };
      for (var attempt = 0; attempt < 3; attempt++) {
        var saved = await reviewTrial.get(table, id);
        if (!saved.ok) return { ok: false, code: 'REVIEW_READ_FAILED' };
        var next = transform(saved.data);
        var result = await reviewTrial.compareAndSwap(table, id, saved.data, next);
        if (result.ok) return { ok: true, value: next };
        if (!result.error || result.error.code !== 'RECORD_CONFLICT') return { ok: false, code: 'REVIEW_WRITE_FAILED' };
      }
      return { ok: false, code: 'REVIEW_CONFLICT' };
    } catch (e) { return { ok: false, code: 'REVIEW_WRITE_FAILED' }; }
  }
  function updateReviewTrial(item, transform) {
    return updateTrialRecord('recite', item.id, function (old) {
      var next = transform(old);
      next.itemId = item.id;
      return next;
    }).then(function (result) {
      if (result.ok) {
        reviewEpoch++;
        deck[item.id] = result.value;
      }
      return result;
    });
  }

  function refreshList() {
    loadCatalog(); loadDeck();
    var items = (catalog.items || []).slice(), out = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i], d = deck[it.id];
      it._srs = d || null;
      it.pin = reviewTrial ? !!(d && d.pin) || !!trialQuizPins[it.noteid] : !!(d && d.pin) || !!it.pin;
      /* 0.7.11：来源切分（全部知识点 / 错题标注知识点）独立于细分筛选，
         背诵序列与知识点分区目录树共用同一口径。 */
      if (reciteState.scope === 'wrong' && !it.linkedWrong) continue;
      if (reciteState.filter === 'highlight' && it.type !== 'highlight') continue;
      if (reciteState.filter === 'long-document' &&
          ((it.source !== 'document' && str(it.id).indexOf('doc:') !== 0) || !(it.rawLen > 120))) continue;
      if (reciteState.filter === 'wrong' && !it.linkedWrong) continue;
      if (reciteState.filter === 'ink' && !it.ink) continue;
      if (reciteState.dueOnly && (!d || !d.due || d.due > now())) continue;
      it.score = R ? R.priority(it, {
        priorityHighlight: reciteState.priH, priorityWrong: reciteState.priW, now: now()
      }) : 0;
      out.push(it);
    }
    out.sort(function (a, b) { return b.score - a.score; });
    /* F32：背诵列表 400 条上限不再静默，状态对象里可查被截断数 */
    var allOut = out.length;
    if (out.length > 400) out.length = 400;
    reciteState.truncated = out.length < allOut;
    reciteState.truncatedCount = Math.max(0, allOut - out.length);
    reciteState.originalCount = allOut;
    reciteState.list = out;
    if (reciteState.idx >= out.length) reciteState.idx = 0;
    return out;
  }

  function grade(item, g) {
    if (!item) return null;
    if (reviewTrial) {
      if (!R || ['again', 'hard', 'good', 'easy'].indexOf(g) < 0) {
        return global.Promise.resolve({ ok: false, code: 'INVALID_REVIEW_GRADE' });
      }
      return updateReviewTrial(item, function (old) {
        return Object.assign({}, old, R.srs(old, g, now()));
      }).then(function (result) {
        if (result.ok && reciteState.list[reciteState.idx] === item) {
          reciteState.idx++;
          reciteState.revealed = false;
        }
        return result;
      });
    }
    var d = R ? R.srs(deck[item.id], g, now()) : null;
    if (d) { deck[item.id] = d; saveDeck(); }
    put(MASTERY_KEY, { v: 2, at: now(), by: VOCAB, itemId: item.id, grade: g, noteid: item.noteid });
    publish('recite.masteryUpdated', {
      itemId: item.id, noteid: item.noteid, grade: g, title: item.title,
      reps: d ? d.reps : 0, due: d ? d.due : 0
    });
    var p = request(QUIZ, 'recite.mastery', {
      itemId: item.id, noteid: item.noteid, grade: g, mastery: g, title: item.title
    }, 10000);
    if (p && typeof p.catch === 'function') p.catch(function () {});
    reciteState.idx++;
    reciteState.revealed = false;
    return d;
  }

  function pinRecite(item) {
    if (!item) return;
    if (reviewTrial) {
      return updateReviewTrial(item, function (old) {
        return Object.assign({}, old, { pin: !(old && old.pin) });
      }).then(function (result) {
        if (result.ok) item.pin = result.value.pin;
        return result;
      });
    }
    var d = deck[item.id] || { reps: 0, lapses: 0, due: 0, ease: 2.5, at: 0 };
    d.pin = !d.pin;
    deck[item.id] = d;
    saveDeck();
    item.pin = d.pin;
  }

  /* ------------------------------------------------------------ 主文档样式 */
  function injectMainStyle() {
    if (!doc || !doc.createElement || !doc.head) return;
    if (doc.getElementById('mnr-style')) return;
    var st = doc.createElement('style');
    st.id = 'mnr-style';
    st.textContent = [
      '#peek-dock .peek-body{max-height:300px}',
      '.mnr-rich,.mnr-rich *{box-sizing:border-box}',
      '.mnr-rich{white-space:normal;line-height:1.62;word-break:break-word;font-size:1em}',
      '.mnr-rich p{margin:0 0 8px}.mnr-rich p:last-child{margin-bottom:0}',
      '.mnr-rich h1,.mnr-rich h2,.mnr-rich h3,.mnr-rich h4,.mnr-rich h5,.mnr-rich h6{font-size:1.08em;margin:8px 0 5px;font-weight:700;color:inherit}',
      '.mnr-rich ul,.mnr-rich ol{margin:4px 0 8px;padding-left:20px}',
      '.mnr-rich li{margin:2px 0}',
      '.mnr-rich blockquote{margin:6px 0;padding:2px 0 2px 9px;border-left:2px solid rgba(127,127,127,.5);opacity:.9}',
      '.mnr-rich pre,.mnr-rich code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.94em}',
      '.mnr-rich pre{white-space:pre-wrap;background:rgba(127,127,127,.1);padding:8px;border-radius:7px;margin:6px 0}',
      '.mnr-rich table{border-collapse:collapse;width:100%;max-width:100%;margin:8px 0;font-size:.94em;display:table}',
      '.mnr-rich th,.mnr-rich td{border:1px solid rgba(127,127,127,.38);padding:5px 7px;vertical-align:top;text-align:left}',
      '.mnr-rich th{font-weight:700}',
      '.mnr-rich img{max-width:100%;height:auto}',
      '.mnr-rich mark.mn-key{background:rgba(255,206,74,.55);color:inherit;padding:0 2px;border-radius:3px;font-weight:600}',
      '.mnr-cloze{background:rgba(47,111,208,.15);color:transparent;border-radius:3px;padding:0 3px;cursor:pointer;text-shadow:0 0 9px rgba(60,80,110,.55)}',
      '.mnr-cloze.revealed{color:inherit;text-shadow:none}',
      '.mnr-rich a{color:#2f6fd0;text-decoration:underline}',
      '.q-text .mnr-rich p{margin:0}',
      '.mnr-chips{display:flex;gap:4px;flex-wrap:wrap;margin-top:8px}',
      '.mnr-chip{font-size:10px;color:#a15c00;background:rgba(255,206,74,.25);border-radius:8px;padding:2px 7px}',
      '.mnr-btn{font-size:10px;color:#fff;background:#2f6fd0;border:0;border-radius:8px;padding:3px 8px;cursor:pointer}',
      '.mnr-star{display:inline-block;font-size:10px;color:#b06b00;background:rgba(255,206,74,.28);border-radius:7px;padding:0 5px;margin-left:5px;cursor:help;flex:0 0 auto}'
    ].join('\n');
    try { doc.head.appendChild(st); } catch (e) {}
  }

  /* ------------------------------------------------------------ 悬浮面板 */
  function hostNode(bottomRight) {
    if (!doc || !doc.createElement || !doc.body || !doc.body.appendChild) return null;
    var h = doc.createElement('div');
    h.style.cssText = 'position:fixed;' + (bottomRight ? 'right:14px' : 'left:14px') +
      ';bottom:14px;z-index:2147483100;font-family:-apple-system,"PingFang SC",sans-serif;';
    try { doc.body.appendChild(h); } catch (e) { return null; }
    if (!h.attachShadow) return null;
    var root;
    try { root = h.attachShadow({ mode: 'open' }); } catch (e) { return null; }
    return { host: h, root: root };
  }

  var CSS_COMMON = [
    ':host{all:initial}',
    '.wrap{font:13px/1.55 -apple-system,"PingFang SC",sans-serif;color:var(--tx)}',
    '.wrap{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap}',
    '.wrap{--bg:#fff;--tx:#1c2027;--sub:#6b7280;--line:#e5e7eb;--card:#f6f8fb;--accent:#2f6fd0;--ok:#17845a;--warn:#b06b00;--key:#fff2c9}',
    '@media (prefers-color-scheme:dark){.wrap{--bg:#1d222b;--tx:#eef1f5;--sub:#9aa4b2;--line:#343c49;--card:#252b35;--accent:#84acf6;--ok:#6bd0a4;--warn:#e5b567;--key:#4a3d18}}',
    '.chip{display:flex;align-items:center;gap:7px;background:var(--bg);color:var(--tx);border:1px solid var(--line);border-radius:999px;padding:7px 12px;box-shadow:0 4px 18px rgba(0,0,0,.16);cursor:pointer;font-size:12px;font-weight:600;user-select:none}',
    '.chip:hover{border-color:var(--accent)}.cnt{background:var(--accent);color:#fff;border-radius:999px;padding:0 6px;font-size:11px;line-height:17px}',
    '.panel{display:none;position:absolute;left:0;bottom:44px;width:352px;max-height:min(600px,76vh);overflow:auto;background:var(--bg);border:1px solid var(--line);border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.24);padding:14px}',
    '.panel.open{display:block}',
    'h3{margin:0 0 3px;font-size:14px;font-weight:700}p{margin:0 0 10px;color:var(--sub);font-size:11px}',
    '.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:10px}',
    '.stat{background:var(--card);border-radius:9px;padding:7px 6px;text-align:center}',
    '.stat b{display:block;font-size:15px;color:var(--accent)}.stat span{font-size:10px;color:var(--sub)}',
    '.row{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:8px}',
    'button{font:11px/1.3 inherit;font-family:inherit;background:var(--card);color:var(--tx);border:1px solid var(--line);border-radius:8px;padding:6px 9px;cursor:pointer}',
    'button:hover{border-color:var(--accent)}button.on{background:var(--accent);color:#fff;border-color:var(--accent)}',
    'button.primary{background:var(--accent);color:#fff;border-color:var(--accent)}',
    '.line{border-top:1px dashed var(--line);padding:7px 2px;font-size:11.5px;cursor:pointer}',
    '.line:hover{background:var(--card)}.line b{font-weight:600}',
    '.tag{font-size:9px;border-radius:6px;padding:1px 5px;margin-right:4px;background:var(--key);color:var(--warn)}',
    '.tag.w{background:rgba(220,80,80,.16);color:#c0392b}.tag.k{background:rgba(47,111,208,.13);color:var(--accent)}',
    '.path{color:var(--sub);font-size:10px;display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
    '.tip{color:var(--sub);font-size:10px;line-height:1.5;border-top:1px solid var(--line);padding-top:8px;margin-top:6px}',
    '.empty{color:var(--sub);font-size:11px;padding:12px 0;text-align:center}'
  ].join('');

  function quizStatsHtml(c) {
    var s = (c && c.stats) || {};
    return '<div class="stats">' +
      '<div class="stat"><b>' + (s.kp || 0) + '</b><span>知识卡片</span></div>' +
      '<div class="stat"><b>' + (s.highlight || 0) + '</b><span>划重点</span></div>' +
      '<div class="stat"><b>' + (s.document || 0) + '</b><span>原生文档</span></div>' +
      '<div class="stat"><b>' + (s.wrongLinked || 0) + '</b><span>错题关联</span></div>' +
      '<div class="stat"><b>' + (s.ink || 0) + '</b><span>手写圈注</span></div>' +
      '<div class="stat"><b>' + ((c && c.items) ? c.items.length : 0) + '</b><span>背诵对象</span></div>' +
      '</div>';
  }
  function quizListHtml(c, filter) {
    var items = (c && c.items) || [], out = [], n = 0;
    for (var i = 0; i < items.length && n < 30; i++) {
      var it = items[i];
      if (filter === 'highlight' && it.type !== 'highlight') continue;
      if (filter === 'wrong' && !it.linkedWrong) continue;
      if (filter === 'ink' && !it.ink) continue;
      var tag = it.type === 'highlight' ? '<span class="tag">★重点</span>' :
        (it.linkedWrong ? '<span class="tag w">⚑错题</span>' : '<span class="tag k">◆知识点</span>');
      out.push('<div class="line" data-peek="' + esc(it.noteid) + '">' + tag +
        '<b>' + esc(it.title.slice(0, 40)) + '</b>' +
        '<span class="path">' + esc((it.path || '').slice(0, 60)) + ' · ' +
        (it.source === 'document' ? '原生文档划重点' : '脑图卡片') + '</span></div>');
      n++;
    }
    return out.length ? out.join('') : '<div class="empty">还没有识别到重点。先打开学习集，或点「扫描原生划重点」。</div>';
  }

  function installQuizUI() {
    var h = hostNode(false);
    if (!h) return null;
    var root = h.root;
    root.innerHTML = '<style>' + CSS_COMMON + '</style>' +
      '<div class="wrap"><button class="chip" data-act="toggle">★ 重点识别 <span class="cnt" data-cnt>0</span></button>' +
      /* 0.8.9：知识点背诵改由顶部第 8 个原生页签「背诵」承载，左下角
         chip 组只保留刷题原本的「★ 重点识别」，不再叠一个悬浮入口。 */
      '<div class="panel" data-panel></div></div>';
    var panel = root.querySelector('[data-panel]'), cnt = root.querySelector('[data-cnt]');
    var filter = 'all';
    function render() {
      var c = catalog || buildQuizCatalog();
      if (!c) return;
      if (cnt) cnt.textContent = String(c.items ? c.items.length : 0);
      if (!panel) return;
      panel.innerHTML = '<h3>重点识别 · 知识点目录</h3>' +
        '<p>卡片已支持 Markdown / HTML；★ 划重点、✎ 手写圈注、⚑ 错题关联均已识别并汇入本机知识点目录，' +
        '点顶部「背诵」页签即可打开完整目录 / 层级 / 总览 / 背诵卡。</p>' +
        quizStatsHtml(c) +
        '<div class="row"><button class="primary" data-act="scan">扫描原生划重点</button>' +
        '<button data-act="sync">刷新共享目录</button><button data-act="rebuild">重建目录</button></div>' +
        '<div class="row" data-filters>' +
        '<button data-f="all" class="' + (filter === 'all' ? 'on' : '') + '">全部</button>' +
        '<button data-f="highlight" class="' + (filter === 'highlight' ? 'on' : '') + '">★ 划重点</button>' +
        '<button data-f="wrong" class="' + (filter === 'wrong' ? 'on' : '') + '">⚑ 错题关联</button>' +
        '<button data-f="ink" class="' + (filter === 'ink' ? 'on' : '') + '">✎ 手写圈注</button></div>' +
        '<div data-list>' + quizListHtml(c, filter) + '</div>' +
        '<div class="tip">数据来自本机 MN Bridge 只读接口：texts[].excerpt / hasInk / colorIndex 与 /documents/{md5}/excerpts。' +
        '目录写入本机共享键；知识点背诵（本插件）与中枢分析读同一份，不再需要背诵助手在线。</div>';
    }
    root.addEventListener('click', function (e) {
      var t = e.target, act = t && t.getAttribute && t.getAttribute('data-act');
      var f = t && t.getAttribute && t.getAttribute('data-f');
      var peek = t && t.closest ? t.closest('[data-peek]') : null;
      if (!peek) { var p = t; while (p && p !== root && !(p.getAttribute && p.getAttribute('data-peek'))) p = p.parentNode; peek = p; }
      if (act === 'toggle') { panel.classList.toggle('open'); render(); return; }
      /* 0.8.9：知识点背诵的入口已上移到顶部「背诵」页签，这里不再处理
         左下角 chip 点击；zoneUI.open() 仍保留给跨面板消息 / 程序化调用。 */
      if (f) { filter = f; render(); return; }
      if (act === 'rebuild') { buildQuizCatalog(); render(); return; }
      if (act === 'sync') {
        /* 0.8.8：不再向 vocab.recite 发 recite.sync（它已不含知识点 UI），
           避免每次刷新都白等一次 8 秒超时。 */
        var c = buildQuizCatalog();
        publish('quiz.catalogUpdated', { at: c ? c.at : now(), stats: c ? c.stats : {} });
        render();
        return;
      }
      if (act === 'scan') {
        t.textContent = '扫描中…';
        var p2 = scanDocs();
        if (p2 && p2.then) p2.then(function () { render(); });
        return;
      }
      if (peek && peek.getAttribute) {
        var id = peek.getAttribute('data-peek');
        if (id) { try { if (global.peekCard) global.peekCard(id); } catch (err) {} }
      }
    });
    render();
    return { render: render, root: root };
  }

  /* ------------------------------------------------------------ 背诵面板 */
  var CSS_RECITE = [
    '.modal{display:none;position:fixed;inset:0;background:rgba(18,22,30,.46);z-index:2147483101;align-items:center;justify-content:center;padding:16px}',
    '.modal.open{display:flex}',
    '.sheet{width:min(760px,96vw);max-height:88vh;overflow:auto;background:var(--bg);border:1px solid var(--line);border-radius:16px;box-shadow:0 20px 70px rgba(0,0,0,.3);padding:16px}',
    '.head{display:flex;align-items:center;gap:8px;margin-bottom:10px}.head h3{flex:1;margin:0;font-size:15px}',
    '.badge{font-size:10px;border-radius:7px;padding:2px 7px;background:var(--key);color:var(--warn)}',
    '.badge.w{background:rgba(220,80,80,.16);color:#c0392b}.badge.k{background:rgba(47,111,208,.13);color:var(--accent)}',
    '.cue{background:var(--card);border-radius:12px;padding:14px;margin:8px 0;font-size:14px;line-height:1.7;min-height:64px;white-space:pre-wrap;word-break:break-word}',
    '.ans{border-top:1px dashed var(--line);margin-top:10px;padding-top:8px;max-height:44vh;overflow:auto;font-size:13px}',
    '.ans .mnr-rich{white-space:normal;line-height:1.62}.ans .mnr-rich p{margin:0 0 8px}',
    '.ans .mnr-rich table{border-collapse:collapse;width:100%;font-size:.94em}.ans .mnr-rich th,.ans .mnr-rich td{border:1px solid rgba(127,127,127,.38);padding:5px 7px;vertical-align:top}',
    '.ans .mnr-rich mark.mn-key{background:rgba(255,206,74,.55);padding:0 2px;border-radius:3px;font-weight:600}',
    '.ans .mnr-cloze{background:rgba(47,111,208,.15);color:transparent;border-radius:3px;cursor:pointer;text-shadow:0 0 9px rgba(60,80,110,.55)}',
    '.ans .mnr-cloze.revealed{color:inherit;text-shadow:none}',
    '.ans .mnr-rich h1,.ans .mnr-rich h2,.ans .mnr-rich h3{font-size:1.1em;margin:6px 0}',
    '.ans .mnr-rich ul,.ans .mnr-rich ol{padding-left:20px;margin:5px 0}',
    '.ops{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}',
    '.ops button{flex:1;min-width:86px;padding:9px 8px;font-size:12px;font-weight:600}',
    'button.got{background:var(--ok);color:#fff;border-color:var(--ok)}',
    'button.hard{background:var(--warn);color:#fff;border-color:var(--warn)}',
    'button.again{background:#c0392b;color:#fff;border-color:#c0392b}',
    '.prog{height:6px;background:var(--card);border-radius:999px;overflow:hidden;margin:6px 0 10px}',
    '.prog i{display:block;height:100%;background:var(--accent)}',
    '.brow{display:none}.brow.open{display:block}.study.hide{display:none}',
    '.brow .line b{font-weight:600}.score{float:right;color:var(--sub);font-size:10px}'
  ].join('');

  function badgeHtml(it) {
    if (!it) return '';
    var b = [];
    if (it.type === 'highlight') b.push('<span class="badge">★ 划重点' + (it.source === 'document' ? ' · 原生文档' : '') + '</span>');
    if (it.type === 'ink') b.push('<span class="badge">✎ 手写圈注</span>');
    if (it.type === 'kp') b.push('<span class="badge k">◆ 知识点卡片</span>');
    if (it.linkedWrong) b.push('<span class="badge w">⚑ 关联错题 ' + it.linkedWrong + ' 道 · 累计错 ' + it.wrongTotal + ' 次</span>');
    return b.join('');
  }

  function installReciteUI() {
    var h = hostNode(false);
    if (!h) return null;
    var root = h.root;
    root.innerHTML = '<style>' + CSS_COMMON + CSS_RECITE + '</style>' +
      '<div class="wrap"><button class="chip" data-act="open">★ 知识点背诵 <span class="cnt" data-cnt>0</span></button>' +
      '<div class="modal" data-modal><div class="sheet" data-sheet></div></div></div>';
    var modal = root.querySelector('[data-modal]'), sheet = root.querySelector('[data-sheet]');
    var cnt = root.querySelector('[data-cnt]');

    function renderStudy() {
      refreshList();
      var list = reciteState.list, it = list[reciteState.idx];
      if (cnt) cnt.textContent = String(list.length);
      var pct = list.length ? Math.round(100 * reciteState.idx / list.length) : 0;
      var head = '<div class="head"><h3>背诵助手 · 知识点背诵</h3>' +
        '<button data-act="browse">目录 (' + list.length + ')</button>' +
        '<button data-act="close">✕</button></div>';
      var bar = '<div class="row" data-filters>' +
        '<button data-f="all" class="' + (reciteState.filter === 'all' ? 'on' : '') + '">全部</button>' +
        '<button data-f="highlight" class="' + (reciteState.filter === 'highlight' ? 'on' : '') + '">★ 划重点</button>' +
        '<button data-f="wrong" class="' + (reciteState.filter === 'wrong' ? 'on' : '') + '">⚑ 错题关联</button>' +
        '<button data-f="ink" class="' + (reciteState.filter === 'ink' ? 'on' : '') + '">✎ 手写</button>' +
        '<button data-act="due" class="' + (reciteState.dueOnly ? 'on' : '') + '">仅待复习</button></div>' +
        '<div class="row"><button data-act="prih" class="' + (reciteState.priH ? 'on' : '') + '">划重点优先</button>' +
        '<button data-act="priw" class="' + (reciteState.priW ? 'on' : '') + '">错题优先</button>' +
        '<button class="primary" data-act="resync">↻ 同步刷题重点</button></div>' +
        '<div class="prog"><i style="width:' + pct + '%"></i></div>' +
        '<p>第 ' + (list.length ? reciteState.idx + 1 : 0) + ' / ' + list.length +
        ' 条 · 按「划重点 → 错题关联 → 普通知识点」加权排序' +
        (catalog && catalog.topicTitle ? ' · 来自《' + esc(catalog.topicTitle) + '》' : '') + '</p>';
      var body;
      if (!it) {
        body = '<div class="cue">本轮已背完，或目录里还没有内容。<br><br>点「↻ 同步刷题重点」读取刷题插件的共享目录；' +
          '若仍为空，先在刷题插件打开一个学习集并点「扫描原生划重点」。</div>' +
          '<div class="ops"><button data-act="reset">重新开始</button></div>';
      } else {
        var cue;
        if (it.type === 'highlight') {
          cue = '请回忆这段被划重点的内容：\n\n' + esc(it.hint || it.plain);
        } else if (it.type === 'ink') {
          cue = '这张卡片上有你在脑图里画的手写圈注，请回忆：\n\n' + esc(it.title);
        } else {
          cue = '请回忆这张知识点卡片的要点：\n\n' + esc(it.title);
        }
        var ansHtml = '';
        if (reciteState.revealed) {
          var rich = R ? R.render(it.raw || it.plain || it.title) : '';
          ansHtml = '<div class="ans"><b>卡片原文（Markdown / HTML 已渲染）</b>' +
            (rich || '<div class="mnr-rich"><p>' + esc(it.plain || it.title) + '</p></div>') + '</div>';
        }
        body = '<div class="cue-wrap">' + badgeHtml(it) +
          '<div class="path">' + esc(it.path || '') + '</div>' +
          '<div class="cue">' + cue + '</div>' + ansHtml + '</div>' +
          '<div class="ops">' +
          (reciteState.revealed
            ? '<button class="again" data-g="again">忘记了</button><button class="hard" data-g="hard">模糊</button><button class="got" data-g="good">记住了</button>'
            : '<button class="primary" data-act="reveal">▸ 显示卡片原文</button>') +
          '<button data-act="pin">' + (it.pin ? '★ 已置顶' : '☆ 置顶') + '</button>' +
          (it.noteid ? '<button data-act="focus">↗ 定位原卡</button>' : '') +
          '<button data-act="skip">跳过</button></div>';
      }
      sheet.innerHTML = head + '<div class="study">' + bar + body + '</div>' +
        '<div class="brow"></div>';
    }

    function renderBrowse() {
      refreshList();
      var list = reciteState.list, rows = [];
      for (var i = 0; i < list.length && i < 160; i++) {
        var it = list[i];
        rows.push('<div class="line" data-pick="' + i + '">' + badgeHtml(it) +
          '<b>' + esc(it.title.slice(0, 44)) + '</b><span class="score">' + it.score + ' 分</span>' +
          '<span class="path">' + esc((it.path || '').slice(0, 70)) + '</span></div>');
      }
      sheet.innerHTML = '<div class="head"><h3>背诵目录 · ' + list.length + ' 条</h3>' +
        '<button data-act="study">返回背诵</button><button data-act="close">✕</button></div>' +
        '<p>按权重从高到低：★ 划重点 = 120 分，错题关联按关联题数与累计错次加分，掌握度高的自动降级。</p>' +
        (rows.length ? rows.join('') : '<div class="empty">目录为空，请先同步。</div>');
    }

    function render() { if (reciteState.view === 'browse') renderBrowse(); else renderStudy(); }

    root.addEventListener('click', function (e) {
      var t = e.target;
      function up(attr) {
        var p = t;
        while (p && p !== root && !(p.getAttribute && p.getAttribute(attr))) p = p.parentNode;
        return p && p.getAttribute && p.getAttribute(attr) ? p : null;
      }
      var actEl = up('data-act'), fEl = up('data-f'), gEl = up('data-g'), pickEl = up('data-pick');
      var act = actEl && actEl.getAttribute('data-act');
      var f = fEl && fEl.getAttribute('data-f');
      var g = gEl && gEl.getAttribute('data-g');
      if (act === 'open') { modal.classList.add('open'); render(); return; }
      if (act === 'close') { modal.classList.remove('open'); return; }
      if (f) { reciteState.filter = f; reciteState.idx = 0; reciteState.revealed = false; render(); return; }
      if (act === 'due') { reciteState.dueOnly = !reciteState.dueOnly; reciteState.idx = 0; render(); return; }
      if (act === 'prih') { reciteState.priH = !reciteState.priH; render(); return; }
      if (act === 'priw') { reciteState.priW = !reciteState.priW; render(); return; }
      if (act === 'reveal') { reciteState.revealed = true; render(); return; }
      if (act === 'skip') { reciteState.idx++; reciteState.revealed = false; render(); return; }
      if (act === 'reset') { reciteState.idx = 0; reciteState.revealed = false; render(); return; }
      if (act === 'resync') {
        loadCatalog(); refreshList();
        var p = request(QUIZ, 'recite.catalog.get', {}, 10000);
        if (p && typeof p.then === 'function') {
          p.then(function (v) {
            if (v && v.items && v.items.length) { catalog = v; saveCatalog(v); }
            refreshList(); render();
          }).catch(function () { render(); });
        } else render();
        return;
      }
      if (act === 'browse') { reciteState.view = 'browse'; render(); return; }
      if (act === 'study') { reciteState.view = 'study'; render(); return; }
      if (pickEl) { reciteState.idx = Number(pickEl.getAttribute('data-pick')) || 0; reciteState.view = 'study'; reciteState.revealed = false; render(); return; }
      var it = reciteState.list[reciteState.idx];
      if (g && it) { grade(it, g); render(); return; }
      if (act === 'pin' && it) { pinRecite(it); render(); return; }
      if (act === 'focus' && it && it.noteid) {
        /* 旧 bug：这里传字符串，而 bus.focusCard 只认 {noteid}，永远静默失败 */
        var fp = bus && bus.focusCard ? bus.focusCard({
          noteid: it.noteid,
          topicid: it.topicid || (catalog && catalog.topicid) || ''
        }) : null;
        if (fp && typeof fp.then === 'function') {
          fp.then(function (res) {
            var b = root.querySelector('[data-act="focus"]');
            if (b) b.textContent = res && res.ok ? '✓ 已定位（切到脑图查看）' : '✕ 定位失败';
          });
        }
        return;
      }
      var cloze = up('data-mnr-cloze');
      if (cloze) { cloze.classList.toggle('revealed'); return; }
    });
    return { render: render, root: root };
  }

  /* v3：把背诵侧的内部能力交给独立分区页面（mn-study-zone.js）使用。
     zone 只通过这里拿数据/动作，不直接改增强层状态，保证旧浮层仍可作降级。 */
  function zoneCtx() {
    return {
      bus: function () { return bus; },
      core: function () { return global.MNCore || null; },
      api: api, request: request, publish: publish, get: get, put: put,
      R: R, doc: doc, now: now, esc: esc, str: str, num: num,
      catalog: function () { return catalog; },
      setCatalog: function (c) { catalog = c; },
      loadCatalog: loadCatalog, loadDeck: loadDeck, saveDeck: saveDeck,
      deck: function () { return deck; },
      refreshList: refreshList, grade: grade, pinRecite: pinRecite,
      refreshReviewTrial: reviewTrial ? refreshReviewTrial : null,
      readDocExcerpt: readDocExcerpt,
      state: reciteState, dashboard: dashboard,
      fallbackUI: installReciteUI,
      readCatalog: readCatalog, saveCatalog: saveCatalog, loadCatalog: loadCatalog,
      keys: { catalog: CATALOG_KEY, mastery: MASTERY_KEY, deck: DECK_KEY,
        shardPrefix: SHARD_PREFIX, wrong: WRONG_KEY },
      ids: { self: SELF, quiz: QUIZ, hub: HUB, vocab: VOCAB }
    };
  }

  /* ------------------------------------------------------------ 中枢侧 */
  function dashboard() {
    var c = readCatalog(), m = get(MASTERY_KEY, null);
    var n = c && c.items ? c.items.length : (c && c.count ? c.count : 0);
    return {
      ok: true, at: c ? c.at : 0, topicTitle: c ? c.topicTitle : '',
      items: n, total: n, complete: c ? c.complete !== false : true,
      sharded: !!(c && c.sharded), shards: c ? num(c.shards) : 0,
      stats: c ? c.stats : {}, lastMastery: m || null, version: VERSION
    };
  }

  /* ------------------------------------------------------------ 总线动作 */
  function registerActions() {
    if (!bus || !bus.action) return;
    bus.action('recite.ping', function () {
      return { ok: true, id: SELF, name: NAME, version: VERSION, at: now() };
    });
    if (reviewTrial && (SELF === QUIZ || SELF === VOCAB)) {
      bus.action('recite.deck.get', async function () {
        return await refreshReviewTrial() ? { ok: true, deck: deck } : { ok: false, code: 'REVIEW_READ_FAILED' };
      });
    }
    if (SELF === QUIZ) {
      bus.action('recite.catalog.get', function () { return buildQuizCatalog() || catalog || { items: [], stats: {} }; });
      bus.action('quiz.highlights.get', function () {
        var c = catalog || buildQuizCatalog();
        return {
          ok: true, total: c ? c.items.length : 0, stats: c ? c.stats : {},
          sample: c ? c.items.slice(0, 12) : []
        };
      });
      bus.action('quiz.exercise.get', function () {
        return get(EXERCISE_KEY, null) || { v: 1, sources: [], questions: [], stats: {} };
      });
      bus.action('recite.wrong.get', function () {
        return get(WRONG_KEY, null) ||
          { v: 1, byNote: {}, noteIds: [], stats: { notes: 0 } };
      });
      bus.action('recite.scan', function () { return scanDocs(); });
      bus.action('recite.pin', function (p) { return pinFromQuiz(p && (p.noteid || p.id)); });
      bus.action('recite.mastery', function (p) { return quizMastery(p); });
      bus.onEvent('recite.masteryUpdated', function (d) { quizMastery(d); });
    } else if (SELF === VOCAB) {
      loadCatalog(); loadDeck(); refreshList();
      bus.action('recite.sync', function (p) {
        var c = loadCatalog(); refreshList();
        if (ui && ui.render) ui.render();
        publish('recite.synced', { at: c && c.at, items: c && c.items ? c.items.length : 0 });
        return { ok: true, at: c ? c.at : 0, items: c && c.items ? c.items.length : 0, reason: p && p.reason };
      });
      bus.action('recite.stats', function () {
        loadCatalog(); refreshList();
        var due = 0, solid = 0;
        Object.keys(deck).forEach(function (k) {
          var d = deck[k];
          if (d && d.due && d.due <= now()) due++;
          if (d && d.reps >= 3) solid++;
        });
        return { ok: true, items: catalog && catalog.items ? catalog.items.length : 0,
          queue: reciteState.list.length, due: due, solid: solid, stats: catalog ? catalog.stats : {} };
      });
      bus.action('recite.cards.get', function () { return loadCatalog(); });
      if (!reviewTrial) bus.action('recite.deck.get', function () { return { ok: true, deck: deck }; });
      bus.action('recite.mastery.get', function () { return get(MASTERY_KEY, null); });
      bus.action('recite.open', function () {
        if (ui && ui.root) {
          var m = ui.root.querySelector('[data-modal]');
          if (m) m.classList.add('open');
          if (ui.render) ui.render();
        }
        return { ok: true };
      });
      bus.onEvent('quiz.catalogUpdated', function () { loadCatalog(); refreshList(); if (ui && ui.render) ui.render(); });
      bus.onEvent('quiz.highlightScanned', function () { loadCatalog(); refreshList(); if (ui && ui.render) ui.render(); });
    } else if (SELF === HUB) {
      bus.action('recite.dashboard', dashboard);
      bus.onEvent('quiz.catalogUpdated', function (d) {
        try { bus.publish('hub.reciteCatalog', { at: now(), stats: d && d.stats }); } catch (e) {}
      });
      bus.onEvent('recite.masteryUpdated', function () {});
      bus.onEvent('quiz.highlightScanned', function () {});
    }
  }

  /* ------------------------------------------------------------ 全局点击 */
  function installGlobalClicks() {
    if (!doc || !doc.addEventListener) return;
    doc.addEventListener('click', function (e) {
      var t = e.target, p = t;
      while (p && !(p.getAttribute && p.getAttribute('data-mnr-recite'))) p = p.parentNode;
      if (p && p.getAttribute) {
        var id = p.getAttribute('data-mnr-recite');
        if (id && SELF === QUIZ) {
          if (p.disabled) return;
          var r = pinFromQuiz(id);
          if (r && typeof r.then === 'function') {
            p.disabled = true;
            p.textContent = '正在保存…';
            r.then(function (saved) {
              p.textContent = saved.ok ? '✓ 已加入重点' : '保存失败，可重试';
              p.disabled = false;
            });
          } else p.textContent = r.ok ? '✓ 已加入重点' : '未同步';
          return;
        }
      }
      var c = t;
      while (c && !(c.classList && c.classList.contains && c.classList.contains('mnr-cloze'))) c = c.parentNode;
      if (c && c.classList && c.classList.toggle) c.classList.toggle('revealed');
    }, false);
  }

  /* ------------------------------------------------------------ 启动 */
  function boot() {
    if (started) return;
    started = true;
    bus = global.MNMesh || null;
    if (!bus) {
      started = false;
      try { global.setTimeout(boot, 250); } catch (e) {}
      return;
    }
    var bridge = global.MNStoreBridge;
    if (global.MNStudyL2Enabled === true && bridge) {
      var storage = bridge.init({ keys: l2Keys, restoreLegacyJournal: true });
      if (storage.state === 'BASELINED' && bridge.beginBoot()) {
        l2 = bridge;
        l2Booting = true;
      }
    }
    if (R) R.peekExtras = peekExtras;
    injectMainStyle();
    installGlobalClicks();
    registerActions();

    if (SELF === QUIZ) {
      docHighlights = get(DOC_REF_KEY, null);
      if (!Array.isArray(docHighlights)) docHighlights = get(DOC_KEY, []);
      if (!Array.isArray(docHighlights)) docHighlights = [];
      ui = installQuizUI();
      /* 0.8.9：知识点背诵分区是刷题顶部第 8 个原生页签里的内嵌视图。
         mn-study-zone.js 在本脚本之前加载，boot 时安装并把自己挂到
         window.MNZone.inst；刷题 showView() 再回调 inst.onView(name) 驱动显隐。
         默认停在看题 / 分析页，安装失败也不影响刷题主界面。 */
      try {
        zoneUI = global.MNZone ? global.MNZone.install(zoneCtx()) : null;
      } catch (e) { zoneUI = null; }
      buildQuizCatalog();
      try { global.setTimeout(maybeAutoScan, 5000); } catch (e) {}
      try {
        global.setInterval(function () {
          var S = global.S;
          if (!S || !S.cards) return;
          var n = Object.keys(S.cards).length;
          if (n && (!catalog || catalog.totalScanned !== n || catalog.topicid !== S.topicid)) {
            buildQuizCatalog();
            if (ui && ui.render) ui.render();
          }
          decorateQuiz();
        }, 2600);
      } catch (e) {}
      decorateQuiz();
    } else if (SELF === VOCAB) {
      /* 0.8.8：知识点背诵已迁入刷题，背诵助手只保留英语分区。本插件 HTML
         不再加载 mn-study-zone.js，这里也不挂任何知识点 UI（既不装完整分区，
         也不退化成 v2 背诵浮层），避免功能回潮。共享目录轮询保留：中枢镜像 /
         总线动作仍需读到最新目录，只是不再有本地列表需要刷新。 */
      ui = null;
      try {
        global.setInterval(function () {
          var c = readCatalog();
          if (c && c.at && (!catalog || c.at !== catalog.at ||
              (c.items && catalog.items && c.items.length !== catalog.items.length))) {
            catalog = c;
          }
        }, 3200);
      } catch (e) {}
    } else if (SELF === HUB) {
      /* 中枢不额外开悬浮窗，避免与原有「互联总线」面板打架 */
    }
    if (reviewTrial && (SELF === QUIZ || SELF === VOCAB)) refreshReviewTrial();
    if (l2Booting) {
      l2Booting = false;
      l2.markBootComplete();
    }
    global.MNStudy = {
      id: SELF, name: NAME, version: VERSION,
      catalog: function () { return catalog; },
      buildCatalog: buildQuizCatalog, scanDocs: scanDocs,
      refreshList: refreshList, grade: grade, deck: function () { return deck; },
      state: reciteState, ui: function () { return ui; },
      zoneUI: function () { return zoneUI; },
      quizIndex: function () { return quizIndex; }, peekExtras: peekExtras,
      priority: function (it, opt) { return R ? R.priority(it, opt) : 0; },
      dashboard: dashboard, zoneCtx: zoneCtx,
      setCatalog: function (c) { catalog = c; },
      readCatalog: readCatalog, saveCatalog: saveCatalog, loadCatalog: loadCatalog,
      catalogInfo: function () {
        var c = readCatalog();
        return { items: c && c.items ? c.items.length : (c && c.count ? c.count : 0),
          count: c ? num(c.count) : 0, sharded: !!(c && c.sharded),
          shards: c ? num(c.shards) : 0, complete: c ? c.complete !== false : true,
          stats: c ? c.stats : {}, at: c ? c.at : 0, topicTitle: c ? c.topicTitle : '' };
      },
      focusCard: function (p) { return bus && bus.focusCard ? bus.focusCard(p) : null; }
    };
  }

  if (doc && doc.readyState === 'loading' && doc.addEventListener) {
    try { doc.addEventListener('DOMContentLoaded', boot); } catch (e) { boot(); }
  } else boot();

})(typeof window !== 'undefined' ? window : this);
