/* =====================================================================
 * mn-api.js · 统一 MarginNote API 调用层（0.8.0 / coreVersion 3.0.0）
 * ---------------------------------------------------------------------
 * 唯一主源码：common/mn-api.js。三个插件共用同一份字节，构建期不注入身份。
 *
 * 依据官方开发文档（https://dev.marginnote.com.cn/zh/sdk.md、
 * /zh/data-interact.md、/api-reference/卡片与摘录/更新卡片插件字段.md）：
 *
 *   1. mn.api(path, opts) 等效 fetch('/bridge/v1'+path).then(r=>r.json())。
 *      调用失败时 Promise **不会 reject**，错误对象 {error:{code,message}}
 *      作为正常响应体返回，落在 resolve 里。因此 try/catch 捕不到 API 错误，
 *      必须显式检查 r.error。
 *   2. 写操作响应里的 persisted 布尔是「独立重新读取、核对一致之后才返回」，
 *      官方文档原话：「是判断写入成功的唯一依据」。无 error 但无 persisted
 *      （例如返回 {}）**不得**视为写入成功。
 *   3. 非 JSON 响应（/guide、/notes/{id}/render、媒体、bundle 文件）用 mn.api
 *      会在解析阶段抛 SyntaxError，必须改用 fetch 原语。
 *   4. 接口清单随 App 版本变化，运行期以 GET /capabilities 与 GET /guide 为准，
 *      调用写接口之前应先做能力检测；不在白名单的调用返回 403
 *      IN_PROCESS_NOT_ALLOWED。
 *   5. 面板内写操作的 addon 会被 MarginNote 改写为本面板 owner，
 *      confirm 由 MarginNote 补上，页面填的值不生效。但 Bridge 0.93 真机实测
 *      （2026-11-14，MarginNote 4 / 5.1.0）显示：外部 /notes/addon-values 的
 *      参数校验要求 body 必须带 addon（插件公开 ID）。为同时兼容「自动改写」
 *      与「不改写」两种运行路径，setAddonValues 支持显式传 opts.addon；被改写
 *      时值相同，不改变既有行为，也不会因缺失 addon 被 422 拒绝。
 *   6. mn.ai(noteid, taskId, params) 返回 {ok:true,text,json} 或
 *      {ok:false,error}；任务须在 template.json 的 aiTasks 中声明。
 *
 * 本模块提供的统一返回结构（所有方法一致）：
 *   { ok, data, error:{code,message}, persisted, verified, readBack,
 *     elapsed, degraded, capability }
 * 失败时保留完整错误信息，绝不静默吞掉，也绝不把未持久化显示为成功。
 * ===================================================================== */
(function (global) {
  'use strict';

  var VER = '3.0.0';
  var DEFAULT_TIMEOUT = 12000;
  var CAP_TTL = 5 * 60 * 1000;
  var NON_JSON = /^\/(guide|notes\/[^/]+\/render|documents\/[^/]+\/pages\/[^/]+\/content\/|bundles\/)/;

  function now() { return Date.now(); }
  function str(x) { return x == null ? '' : String(x); }
  function num(x, d) { var n = Number(x); return isFinite(n) ? n : (d || 0); }
  function P(v) { return global.Promise ? global.Promise.resolve(v) : { then: function (f) { return P(f(v)); }, catch: function () { return P(v); } }; }
  function obj(x) { return x && typeof x === 'object' ? x : {}; }

  var caps = { at: 0, data: null, ok: false, error: null };
  var audit = [];
  var AUDIT_MAX = 120;

  function record(entry) {
    audit.push(entry);
    if (audit.length > AUDIT_MAX) audit.shift();
    try {
      if (global.mn && typeof global.mn.log === 'function' && !entry.ok) {
        global.mn.log('[MNAPI]', entry.method, entry.path, entry.errorCode || '');
      }
    } catch (e) {}
    return entry;
  }

  function result(o) {
    return {
      ok: !!o.ok,
      data: o.data === undefined ? null : o.data,
      error: o.error || null,
      persisted: !!o.persisted,
      verified: !!o.verified,
      readBack: o.readBack === undefined ? null : o.readBack,
      elapsed: num(o.elapsed),
      degraded: !!o.degraded,
      capability: o.capability === undefined ? null : o.capability
    };
  }

  function errOf(r) {
    if (!r || typeof r !== 'object') return { code: 'NO_RESPONSE', message: 'MN Bridge 未返回响应' };
    var e = r.error || (r.data && r.data.error);
    if (e && typeof e === 'object') return { code: str(e.code || 'API_ERROR'), message: str(e.message || '接口返回错误') };
    if (r.ok === false) return { code: 'OK_FALSE', message: '接口返回 ok:false' };
    return null;
  }

  function withTimeout(promise, ms, label) {
    if (!global.Promise || typeof promise.then !== 'function') return P(result({ ok: false, error: { code: 'NO_PROMISE', message: '运行环境不支持 Promise' } }));
    if (!global.setTimeout || !global.clearTimeout) return promise;
    return new global.Promise(function (resolve) {
      var done = false;
      var timer = global.setTimeout(function () {
        if (done) return;
        done = true;
        resolve({ __timeout: true, label: label });
      }, ms);
      promise.then(function (v) {
        if (done) return;
        done = true; try { global.clearTimeout(timer); } catch (e) {}
        resolve(v);
      }, function (e) {
        if (done) return;
        done = true; try { global.clearTimeout(timer); } catch (e) {}
        resolve({ __reject: true, error: e });
      });
    });
  }

  function mn() { return global.mn || null; }

  /* ------------------------------------------------------------------
   * 能力检测：GET /capabilities（只读）。结果缓存 5 分钟。
   * 不可用时降级为「未知」而不是「全可用」，写操作在未知时仍会尝试，
   * 但会明确标记 capability:'unknown'，且成功与否只看 persisted。
   * ------------------------------------------------------------------ */
  function capabilities(force) {
    var m = mn();
    if (!force && caps.data && (now() - caps.at) < CAP_TTL) return P(result({ ok: caps.ok, data: caps.data, error: caps.error }));
    if (!m || typeof m.api !== 'function') {
      caps = { at: now(), data: null, ok: false, error: { code: 'MN_API_UNAVAILABLE', message: '当前上下文没有 mn.api（非 MarginNote 面板或 SDK 版本过低）' } };
      return P(result({ ok: false, error: caps.error, degraded: true }));
    }
    var t0 = now();
    return withTimeout(m.api('/capabilities'), 6000, 'capabilities').then(function (r) {
      var e = (r && r.__timeout) ? { code: 'TIMEOUT', message: '能力检测超时' } :
        (r && r.__reject) ? { code: 'REJECT', message: str(r.error && r.error.message || r.error || '能力检测异常') } : errOf(r);
      caps = { at: now(), data: e ? null : r, ok: !e, error: e };
      return record(result({ ok: !e, data: r, error: e, elapsed: now() - t0, degraded: !!e }));
    });
  }

  function hasCapability(path) {
    if (!caps.data) return 'unknown';
    var d = caps.data, list = d.routes || d.paths || d.capabilities || d.items;
    if (!list) return 'unknown';
    if (Array.isArray(list)) {
      for (var i = 0; i < list.length; i++) {
        var p = str(list[i].path || list[i].route || list[i]);
        if (p && (p === path || path.indexOf(p) === 0)) return true;
      }
      return false;
    }
    if (typeof list === 'object') return Object.prototype.hasOwnProperty.call(list, path) ? true : 'unknown';
    return 'unknown';
  }

  /* ------------------------------------------------------------------
   * 统一调用入口。method 由 opts.method 推导，区分只读 / 写入。
   * ------------------------------------------------------------------ */
  function call(path, opts) {
    opts = obj(opts);
    var t0 = now();
    var method = str(opts.method || 'GET').toUpperCase();
    /* /notes/batch-get 等查询接口用 POST 传 body，但语义是只读：
     * 由调用方显式声明 readOnly，避免被误判成写操作而强求 persisted。 */
    var isWrite = !opts.readOnly && method !== 'GET' && method !== 'HEAD';
    var timeout = num(opts.timeout, DEFAULT_TIMEOUT);
    var m = mn();

    if (!m || typeof m.api !== 'function') {
      return P(record(result({
        ok: false, error: { code: 'MN_API_UNAVAILABLE', message: 'mn.api 不可用' },
        elapsed: now() - t0, degraded: true, capability: 'unknown'
      })));
    }
    if (NON_JSON.test(path)) {
      return P(record(result({
        ok: false, error: { code: 'NON_JSON_RESPONSE', message: '该接口返回非 JSON，必须改用 fetchText/fetchBlob' },
        elapsed: now() - t0, capability: 'n/a'
      })));
    }

    var cap = hasCapability(path);
    var apiOpts = { method: method };
    if (opts.body !== undefined) apiOpts.body = opts.body;
    if (opts.headers) apiOpts.headers = opts.headers;

    var raw;
    try { raw = m.api(path, apiOpts); }
    catch (e) {
      return P(record(result({
        ok: false, error: { code: 'THROWN', message: str(e && e.message || e) },
        elapsed: now() - t0, capability: cap
      })));
    }

    return withTimeout(raw, timeout, path).then(function (r) {
      var base = { elapsed: now() - t0, capability: cap };
      if (r && r.__timeout) {
        return record(result(Object.assign({}, base, {
          error: { code: 'TIMEOUT', message: '调用 ' + path + ' 超时（' + timeout + 'ms）' }
        })));
      }
      if (r && r.__reject) {
        return record(result(Object.assign({}, base, {
          error: { code: 'REJECT', message: str(r.error && r.error.message || r.error || 'Promise rejected') }
        })));
      }
      var e = errOf(r);
      if (e) {
        return record(result(Object.assign({}, base, { error: e, data: r, degraded: e.code === 'IN_PROCESS_NOT_ALLOWED' })));
      }
      if (!isWrite) return record(result(Object.assign({}, base, { ok: true, data: r })));

      /* 写操作：persisted 是官方文档明确的唯一成功依据 */
      var persisted = !!(r && r.persisted === true);
      if (!persisted) {
        return record(result(Object.assign({}, base, {
          ok: false, data: r,
          error: { code: 'NOT_PERSISTED', message: '接口未返回 persisted:true，写入结果未确认，本机不视为成功' }
        })));
      }
      return record(result(Object.assign({}, base, { ok: true, data: r, persisted: true })));
    });
  }

  function read(path, opts) {
    var o = obj(opts); o.method = 'GET'; return call(path, o);
  }

  /* ------------------------------------------------------------------
   * 写入 + 独立回读验证。
   * write(path, {body, verify: function(readResult) -> bool|data, readPath, ...})
   * 只有 persisted:true 且（可选）回读验证通过才返回 ok:true。
   * ------------------------------------------------------------------ */
  function write(path, opts) {
    opts = obj(opts);
    opts.method = opts.method || 'POST';
    return call(path, opts).then(function (r) {
      if (!r.ok) return r;
      if (!opts.verify) return r;
      var rp = opts.readPath || null;
      var rd = rp ? read(rp, { timeout: opts.timeout }) : P(result({ ok: true, data: null, verified: true }));
      return rd.then(function (vr) {
        var checked;
        try { checked = opts.verify(vr, r); }
        catch (e) { checked = { ok: false, reason: str(e && e.message || e) }; }
        var pass = checked === true || (checked && checked.ok === true && checked.ok !== undefined && checked !== null)
          || (checked && typeof checked === 'object' && checked.ok !== false && checked.verified !== false);
        if (!pass) {
          return record(result({
            ok: false, data: r.data, persisted: true, verified: false,
            readBack: vr.data, elapsed: r.elapsed + (vr.elapsed || 0),
            error: { code: 'READBACK_MISMATCH', message: '写入已持久化，但独立回读验证未通过，结果标记为待确认' }
          }));
        }
        return result({ ok: true, data: r.data, persisted: true, verified: true,
          readBack: vr.data, elapsed: r.elapsed + (vr.elapsed || 0), capability: r.capability });
      });
    });
  }

  /* 官方标准写接口：/notes/addon-values。addon 由 MN 改写，此处不填。 */
  function setAddonValues(noteIds, values, opts) {
    opts = obj(opts);
    var ids = Array.isArray(noteIds) ? noteIds.slice(0, 200) : [str(noteIds)].filter(Boolean);
    var vals = obj(values);
    var keys = Object.keys(vals);
    if (!ids.length) return P(result({ ok: false, error: { code: 'BAD_ARGS', message: '缺少 noteIds' } }));
    if (!keys.length) return P(result({ ok: false, error: { code: 'BAD_ARGS', message: 'values 至少需要 1 个键（Bridge 0.93 实测：1~50 键）' } }));
    if (keys.length > 50) return P(result({ ok: false, error: { code: 'TOO_MANY_KEYS', message: '单次最多 50 个键' } }));
    var body = { noteIds: ids, values: vals, confirm: true };
    /* 真机契约：/notes/addon-values 要求 addon 为插件公开 ID。面板内若由 MN
     * 自动改写，传入同值不受影响；若未改写，则避免服务端 422 INVALID_INPUT。 */
    var addon = str(opts.addon || '');
    if (addon) body.addon = addon;
    return write('/notes/addon-values', {
      method: 'POST', body: body,
      timeout: opts.timeout, verify: opts.verify, readPath: opts.readPath
    });
  }

  function batchGet(noteIds, opts) {
    opts = obj(opts);
    return call('/notes/batch-get', {
      method: 'POST', readOnly: true,
      body: { noteIds: noteIds, addons: opts.addons || ['*'] }, timeout: opts.timeout
    });
  }

  /* 非 JSON 接口：用 fetch 原语读取文本 / 二进制 */
  function fetchText(path, opts) {
    opts = obj(opts);
    var t0 = now();
    if (typeof global.fetch !== 'function') {
      return P(result({ ok: false, error: { code: 'FETCH_UNAVAILABLE', message: '无 fetch' } }));
    }
    try {
      return global.fetch('/bridge/v1' + path, { method: 'GET' }).then(function (r) {
        return r.text();
      }).then(function (t) {
        return result({ ok: true, data: t, elapsed: now() - t0 });
      }).catch(function (e) {
        return result({ ok: false, error: { code: 'FETCH_FAILED', message: str(e && e.message || e) }, elapsed: now() - t0 });
      });
    } catch (e) {
      return P(result({ ok: false, error: { code: 'THROWN', message: str(e && e.message || e) } }));
    }
  }

  /* 统一 AI 调用：明确区分「AI 判断成功」与「业务写入成功」由调用方负责 */
  function ai(noteid, taskId, params, opts) {
    opts = obj(opts);
    var m = mn(), t0 = now();
    if (!m || typeof m.ai !== 'function') {
      return P(result({ ok: false, degraded: true, error: { code: 'AI_UNAVAILABLE', message: 'mn.ai 不可用' } }));
    }
    var raw;
    try { raw = m.ai(noteid, taskId, params || {}); }
    catch (e) { return P(result({ ok: false, error: { code: 'THROWN', message: str(e && e.message || e) } })); }
    return withTimeout(raw, num(opts.timeout, 30000), 'ai:' + taskId).then(function (r) {
      if (r && r.__timeout) return result({ ok: false, error: { code: 'TIMEOUT', message: 'AI 调用超时' }, elapsed: now() - t0 });
      if (r && r.__reject) return result({ ok: false, error: { code: 'REJECT', message: 'AI 调用异常' }, elapsed: now() - t0 });
      if (!r || r.ok !== true) {
        var code = r && r.error ? (typeof r.error === 'string' ? r.error : str(r.error.code || 'AI_ERROR')) : 'AI_ERROR';
        return record(result({ ok: false, error: { code: str(code), message: 'AI 任务 ' + taskId + ' 失败：' + code }, elapsed: now() - t0 }));
      }
      return result({ ok: true, data: { json: obj(r.json), text: str(r.text) }, elapsed: now() - t0 });
    });
  }

  var api = {
    version: VER,
    call: call, read: read, write: write,
    setAddonValues: setAddonValues, batchGet: batchGet,
    capabilities: capabilities, hasCapability: hasCapability,
    fetchText: fetchText, ai: ai,
    audit: function () { return audit.slice(); },
    clearAudit: function () { audit = []; },
    /* 测试/诊断用：不强依赖真机 */
    _isWrite: function (m) { return str(m || 'GET').toUpperCase() !== 'GET'; },
    _errOf: errOf,
    _result: result
  };

  global.MNAPI = api;
  /* 启动能力检测（不阻塞，失败只记录，不影响离线能力） */
  try { capabilities(); } catch (e) {}
})(typeof window !== 'undefined' ? window : this);
