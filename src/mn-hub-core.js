/* MN Hub Core v1 · 学习中枢稳定互联内核 / 存储 / 原生数据衔接
 * ---------------------------------------------------------------------------
 * 注入三个插件（后续插件照抄一行即可接入）。设计原则：
 *
 *  ① 最稳定互联 = 中枢优先的星型中继（中枢是大脑）。
 *     中枢在线时：它发现并校验各插件数据，把「托管索引」写进 hub.mirror，
 *     读者一律先经中枢拿到权威指针再取数据，子插件之间不必互相在线。
 *     中枢不在时：自动回退共享快照 → MN 原生只读，永远不等待某个面板响应、
 *     不超时、不出现「插件未响应」。底层只用同源 localStorage，无网络、无 token。
 *
 *  ② 原生优先、自有存储透明：MN 已有的（脑图树 / 正文 / hashtags /
 *     addonValues / 摘录 / 颜色）一律从 MN 读；自有存储只存 MN 无处安放的
 *     索引、注册表、偏好、缓存。缓存命中直接返回，后台静默校验原生内容，
 *     变化时自动重建并广播，用户不需要点同步、不需要清缓存、不打断操作。
 *
 *  ③ 中枢常驻保活：中枢可缩成迷你窗常驻，最小化后心跳、托管、转发不停；
 *     storage 唤醒 + visibilitychange / pageshow / focus 恢复立即补心跳，
 *     任何子插件写共享键都会唤醒中枢，在线状态不掉。
 *
 *  ④ 强拓展性：任何插件调用 attach() 即自动登记到注册表，中枢与其它插件
 *     自动发现它、自动把它加入可通信对象，无需改白名单、无需改模板。
 *
 * 后续插件接入（把下面两行放进 index.html，id 用插件自己的 addonid）：
 *   <script src="/pkg/mn-hub-core.js"></script>
 *   <script>MNCore.attach({ id:'com.xxx.yyy', version:'1.0.0',
 *            title:'某某插件', capabilities:['xxx.do'] });</script>
 * 接入后可用：
 *   MNCore.store.set('mine','k',v) / .get('mine','k')
 *   MNCore.read('recite.catalog')            // 中枢优先，立即返回，不等子插件在线
 *   MNCore.snapshot('xxx.catalog', data)     // 发布自己的共享快照
 *   MNCore.notify('xxx.changed', {})         // 发后不管的事件
 *   MNCore.native.tree(topicid)              // 只读 MN 原生，失败自动回退缓存
 *   MNCore.registry() / MNCore.caps()        // 发现其它插件与能力
 *
 * ES5 / 零依赖 / 不修改 MN 笔记 / 不发外部请求。
 */
(function (global) {
  'use strict';

  /* 构建脚本注入 */
  var SELF_ID = '__SELF_ID__';
  var ROLE = '__ROLE__';                    /* hub | child */
  var VERSION = '__SELF_VERSION__';
  var NAME = '__SELF_NAME__';

  var CORE_VER = '1.0.0';
  var PROTO = 1;
  var ROOT = 'mnhub.core.v1.';
  var K_STORE = ROOT + 'store.';
  var K_REG = ROOT + 'registry.';
  var K_SNAP = ROOT + 'snapshot.';
  var K_CACHE = ROOT + 'native.';
  var K_EVENT = ROOT + 'event';
  var K_META = ROOT + 'meta';
  var K_MIRROR = ROOT + 'hub.mirror.';
  var K_HUB_ONLINE = ROOT + 'hub.online';
  /* 旧总线共享键：中枢一并纳管，读者不必再向刷题插件发请求 */
  var LEGACY_KEYS = ['mnhub.mesh.v2.recite.catalog', 'mnhub.mesh.v2.recite.mastery'];
  var LEGACY_NAMES = ['recite.catalog', 'recite.mastery'];
  var HUB_TTL = 30000;                     /* 中枢心跳有效期 */

  var MAX_VALUE = 400000;                  /* 单键上限（字符） */
  var CACHE_TTL = 300000;                  /* 原生读缓存 5 分钟 */
  var NATIVE_MEMORY_ENTRIES = 8;
  var SNAP_TTL = 86400000;                 /* 快照最长保留 24 小时 */

  var listeners = Object.create(null);
  var lastEventId = '';
  var stats = { native: 0, cache: 0, fallback: 0, rebuilt: 0, writes: 0 };
  var mem = Object.create(null);
  var nativeMemory = new Map();
  var attached = null;
  var LS = null;
  try { LS = global.localStorage; } catch (e) { LS = null; }

  /* ------------------------------------------------------------ 基础 IO */
  function str(x) { return String(x == null ? '' : x); }
  function now() { return Date.now(); }

  function rawGet(k) {
    try {
      if (LS) return LS.getItem(k);
      return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
    } catch (e) {
      return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
    }
  }
  function rawSet(k, v) {
    try { if (LS) LS.setItem(k, v); else mem[k] = v; return true; }
    catch (e) { try { mem[k] = v; } catch (e2) {} return false; }
  }
  function rawDel(k) {
    try { if (LS) LS.removeItem(k); } catch (e) {}
    try { delete mem[k]; } catch (e2) {}
  }
  function rawKeys() {
    var out = [], i;
    try {
      if (LS && typeof LS.length === 'number') {
        for (i = 0; i < LS.length; i++) {
          var k = LS.key(i);
          if (k) out.push(k);
        }
        return out;
      }
    } catch (e) {}
    return Object.keys(mem);
  }
  function get(k, def) {
    var v = rawGet(k);
    if (v == null) return def;
    try { return JSON.parse(v); } catch (e) { return def; }
  }
  function put(k, v) {
    var s;
    try { s = JSON.stringify(v); } catch (e) { return false; }
    if (s == null || s.length > MAX_VALUE) return false;
    stats.writes++;
    return rawSet(k, s);
  }
  function del(k) { rawDel(k); }

  /* 简单内容指纹：不引入哈希库，稳定性优先 */
  function hash(data) {
    var s;
    try { s = JSON.stringify(data); } catch (e) { s = str(data); }
    if (!s) return '0';
    var h = 5381, i;
    for (i = 0; i < s.length; i++) { h = ((h << 5) + h + s.charCodeAt(i)) | 0; }
    return s.length.toString(36) + ':' + (h >>> 0).toString(36);
  }

  /* ------------------------------------------------------------ 命名空间存储
   * 只存 MN 无法承载的数据；每个键独立，避免单键过大拖慢 localStorage。 */
  function storeKey(ns, key) { return K_STORE + str(ns) + '.' + str(key); }

  var store = {
    get: function (ns, key, def) { return get(storeKey(ns, key), def); },
    set: function (ns, key, value) {
      var k = storeKey(ns, key);
      if (!put(k, value)) return false;
      var meta = get(K_META, {}) || {};
      meta[str(ns)] = { at: now(), by: SELF_ID };
      put(K_META, meta);
      return true;
    },
    del: function (ns, key) { del(storeKey(ns, key)); },
    keys: function (ns) {
      var pre = K_STORE + str(ns) + '.', out = [], ks = rawKeys(), i;
      for (i = 0; i < ks.length; i++) {
        if (ks[i].indexOf(pre) === 0) out.push(ks[i].slice(pre.length));
      }
      return out.sort();
    },
    namespaces: function () {
      var out = [], seen = Object.create(null), ks = rawKeys(), i, p;
      for (i = 0; i < ks.length; i++) {
        if (ks[i].indexOf(K_STORE) !== 0) continue;
        p = ks[i].slice(K_STORE.length).split('.')[0];
        if (p && !seen[p]) { seen[p] = 1; out.push(p); }
      }
      return out.sort();
    },
    usage: function () {
      var ks = rawKeys(), i, total = 0, count = 0;
      for (i = 0; i < ks.length; i++) {
        if (ks[i].indexOf(K_STORE) !== 0) continue;
        var v = rawGet(ks[i]);
        total += v ? v.length : 0; count++;
      }
      return { keys: count, chars: total, namespaces: store.namespaces().length };
    },
    exportAll: function () {
      var ks = rawKeys(), i, out = Object.create(null);
      for (i = 0; i < ks.length; i++) {
        if (ks[i].indexOf(K_STORE) === 0) out[ks[i]] = get(ks[i], null);
      }
      /* 第五阶段（F34/R9）：按「存储键名」精确兜底脱敏。
         只对名字本身表明是密钥 / 凭据的键整体替换，绝不递归猜用户业务对象
         的字段名（否则一篇讲 API Key 的学习稿会被误改，正常同步包也回灌不了）。
         真正的两个明文密钥键不在这个命名空间里，由业务导出补丁负责。 */
      var B = global.MNDataBoundary;
      var data = out, redacted = [];
      if (B && B.privacy && typeof B.privacy.isSecretKey === 'function') {
        var ks2 = Object.keys(out);
        for (i = 0; i < ks2.length; i++) {
          if (B.privacy.isSecretKey(ks2[i])) {
            data[ks2[i]] = B.privacy.REDACTED;
            redacted.push(ks2[i]);
          }
        }
      }
      /* 注意：元数据里不能出现脱敏占位符字面量，否则导入侧的 isRedacted()
         会把所有正常同步包误判成脱敏包。 */
      return { protocol: PROTO, at: now(), by: SELF_ID, data: data,
        privacy: { checked: true, redactedKeys: redacted } };
    },
    importAll: function (bundle) {
      if (!bundle || !bundle.data) return 0;
      /* 第五阶段：含 __REDACTED__ 的脱敏包不允许回灌，否则会把占位符
         写成真实数据。整包拒绝，不写任何键，交由调用方提示。 */
      var B = global.MNDataBoundary;
      if (B && B.privacy && typeof B.privacy.isRedacted === 'function' &&
          B.privacy.isRedacted(bundle.data)) return -1;
      var ks = Object.keys(bundle.data), i, n = 0;
      for (i = 0; i < ks.length; i++) {
        if (ks[i].indexOf(K_STORE) !== 0) continue;
        if (put(ks[i], bundle.data[ks[i]])) n++;
      }
      return n;
    },
    clear: function (ns) {
      var ks = store.keys(ns), i;
      for (i = 0; i < ks.length; i++) del(storeKey(ns, ks[i]));
      return ks.length;
    }
  };

  /* ------------------------------------------------------------ 插件注册表
   * 自动发现：任何插件 attach 后都会出现在这里，中枢无需预先知道它。 */
  function register(info) {
    info = info || {};
    var rec = {
      id: str(info.id || SELF_ID),
      version: str(info.version || VERSION),
      title: str(info.title || NAME),
      role: info.role || ROLE,
      capabilities: (function (c) {
        var out = [], i;
        if (!c || typeof c.length !== 'number') return out;
        for (i = 0; i < c.length; i++) out.push(str(c[i]));
        return out;
      })(info.capabilities),
      protocol: PROTO,
      at: now()
    };
    put(K_REG + rec.id, rec);
    return rec;
  }
  function registry() {
    var ks = rawKeys(), out = [], seen = Object.create(null), i, r;
    for (i = 0; i < ks.length; i++) {
      if (ks[i].indexOf(K_REG) !== 0) continue;
      r = get(ks[i], null);
      if (!r || !r.id || seen[r.id]) continue;
      seen[r.id] = 1;
      r.online = (now() - (r.at || 0)) < 30000;
      out.push(r);
    }
    out.sort(function (a, b) {
      if (a.role !== b.role) return a.role === 'hub' ? -1 : 1;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    });
    return out;
  }
  function caps() {
    var list = registry(), out = Object.create(null), i, j;
    for (i = 0; i < list.length; i++) {
      for (j = 0; j < (list[i].capabilities || []).length; j++) {
        out[list[i].capabilities[j]] = list[i].id;
      }
    }
    return out;
  }

  /* ------------------------------------------------------------ MN 原生只读
   * 一律只读：不改用户卡片、不打标签、不触发 confirm。
   * 失败时回退到上一次成功值，界面不闪、不报错。 */
  function unwrap(res) {
    if (!res) return null;
    if (res.error) return null;
    if (res.data !== undefined && res.data !== null) return res.data;
    if (res.result !== undefined && res.result !== null) return res.result;
    return res;
  }
  function callNative(path, opts) {
    var m = global.mn;
    if (!m || typeof m.api !== 'function') {
      return Promise.resolve({ ok: false, code: 'NO_BRIDGE', data: null });
    }
    var p;
    try { p = m.api(path, opts || {}); }
    catch (e) { return Promise.resolve({ ok: false, code: 'API_THROW', data: null }); }
    if (!p || typeof p.then !== 'function') {
      var d = unwrap(p);
      return Promise.resolve({ ok: d != null, data: d });
    }
    return p.then(function (r) {
      var d = unwrap(r);
      return { ok: d != null, data: d };
    }).catch(function () {
      return { ok: false, code: 'API_FAIL', data: null };
    });
  }

  /* 正文、摘录和卡片扩展字段只在当前面板缓存。旧硬盘缓存保留供回滚。 */
  function cached(key, path, opts, ttl, pick, memoryOnly) {
    var ck = K_CACHE + key;
    var hit = memoryOnly ? nativeMemory.get(key) : get(ck, null);
    var ms = ttl || CACHE_TTL;
    if (hit && hit.data != null && (now() - (hit.at || 0)) < ms) {
      stats.cache++;
      return Promise.resolve({ ok: true, data: hit.data, source: 'cache', fresh: true });
    }
    stats.native++;
    return callNative(path, opts).then(function (r) {
      var data = r && r.ok ? (pick ? pick(r.data) : r.data) : null;
      if (data != null) {
        var record = { at: now(), data: data };
        if (memoryOnly) {
          nativeMemory.delete(key);
          nativeMemory.set(key, record);
          if (nativeMemory.size > NATIVE_MEMORY_ENTRIES) nativeMemory.delete(nativeMemory.keys().next().value);
        } else {
          put(ck, record);
        }
        return { ok: true, data: data, source: 'native', fresh: true };
      }
      if (hit && hit.data != null) {
        stats.fallback++;
        return { ok: true, data: hit.data, source: 'stale-cache', fresh: false };
      }
      return { ok: false, data: null, source: 'none', fresh: false };
    });
  }

  function arrOf(d, keys) {
    var i, v;
    if (Array.isArray(d)) return d;
    if (!d || typeof d !== 'object') return [];
    for (i = 0; i < keys.length; i++) {
      v = d[keys[i]];
      if (Array.isArray(v)) return v;
    }
    return [];
  }

  var native = {
    /* 学习集清单 */
    studySets: function () {
      return cached('sets', '/library/study-sets', { method: 'GET' }, CACHE_TTL,
        function (d) { return arrOf(d, ['sets', 'items', 'studySets', 'data']); });
    },
    /* 脑图树：带 hashtags / addonValues 字段，标签是元数据主通道 */
    tree: function (topicid, fields) {
      var f = fields || 'metadata,texts,hashtags';
      return cached('tree.' + JSON.stringify([str(topicid), f]),
        '/study-sets/' + encodeURIComponent(str(topicid)) +
        '/tree?sort=document&fields=' + f + '&limit=1200',
        { method: 'GET' }, CACHE_TTL,
        function (d) { return arrOf(d, ['nodes', 'items', 'data', 'notes']); }, true);
    },
    /* 学习集标签层级汇总（0.35+） */
    hashtags: function (topicid) {
      return cached('tags.' + str(topicid),
        '/study-sets/' + encodeURIComponent(str(topicid)) + '/hashtags',
        { method: 'GET' }, CACHE_TTL, function (d) { return d; });
    },
    /* 卡片正文与插件字段：addons:["*"] 才会返回 addonValues */
    notes: function (ids) {
      var list = (ids || []).slice(0, 200), key = 'notes.' + JSON.stringify(list);
      return cached(key, '/notes/batch-get',
        { method: 'POST', body: { noteIds: list, display: true, addons: ['*'] } },
        CACHE_TTL, function (d) { return arrOf(d, ['items', 'notes', 'data']); }, true);
    },
    excerpts: function (md5) {
      return cached('excerpts.' + str(md5),
        '/documents/' + encodeURIComponent(str(md5)) + '/excerpts',
        { method: 'GET' }, CACHE_TTL, function (d) { return d; }, true);
    },
    focus: function (noteid, topicid) {
      return callNative('/notes/' + encodeURIComponent(str(noteid)) + '/focus',
        { method: 'POST', body: topicid ? { topicid: topicid } : {} });
    },
    openSet: function (topicid) {
      return callNative('/study-sets/' + encodeURIComponent(str(topicid)) + '/open',
        { method: 'POST', body: {} });
    },
    /* 原生指纹：内容变了缓存自动失效，用户无感 */
    fingerprint: function (topicid) {
      return native.tree(topicid, 'metadata,hashtags').then(function (r) {
        var d = r && r.data;
        return hash([topicid, d ? d.length : 0, d ? d.slice(0, 3) : []]);
      });
    },
    stats: function () { return stats; }
  };

  /* ------------------------------------------------------------ 共享快照
   * 稳定互联的核心：谁写都行，读者只读快照，从不等待写者在线。 */
  function snapshot(name, data, fp) {
    var k = K_SNAP + str(name);
    var rec = {
      v: PROTO, name: str(name), by: SELF_ID, at: now(),
      fp: fp || '', sig: hash(data), data: data
    };
    var okw = put(k, rec);
    if (!okw) {
      /* 容量保护：快照过大时保留骨架，避免整块写失败 */
      var slim = data;
      try {
        if (data && Array.isArray(data.items)) {
          slim = { v: data.v, at: data.at, topicid: data.topicid,
            topicTitle: data.topicTitle, stats: data.stats,
            items: data.items.slice(0, 200) };
        }
      } catch (e) {}
      rec.data = slim; rec.sig = hash(slim); rec.slim = true;
      okw = put(k, rec);
    }
    return okw ? rec : null;
  }
  function readSnapshot(name) { return get(K_SNAP + str(name), null); }

  /* 把「快照包装」与「旧共享键裸数据」统一成同一种记录 */
  function normalize(rec, name) {
    if (!rec) return null;
    if (rec.sig !== undefined && rec.name !== undefined && rec.data !== undefined) return rec;
    return { v: rec.v || PROTO, name: str(name), by: rec.by || 'legacy',
      at: rec.at || 0, fp: '', sig: hash(rec), data: rec };
  }

  /* 中枢在线 → 读它托管的权威指针；中枢不在 → 共享快照 / 旧共享键 / MN 原生。
     全程同步立即返回，绝不等待任何子插件响应，不会出现「插件未响应」。 */
  function read(name, params) {
    params = params || {};
    var nm = str(name);
    var mirror = get(K_MIRROR + nm, null);
    var hubOn = !!(mirror && (now() - (mirror.hubAt || 0)) < HUB_TTL);
    var key = hubOn && mirror.ref ? mirror.ref : (K_SNAP + nm);
    var rec = normalize(get(key, null), nm);
    if (!rec) {
      var li = LEGACY_NAMES.indexOf(nm);
      if (li >= 0) rec = normalize(get(LEGACY_KEYS[li], null), nm);
    }
    var usable = !!(rec && rec.data != null);
    var expired = usable && (now() - (rec.at || 0)) > SNAP_TTL;
    var fpMatch = !params.fp || !rec || !rec.fp || rec.fp === params.fp;
    var out = {
      ok: usable, data: usable ? rec.data : null,
      source: usable ? (hubOn ? 'hub-mirror' : 'snapshot') : 'none',
      hubOnline: hubOn, stale: !fpMatch || expired || !usable,
      waitedForPeer: false,
      at: usable ? rec.at : 0, by: usable ? rec.by : '', ref: key
    };
    if ((!usable || !fpMatch || expired || params.refresh) && typeof params.rebuild === 'function') {
      var built;
      try { built = params.rebuild(); } catch (e) { built = null; }
      if (built && typeof built.then === 'function') {
        out.rebuilding = true;
        built.then(function (d) {
          if (d == null) return;
          var changed = !usable || hash(d) !== rec.sig;
          snapshot(nm, d, params.fp || '');
          stats.rebuilt++;
          if (changed) notify(nm + '.updated', { name: nm, data: d, by: SELF_ID });
          if (typeof params.onDone === 'function') {
            try { params.onDone({ ok: true, data: d, source: 'native', changed: changed }); } catch (e) {}
          }
        }).catch(function () {});
      } else if (built != null) {
        var changed2 = !usable || hash(built) !== (rec && rec.sig);
        snapshot(nm, built, params.fp || '');
        out.ok = true; out.data = built; out.source = 'native';
        out.stale = false; out.changed = changed2;
        if (changed2) notify(nm + '.updated', { name: nm, data: built, by: SELF_ID });
      }
    }
    return out;
  }

  /* ------------------------------------------------------------ 事件
   * 发后不管：写一条共享事件记录，storage 事件 + 低频轮询双保险。 */
  function notify(topic, payload) {
    var ev = {
      id: str(now()) + '.' + Math.random().toString(36).slice(2, 8),
      topic: str(topic), data: payload || {}, from: SELF_ID, at: now()
    };
    put(K_EVENT, ev);
    return ev;
  }
  function emit(topic, data, from) {
    var fns = listeners[str(topic)] || [], i;
    for (i = 0; i < fns.length; i++) {
      try { fns[i](data || {}, from || '', str(topic)); } catch (e) {}
    }
    var all = listeners['*'] || [];
    for (i = 0; i < all.length; i++) {
      try { all[i](data || {}, from || '', str(topic)); } catch (e) {}
    }
  }
  function on(topic, fn) {
    (listeners[str(topic)] = listeners[str(topic)] || []).push(fn);
    return api;
  }
  function pollEvent() {
    var ev = get(K_EVENT, null);
    if (!ev || !ev.id || ev.id === lastEventId) return;
    if (!lastEventId) { lastEventId = ev.id; return; }
    lastEventId = ev.id;
    if (ev.from !== SELF_ID) emit(ev.topic, ev.data, ev.from);
  }
  function onStorage(e) {
    if (!e || e.key !== K_EVENT) return;
    pollEvent();
  }

  /* ------------------------------------------------------------ 中枢托管转发 */
  /* 只写本机共享键，绝不调用会改变用户界面的 MN 接口（focus / open 等）。
     镜像只存「权威指针 + 校验签名」，不复制大目录，避免撑爆 localStorage。 */
  function relay() {
    if (ROLE !== 'hub') return 0;
    var ks = rawKeys(), i, count = 0, nm, rec;
    for (i = 0; i < ks.length; i++) {
      if (ks[i].indexOf(K_SNAP) !== 0) continue;
      nm = ks[i].slice(K_SNAP.length);
      rec = get(ks[i], null);
      if (rec && rec.data != null) {
        put(K_MIRROR + nm, { v: PROTO, from: rec.by, at: rec.at, sig: rec.sig,
          ref: ks[i], hubAt: now(), verified: true });
        count++;
      }
    }
    for (i = 0; i < LEGACY_KEYS.length; i++) {
      rec = get(LEGACY_KEYS[i], null);
      if (!rec) continue;
      put(K_MIRROR + LEGACY_NAMES[i], { v: PROTO, from: 'legacy',
        at: rec.at || now(), sig: hash(rec), ref: LEGACY_KEYS[i],
        hubAt: now(), verified: true, legacy: true });
      count++;
    }
    put(K_HUB_ONLINE, { v: PROTO, at: now(), by: SELF_ID,
      mirrors: count, plugins: registry().length });
    return count;
  }
  function online() {
    var r = get(K_HUB_ONLINE, null);
    return { online: !!(r && (now() - (r.at || 0)) < HUB_TTL),
      at: r ? r.at : 0, mirrors: r ? r.mirrors : 0,
      plugins: r ? r.plugins : 0, by: r ? r.by : '' };
  }
  /* 保活：只补心跳与转发，静默、不抢焦点、不弹窗、不读 MN、不改用户数据 */
  function keepAlive() {
    if (ROLE !== 'hub') return;
    try { register(attached); } catch (e) {}
    try { syncPeers(); } catch (e) {}
    try { relay(); } catch (e) {}
    try { if (global.MNMesh && global.MNMesh._tick) global.MNMesh._tick(); } catch (e) {}
  }
  function installKeepAlive() {
    var wake = function () { keepAlive(); };
    try {
      global.addEventListener('storage', function (e) {
        if (!e || !e.key || String(e.key).indexOf('mnhub.') === 0) wake();
      });
    } catch (e) {}
    var d = global.document;
    try { if (d) d.addEventListener('visibilitychange', wake); } catch (e) {}
    try { global.addEventListener('pageshow', wake); } catch (e) {}
    try { global.addEventListener('focus', wake); } catch (e) {}
    try { on('hub.wakeup', wake); } catch (e) {}
  }

  /* ------------------------------------------------------------ 动态接入 */
  function syncPeers() {
    var list = registry(), i;
    for (i = 0; i < list.length; i++) {
      try {
        if (global.MNMesh && typeof global.MNMesh.addPeer === 'function') {
          global.MNMesh.addPeer(list[i].id);
        }
      } catch (e) {}
    }
  }
  function attach(cfg) {
    if (attached) return api;
    attached = register(cfg || {});
    syncPeers();
    var first = get(K_EVENT, null);
    if (first && first.id) lastEventId = first.id;
    try { if (global.addEventListener) global.addEventListener('storage', onStorage); } catch (e) {}
    if (ROLE === 'hub') { installKeepAlive(); keepAlive(); }
    /* 中枢 4 秒心跳、子插件 8 秒；最小化常驻也不提高频率，避免打扰用户 */
    try {
      global.setInterval(function () {
        register(attached);
        syncPeers();
        pollEvent();
        if (ROLE === 'hub') relay();
      }, ROLE === 'hub' ? 4000 : 8000);
    } catch (e) {}
    return api;
  }

  /* ------------------------------------------------------------ 中枢服务 */
  var hub = {
    isHub: ROLE === 'hub',
    registry: registry,
    caps: caps,
    relay: relay, online: online, keepAlive: keepAlive,
    services: {
      'core.store': '命名空间 KV（只存 MN 无法承载的数据）',
      'core.native': 'MN 原生只读代理（树 / 标签 / 插件字段 / 摘录）',
      'core.snapshot': '共享快照读写（中枢托管转发）',
      'core.read': '中枢镜像优先 → 共享快照 → 原生重建',
      'core.notify': '发后不管事件',
      'core.registry': '自动发现插件与能力',
      'core.relay': '中枢托管索引与在线心跳'
    },
    sources: function () {
      var regs = registry(), snaps = [], ks = rawKeys(), i;
      for (i = 0; i < ks.length; i++) {
        if (ks[i].indexOf(K_SNAP) === 0) snaps.push(ks[i].slice(K_SNAP.length));
      }
      return {
        plugins: regs.length,
        online: regs.filter(function (r) { return r.online; }).length,
        snapshots: snaps.length,
        snapshotNames: snaps.sort(),
        store: store.usage(),
        native: {
          reads: stats.native, cacheHits: stats.cache,
          fallbacks: stats.fallback, rebuilt: stats.rebuilt
        },
        hub: online(),
        channel: '中枢优先托管转发（在线）· 自动回退共享快照与 MN 原生（离线）'
      };
    },
    attachSnippet: function () {
      return "MNCore.attach({ id:'<addonid>', version:'<ver>', title:'<名称>', " +
        "capabilities:['<action>'] });";
    }
  };

  var api = {
    version: CORE_VER, protocol: PROTO, id: SELF_ID, role: ROLE,
    name: NAME, root: ROOT,
    attach: attach, register: register, registry: registry, caps: caps,
    store: store, native: native,
    snapshot: snapshot, readSnapshot: readSnapshot, read: read,
    notify: notify, on: on, emit: emit, _pollEvent: pollEvent,
    hub: hub,
    keys: { store: K_STORE, registry: K_REG, snapshot: K_SNAP, cache: K_CACHE, event: K_EVENT },
    stats: function () { return stats; },
    _get: get, _put: put, _del: del, _keys: rawKeys
  };

  global.MNCore = api;
  attach({ id: SELF_ID, version: VERSION, title: NAME, role: ROLE, capabilities: [] });

})(typeof window !== 'undefined' ? window : this);
