/* MNStore L2 Bridge · Stage 2A
 * Shadow-only adapter. Business authority remains localStorage (LS).
 * This module never migrates data, changes authority, commits a catalog head,
 * or removes legacy keys. It is intentionally not wired into business code.
 */
(function (global) {
  'use strict';
  var PREFIX = 'mnhub.store.v1.';
  var SHARED_LEGACY_KEYS = [
    'mnhub.mesh.v2.recite.catalog',
    'mnhub.mesh.v2.quiz.exercise.bank',
    'mnhub.mesh.v2.recite.wrong'
  ];
  var CATALOG_SHARD = /^mnhub\.mesh\.v2\.recite\.catalog\.shard\.\d+\.\d+$/;
  var MAX_JOURNAL_ROWS = 64;
  var MAX_JOURNAL_CHARS = 4096;
  var FLUSH_TIMEOUT_MS = 250;
  var reopenTask = null, flushTask = null, unbindLifecycle = null;
  var pendingLoaded = false, recoverTask = null, pendingTask = null;
  var initialOpen = null, pendingWriter = false;
  var STATES = ['INIT', 'BASELINED', 'BOOTING', 'HYDRATING', 'CONVERGING',
    'READY_LEGACY', 'RECOVERING', 'DEGRADED', 'FAILED', 'ROLLED_BACK'];
  var ALLOWED = {
    INIT: ['BASELINED', 'DEGRADED'], BASELINED: ['BOOTING', 'HYDRATING', 'RECOVERING', 'DEGRADED'],
    BOOTING: ['HYDRATING', 'DEGRADED'], HYDRATING: ['CONVERGING', 'RECOVERING', 'DEGRADED', 'FAILED'],
    CONVERGING: ['READY_LEGACY', 'RECOVERING', 'FAILED', 'DEGRADED'],
    RECOVERING: ['CONVERGING', 'DEGRADED', 'FAILED'], READY_LEGACY: ['HYDRATING', 'RECOVERING', 'DEGRADED', 'FAILED'],
    DEGRADED: ['HYDRATING', 'RECOVERING', 'ROLLED_BACK'], FAILED: ['ROLLED_BACK'], ROLLED_BACK: ['HYDRATING']
  };
  var LS = null, store = null, state = 'INIT', baseline = Object.create(null);
  var bootDelta = Object.create(null), dirty = Object.create(null), errors = [];
  var seq = 0, listeners = [], started = false, authority = 'LS';
  function now() { return Date.now(); }
  function json(v) { try { return JSON.stringify(v); } catch (e) { return ''; } }
  function digest(v) {
    var s = typeof v === 'string' ? v : json(v), h = 2166136261, i;
    if (s == null) s = '';
    for (i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    return (h >>> 0).toString(16);
  }
  function emit(type, detail) {
    for (var i = 0; i < listeners.length; i++) try { listeners[i]({ type: type, detail: detail || {}, at: now() }); } catch (e) {}
    try { if (global.MNCore && global.MNCore.notify) global.MNCore.notify('store.' + type, detail || {}); } catch (e2) {}
  }
  function move(next, reason) {
    if (STATES.indexOf(next) < 0 || (ALLOWED[state] || []).indexOf(next) < 0) return false;
    state = next; emit('state', { state: state, reason: reason || '' }); return true;
  }
  function audit(code, detail) {
    errors.push({ code: code, at: now(), detail: detail || {} });
    if (errors.length > 80) errors.shift();
    try { var B = global.MNDataBoundary; if (B && B.quota && B.quota.noteDegraded) B.quota.noteDegraded(code, detail || {}); } catch (e) {}
    emit('error', { code: code, detail: detail || {} });
  }
  function parseRaw(raw) { if (raw == null) return null; try { return JSON.parse(raw); } catch (e) { return null; } }
  function readRaw(key) { try { return LS ? LS.getItem(key) : null; } catch (e) { throw e; } }
  function versionOf(raw) { var v = parseRaw(raw); return v && (v.at || v.updatedAt || v.revision) || digest(raw || ''); }
  function isManagedKey(key) {
    if (!key || key.indexOf(PREFIX) === 0 ||
        key === 'vocab.recite.reading.wordbank' || key === 'com.allen.quiz.ai.v1' ||
        key === 'vocab.recite.ai.custom') return false;
    if (key.indexOf('mnhub.mesh.v2.') === 0 &&
        SHARED_LEGACY_KEYS.indexOf(key) < 0 && !CATALOG_SHARD.test(key)) return false;
    var boundary = global.MNDataBoundary && global.MNDataBoundary.privacy;
    return !boundary || !boundary.isSecretKey(key);
  }
  function freeze(keys) {
    var i, key, raw;
    if (!LS) throw new Error('localStorage unavailable');
    for (i = 0; i < keys.length; i++) {
      key = String(keys[i]);
      if (!isManagedKey(key)) continue;
      raw = readRaw(key);
      baseline[key] = Object.freeze ? Object.freeze({ raw: raw, len: raw == null ? 0 : raw.length,
        digest: digest(raw || ''), baseVersion: versionOf(raw), at: now() }) :
        { raw: raw, len: raw == null ? 0 : raw.length, digest: digest(raw || ''), baseVersion: versionOf(raw), at: now() };
    }
    return true;
  }
  function record(op, key, value, business) {
    key = String(key); var row = { op: op, key: key, store: '', generationId: null,
      baseVersion: baseline[key] ? baseline[key].baseVersion : versionOf(readRaw(key)),
      txId: 'bridge-' + (++seq), at: now(), seq: seq, state: 'accepted',
      business: business || 'saved', shadow: 'accepted', valueDigest: digest(value),
      tombstone: op === 'del', attempts: 0, nextRetryAt: 0, lastErrorCode: '',
      critical: false, source: state === 'BOOTING' || state === 'BASELINED' ? 'boot' : 'runtime' };
    dirty[key] = row;
    if (row.source === 'boot') bootDelta[key] = row;
    return row;
  }
  function journalRows() {
    return Object.keys(dirty).sort(function (a, b) {
      return dirty[a].seq - dirty[b].seq;
    }).map(function (key) { return dirty[key]; });
  }
  function journal() {
    var rows = journalRows(), encoded = JSON.stringify(rows);
    if (rows.length > MAX_JOURNAL_ROWS || encoded.length > MAX_JOURNAL_CHARS) {
      audit('JOURNAL_LIMIT', { count: rows.length, chars: encoded.length });
      return false;
    }
    try { LS.setItem(PREFIX + 'journal', encoded); return true; }
    catch (e) { audit('JOURNAL_WRITE_FAILED', { name: e && e.name }); return false; }
  }
  function init(opts) {
    opts = opts || {}; if (started) return snapshot(); started = true;
    pendingWriter = opts.pendingWriter === true;
    try { LS = opts.localStorage || global.localStorage; store = opts.store || global.MNStore; freeze(opts.keys || []); }
    catch (e) { authority = 'LS'; move('DEGRADED', 'BASELINE_FAILED'); audit('BASELINE_FAILED', { message: String(e) }); return snapshot(); }
    // The bootstrap authority is read only. Stage 2A never writes authority/cutover markers.
    try { var bootstrap = readRaw(PREFIX + 'authority'); if (bootstrap) { var b = parseRaw(bootstrap); if (b && b.authority !== 'LS') { authority = 'LS'; audit('AUTHORITY_IGNORED', { observed: b.authority }); } } } catch (e2) {}
    if (opts.restoreLegacyJournal === true) {
      var savedRows = readJournal();
      if (savedRows === null) {
        move('DEGRADED', 'JOURNAL_READ_FAILED');
        return snapshot();
      }
      replayRows(savedRows);
    }
    move('BASELINED', 'snapshot_frozen');
    if (!store || typeof store.open !== 'function') { move('DEGRADED', 'NO_MNSTORE'); audit('NO_MNSTORE'); }
    else {
      try { initialOpen = store.open().then(function (r) { if (!r || !r.ok) { if (state !== 'DEGRADED') move('DEGRADED', (r && r.error && r.error.code) || 'OPEN_FAILED'); audit('OPEN_FAILED', r && r.error || {}); } }, function (e) { if (state !== 'DEGRADED') move('DEGRADED', 'OPEN_FAILED'); audit('OPEN_FAILED', { message: String(e) }); }); }
      catch (e3) { move('DEGRADED', 'OPEN_FAILED'); audit('OPEN_FAILED', { message: String(e3) }); }
    }
    return snapshot();
  }
  function beginBoot() { if (state === 'BASELINED') return move('BOOTING'); return false; }
  function markBootComplete() { if (state === 'BOOTING' || state === 'BASELINED') return move('HYDRATING'); return false; }
  function readLegacy(key, fallback) {
    if (!LS || !isManagedKey(String(key))) return fallback;
    try {
      var raw = readRaw(String(key));
      return raw === null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function trackPut(key, value, write) {
    key = String(key);
    if (!isManagedKey(key)) return { ok: false, code: 'KEY_OUT_OF_SCOPE' };
    var row = record('put', key, value, 'none');
    try { var ok = typeof write === 'function' ? write() : (LS.setItem(key, json(value)), true);
      row.business = ok === false ? 'failed' : 'saved'; row.state = ok === false ? 'failed' : 'accepted';
      row.shadow = ok === false ? 'none' : 'accepted'; if (ok === false) audit('LS_WRITE_FAILED', { key: key });
      journal(); return { ok: ok !== false, receipt: receipt(row) };
    } catch (e) { row.business = 'failed'; row.state = 'failed'; row.shadow = 'none'; row.lastErrorCode = e && e.name || 'WRITE_FAILED'; audit('LS_WRITE_FAILED', { key: key, name: row.lastErrorCode }); journal(); return { ok: false, receipt: receipt(row) }; }
  }
  function trackDelete(key, remove) {
    key = String(key);
    if (!isManagedKey(key)) return { ok: false, code: 'KEY_OUT_OF_SCOPE' };
    var row = record('del', key, null, 'none'); row.tombstone = true;
    // Journal intent is persisted before the authoritative LS deletion.
    if (!journal()) { row.business = 'failed'; row.state = 'failed'; return { ok: false, receipt: receipt(row) }; }
    try {
      if (typeof remove === 'function') {
        if (remove() === false) throw new Error('LS_DELETE_FAILED');
      } else LS.removeItem(key);
      row.business = 'saved'; row.state = 'accepted'; row.shadow = 'accepted';
      journal();
      return { ok: true, receipt: receipt(row) };
    }
    catch (e) { row.business = 'failed'; row.state = 'failed'; row.lastErrorCode = e && e.name || 'DELETE_FAILED'; audit('LS_DELETE_FAILED', { key: key }); journal(); return { ok: false, receipt: receipt(row) }; }
  }
  function receipt(row) { return { txId: row.txId, key: row.key, business: row.business, shadow: row.shadow,
    state: row.state, at: row.at, error: row.lastErrorCode || '' }; }
  function beginRecovery() {
    if (!LS || (state !== 'RECOVERING' && !move('RECOVERING', 'journal_replay'))) return false;
    hydrateDone = false;
    return true;
  }
  function readJournal() {
    try {
      var raw = readRaw(PREFIX + 'journal');
      if (raw === null) return [];
      var rows = JSON.parse(raw);
      if (Array.isArray(rows)) return rows;
    } catch (e) {}
    audit('JOURNAL_READ_FAILED');
    return null;
  }
  function validJournalRow(row) {
    return row && typeof row.key === 'string' && isManagedKey(row.key) &&
      (row.op === 'put' || row.op === 'del') &&
      (!row.store || row.store === 'cache') &&
      typeof row.seq === 'number' && isFinite(row.seq) && row.seq > 0 &&
      typeof row.at === 'number' && isFinite(row.at) &&
      typeof row.valueDigest === 'string';
  }
  function matchesLegacy(row) {
    var raw = readRaw(row.key);
    if (row.op === 'del') return raw === null;
    return raw !== null && digest(JSON.parse(raw)) === row.valueDigest;
  }
  function replayRows(rows) {
    var ordered = rows.filter(validJournalRow).sort(function (a, b) {
      return b.at - a.at || b.seq - a.seq;
    });
    var seen = Object.create(null);
    for (var i = 0; i < ordered.length; i++) {
      var row = ordered[i];
      seq = Math.max(seq, row.seq);
      if (seen[row.key]) continue;
      seen[row.key] = true;
      if (dirty[row.key] != null || row.business !== 'saved' || row.shadow === 'verified') continue;
      try {
        if (!matchesLegacy(row)) {
          audit('STALE_JOURNAL_ENTRY', { key: row.key });
          continue;
        }
      } catch (e) {
        audit('JOURNAL_VALUE_UNREADABLE', { key: row.key });
        continue;
      }
      dirty[row.key] = {
        key: row.key, op: row.op, store: row.store || '', generationId: null,
        seq: row.seq, at: row.at, txId: String(row.txId || ''),
        state: 'accepted', business: 'saved', shadow: 'accepted',
        tombstone: row.op === 'del', valueDigest: row.valueDigest,
        attempts: 0, nextRetryAt: 0, lastErrorCode: '',
        critical: false, source: 'recover'
      };
    }
    return ordered.length;
  }
  function recover() {
    if (!beginRecovery()) return false;
    var rows = readJournal();
    return rows === null ? false : replayRows(rows);
  }
  function recoverPending() {
    if (recoverTask) return recoverTask;
    if (!beginRecovery()) return Promise.resolve({ ok: false, code: 'RECOVERY_NOT_AVAILABLE' });
    var legacyRows = readJournal();
    recoverTask = Promise.resolve(initialOpen).then(function () {
      if (!store || typeof store.get !== 'function') throw new Error('Store unavailable');
      return store.get('meta', PREFIX + 'pending');
    }).then(function (result) {
      if (!result || !result.ok || (result.data !== null &&
          (!result.data || result.data.version !== 1 || !Array.isArray(result.data.rows)))) {
        throw new Error('Pending checkpoint unreadable');
      }
      var shadowRows = result.data === null ? [] : result.data.rows;
      pendingLoaded = true;
      var count = replayRows((legacyRows || []).concat(shadowRows));
      return { ok: true, count: count, legacyReadable: legacyRows !== null };
    }).catch(function () {
      pendingLoaded = false;
      replayRows(legacyRows || []);
      audit('PENDING_READ_FAILED');
      return { ok: false, code: 'PENDING_READ_FAILED', legacyReadable: legacyRows !== null };
    }).then(function (result) {
      recoverTask = null;
      return result;
    });
    return recoverTask;
  }
  function checkpointPending() {
    if (!pendingWriter) return Promise.resolve({ ok: false, code: 'PENDING_WRITER_DISABLED' });
    if (!pendingLoaded || !store || typeof store.put !== 'function') {
      return Promise.resolve({ ok: false, code: 'PENDING_NOT_LOADED' });
    }
    var rows = journalRows().map(function (row) {
      return { key: row.key, op: row.op, store: row.store, seq: row.seq, at: row.at,
        txId: row.txId, business: row.business, shadow: row.shadow, valueDigest: row.valueDigest };
    });
    if (rows.length > MAX_JOURNAL_ROWS) return Promise.resolve({ ok: false, code: 'JOURNAL_LIMIT' });
    // Serialize checkpoints within this adapter instance. The adapter's
    // integration must designate one writer for the shared pending key.
    function write() {
      return store.put('meta', { key: PREFIX + 'pending', version: 1, rows: rows }, { verify: true });
    }
    var task = (pendingTask || Promise.resolve()).then(write).then(function (result) {
      if (result && result.ok && result.meta && result.meta.verified) return { ok: true };
      audit('PENDING_WRITE_FAILED');
      return { ok: false, code: 'PENDING_WRITE_FAILED' };
    }, function () {
      audit('PENDING_WRITE_FAILED');
      return { ok: false, code: 'PENDING_WRITE_FAILED' };
    });
    pendingTask = task;
    task.then(function () { if (pendingTask === task) pendingTask = null; });
    return task;
  }
  var hydrateDone = false;
  function converge(keys, getL1, setL1) {
    if (recoverTask || (state !== 'HYDRATING' && state !== 'RECOVERING' && state !== 'DEGRADED')) return false;
    hydrateDone = false;
    if (state !== 'DEGRADED') move('CONVERGING');

    for (var i = 0; i < keys.length; i++) {
      var key = String(keys[i]);
      if (!isManagedKey(key)) continue;
      try {
        var raw = readRaw(key);
        // A missing key can project to null. A malformed value must be surfaced.
        var value = raw === null ? null : JSON.parse(raw);
        var expected = JSON.stringify(value);
        if (JSON.stringify(getL1(key)) !== expected) {
          if (setL1(key, value) === false || JSON.stringify(getL1(key)) !== expected) {
            throw new Error('L1 projection did not match localStorage');
          }
          audit('DIVERGED', { key: key, reason: 'LS_WINS' });
          if (raw !== null && !dirty[key]) record('put', key, value, 'saved');
        }
      } catch (e) {
        move('DEGRADED', 'CONVERGENCE_FAILED');
        audit('CONVERGENCE_FAILED', { key: key });
        return false;
      }
    }

    // Boot operations already enter dirty; replaying bootDelta would replace
    // newer operations recorded for the same key during hydration.
    if (!journal()) {
      move('DEGRADED', 'JOURNAL_WRITE_FAILED');
      return false;
    }
    bootDelta = Object.create(null);
    if (state === 'DEGRADED') return false;
    hydrateDone = true;
    return move('READY_LEGACY', 'converged');
  }
  function assertCatalog(cat) {
    if (!cat || typeof cat !== 'object' || !Array.isArray(cat.items)) {
      return { ok: false, code: 'INVALID_CATALOG' };
    }
    var stats = cat.stats || {};
    if (cat.truncated === true || stats.truncated === true ||
        Number(cat.truncatedCount) > 0 || Number(stats.truncatedCount) > 0 ||
        Object.prototype.hasOwnProperty.call(cat, 'truncatedField')) {
      return { ok: false, code: 'TRUNCATED' };
    }
    if (cat.sharded === true && cat.complete !== true) {
      return { ok: false, code: 'INCOMPLETE_SHARDS' };
    }
    if (['boot-rebuild', 'snapshot', 'native-rebuild'].indexOf(cat.origin) !== -1) {
      return { ok: false, code: 'UNVERIFIED_ORIGIN' };
    }

    for (var i = 0; i < cat.items.length; i++) {
      var item = cat.items[i];
      if (item && (String(item.id).indexOf('doc:') === 0 || item.source === 'document') &&
          (typeof item.raw !== 'string' || typeof item.rawLen !== 'number' ||
           !isFinite(item.rawLen) || item.rawLen < item.raw.length)) {
        return { ok: false, code: 'INVALID_DOCUMENT_PREVIEW', index: i };
      }
    }

    var count = cat.items.length, warnings = [];
    if (stats.total == null || stats.total !== count) warnings.push('COUNT_HINT');
    if ((cat.originalCount != null && cat.originalCount < count) ||
        (stats.originalCount != null && stats.originalCount < count)) {
      warnings.push('INCONSISTENT_HINT');
    }
    if (typeof cat.complete !== 'boolean') warnings.push('COMPLETE_HINT');
    return { ok: true, code: 'OK', count: count, digest: digest(cat.items),
      origin: cat.origin || '', complete: cat.complete !== false, warnings: warnings,
      hints: { statsTotal: stats.total, originalCount: cat.originalCount } };
  }
  // Read-only Stage 2 check. Items are the canonical directory payload;
  // records are the independently read shadow rows with generation metadata.
  function assertSeal(seal, head, items, records) {
    if (head && head.state === 'COMMITTED') return { ok: false, code: 'UNEXPECTED_COMMITTED_HEAD' };
    if (!hydrateDone || state !== 'READY_LEGACY') return { ok: false, code: 'HYDRATION_PENDING' };
    if (!seal || typeof seal.generationId !== 'string' || !seal.generationId ||
        typeof seal.at !== 'number' || !isFinite(seal.at) || seal.at <= 0 ||
        (seal.origin !== 'legacy-ls' && seal.origin !== 'idb')) {
      return { ok: false, code: 'INVALID_SEAL' };
    }
    if (head && (typeof head.at !== 'number' || !isFinite(head.at) || seal.at < head.at)) {
      return { ok: false, code: 'SEAL_TIME_CONFLICT' };
    }
    if (seal.verified !== true) return { ok: false, code: 'UNVERIFIED_SEAL' };
    if (!Array.isArray(items) || !Array.isArray(records) ||
        seal.count !== items.length || records.length !== items.length ||
        records.some(function (row) { return !row || row.generationId !== seal.generationId; })) {
      return { ok: false, code: 'SEAL_RECORD_MISMATCH' };
    }
    if (!store || typeof store.digest !== 'function') return { ok: false, code: 'DIGEST_UNAVAILABLE' };
    if (store.digest(items) !== seal.itemsDigest) return { ok: false, code: 'SEAL_DIGEST_MISMATCH' };
    return { ok: true, code: 'OK' };
  }
  var MASTERY_SOURCE = 'mn.quiz.recite.mastery.v1';
  var CATALOG_FIELDS = ['type', 'noteid', 'title', 'path', 'rawLen', 'score', 'pin',
    'linkedWrong', 'wrongTotal', 'ink', 'excerpt', 'colorIndex', 'page', 'bookmd5', 'source', 'kind'];
  var BANK_FIELDS = ['noteid', 'title', 'path', 'isQuestion', 'source'];
  var AI_SUMMARY_FIELDS = ['at', 'matched', 'aiMatched', 'fallback', 'unmatched', 'wrong',
    'written', 'writeFailed', 'pending', 'cancelled', 'interrupted', 'key'];

  function scalarFields(source, fields) {
    var values = {};
    fields.forEach(function (name) {
      var value = source[name];
      if (typeof value === 'string' || typeof value === 'boolean' ||
          (typeof value === 'number' && isFinite(value))) values[name] = value;
    });
    return values;
  }
  function shortBranch(row) {
    return Array.isArray(row.branch) ? row.branch.slice(0, 2).map(function (part) {
      return typeof part === 'string' ? part.slice(0, 24) : '';
    }) : [];
  }
  function hasTruncation(value) {
    return value.truncated === true || Number(value.truncatedCount) > 0 ||
      Object.prototype.hasOwnProperty.call(value, 'truncatedField');
  }
  function hasCompleteLegacyList(key, value, stats) {
    if (stats.truncated !== false || stats.truncatedCount !== 0) return false;
    // The legacy writer stores truncatedField even when it keeps the full list.
    if (key === SHARED_LEGACY_KEYS[1] && stats.truncatedField === 'exercise.questions' &&
        Array.isArray(value.questions)) {
      return stats.originalCount === value.questions.length && stats.questions === value.questions.length;
    }
    if (key === SHARED_LEGACY_KEYS[2] && stats.truncatedField === 'wrong.noteIds' &&
        value.byNote && typeof value.byNote === 'object' && !Array.isArray(value.byNote) &&
        Array.isArray(value.noteIds)) {
      var size = Object.keys(value.byNote).length;
      return stats.originalCount === size && stats.notes === size && value.noteIds.length === size &&
        new Set(value.noteIds).size === size && value.noteIds.every(function (id) {
          return typeof id === 'string' && Object.prototype.hasOwnProperty.call(value.byNote, id);
        });
    }
    return false;
  }
  // Assemble a plan from already-read legacy values. Catalog shards must
  // first be assembled by the existing legacy reader.
  function planShadow(key, value, generationId) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        typeof generationId !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(generationId)) {
      return { ok: false, code: 'INVALID_SHADOW_INPUT' };
    }
    var table, primary = 'id', sourceRows, project, keys, metadata = null;
    var stats = value.stats && typeof value.stats === 'object' ? value.stats : {};
    if (key !== MASTERY_SOURCE && (hasTruncation(value) ||
        (hasTruncation(stats) && !hasCompleteLegacyList(key, value, stats)))) {
      return { ok: false, code: 'TRUNCATED' };
    }
    if (key === SHARED_LEGACY_KEYS[0]) {
      var check = assertCatalog(value);
      if (!check.ok) return check;
      table = 'catalog';
      sourceRows = value.items;
      project = function (row) {
        var record = scalarFields(row, CATALOG_FIELDS);
        record.topic = typeof value.topicid === 'string' ? value.topicid : '';
        if (typeof value.at === 'number' && isFinite(value.at)) record.updatedAt = value.at;
        var limit = row.source === 'document' || row.id.indexOf('doc:') === 0 ? 160 : 64;
        if (typeof row.raw === 'string') record.raw = row.raw.slice(0, limit);
        record.branch = shortBranch(row);
        return record;
      };
    } else if (key === SHARED_LEGACY_KEYS[1] && Array.isArray(value.questions)) {
      table = 'quiz';
      sourceRows = value.questions;
      project = function (row) {
        var record = scalarFields(row, BANK_FIELDS);
        record.branch = shortBranch(row);
        return record;
      };
    } else if (key === SHARED_LEGACY_KEYS[2] && value.byNote &&
        typeof value.byNote === 'object' && !Array.isArray(value.byNote)) {
      table = 'wrongbook';
      keys = Object.keys(value.byNote);
      sourceRows = keys.map(function (id) { return value.byNote[id]; });
      project = function (row, id) {
        var record = scalarFields(row, ['linkedWrong', 'wrongTotal']);
        record.noteid = id;
        if (typeof value.at === 'number' && isFinite(value.at)) record.at = value.at;
        return record;
      };
    } else if (key === MASTERY_SOURCE) {
      table = 'mastery';
      primary = 'itemId';
      keys = Object.keys(value);
      sourceRows = keys.map(function (id) { return value[id]; });
      project = function (row) {
        var record = scalarFields(row, ['grade', 'noteid', 'at']);
        if (record.at !== undefined) record.updatedAt = record.at;
        return record;
      };
    } else return { ok: false, code: 'UNMAPPED_SOURCE' };

    var rows = [], seen = Object.create(null);
    for (var i = 0; i < sourceRows.length; i++) {
      var row = sourceRows[i];
      var id = keys ? keys[i] : row && (table === 'quiz' ? row.noteid : row.id);
      if (typeof id !== 'string' || !id || seen[id] ||
          !row || typeof row !== 'object' || Array.isArray(row)) {
        return { ok: false, code: 'INVALID_SHADOW_ROW', index: i };
      }
      seen[id] = true;
      var mapped = project(row, id);
      mapped[primary] = 'g' + generationId + '::' + id;
      mapped.origId = id;
      mapped.generationId = generationId;
      rows.push(mapped);
    }
    if (table !== 'mastery') {
      metadata = scalarFields(value, ['v', 'at', 'from', 'topicid', 'topicTitle', 'format', 'totalScanned']);
      metadata.key = PREFIX + 'shadow.' + table + '.' + generationId;
      metadata.generationId = generationId;
      metadata.count = rows.length;
      metadata.stats = scalarFields(stats, Object.keys(stats).filter(function (name) {
        return typeof stats[name] === 'number' || typeof stats[name] === 'boolean';
      }));
      if (table === 'quiz' && Array.isArray(value.sources)) {
        metadata.sources = value.sources.filter(function (source) {
          return source && typeof source.noteid === 'string';
        }).map(function (source) { return scalarFields(source, ['noteid', 'title', 'parent']); });
      }
      if (table === 'wrongbook' && Array.isArray(value.noteIds)) {
        metadata.noteIds = value.noteIds.filter(function (id) { return typeof id === 'string' && seen[id]; });
      }
      if (table === 'wrongbook' && value.aiMatch && typeof value.aiMatch === 'object') {
        metadata.aiMatch = scalarFields(value.aiMatch, AI_SUMMARY_FIELDS);
      }
    }
    return { ok: true, table: table, keyPath: primary, rows: rows, metadata: metadata };
  }
  // Explicit lab entry point. The caller supplies the open test store.
  // The adapter never falls back to its own production connection here.
  async function writeShadowTrial(target, key, value, generationId) {
    var plan = planShadow(key, value, generationId);
    if (!plan.ok) return plan;
    if (!target || typeof target.dbName !== 'string' || !/^mnhub\.trial\.[a-z0-9.-]+$/.test(target.dbName)) {
      return { ok: false, code: 'TRIAL_REQUIRES_ISOLATED_DB' };
    }
    if (typeof target.batchPut !== 'function' ||
        typeof target.query !== 'function' || typeof target.get !== 'function' ||
        typeof target.put !== 'function' || typeof target.transaction !== 'function' ||
        typeof target.compareAndSwap !== 'function' ||
        typeof target.digest !== 'function') return { ok: false, code: 'INVALID_TRIAL_STORE' };

    var encodedRows = Object.create(null);
    plan.rows.forEach(function (row) { encodedRows[row[plan.keyPath]] = JSON.stringify(row); });
    var trialKey = PREFIX + 'trial.' + plan.table + '.' + generationId;
    var fingerprint = target.digest({ rows: plan.rows, metadata: plan.metadata });
    var stage = 'RESERVATION';
    async function matchesStored(requireComplete) {
      var result = await target.query(plan.table, {
        limit: plan.rows.length + 1,
        filter: function (row) { return row.generationId === generationId; }
      });
      if (!result || !result.ok || !Array.isArray(result.data) ||
          (requireComplete && result.data.length !== plan.rows.length)) return false;
      return result.data.every(function (row) {
        return encodedRows[row[plan.keyPath]] === JSON.stringify(row);
      });
    }
    try {
      var saved = await target.get('meta', trialKey);
      if (!saved || !saved.ok) return { ok: false, code: 'TRIAL_READ_FAILED' };
      var reservation = saved.data;
      if (reservation === null) {
        reservation = { key: trialKey, fingerprint: fingerprint, count: plan.rows.length, verified: false };
        var added = await target.transaction('meta', 'readwrite', [
          { op: 'add', store: 'meta', value: reservation }
        ]);
        if (!added || !added.ok) return { ok: false, code: 'TRIAL_RESERVATION_FAILED' };
      } else if (reservation.fingerprint !== fingerprint || reservation.count !== plan.rows.length) {
        return { ok: false, code: 'TRIAL_GENERATION_CONFLICT' };
      }
      stage = 'PRECHECK';
      if (!(await matchesStored(reservation.verified === true))) {
        return { ok: false, code: 'TRIAL_GENERATION_CONFLICT' };
      }
      if (!reservation.verified) {
        stage = 'BATCH';
        var batch = await target.batchPut(plan.table, plan.rows, { batchSize: 200 });
        if (!batch || !batch.ok || !batch.data || batch.data.count !== plan.rows.length) {
          return { ok: false, code: 'TRIAL_BATCH_FAILED' };
        }
        stage = 'READBACK';
        if (!(await matchesStored(true))) return { ok: false, code: 'TRIAL_READBACK_MISMATCH' };
      }
      if (plan.metadata) {
        stage = 'METADATA';
        if (!reservation.verified) {
          var meta = await target.put('meta', plan.metadata, { verify: true });
          if (!meta || !meta.ok || !meta.meta || !meta.meta.verified) {
            return { ok: false, code: 'TRIAL_METADATA_FAILED' };
          }
        }
        var readback = await target.get('meta', plan.metadata.key);
        if (!readback || !readback.ok || JSON.stringify(readback.data) !== JSON.stringify(plan.metadata)) {
          return { ok: false, code: 'TRIAL_METADATA_MISMATCH' };
        }
      }
      if (!reservation.verified) {
        stage = 'VERIFICATION_RECORD';
        var verification = {
          key: trialKey, fingerprint: fingerprint, count: plan.rows.length, verified: true
        };
        var confirmed = await target.compareAndSwap('meta', trialKey, reservation, verification);
        if (!confirmed || (!confirmed.ok && (!confirmed.error || confirmed.error.code !== 'RECORD_CONFLICT'))) {
          return { ok: false, code: 'TRIAL_VERIFICATION_RECORD_FAILED' };
        }
        var verificationReadback = await target.get('meta', trialKey);
        if (!verificationReadback || !verificationReadback.ok ||
            JSON.stringify(verificationReadback.data) !== JSON.stringify(verification)) {
          return { ok: false, code: 'TRIAL_VERIFICATION_RECORD_FAILED' };
        }
      }
      return { ok: true, table: plan.table, count: plan.rows.length, reused: reservation.verified === true };
    } catch (e) {
      return { ok: false, code: 'TRIAL_STORE_FAILED', stage: stage };
    }
  }
  function reopenStore() {
    if (!reopenTask) {
      reopenTask = Promise.resolve().then(function () { return store.open(); }).then(function (result) {
        reopenTask = null;
        return result;
      }, function () {
        reopenTask = null;
        return { ok: false, error: { code: 'OPEN_FAILED' } };
      });
    }
    return reopenTask;
  }

  function flushOne(key, map, retried) {
    key = String(key);
    if (!isManagedKey(key)) return Promise.resolve({ ok: false, code: 'KEY_OUT_OF_SCOPE' });
    var row = dirty[key], rec = map && map[key];
    if (!row || row.business !== 'saved' || !store) return Promise.resolve({ ok: false, code: 'NOT_FLUSHABLE' });
    function reopenOnClosed(result) {
      if (retried || !result || !result.error || result.error.code !== 'NOT_OPEN' ||
          dirty[key] !== row) return result;
      return reopenStore().then(function (opened) {
        if (!opened || !opened.ok) {
          audit('OPEN_FAILED', { key: key });
          return opened || result;
        }
        return dirty[key] === row ? flushOne(key, map, true) : result;
      });
    }
    function finish() {
      if (dirty[key] !== row) return;
      row.shadow = 'verified';
      row.state = 'verified';
      delete dirty[key];
      journal();
    }
    if (row.op === 'del' || row.tombstone) {
      try {
        if (readRaw(key) !== null) {
          delete dirty[key];
          journal();
          return Promise.resolve({ ok: false, code: 'STALE_TOMBSTONE' });
        }
      } catch (e) {
        audit('TOMBSTONE_READ_FAILED', { key: key });
        return Promise.resolve({ ok: false, code: 'LS_READ_FAILED' });
      }
      return store.delete(row.store || 'cache', key).then(function (r) {
        if (r && r.ok) finish();
        return reopenOnClosed(r);
      });
    }
    if (!rec) return Promise.resolve({ ok: false, code: 'NO_VALUE' });
    try {
      if (!matchesLegacy(row)) {
        audit('STALE_JOURNAL_ENTRY', { key: key });
        return Promise.resolve({ ok: false, code: 'STALE_JOURNAL_ENTRY' });
      }
    } catch (e) {
      audit('JOURNAL_VALUE_UNREADABLE', { key: key });
      return Promise.resolve({ ok: false, code: 'JOURNAL_VALUE_UNREADABLE' });
    }
    return store.put(row.store || 'cache', rec, { verify: true }).then(function (r) {
      if (r && r.ok && r.meta && r.meta.verified) finish();
      else { row.attempts++; row.lastErrorCode = r && r.error && r.error.code || 'VERIFY_FAILED'; }
      return reopenOnClosed(r);
    });
  }

  function flush(getRecord) {
    if (flushTask) return flushTask;
    if (!LS || state !== 'READY_LEGACY' || typeof getRecord !== 'function') {
      return Promise.resolve({ ok: false, code: 'NOT_FLUSHABLE' });
    }
    var keys = Object.keys(dirty), next = 0, written = 0, failed = 0, stopped = false, timer;
    function step() {
      if (stopped || state !== 'READY_LEGACY' || next >= keys.length) return;
      var key = keys[next++], row = dirty[key];
      if (!row || row.business !== 'saved') return step();
      var map = Object.create(null);
      if (row.op !== 'del' && !row.tombstone) map[key] = getRecord(key);
      return flushOne(key, map).then(function (result) {
        if (row.state === 'verified') written++;
        else if (dirty[key] === row) failed++;
        return step();
      });
    }
    var work = Promise.resolve().then(function () {
      if (pendingWriter && pendingLoaded) return checkpointPending();
    }).then(function (checkpoint) {
      if (checkpoint && !checkpoint.ok) {
        failed++;
        return;
      }
      return Promise.resolve(step()).then(function () {
        if (!stopped && pendingWriter && pendingLoaded) return checkpointPending();
      });
    }).then(function (checkpoint) {
      if (checkpoint && !checkpoint.ok) failed++;
      return { ok: failed === 0, written: written, failed: failed };
    }, function () {
      audit('FLUSH_FAILED');
      return { ok: false, code: 'FLUSH_FAILED', written: written };
    });
    var timeout = new Promise(function (resolve) {
      timer = setTimeout(function () {
        stopped = true;
        resolve({ ok: false, code: 'FLUSH_TIMEOUT', written: written });
      }, FLUSH_TIMEOUT_MS);
    });
    flushTask = Promise.race([work, timeout]).then(function (result) {
      clearTimeout(timer);
      result.journalSaved = journal();
      if (!result.journalSaved) result.ok = false;
      // A timed-out transaction may still finish. Keep the single-flight
      // guard until it settles so another event cannot start a second batch.
      return result;
    });
    var completed = flushTask;
    work.then(function () {
      completed.then(function () { if (flushTask === completed) flushTask = null; });
    });
    return completed;
  }

  function bindLifecycle(getRecord, target, doc) {
    target = target || global;
    doc = doc || global.document;
    if (unbindLifecycle) return unbindLifecycle;
    if (typeof getRecord !== 'function' || !target.addEventListener || !doc || !doc.addEventListener) return null;
    function checkpoint() {
      if (!LS || !Object.keys(dirty).length) return;
      journal();
      flush(getRecord);
    }
    function hidden() { if (doc.hidden || doc.visibilityState === 'hidden') checkpoint(); }
    target.addEventListener('pagehide', checkpoint);
    target.addEventListener('beforeunload', checkpoint);
    doc.addEventListener('visibilitychange', hidden);
    unbindLifecycle = function () {
      target.removeEventListener('pagehide', checkpoint);
      target.removeEventListener('beforeunload', checkpoint);
      doc.removeEventListener('visibilitychange', hidden);
      unbindLifecycle = null;
    };
    return unbindLifecycle;
  }
  function on(fn) { if (typeof fn === 'function') listeners.push(fn); return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; }
  function snapshot() { return { state: state, authority: 'LS', cutoverAt: undefined, head: null,
    hydrateDone: hydrateDone, baseline: baseline, bootDelta: bootDelta, dirty: dirty, errors: errors.slice(),
    pendingWrites: Object.keys(dirty).length }; }
  var api = { version: '0.1.0-stage2A', states: STATES.slice(), init: init, readLegacy: readLegacy, beginBoot: beginBoot,
    markBootComplete: markBootComplete, trackPut: trackPut, trackDelete: trackDelete,
    recover: recover, recoverPending: recoverPending, checkpointPending: checkpointPending, converge: converge, assertCatalog: assertCatalog, assertSeal: assertSeal, flushOne: flushOne,
    planShadow: planShadow, writeShadowTrial: writeShadowTrial, flush: flush, bindLifecycle: bindLifecycle,
    receipt: receipt, on: on, snapshot: snapshot, digest: digest,
    // Deliberate Stage 2A invariant: no public authority setter or cleanup API.
    authority: function () { return 'LS'; } };
  global.MNStoreBridge = api;
})(typeof window !== 'undefined' ? window : this);
