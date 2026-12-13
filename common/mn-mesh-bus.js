/* =====================================================================
 * MN Mesh Bus v2 · 三插件互联互通总线（模板注入版）
 *
 * 拓扑：星型中继。刷题 / 背诵助手 / 学习中枢 三者两两可达，
 *       但子插件之间不直接写对方的信箱 —— 所有跨插件消息都由
 *       com.allen.studyhub 这一个节点读取 outbox、校验后转发到目标 inbox。
 *       中枢自身也可收可发，因此任意方向（含 刷题 ⇄ 背诵）都能往返。
 *
 * 载体：mnpanel://panel 同源共享 localStorage（官方文档无插件间 API）。
 *       - 每条消息一个独立键，避免多面板并发读写同一队列时的丢消息
 *       - BroadcastChannel + storage 事件即时唤醒，轮询兜底（WKWebView 隔离时也成立）
 *       - 消息带 v / id / from / to / ts / ttl / via / hops，去重 + 过期 + 环路保护
 *
 * 键位（全部在 mnhub.mesh.v2.* 下，绝不写宿主插件的业务键，受控回写除外）：
 *   out.<from>.<msgid>       子插件发出的消息（唯一写入者是 from 自己）
 *   in.<to>.<msgid>          投给某节点的消息（唯一写入者是中枢）
 *   seen.<node>.<msgid>      节点收件去重（幂等键）；seen.relay.<msgid> 是转发完成台账
 *   ack.<msgid>.<node>       目标处理成功后写的传输层回执，全部齐全才清 outbox
 *   proc.<node>.<msgid>      处理中与失败次数，用于有限次重投
 *   presence.<id>            在线心跳（单键覆盖，无并发写）
 *   registry / ledger        中枢汇总的能力表与消息台账
 *   settings / state.<id>    共享设置与各方上报的分析快照
 *   link.<id>                跨插件联动记录
 *
 * 第三阶段（0.8.0）：至少一次投递 + 传输层 ACK + 指数退避 + 幂等去重 + 离线恢复。
 *   - send 写入失败不计发送；relayTick 只有全部目标 ACK 齐全才删 outbox；
 *   - pollInbox 先处理、再写 seen/ACK、最后删 inbox，任一写入失败都保留消息；
 *   - request 的 Promise 超时与消息 TTL 分离，中枢离线时消息留 30 分钟等补投；
 *   - 新增字段 targets/attempts/status/nextAt/timeout 均为可选，旧 v2 消息仍可读。
 *   ACK 是「已交付并处理派发」的传输层确认，不代表业务结果成功；
 *   request 的业务结果走独立的 response/error 消息，各自有自己的 ACK。
 *
 * 兼容：子插件同时维持 v1 星型通道（studyhub.bus.<id>.*）的 ready /
 *       heartbeat / snapshot / pong / ack / writeback.result，让中枢原有的
 *       「设置 → 双向通道」页面继续显示在线，旧功能不回退。
 *
 * 约束：全 ES5 语法；无外部依赖、无 CDN；默认不发任何外部请求
 *       （AI CLI 桥只有在面板里手工填写 http://127.0.0.1:<port> 时才启用）；
 *       任何异常都被就地吞掉，宿主插件不受影响。
 *
 * 本文件是 Star-Relay 通信总线的唯一主源码（common/mn-mesh-bus.js）。
 * 构建期由 config/plugins.json 注入插件 ID / 角色 / 版本 / 业务键前缀 / 节点清单，
 * 生成三个插件各自的 /pkg/mn-mesh-bus.js。
 * 请勿直接编辑 release/ 或插件目录内的副本。
 * ===================================================================== */

(function (global) {
  'use strict';

  var SELF = '__SELF_ID__';
  var ROLE = '__ROLE__';                 /* 'hub' | 'child' */
  var VERSION = '__SELF_VERSION__';
  var PREFIXES = __SELF_PREFIXES__;     /* 本插件业务键前缀，用于归属校验 */
  var PEERS = __PEERS__;                /* 三个 addonid */
  var HUB = 'com.allen.studyhub';
  var PROTO = 2;
  var ROOT = 'mnhub.mesh.v2.';
  var MAX_MSG = 64000;                 /* 单条消息 JSON 字符上限 */
  var MAX_SNAP_KEYS = 120;
  var MAX_SNAP_BYTES = 120000;
  var DEFAULT_TTL = 1800000;          /* 30 分钟：中枢面板暂时关闭时消息留在 outbox 里等补投 */
  var PRESENCE_TTL = 30000;
  var ACK_TTL = 3600000;              /* 孤立回执保留 1 小时，供发件人补查后由中枢清理 */
  var MAX_RELAY_ATTEMPTS = 8;         /* 中继补投上限；用尽后保留消息等 TTL 清理，不静默删除 */
  var MAX_HANDLE_ATTEMPTS = 5;        /* 单节点处理失败上限，避免坏消息永久占用 inbox */
  var RETRY_BASE = 700;
  var RETRY_CAP = 30000;
  var K_ACK = ROOT + 'ack.';
  var K_PROC = ROOT + 'proc.';

  var NAMES = {
    'com.allen.studyhub': '学习中枢',
    'com.allen.quiz': '刷题',
    'vocab.recite': '背诵助手'
  };
  var K_PRESENCE = ROOT + 'presence.';
  var K_REGISTRY = ROOT + 'registry';
  var K_LEDGER = ROOT + 'ledger';
  var K_SETTINGS = ROOT + 'settings';
  var K_STATE = ROOT + 'state.';
  var K_LINK = ROOT + 'link.';

  var booted = false;
  var bc = null;
  var pending = {};                    /* cid -> {resolve, reject, timer, action, to} */
  var actions = {};                    /* action name -> fn(params, msg) */
  var listeners = {};                  /* type -> [fn] */
  var eventHandlers = {};              /* topic -> [fn] */
  var messageHandlers = [];            /* 所有收发消息，供 UI 日志 */
  var seenV1 = {};
  var state = {
    settings: null,
    registry: null,
    log: [],
    sent: 0, recv: 0, relayed: 0, dropped: 0,
    acked: 0, retried: 0, failed: 0, expired: 0, lateReplies: []
  };
  var capabilities = { provides: [], consumes: [], protocol: PROTO, version: VERSION };

  /* ---------------------------------------------------------------- 工具 */
  function ls() { try { return global.localStorage || null; } catch (e) { return null; } }
  function rawGet(k) { try { var s = ls(); return s ? s.getItem(k) : null; } catch (e) { return null; } }
  function rawSet(k, v) { try { var s = ls(); if (s) { s.setItem(k, v); return true; } } catch (e) {} return false; }
  function rawDel(k) { try { var s = ls(); if (s) s.removeItem(k); } catch (e) {} }
  function get(k, dflt) {
    var r = rawGet(k);
    if (r === null || r === undefined) return dflt;
    try { return JSON.parse(r); } catch (e) { return dflt; }
  }
  function put(k, v) { return rawSet(k, JSON.stringify(v)); }
  function allKeys() {
    var out = [], s = ls();
    if (!s) return out;
    try {
      for (var i = 0; i < s.length; i++) { var k = s.key(i); if (k) out.push(k); }
    } catch (e) {}
    return out;
  }
  function keysWith(prefix) {
    var a = allKeys(), out = [];
    for (var i = 0; i < a.length; i++) if (a[i].indexOf(prefix) === 0) out.push(a[i]);
    return out;
  }
  function clone(o) {
    if (!o || typeof o !== 'object') return o;
    try { return JSON.parse(JSON.stringify(o)); } catch (e) { return {}; }
  }
  function nowISO() { try { return new Date().toISOString(); } catch (e) { return String(Date.now()); } }
  function newId() {
    return SELF.replace(/[^a-z0-9]/gi, '').slice(0, 8) + '-' +
      Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }
  function isPeer(id) {
    for (var i = 0; i < PEERS.length; i++) if (PEERS[i] === id) return true;
    return false;
  }
  function ownKey(k) {
    for (var i = 0; i < PREFIXES.length; i++) if (String(k).indexOf(PREFIXES[i]) === 0) return true;
    return false;
  }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function outKey(from, id) { return ROOT + 'out.' + from + '.' + id; }
  function inKey(to, id) { return ROOT + 'in.' + to + '.' + id; }
  function seenKey(node, id) { return ROOT + 'seen.' + node + '.' + id; }
  function ackKey(id, node) { return K_ACK + id + '.' + node; }
  function procKey(node, id) { return K_PROC + node + '.' + id; }

  function backoff(n) {
    return Math.min(RETRY_CAP, RETRY_BASE * Math.pow(2, Math.max(0, Math.min(n - 1, 6))));
  }
  function peerExcept(id) {
    var out = [];
    for (var i = 0; i < PEERS.length; i++) if (PEERS[i] !== id) out.push(PEERS[i]);
    return out;
  }
  /* 目标清单在发送时算一次并随消息持久化，中继与 ACK 判定共用同一份，避免口径不一致 */
  function targetList(to) {
    if (to === '*') return peerExcept(SELF);
    return isPeer(to) ? [to] : [];
  }
  function targetsOf(m) {
    if (m.targets && m.targets.length) return m.targets;
    if (m.to === '*') return peerExcept(m.from);
    return isPeer(m.to) ? [m.to] : [];
  }
  function writeAck(m, status, note) {
    var a = { at: Date.now(), by: SELF, id: m.id, status: status || 'ok' };
    if (note) a.note = note;
    return put(ackKey(m.id, SELF), a);
  }
  function countAcks(m, targets) {
    var n = 0;
    for (var i = 0; i < targets.length; i++) if (get(ackKey(m.id, targets[i]), null)) n++;
    return n;
  }
  function allAcked(m, targets) {
    for (var i = 0; i < targets.length; i++) {
      var a = get(ackKey(m.id, targets[i]), null);
      if (!a || !a.at) return false;
    }
    return true;
  }
  function clearAcks(m, targets) {
    for (var i = 0; i < targets.length; i++) rawDel(ackKey(m.id, targets[i]));
  }
  function sweepAcks(keys) {
    var cut = Date.now() - ACK_TTL;
    var ks = keys || keysWith(K_ACK);
    for (var i = 0; i < ks.length; i++) {
      var a = get(ks[i], null);
      if (!a || !a.at || a.at < cut) rawDel(ks[i]);
    }
  }
  function sweepPending() {
    var n = Date.now();
    for (var cid in pending) {
      if (Object.prototype.hasOwnProperty.call(pending, cid) &&
          pending[cid].expiresAt && n > pending[cid].expiresAt) delete pending[cid];
    }
  }
  function publishLate(entry, m) {
    var hs = eventHandlers['mesh.lateReply'] || [];
    for (var i = 0; i < hs.length; i++) { try { hs[i](entry, m); } catch (e) {} }
  }

  function logLine(dir, m, note) {
    var line = {
      at: Date.now(), dir: dir, id: m && m.id, from: m && m.from, to: m && m.to,
      type: m && m.type, action: m && m.action, topic: m && m.topic,
      via: m && m.via, note: note || ''
    };
    state.log.unshift(line);
    if (state.log.length > 40) state.log.length = 40;
    for (var i = 0; i < messageHandlers.length; i++) {
      try { messageHandlers[i](line); } catch (e) {}
    }
  }
  function ledger(dir, m, note) {
    if (ROLE !== 'hub') return;
    var l = get(K_LEDGER, []);
    if (!Array.isArray(l)) l = [];
    l.unshift({
      at: Date.now(), dir: dir, from: m && m.from, to: m && m.to,
      type: m && m.type, action: m && m.action, note: note || ''
    });
    if (l.length > 120) l.length = 120;
    put(K_LEDGER, l);
  }
  function wake(to) {
    try { if (bc) bc.postMessage({ p: PROTO, to: to || '*', at: Date.now(), from: SELF }); } catch (e) {}
  }

  /* ------------------------------------------------------------ 消息投递 */
  function deliverHub(m) {
    var targets = targetsOf(m);
    if (!targets.length) { ledger('drop', m, '未知目标'); return false; }
    var okAll = true;
    for (var j = 0; j < targets.length; j++) {
      var c = clone(m);
      if (targets[j] !== HUB) { c.via = HUB; c.hops = (m.hops || 0) + 1; }
      if (!put(inKey(targets[j], c.id), c)) okAll = false;
      ledger('deliver', c, '中枢投递 → ' + targets[j]);
    }
    wake(m.to);
    return okAll;
  }

  function send(to, type, payload, opts) {
    opts = opts || {};
    var toId = to || HUB;
    var m = {
      v: PROTO, id: newId(), from: SELF, to: toId, type: type,
      ts: Date.now(), ttl: opts.ttl || DEFAULT_TTL, hops: 0,
      attempts: 0, status: 'pending', nextAt: 0,
      targets: targetList(toId),
      payload: payload || {}
    };
    if (opts.cid) m.cid = opts.cid;
    if (opts.action) m.action = opts.action;
    if (opts.topic) m.topic = opts.topic;
    if (opts.timeout) m.timeout = opts.timeout;
    var s;
    try { s = JSON.stringify(m); } catch (e) { return null; }
    if (s.length > MAX_MSG) { logLine('drop', m, '消息超过 ' + MAX_MSG + ' 字符'); return null; }
    var written = ROLE === 'hub' ? deliverHub(m) : put(outKey(SELF, m.id), m);
    if (!written && ROLE === 'hub') {
      /* 中枢直投失败不能静默丢消息：退回自己的 outbox，交给 relayTick 有限次补投 */
      m.lastError = 'DIRECT_DELIVERY_FAILED';
      written = put(outKey(SELF, m.id), m);
    }
    if (!written) {
      state.failed++;
      logLine('error', m, '消息写入失败（localStorage 不可写或配额不足），未计入发送');
      return null;
    }
    state.sent++;
    logLine('send', m, '');
    wake(m.to);
    return m;
  }
  function publish(topic, payload) { return send('*', 'event', { event: topic, data: payload || {} }, { topic: topic }); }
  function broadcast(type, payload) { return send('*', type, payload || {}); }

  function request(to, action, params, timeout, opts) {
    opts = opts || {};
    var T = global.Promise;
    if (typeof T !== 'function') return null;
    var ms = timeout || 8000;
    return new T(function (resolve, reject) {
      var cid = newId();
      var timer = global.setTimeout(function () {
        var p = pending[cid];
        if (!p || p.timedOut) return;
        /* 超时后不删 pending：迟到的 response 仍可落到台账，不冒充 Promise 复活 */
        p.timedOut = true;
        p.expiresAt = Date.now() + DEFAULT_TTL;
        reject({ ok: false, code: 'TIMEOUT', message: '等待 ' + to + ' 的 ' + action + ' 超时' });
      }, ms);
      pending[cid] = {
        resolve: resolve, reject: reject, timer: timer, action: action, to: to,
        timedOut: false, expiresAt: 0
      };
      var m = send(to, 'request', { action: action, params: params || {} }, {
        cid: cid, action: action,
        ttl: opts.ttl || DEFAULT_TTL,   /* 消息存活期与 Promise 超时彻底分离 */
        timeout: ms
      });
      if (!m) {
        delete pending[cid];
        try { global.clearTimeout(timer); } catch (e) {}
        reject({ ok: false, code: 'SEND_FAILED', message: '消息写入失败，请求未发出' });
      }
    });
  }
  function reply(m, ok, value) {
    return send(m.from, ok ? 'response' : 'error', {
      action: m.action, result: ok ? value : null,
      error: ok ? null : (value && value.message ? value : { message: String(value || '未知错误') })
    }, { cid: m.cid, action: m.action });
  }
  function settle(m) {
    var p = pending[m.cid];
    if (!p) return;
    delete pending[m.cid];
    try { global.clearTimeout(p.timer); } catch (e) {}
    if (p.timedOut) {
      var entry = {
        at: Date.now(), cid: m.cid, from: m.from, action: m.action, type: m.type,
        value: m.type === 'response' ? (m.payload && m.payload.result)
                                     : (m.payload && m.payload.error)
      };
      state.lateReplies.unshift(entry);
      if (state.lateReplies.length > 20) state.lateReplies.length = 20;
      logLine('late', m, '迟到应答已保留在台账（Promise 已超时，不重新 resolve）');
      publishLate(entry, m);
      return;
    }
    if (m.type === 'response') p.resolve(m.payload && m.payload.result);
    else p.reject((m.payload && m.payload.error) || { message: '远端返回错误' });
  }

  /* -------------------------------------------------------- 中枢转发循环 */
  function relayTick(outKeys) {
    if (ROLE !== 'hub') return [];
    var ks = outKeys || keysWith(ROOT + 'out.');
    var touched = [];                 /* 本轮触及的 inbox 键，回传给收件循环 */
    for (var i = 0; i < ks.length; i++) {
      var k = ks[i], m = get(k, null);
      if (!m || m.v !== PROTO) { rawDel(k); continue; }
      var expected = ROOT + 'out.' + m.from + '.';
      if (!isPeer(m.from) || k.indexOf(expected) !== 0) {
        state.dropped++; ledger('drop', m, '发件人与分片不符'); rawDel(k); continue;
      }
      if ((m.hops || 0) >= 2 || m.via) {
        state.dropped++; ledger('drop', m, '阻止二次转发'); rawDel(k); continue;
      }
      var targets = targetsOf(m);
      if (!targets.length) {
        state.dropped++; ledger('drop', m, '目标不可达'); rawDel(k); continue;
      }
      if (m.ts && Date.now() - m.ts > (m.ttl || DEFAULT_TTL)) {
        state.expired++; state.dropped++;
        ledger('drop', m, '消息过期（超过 TTL），记录后清理');
        logLine('drop', m, '消息过期');
        clearAcks(m, targets); rawDel(k); continue;
      }
      /* 只有全部目标回执齐全，才允许清除 outbox —— 投递成功不等于送达完成 */
      if (allAcked(m, targets)) {
        var bad = 0;
        for (var b = 0; b < targets.length; b++) {
          var ab = get(ackKey(m.id, targets[b]), null);
          if (ab && ab.status && ab.status !== 'ok') bad++;
        }
        clearAcks(m, targets);
        put(seenKey('relay', m.id), { at: Date.now() });
        rawDel(k);
        if (bad) {
          state.failed++;
          logLine('error', m, bad + ' 个目标回执为失败/过期，消息按终态清理');
          ledger('fail', m, 'ACK_FAILED:' + bad);
        } else state.acked++;
        continue;
      }
      if (m.status === 'failed') continue;          /* 次数用尽，保留消息等 TTL 清理 */
      if (m.nextAt && Date.now() < m.nextAt) continue;

      var r = clone(m);
      r.via = HUB; r.hops = (m.hops || 0) + 1; r.relayOf = m.id;
      r.deliveryAttempt = (m.attempts || 0) + 1;
      var rewrites = 0, missing = [], waiting = 0;
      for (var t = 0; t < targets.length; t++) {
        if (get(ackKey(m.id, targets[t]), null)) continue;
        var ik = inKey(targets[t], r.id);
        if (rawGet(ik) !== null) { waiting++; touched.push(ik); continue; }   /* 已投递，等目标处理，不覆盖 */
        if (put(ik, r)) { rewrites++; touched.push(ik); }
        else missing.push(targets[t]);
      }
      if (!rewrites && !missing.length) {
        /* 全部在途、只是还没 ACK：等待不消耗重试次数，避免正常慢目标被误判为失败 */
        m.status = 'delivered';
        m.nextAt = Date.now() + RETRY_BASE;
        put(k, m);
        continue;
      }

      m.attempts = (m.attempts || 0) + 1;
      if (missing.length) {
        m.status = 'pending';
        m.lastError = 'INBOX_WRITE_FAILED:' + missing.join(',');
        state.failed++;
        logLine('error', m, '投递失败（inbox 写入失败），outbox 已保留：' + missing.join(','));
        ledger('fail', m, m.lastError);
      } else {
        m.status = 'delivered';
        m.lastError = '';
        if (m.attempts === 1) state.relayed++;
        else state.retried++;
        ledger('relay', r, m.from + ' → ' + targets.join(',') +
          (m.attempts > 1 ? '（补投 #' + m.attempts + '）' : '（中枢转发）'));
        logLine('relay', r, '中枢转发给 ' + targets.join(',') + '，在途 ' + waiting);
        wake(m.to);
      }
      m.nextAt = Date.now() + backoff(m.attempts);
      if (m.attempts >= MAX_RELAY_ATTEMPTS) {
        m.status = 'failed';
        m.lastError = 'RETRY_EXHAUSTED:' + (m.lastError || 'ACK 未齐');
        state.failed++;
        logLine('error', m, '补投次数用尽，保留消息待 TTL 清理（不静默删除）');
        ledger('fail', m, m.lastError);
      }
      put(k, m);
    }
    return touched;
  }

  /* ------------------------------------------------------------ 收件循环 */
  function pollInbox(inKeys) {
    var prefix = ROOT + 'in.' + SELF + '.';
    var ks = inKeys || keysWith(prefix), list = [];
    for (var i = 0; i < ks.length; i++) {
      if (ks[i].indexOf(prefix) !== 0) continue;
      var m = get(ks[i], null);
      if (!m || m.v !== PROTO) { rawDel(ks[i]); continue; }
      list.push({ key: ks[i], m: m });
    }
    list.sort(function (a, b) { return (a.m.ts || 0) - (b.m.ts || 0); });
    for (var j = 0; j < list.length; j++) {
      var key = list[j].key, msg = list[j].m;

      /* 已处理过：重复投递只补回执、不再 handle、不重复计数（幂等补确认） */
      var seen = get(seenKey(SELF, msg.id), null);
      if (seen) {
        if (writeAck(msg, seen.status || 'ok')) rawDel(key);
        continue;
      }
      if (msg.ts && Date.now() - msg.ts > (msg.ttl || DEFAULT_TTL)) {
        put(seenKey(SELF, msg.id), { at: Date.now(), status: 'expired' });
        writeAck(msg, 'expired', '消息超过 TTL');
        rawDel(key); state.dropped++;
        logLine('drop', msg, '消息过期，已写终态回执');
        continue;
      }
      var pk = procKey(SELF, msg.id);
      var po = get(pk, null);
      var tries = po ? (po.tries || 0) : 0;
      if (tries >= MAX_HANDLE_ATTEMPTS) {
        put(seenKey(SELF, msg.id), { at: Date.now(), status: 'failed' });
        writeAck(msg, 'failed', '处理重试次数用尽');
        rawDel(key); rawDel(pk); state.dropped++; state.failed++;
        logLine('error', msg, '处理重试次数用尽，写终态回执后放弃');
        continue;
      }
      if (po && po.handled) {
        /* 上一轮业务已执行，只是确认写入失败：只补确认，不重跑业务副作用 */
        if (!put(seenKey(SELF, msg.id), { at: Date.now(), status: 'ok' })) continue;
        if (!writeAck(msg, 'ok')) continue;
        rawDel(key); rawDel(pk);
        state.recv++;
        logLine('recv', msg, '补确认（业务未重跑）');
        continue;
      }
      put(pk, { at: Date.now(), tries: tries + 1, handled: false });
      var handled = true;
      try { handle(msg); } catch (e) {
        handled = false;
        logLine('error', msg, '处理异常，保留 inbox 等待重投：' + e.message);
      }
      if (!handled) continue;
      put(pk, { at: Date.now(), tries: tries + 1, handled: true });
      /* 至少一次：去重标记与回执都写成功，才允许删除 inbox */
      if (!put(seenKey(SELF, msg.id), { at: Date.now(), status: 'ok' })) {
        logLine('error', msg, '去重标记写入失败，保留 inbox 等待重试');
        continue;
      }
      if (!writeAck(msg, 'ok')) {
        logLine('error', msg, '回执写入失败，保留 inbox 等待重试');
        continue;
      }
      rawDel(key); rawDel(pk);
      state.recv++;
      logLine('recv', msg, '');
    }
  }

  function handle(m) {
    if (m.to !== SELF && m.to !== '*') return;
    if (m.ts && Date.now() - m.ts > (m.ttl || DEFAULT_TTL)) return;
    var ls2 = listeners[m.type] || [];
    for (var i = 0; i < ls2.length; i++) { try { ls2[i](m); } catch (e) {} }

    if (m.type === 'request') {
      var action = m.action || (m.payload && m.payload.action);
      var fn = actions[action];
      if (!fn) { reply(m, false, { code: 'NO_HANDLER', message: SELF + ' 未实现 ' + action }); return; }
      var params = (m.payload && m.payload.params) || {};
      try {
        var r = fn(params, m);
        if (r && typeof r.then === 'function') {
          r.then(function (v) { reply(m, true, v); }, function (e) { reply(m, false, { message: String(e && e.message || e) }); });
        } else reply(m, true, r);
      } catch (e) { reply(m, false, { message: String(e && e.message || e) }); }
      return;
    }
    if (m.type === 'response' || m.type === 'error') { settle(m); return; }
    if (m.type === 'event') {
      var topic = m.topic || (m.payload && m.payload.event);
      var hs = eventHandlers[topic] || [];
      for (var h = 0; h < hs.length; h++) { try { hs[h]((m.payload && m.payload.data) || {}, m); } catch (e) {} }
      return;
    }
    if (m.type === 'snapshot.request') { reportSnapshot(); return; }
    if (m.type === 'snapshot.report' && ROLE === 'hub') {
      put(K_STATE + m.from, m.payload || {});
      ledger('state', m, '收到分析快照');
      return;
    }
    if (m.type === 'settings.sync') { applySettings(m.payload || {}, false); return; }
    if (m.type === 'ready' || m.type === 'heartbeat' || m.type === 'bye') {
      if (ROLE === 'hub') refreshRegistry();
      return;
    }
  }

  /* ------------------------------------------------------- 在线 / 快照 */
  function beat() {
    put(K_PRESENCE + SELF, {
      id: SELF, role: ROLE, version: VERSION, at: Date.now(),
      caps: { provides: capabilities.provides, consumes: capabilities.consumes }
    });
  }
  function refreshRegistry() {
    if (ROLE !== 'hub') return;
    var nodes = {}, now = Date.now();
    for (var i = 0; i < PEERS.length; i++) {
      var p = get(K_PRESENCE + PEERS[i], null);
      nodes[PEERS[i]] = {
        id: PEERS[i], name: NAMES[PEERS[i]] || PEERS[i],
        online: !!p && (now - (p.at || 0) < PRESENCE_TTL),
        role: p ? p.role : (PEERS[i] === HUB ? 'hub' : 'child'),
        version: p ? p.version : '', at: p ? p.at : 0,
        provides: p && p.caps ? p.caps.provides : []
      };
    }
    var reg = { at: now, topology: 'star-relay', relay: HUB, nodes: nodes };
    state.registry = reg;
    put(K_REGISTRY, reg);
    return reg;
  }
  function readRegistry() {
    var r = get(K_REGISTRY, null);
    state.registry = r;
    return r;
  }
  function collectSnapshot() {
    var items = {}, keys = 0, bytes = 0, s = ls();
    try {
      for (var i = 0; i < s.length; i++) {
        var k = s.key(i);
        if (!k || !ownKey(k)) continue;
        var v = s.getItem(k) || '';
        items[k] = v; keys++; bytes += v.length;
        if (keys >= MAX_SNAP_KEYS || bytes >= MAX_SNAP_BYTES) break;
      }
    } catch (e) {}
    return { id: SELF, at: Date.now(), version: VERSION, keys: keys, bytes: bytes, items: items };
  }
  function reportSnapshot() {
    var snap = collectSnapshot();
    put(K_STATE + SELF, snap);
    if (ROLE !== 'hub') send(HUB, 'snapshot.report', snap);
    else ledger('state', { from: SELF }, '中枢自身快照');
    return snap;
  }

  /* ------------------------------------------------------------ 共享设置 */
  function applySettings(s, persist) {
    var cur = get(K_SETTINGS, {}) || {};
    for (var k in s) if (Object.prototype.hasOwnProperty.call(s, k)) cur[k] = s[k];
    cur.at = Date.now();
    state.settings = cur;
    if (persist && ROLE === 'hub') put(K_SETTINGS, cur);
    try { if (uiSetTheme) uiSetTheme(cur.theme || ''); } catch (e) {}
    try { adapterOnSettings(cur); } catch (e) {}
    return cur;
  }
  function readSettings() { state.settings = get(K_SETTINGS, {}) || {}; return state.settings; }

  /* ---------------------------------------------------------- 内置动作 */
  function api(path, opts) {
    try {
      if (global.mn && typeof global.mn.api === 'function') return global.mn.api(path, opts);
    } catch (e) {}
    return global.Promise ? global.Promise.resolve({ error: { code: 'NO_MN', message: '当前不在 MN 面板内' } }) : null;
  }
  function aiRun(noteid, taskId, params) {
    try {
      if (global.mn && typeof global.mn.ai === 'function' && taskId) {
        return global.mn.ai(noteid, taskId, params || {});
      }
    } catch (e) {}
    return global.Promise ? global.Promise.resolve({ ok: false, error: { code: 'AI_UNAVAILABLE', message: 'MN 内置 AI 不可用，也未配置 AI 任务' } }) : null;
  }
  function cliAi(promptText, endpoint) {
    if (!endpoint || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(endpoint)) {
      return { ok: false, code: 'NO_ENDPOINT', message: '未配置本机 AI CLI 桥地址' };
    }
    if (typeof global.fetch !== 'function') return { ok: false, code: 'NO_FETCH', message: '面板不支持 fetch' };
    return global.fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: promptText, task: 'mesh', output: { reply: 'string' }, required: ['reply'] })
    }).then(function (r) { return r.json(); }).then(function (r) {
      return { ok: !!r.ok, text: r.text || '', error: r.error || null };
    });
  }
  function focusCard(p) {
    if (typeof p === 'string') p = { noteid: p };
    p = p || {};
    var id = String(p.noteid || p.id || p.cardNoteId || '').trim();
    if (!id) return { ok: false, code: 'NO_NOTEID', message: '缺少 noteid', note: '这条重点没有关联原卡' };
    var tid = String(p.topicid || '').trim();
    function call(t) {
      return api('/notes/' + encodeURIComponent(id) + '/focus',
        { method: 'POST', body: t ? { topicid: t } : {} });
    }
    function done(res, opened) {
      var err = res && res.error ? res.error : null;
      return {
        ok: !err, noteid: id, topicid: tid, openedSet: !!opened,
        error: err || null,
        note: err ? ('定位失败：' + (err.message || err.code || '未知错误'))
          : '定位请求已发出；MN 切界面是异步的，请切到脑图/文档查看'
      };
    }
    var r = call(tid);
    if (!r || typeof r.then !== 'function') {
      return { ok: false, code: 'NO_API', message: '无法调用 /notes/{id}/focus' };
    }
    return r.then(function (res) {
      if (!(res && res.error) || !tid) return done(res, false);
      /* 卡片属于别的学习集：先打开学习集，再重发定位 */
      var o = api('/study-sets/' + encodeURIComponent(tid) + '/open', { method: 'POST', body: {} });
      if (!o || typeof o.then !== 'function') return done(res, false);
      return o.then(function () { return call(tid); })
        .then(function (r2) { return done(r2, true); })
        .catch(function () { return done(res, false); });
    }).catch(function (e) {
      return { ok: false, code: 'FOCUS_ERROR', noteid: id, error: String(e && e.message || e), note: '定位请求异常' };
    });
  }
  function registerBuiltins() {
    actions['ping'] = function () { return { pong: true, id: SELF, at: Date.now(), version: VERSION }; };
    actions['caps.get'] = function () { return { id: SELF, role: ROLE, version: VERSION, caps: capabilities }; };
    actions['stats.get'] = function () {
      return {
        id: SELF, sent: state.sent, recv: state.recv,
        relayed: ROLE === 'hub' ? state.relayed : undefined,
        dropped: state.dropped, acked: state.acked, retried: state.retried,
        failed: state.failed, expired: state.expired,
        lateReplyCount: state.lateReplies.length,
        relay: bus.relayStatus(), registry: readRegistry(),
        states: readStates(), settings: readSettings()
      };
    };
    actions['snapshot.get'] = function () { return reportSnapshot(); };
    actions['settings.get'] = function () { return readSettings(); };
    actions['settings.set'] = function (p) {
      if (ROLE !== 'hub') return { ok: false, code: 'HUB_ONLY', message: '共享设置由中枢下发' };
      var s = applySettings(p || {}, true);
      broadcast('settings.sync', s);
      return { ok: true, settings: s };
    };
    actions['state.get'] = function (p) {
      var id = (p && p.id) || SELF;
      return get(K_STATE + id, null) || { id: id, keys: 0, items: {} };
    };
    actions['focus.card'] = focusCard;
    actions['ai.run'] = function (p) {
      p = p || {};
      if (p.endpoint) return cliAi(p.prompt || p.text || '', p.endpoint);
      return aiRun(p.noteid || '', p.taskId, p.params || {});
    };
    actions['mesh.relay.status'] = function () {
      return { relay: ROLE === 'hub' ? HUB : null, topology: 'star-relay', peers: PEERS, protocol: PROTO };
    };
    actions['mesh.echo'] = function (p) { return { echo: p, from: SELF, at: Date.now() }; };
    actions['task.assign'] = function (p) {
      var result = applySettings(p || {}, ROLE === 'hub');
      publish('hub.taskAssigned', result);
      return { ok: true, applied: result, id: SELF };
    };
    actions['link.addWord'] = function (p) { return { ok: false, code: 'NOT_SUPPORTED', message: SELF + ' 不接收生词' }; };
    actions['link.mastery'] = function (p) { return { ok: false, code: 'NOT_SUPPORTED', message: SELF + ' 不接收掌握度' }; };
    actions['link.reportMastery'] = function () { return { ok: false, code: 'NOT_SUPPORTED', message: SELF + ' 没有词库' }; };
  }
  function readStates() {
    var out = {};
    for (var i = 0; i < PEERS.length; i++) out[PEERS[i]] = get(K_STATE + PEERS[i], null);
    return out;
  }

  /* --------------------------------------------- 三个插件各自的联动适配 */
  var adapterOnSettings = function () {};

  function linkLog(entry) {
    var l = get(K_LINK + SELF, []);
    if (!Array.isArray(l)) l = [];
    l.unshift(entry);
    if (l.length > 40) l.length = 40;
    put(K_LINK + SELF, l);
  }

  function setupQuizAdapter() {
    capabilities.provides = ['quiz.wrongbook', 'quiz.grade', 'quiz.ai', 'quiz.focus', 'quiz.mastery',
      'quiz.recite.cards', 'quiz.highlights', 'quiz.recite.mastery'];
    capabilities.consumes = ['link.mastery', 'task.assign', 'settings.sync', 'focus.card', 'ai.run', 'snapshot.request'];
    actions['quiz.wrongbook.get'] = function () {
      var s = get('com.allen.quiz.kpCardMap.v1', {}) || {};
      return { keys: Object.keys(s).length, sample: Object.keys(s).slice(0, 10) };
    };
    actions['quiz.wrongbook.sendWord'] = function (p) {
      var word = String((p && p.word) || '').trim().slice(0, 80);
      if (!word) return { ok: false, code: 'NO_WORD', message: '没有填生词' };
      var sentence = String((p && p.sentence) || '').slice(0, 300);
      var r = request('vocab.recite', 'link.addWord', {
        word: word, sentence: sentence, source: '刷题 · 错题联动', noteid: (p && p.noteid) || ''
      }, 10000);
      if (!r || typeof r.then !== 'function') return { ok: false, code: 'NO_PROMISE', message: '面板不支持 Promise' };
      return r.then(function (v) {
        linkLog({ at: Date.now(), dir: 'out', word: word, to: 'vocab.recite', result: v });
        publish('quiz.wrongWordSent', { word: word, result: v });
        return v;
      });
    };
    actions['link.mastery'] = function (p) {
      var word = String((p && p.word) || '').trim();
      if (!word) return { ok: false, code: 'NO_WORD' };
      var m = get('mn.quiz.mesh.v1', {}) || {};
      if (!Array.isArray(m.mastery)) m.mastery = [];
      m.mastery.unshift({ word: word, mastery: (p && p.mastery) || '', at: Date.now() });
      if (m.mastery.length > 60) m.mastery.length = 60;
      put('mn.quiz.mesh.v1', m);
      linkLog({ at: Date.now(), dir: 'in', word: word, from: (p && p.from) || '', mastery: p && p.mastery });
      publish('quiz.masteryUpdated', { word: word, mastery: p && p.mastery });
      return { ok: true, word: word };
    };
    adapterOnSettings = function (s) {
      if (!s.applyBusinessKeys) return;
      if (typeof s.dailyGoal === 'number' && ownKey('mn.quiz.general.v1')) {
        var g = get('mn.quiz.general.v1', {}) || {};
        g.dailyGoal = Math.max(1, Math.min(999, Math.round(s.dailyGoal)));
        put('mn.quiz.general.v1', g);
      }
    };
  }

  function setupVocabAdapter() {
    capabilities.provides = ['vocab.wordbank', 'vocab.mastery', 'vocab.ai', 'vocab.focus',
      'recite.cards', 'recite.mastery', 'recite.stats'];
    capabilities.consumes = ['link.addWord', 'task.assign', 'settings.sync', 'focus.card', 'ai.run', 'snapshot.request'];
    var WB = 'vocab.recite.reading.wordbank';
    actions['link.addWord'] = function (p) {
      var word = String((p && p.word) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!word) return { ok: false, code: 'NO_WORD', message: '没有填生词' };
      var list = get(WB, []);
      if (!Array.isArray(list)) list = [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && String(list[i].word).toLowerCase() === word.toLowerCase()) {
          return { ok: true, added: false, duplicate: true, word: word, total: list.length };
        }
      }
      list.unshift({
        id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
        word: word,
        sentence: String((p && p.sentence) || '').replace(/\s+/g, ' ').trim().slice(0, 300),
        source: String((p && p.source) || '插件互联').slice(0, 120),
        createdAt: Date.now(),
        noteid: (p && p.noteid) || undefined
      });
      if (list.length > 400) list.length = 400;
      put(WB, list);
      linkLog({ at: Date.now(), dir: 'in', word: word, from: (p && p.source) || '' });
      publish('vocab.wordAdded', { word: word, total: list.length });
      return { ok: true, added: true, word: word, total: list.length };
    };
    actions['link.reportMastery'] = function () {
      var list = get(WB, []);
      if (!Array.isArray(list)) list = [];
      var out = [], due = 0;
      for (var i = 0; i < list.length; i++) {
        var w = list[i] || {}, srs = w.srs || null;
        var stage = srs ? (Number(srs.lapses) >= 2 ? 'lapsed' : Number(srs.reps) >= 3 ? 'solid' : 'learning') : 'fresh';
        if (srs && Number(srs.due) && Number(srs.due) <= Date.now()) due++;
        out.push({ word: w.word, stage: stage, reps: srs ? Number(srs.reps) || 0 : 0 });
      }
      return { ok: true, total: list.length, due: due, words: out.slice(0, 60) };
    };
    actions['vocab.wordbank.get'] = function () {
      var l = get(WB, []); return Array.isArray(l) ? { total: l.length, words: l.slice(0, 30) } : { total: 0, words: [] };
    };
    actions['vocab.sendMastery'] = function (p) {
      var r = request('com.allen.quiz', 'link.mastery', {
        word: (p && p.word) || '', mastery: (p && p.mastery) || ''
      }, 10000);
      if (!r || typeof r.then !== 'function') return { ok: false, code: 'NO_PROMISE' };
      return r.then(function (v) {
        linkLog({ at: Date.now(), dir: 'out', word: (p && p.word) || '', to: 'com.allen.quiz', result: v });
        return v;
      });
    };
    adapterOnSettings = function (s) {
      if (!s.applyBusinessKeys || !ownKey('vocab.recite.mesh.settings')) return;
      put('vocab.recite.mesh.settings', {
        theme: s.theme || '', display: s.display || 'both', language: s.language || '', at: Date.now()
      });
    };
  }

  function setupHubAdapter() {
    capabilities.provides = ['mesh.relay', 'mesh.registry', 'stats.get', 'task.assign', 'settings.sync', 'hub.ai',
      'recite.dashboard'];
    capabilities.consumes = ['snapshot.report', 'event', 'request', 'ready', 'heartbeat'];
    actions['mesh.registry'] = function () { return refreshRegistry(); };
    actions['task.dispatch'] = function (p) {
      var s = applySettings(p || {}, true);
      broadcast('settings.sync', s);
      broadcast('task.assign', p || {});
      for (var i = 0; i < PEERS.length; i++) {
        if (PEERS[i] !== HUB) send(PEERS[i], 'request', { action: 'task.assign', params: p || {} }, { action: 'task.assign' });
      }
      ledger('dispatch', { from: HUB, to: '*' }, '统一下发任务 / 设置');
      return { ok: true, settings: s, targets: PEERS.length - 1 };
    };
    actions['ai.delegate'] = function (p) {
      var to = (p && p.to) || 'com.allen.quiz';
      if (!isPeer(to) || to === HUB) return { ok: false, code: 'BAD_TARGET' };
      return request(to, 'ai.run', (p && p.params) || {}, 30000);
    };
    adapterOnSettings = function () {};
    /* 中枢订阅两个子插件的事件，写进台账并转发广播，形成完整闭环 */
    eventHandlers['quiz.wrongWordSent'] = function (d) { ledger('event', { from: 'com.allen.quiz' }, '错题生词已送词库：' + (d && d.word)); };
    eventHandlers['vocab.wordAdded'] = function (d) { ledger('event', { from: 'vocab.recite' }, '词库新增：' + (d && d.word)); };
    eventHandlers['quiz.masteryUpdated'] = function (d) { ledger('event', { from: 'com.allen.quiz' }, '掌握度回写：' + (d && d.word)); };
  }

  function setupAdapters() {
    if (SELF === 'com.allen.quiz') setupQuizAdapter();
    else if (SELF === 'vocab.recite') setupVocabAdapter();
    else if (SELF === HUB) setupHubAdapter();
  }

  /* ------------------------------------- v1 旧星型通道兼容（仅子插件） */
  var V1 = 'studyhub.bus.' + SELF + '.';
  function v1Get(k, d) { var r = rawGet(k); if (r === null) return d; try { return JSON.parse(r); } catch (e) { return d; } }
  function v1Put(k, v) { return rawSet(k, JSON.stringify(v)); }
  function v1Out(type, payload) {
    var q = v1Get(V1 + 'outbox.v1', []);
    if (!Array.isArray(q)) q = [];
    q.push({
      v: 1, id: SELF + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
      from: SELF, to: HUB, type: type, ts: nowISO(), payload: payload || {}
    });
    if (q.length > 24) q = q.slice(-24);
    v1Put(V1 + 'outbox.v1', q);
  }
  function v1Writeback(m) {
    var p = m.payload || {}, items = (p.items && typeof p.items === 'object') ? p.items : {};
    var written = 0, blocked = 0, failed = 0;
    for (var k in items) {
      if (!Object.prototype.hasOwnProperty.call(items, k)) continue;
      if (!ownKey(k) || typeof items[k] !== 'string') { blocked++; continue; }
      if (rawSet(k, items[k])) written++; else failed++;
    }
    v1Out('writeback.result', { 'for': m.id, written: written, blocked: blocked, failed: failed });
  }
  function v1Poll() {
    var q = v1Get(V1 + 'inbox.v1', []);
    if (!Array.isArray(q) || !q.length) return;
    for (var i = 0; i < q.length; i++) {
      var m = q[i];
      if (!m || m.v !== 1 || m.to !== SELF || m.from !== HUB || !m.type) continue;
      if (!m.id || seenV1[m.id]) continue;
      seenV1[m.id] = 1;
      if (m.type === 'ping') v1Out('pong', { echo: m.id, version: VERSION });
      else if (m.type === 'request.snapshot') v1Out('analysis.snapshot', collectSnapshot());
      else if (m.type === 'config.display') {
        v1Put(V1 + 'config.v1', { display: (m.payload && m.payload.display) || 'both', at: nowISO() });
        v1Out('ack', { 'for': m.id });
      } else if (m.type === 'writeback.apply') v1Writeback(m);
      else v1Out('ack', { 'for': m.id, unknown: true });
    }
  }
  function v1Heartbeat() { v1Out('heartbeat', { keys: collectSnapshot().keys, at: Date.now() }); }
  function v1Boot() {
    if (ROLE === 'hub') return;
    try {
      v1Out('ready', { version: VERSION, prefixes: PREFIXES });
      v1Out('analysis.snapshot', collectSnapshot());
      v1Poll();
      global.setInterval(v1Poll, 2500);
      global.setInterval(v1Heartbeat, 20000);
    } catch (e) {}
  }

  /* --------------------------------------------------------------- UI */
  var uiHost = null, uiRoot = null, uiSetTheme = null;

  function installUI() {
    var doc = global.document;
    if (!doc || !doc.createElement || !doc.body) return;
    var host = doc.createElement('div');
    if (!host.attachShadow) return;                 /* 老 WebView 直接不装 UI，总线照常工作 */
    host.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483000;' +
      'font-family:-apple-system,"PingFang SC",sans-serif;';
    try { doc.body.appendChild(host); } catch (e) { return; }
    uiHost = host;
    uiRoot = host.attachShadow({ mode: 'open' });
    uiRoot.innerHTML = uiHTML();
    uiSetTheme = function (t) {
      if (!uiHost) return;
      uiHost.setAttribute('data-theme', t === 'dark' || t === 'light' ? t : 'auto');
    };
    var mnTheme = (global.mn && global.mn.theme) || '';
    uiSetTheme(mnTheme || 'light');
    bindUI();
    renderUI();
  }

  function uiHTML() {
    var name = NAMES[SELF] || SELF;
    return '<style>' +
      ':host{all:initial}' +
      '.wrap{font:13px/1.5 -apple-system,"PingFang SC",sans-serif;color:var(--tx)}' +
      '.wrap{--bg:#fff;--tx:#1c2027;--sub:#6b7280;--line:#e5e7eb;--card:#f7f8fa;--accent:#2f6fd0;--ok:#17845a;--warn:#c47b12}' +
      ':host([data-theme="dark"]) .wrap{--bg:#1c2028;--tx:#eef1f5;--sub:#9aa4b2;--line:#333a46;--card:#242a34;--accent:#7fa8f5;--ok:#6bd0a4;--warn:#e5b567}' +
      '.pill{display:flex;align-items:center;gap:7px;background:var(--bg);color:var(--tx);border:1px solid var(--line);' +
      'border-radius:999px;padding:7px 12px;box-shadow:0 4px 18px rgba(0,0,0,.14);cursor:pointer;font-size:12px;font-weight:600;user-select:none}' +
      '.pill:hover{border-color:var(--accent)}.dot{width:7px;height:7px;border-radius:50%;background:var(--ok)}' +
      '.badge{background:var(--accent);color:#fff;border-radius:999px;padding:0 6px;font-size:11px;line-height:17px}' +
      '.panel{display:none;position:absolute;right:0;bottom:44px;width:330px;max-height:min(560px,72vh);overflow:auto;' +
      'background:var(--bg);border:1px solid var(--line);border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.22);padding:14px}' +
      '.panel.open{display:block}' +
      'h3{margin:0 0 3px;font-size:14px;font-weight:700}p{margin:0 0 10px;color:var(--sub);font-size:11px}' +
      '.topo{display:flex;justify-content:space-between;align-items:center;gap:4px;background:var(--card);border-radius:10px;padding:10px;margin-bottom:10px}' +
      '.node{flex:1;text-align:center;font-size:10px;font-weight:600;line-height:1.3}.node small{display:block;color:var(--sub);font-weight:400;font-size:9px}' +
      '.node i{display:block;width:8px;height:8px;border-radius:50%;background:var(--line);margin:0 auto 4px}' +
      '.node.on i{background:var(--ok)}.node.me{color:var(--accent)}' +
      '.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:10px}' +
      '.stat{background:var(--card);border-radius:8px;padding:7px 4px;text-align:center}.stat b{display:block;font-size:15px}.stat span{font-size:9px;color:var(--sub)}' +
      '.row{display:flex;gap:5px;margin-bottom:6px;flex-wrap:wrap}' +
      'button{flex:1;min-width:88px;background:var(--card);color:var(--tx);border:1px solid var(--line);border-radius:7px;' +
      'padding:6px 7px;font-size:11px;cursor:pointer;font-family:inherit}button:hover{border-color:var(--accent);color:var(--accent)}' +
      'button.primary{background:var(--accent);color:#fff;border-color:var(--accent)}' +
      'input{width:100%;box-sizing:border-box;background:var(--card);color:var(--tx);border:1px solid var(--line);' +
      'border-radius:7px;padding:6px 8px;font-size:11px;font-family:inherit;margin-bottom:6px}' +
      '.log{border-top:1px solid var(--line);margin-top:9px;padding-top:8px;max-height:150px;overflow:auto}' +
      '.line{font-size:10px;color:var(--sub);padding:2px 0;border-bottom:1px dashed var(--line);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.line b{color:var(--tx);font-weight:600}.line em{font-style:normal;color:var(--accent)}' +
      '.tip{margin-top:8px;color:var(--sub);font-size:10px;line-height:1.45}' +
      '</style>' +
      '<div class="wrap"><div class="panel" id="p">' +
      '<h3>⇄ 互联总线 · ' + esc(name) + '</h3>' +
      '<p>星型中继 · 中枢转发 · v2 · ACK 确认 · 有限次补投</p>' +
      '<div class="topo" id="topo"></div>' +
      '<div class="stats" id="stats"></div>' +
      '<div class="row" id="acts"></div>' +
      '<input id="word" placeholder="生词 / 参数（留空时用演示值）" />' +
      '<div class="row" id="acts2"></div>' +
      '<div class="log" id="log"></div>' +
      '<div class="tip">三个插件面板都打开后总线自动握手。中枢是唯一转发节点，' +
      '<b>中枢面板需保持打开</b>；短暂关闭时消息留在 outbox，重新打开后 30 分钟内补投。' +
      'AI CLI 桥可在插件设置里填 <code>http://127.0.0.1:8787/run</code> 后使用（默认关闭，不发外部请求）。</div>' +
      '</div><button class="pill" id="btn"><span class="dot"></span>互联总线 <span class="badge" id="n">0/3</span></button></div>';
  }

  function uiEl(id) { return uiRoot ? uiRoot.querySelector('#' + id) : null; }
  function bindUI() {
    var btn = uiEl('btn');
    if (btn) btn.onclick = function () { var p = uiEl('p'); if (p) { p.classList.toggle('open'); renderUI(); } };
    var acts = uiEl('acts'), acts2 = uiEl('acts2');
    if (!acts || !acts2) return;
    var defs = uiActions();
    for (var i = 0; i < defs.length; i++) {
      (function (d) {
        var b = global.document.createElement('button');
        b.textContent = d.label;
        if (d.primary) b.className = 'primary';
        b.onclick = function () {
          try { d.run(uiEl('word') ? uiEl('word').value : ''); } catch (e) { logLine('error', null, String(e.message || e)); }
          global.setTimeout(renderUI, 250);
        };
        (d.slot === 2 ? acts2 : acts).appendChild(b);
      })(defs[i]);
    }
  }
  function uiActions() {
    var defs = [
      { label: '刷新握手', primary: true, run: function () { beat(); send(HUB, 'ready', { version: VERSION, caps: capabilities }); refreshRegistry(); tick(); } },
      { label: '请求三插件快照', run: function () { broadcast('snapshot.request', {}); reportSnapshot(); } },
      { label: '广播测试消息', run: function () { publish('mesh.test', { from: SELF, at: Date.now() }); } }
    ];
    if (SELF === 'com.allen.quiz') {
      defs.push({ label: '错题生词 → 背诵', slot: 2, run: function (w) {
        if (typeof actRequest === 'function') actRequest('vocab.recite', 'link.addWord', {
          word: w || 'photosynthesis', sentence: '来自刷题错题联动', source: '刷题 · 错题联动'
        });
      }});
      defs.push({ label: '请求词库掌握度', slot: 2, run: function () {
        if (typeof actRequest === 'function') actRequest('vocab.recite', 'link.reportMastery', {});
      }});
    } else if (SELF === 'vocab.recite') {
      defs.push({ label: '回传掌握度 → 刷题', slot: 2, run: function (w) {
        if (typeof actRequest === 'function') actRequest('com.allen.quiz', 'link.mastery', { word: w || 'photosynthesis', mastery: '熟悉' });
      }});
      defs.push({ label: '查看词库', slot: 2, run: function () {
        if (typeof actRequest === 'function') actRequest('vocab.recite', 'vocab.wordbank.get', {});
      }});
    } else {
      defs.push({ label: '下发任务 / 设置', slot: 2, run: function (w) {
        var goal = Number(w);
        if (typeof actRequest === 'function') actRequest(HUB, 'task.dispatch', {
          dailyGoal: isFinite(goal) && goal > 0 ? goal : 20, theme: '', display: 'both', applyBusinessKeys: true
        });
      }});
      defs.push({ label: '统一统计', slot: 2, run: function () {
        if (typeof actRequest === 'function') actRequest(HUB, 'stats.get', {});
      }});
    }
    defs.push({ label: '定位当前卡', slot: 2, run: function () {
      var r = api('/context', {});
      if (r && typeof r.then === 'function') r.then(function (c) {
        var id = c && (c.noteid || (c.focus && c.focus.noteid) || (c.state && c.state.noteid));
        if (!id) { logLine('info', null, '未读到当前卡片，未发起定位'); return; }
        publish('card.focus', { noteid: id, from: SELF });
        for (var i = 0; i < PEERS.length; i++) if (PEERS[i] !== SELF) send(PEERS[i], 'request', { action: 'focus.card', params: { noteid: id } }, { action: 'focus.card' });
      });
    }});
    return defs;
  }
  function actRequest(to, action, params) {
    var r = request(to, action, params, 12000);
    if (!r || typeof r.then !== 'function') { logLine('info', null, '面板不支持 Promise'); return; }
    r.then(function (v) { logLine('result', { from: to, action: action }, JSON.stringify(v).slice(0, 180)); renderUI(); },
      function (e) { logLine('error', { from: to, action: action }, JSON.stringify(e).slice(0, 180)); renderUI(); });
  }
  function renderUI() {
    if (!uiRoot) return;
    var reg = readRegistry(), nodes = (reg && reg.nodes) || {};
    var topo = '', online = 0;
    for (var i = 0; i < PEERS.length; i++) {
      var id = PEERS[i], n = nodes[id] || {};
      var on = !!n.online;
      if (on) online++;
      topo += '<div class="node ' + (on ? 'on' : '') + ' ' + (id === SELF ? 'me' : '') + '">' +
        '<i></i>' + esc(NAMES[id] || id) + '<small>' + (id === HUB ? '中继' : '子插件') + (on ? ' · 在线' : ' · 离线') + '</small></div>';
      if (i < PEERS.length - 1) topo += '<span style="color:var(--sub);font-size:13px">⇄</span>';
    }
    var t = uiEl('topo'); if (t) t.innerHTML = topo;
    var n = uiEl('n'); if (n) n.textContent = online + '/3';
    var s = uiEl('stats');
    if (s) s.innerHTML =
      '<div class="stat"><b>' + state.sent + '</b><span>发送</span></div>' +
      '<div class="stat"><b>' + state.recv + '</b><span>接收</span></div>' +
      '<div class="stat"><b>' + state.relayed + '</b><span>中继</span></div>' +
      '<div class="stat"><b>' + state.dropped + '</b><span>丢弃</span></div>';
    var l = uiEl('log');
    if (l) {
      var h = '';
      for (var j = 0; j < Math.min(state.log.length, 14); j++) {
        var e = state.log[j];
        h += '<div class="line"><b>' + esc(e.dir) + '</b> <em>' + esc((e.from || '') + '→' + (e.to || '')) + '</em> ' +
          esc(e.type || e.action || e.note || '') + (e.note ? ' · ' + esc(e.note.slice(0, 70)) : '') + '</div>';
      }
      l.innerHTML = h || '<div class="line">暂无消息</div>';
    }
  }

  /* ------------------------------------------------------------- 生命周期 */
  function pruneStale() {
    var cut = Date.now() - 24 * 3600 * 1000;
    var ks = keysWith(ROOT);
    for (var i = 0; i < ks.length; i++) {
      var k = ks[i];
      if (k.indexOf(ROOT + 'seen.') !== 0 && k.indexOf(ROOT + 'in.') !== 0 &&
          k.indexOf(ROOT + 'out.') !== 0 && k.indexOf(K_ACK) !== 0 &&
          k.indexOf(K_PROC) !== 0) continue;
      var o = get(k, null);
      var at = o && (o.ts || o.at) || 0;
      if (at && at < cut) rawDel(k);
    }
  }

  var lastRenderAt = 0, lastRegistryAt = 0, tickTimer = null;
  function scheduleTick() {
    if (tickTimer) return;
    try { tickTimer = global.setTimeout(function () { tickTimer = null; tick(); }, 30); }
    catch (e) { tickTimer = null; tick(); }
  }
  /* 一次全量扫描按前缀分组，替代原先每轮 2 遍 localStorage.key() 遍历 */
  function scanGroups() {
    var a = allKeys(), g = { out: [], in: [], ack: [] };
    for (var i = 0; i < a.length; i++) {
      var k = a[i];
      if (k.indexOf(ROOT + 'out.') === 0) g.out.push(k);
      else if (k.indexOf(ROOT + 'in.' + SELF + '.') === 0) g.in.push(k);
      else if (k.indexOf(K_ACK) === 0) g.ack.push(k);
    }
    return g;
  }
  function tick() {
    var g = scanGroups(), touched = [];
    try { if (ROLE === 'hub') touched = relayTick(g.out) || []; } catch (e) {}
    /* 合并本轮新写入的 inbox，保证「一次扫描」不牺牲本轮处理时效 */
    try { pollInbox(g.in.concat(touched)); } catch (e) {}
    try { sweepPending(); } catch (e) {}
    try { if (ROLE === 'hub') sweepAcks(g.ack); } catch (e) {}
    var n = Date.now();
    try {
      if (n - lastRegistryAt >= 3000) {           /* 注册表不再每 tick 重算 */
        if (ROLE === 'hub') refreshRegistry(); else readRegistry();
        lastRegistryAt = n;
      }
    } catch (e) {}
    try { if (n - lastRenderAt >= 500) { renderUI(); lastRenderAt = n; } } catch (e) {}
  }
  function boot() {
    if (booted) return;
    booted = true;
    try {
      pruneStale();
      registerBuiltins();
      setupAdapters();
      readSettings();
      if (typeof global.BroadcastChannel === 'function') {
        try {
          bc = new global.BroadcastChannel('mnhub-mesh-v2');
          bc.onmessage = function (e) {
            var d = e && e.data;
            if (!d || d.p !== PROTO) return;
            if (d.from && d.from === SELF) return;                     /* 不响应自己的唤醒 */
            if (d.to && d.to !== '*' && d.to !== SELF) return;          /* 不响应发给别人的唤醒 */
            if (d.at && Date.now() - d.at > 5000) return;               /* 丢弃陈旧唤醒 */
            scheduleTick();                                             /* 30ms 防抖合并 */
          };
        } catch (e) { bc = null; }
      }
      try {
        global.addEventListener('storage', function (e) {
          if (e && e.key && e.key.indexOf(ROOT) === 0) scheduleTick();
        });
      } catch (e) {}
      try {
        var d = global.document;
        if (d) d.addEventListener('visibilitychange', function () { if (!d.hidden) tick(); });
      } catch (e) {}
      beat();
      refreshRegistry();
      send(HUB, 'ready', { version: VERSION, caps: capabilities, role: ROLE });
      reportSnapshot();
      installUI();
      v1Boot();
      tick();
      global.setInterval(beat, 8000);
      global.setInterval(tick, ROLE === 'hub' ? 700 : 1100);
      global.setInterval(pruneStale, 300000);      /* 运行期定期清理，不再只在 boot 清理一次 */
      /* v1Boot() 已注册 2500ms 的 v1Poll；原先这里重复注册了一次，已移除 */
      try {
        global.addEventListener('beforeunload', function () { send(HUB, 'bye', {}); });
      } catch (e) {}
    } catch (e) { /* 总线整体失效时宿主插件完全不受影响 */ }
  }

  /* 注册表里发现的新插件自动成为可通信对象，后续插件无需改白名单 */
  function addPeer(id) {
    if (!id || typeof id !== 'string') return false;
    var s = String(id).trim();
    if (!s || PEERS.indexOf(s) >= 0) return false;
    PEERS.push(s);
    return true;
  }

  /* ------------------------------------------------------------- 公开 API */
  var bus = {
    id: SELF, role: ROLE, version: VERSION, protocol: PROTO, peers: PEERS,
    send: send, publish: publish, broadcast: broadcast, request: request,
    addPeer: addPeer,
    on: function (type, fn) { (listeners[type] = listeners[type] || []).push(fn); return bus; },
    onEvent: function (topic, fn) { (eventHandlers[topic] = eventHandlers[topic] || []).push(fn); return bus; },
    onMessage: function (fn) { messageHandlers.push(fn); return bus; },
    action: function (name, fn) { actions[name] = fn; return bus; },
    get state() { return state; },
    settings: readSettings, registry: readRegistry, snapshot: reportSnapshot,
    collect: collectSnapshot, focusCard: focusCard, ai: aiRun, api: api,
    caps: capabilities,
    /* 第三阶段：投递状态可观测（outbox 明细 / 计数器 / 迟到应答） */
    relayStatus: function () {
      var ks = keysWith(ROOT + 'out.'), out = [];
      for (var i = 0; i < ks.length; i++) {
        var m = get(ks[i], null);
        if (!m) continue;
        var tg = targetsOf(m);
        out.push({
          id: m.id, from: m.from, to: m.to, type: m.type,
          status: m.status || 'pending', attempts: m.attempts || 0,
          nextAt: m.nextAt || 0, lastError: m.lastError || '',
          targets: tg, acked: countAcks(m, tg), ts: m.ts, ttl: m.ttl || DEFAULT_TTL
        });
      }
      return { role: ROLE, outbox: out, counters: {
        sent: state.sent, recv: state.recv, relayed: state.relayed,
        acked: state.acked, retried: state.retried, failed: state.failed,
        expired: state.expired, dropped: state.dropped
      } };
    },
    lateReplies: function () { return state.lateReplies.slice(); },
    /* 仅供离线测试驱动，面板运行不依赖 */
    _tick: tick, _relay: relayTick, _poll: pollInbox, _handle: handle,
    _v1Poll: v1Poll, _v1Boot: v1Boot, _actions: actions, _pending: pending,
    _ack: function (id, node, status, note) {
      var k = ackKey(id, node || SELF);
      if (status === null) { rawDel(k); return true; }
      return put(k, { at: Date.now(), by: node || SELF, id: id, status: status || 'ok', note: note || '' });
    },
    _stats: function () {
      return {
        sent: state.sent, recv: state.recv, relayed: state.relayed, dropped: state.dropped,
        acked: state.acked, retried: state.retried, failed: state.failed, expired: state.expired
      };
    }
  };
  global.MNMesh = bus;

  if (global.document && global.document.readyState === 'loading') {
    try { global.document.addEventListener('DOMContentLoaded', boot); } catch (e) { boot(); }
  } else boot();

})(typeof window !== 'undefined' ? window : this);
