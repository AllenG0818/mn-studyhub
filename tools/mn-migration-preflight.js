/* Legacy preflight and explicit rollback rehearsal in a dedicated trial database. */
(function (global) {
  'use strict';

  const sources = {
    catalog: 'mnhub.mesh.v2.recite.catalog',
    quiz: 'mnhub.mesh.v2.quiz.exercise.bank',
    wrongbook: 'mnhub.mesh.v2.recite.wrong',
    mastery: 'mn.quiz.recite.mastery.v1'
  };
  const progressSources = {
    recite: 'vocab.recite.recite.deck.v1',
    quizPins: 'mn.quiz.recite.pins.v1',
    questionLinks: 'com.allen.quiz.kpCardMap.v1'
  };
  const maxShards = 512;
  const maxRows = 20000;
  const maxChars = 16 * 1024 * 1024;
  const reciteNumbers = ['reps', 'lapses', 'ease', 'due', 'at'];

  function fail(code) { throw new Error(code); }
  function isObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }

  function planProgress(source, value) {
    if (!Object.prototype.hasOwnProperty.call(progressSources, source) || !isObject(value)) {
      return { ok: false, code: 'INVALID_PROGRESS_INPUT' };
    }
    const entries = Object.entries(value);
    if (entries.length > maxRows) return { ok: false, code: 'LIMIT_EXCEEDED' };
    const rows = [];
    let links = 0;
    for (const [id, item] of entries) {
      if (!id) return { ok: false, code: 'INVALID_PROGRESS_ROW' };
      if (source === 'recite') {
        if (!isObject(item)) return { ok: false, code: 'INVALID_RECITE_STATE' };
        const row = { itemId: id };
        for (const [field, data] of Object.entries(item)) {
          if ((field === 'pin' && typeof data === 'boolean') ||
              (field === 'lastGrade' && typeof data === 'string') ||
              (reciteNumbers.includes(field) && Number.isFinite(data) && data >= 0)) {
            row[field] = data;
          } else {
            return { ok: false, code: 'RECITE_FIELD_REVIEW_REQUIRED' };
          }
        }
        rows.push(row);
      } else if (source === 'quizPins') {
        if (!Number.isFinite(item) || item < 0) return { ok: false, code: 'INVALID_QUIZ_PIN' };
        rows.push({ id: 'quiz:' + id, ownerPlugin: 'com.allen.quiz', noteid: id, at: item });
      } else {
        const cards = Array.isArray(item) ? item : [item];
        if (cards.some(card => typeof card !== 'string' || !card)) return { ok: false, code: 'INVALID_QUESTION_LINK' };
        links += cards.length;
      }
    }
    if (source === 'questionLinks') return { ok: true, count: entries.length, links, status: 'association-review' };
    return { ok: true, count: rows.length, rows, table: source === 'recite' ? 'recite' : 'pins', status: 'projectable' };
  }

  function readCatalog(head, read) {
    if (!isObject(head) || head.slim === true || head.complete === false || !Array.isArray(head.items)) {
      fail('INCOMPLETE_CATALOG');
    }
    if (!head.sharded) {
      if (head.items.length > maxRows) fail('LIMIT_EXCEEDED');
      if (head.count !== undefined && head.count !== head.items.length) fail('CATALOG_COUNT_MISMATCH');
      return head;
    }

    const generation = String(head.shardAt);
    if (!/^\d{1,32}$/.test(generation) || !Number.isInteger(head.shards) ||
        head.shards < 1 || head.shards > maxShards || !Number.isInteger(head.count) ||
        head.count < 0 || head.count > maxRows || head.items.length !== 0) fail('INVALID_SHARD_MANIFEST');
    const items = [];
    for (let index = 0; index < head.shards; index++) {
      const shard = read(sources.catalog + '.shard.' + generation + '.' + index);
      if (!isObject(shard) || !Array.isArray(shard.items) || !shard.items.length) fail('MISSING_OR_INVALID_SHARD');
      if ((shard.gen !== undefined && String(shard.gen) !== generation) ||
          (shard.i !== undefined && shard.i !== index)) fail('SHARD_IDENTITY_MISMATCH');
      if (items.length + shard.items.length > head.count) fail('CATALOG_COUNT_MISMATCH');
      for (const item of shard.items) items.push(item);
    }
    if (items.length !== head.count) fail('CATALOG_COUNT_MISMATCH');
    return { ...head, items, complete: true };
  }

  // A doc: noteid may identify the excerpt's host card, so its presence
  // cannot prove that a longer legacy excerpt is recoverable from the host.
  function countLongDocumentExcerpts(catalog) {
    return catalog.items.filter(item => isObject(item) &&
      (String(item.id).startsWith('doc:') || item.source === 'document') &&
      (Number(item.rawLen) > 160 || (typeof item.raw === 'string' && item.raw.length > 160))).length;
  }

  function inspectSources(storage, bridge, projections) {
    const result = { ok: false, scope: 'shadow-and-progress-preflight', mode: 'read-only',
      sourceStable: false, migrationVerified: false, tables: {}, progress: {} };
    if (!storage || typeof storage.getItem !== 'function' || !bridge || typeof bridge.planShadow !== 'function') {
      result.code = 'PREFLIGHT_DEPENDENCY_MISSING';
      return result;
    }

    const observed = new Map();
    let chars = 0;
    function readRaw(key) {
      try {
        const raw = storage.getItem(key);
        if (raw === null || typeof raw === 'string') return raw;
      } catch (_) {}
      fail('SOURCE_READ_FAILED');
    }
    function read(key) {
      const raw = readRaw(key);
      observed.set(key, raw);
      if (raw === null) return null;
      chars += raw.length;
      if (chars > maxChars) fail('LIMIT_EXCEEDED');
      let value;
      try { value = JSON.parse(raw); } catch (_) { fail('INVALID_SOURCE_JSON'); }
      if (!isObject(value)) fail('INVALID_SOURCE_OBJECT');
      return value;
    }

    for (const [table, key] of Object.entries(sources)) {
      let status;
      try {
        let value = read(key);
        if (value === null) {
          result.tables[table] = { status: 'absent' };
          continue;
        }
        if (table === 'catalog') value = readCatalog(value, read);
        const plan = bridge.planShadow(key, value, 'preflight');
        if (!plan.ok) {
          status = { status: 'blocked', code: plan.code };
        } else {
          const review = table === 'catalog' ? countLongDocumentExcerpts(value) : 0;
          status = review ? { status: 'blocked', code: 'DOCUMENT_EXCERPT_REVIEW_REQUIRED', entries: review } :
            { status: 'projectable', rows: plan.rows.length };
          if (projections && !review) {
            for (const row of plan.rows) projections.push({ store: table, key: row[plan.keyPath], value: row });
            if (plan.metadata) projections.push({ store: 'meta', key: plan.metadata.key, value: plan.metadata });
          }
        }
      } catch (error) {
        status = { status: 'blocked', code: /^[A-Z_]+$/.test(error.message) ? error.message : 'PREFLIGHT_FAILED' };
      }
      result.tables[table] = status;
    }

    for (const [source, key] of Object.entries(progressSources)) {
      let status;
      try {
        const value = read(key);
        if (value === null) {
          status = { status: 'absent' };
        } else {
          const plan = planProgress(source, value);
          status = plan.ok ? { status: plan.status, rows: plan.count } : { status: 'blocked', code: plan.code };
          if (plan.links !== undefined) status.links = plan.links;
          if (projections && plan.ok && plan.rows) {
            for (const row of plan.rows) {
              projections.push({ store: plan.table, key: row.itemId || row.id, value: row });
            }
          }
        }
      } catch (error) {
        status = { status: 'blocked', code: /^[A-Z_]+$/.test(error.message) ? error.message : 'PREFLIGHT_FAILED' };
      }
      result.progress[source] = status;
    }

    const statuses = Object.values(result.tables).concat(Object.values(result.progress));
    function sourceStable() {
      try { return Array.from(observed).every(([key, raw]) => readRaw(key) === raw); }
      catch (_) { return false; }
    }
    result.sourceStable = sourceStable();
    if (projections) projections.sourceStable = sourceStable;
    if (!result.sourceStable) result.code = 'SOURCE_CHANGED_OR_UNREADABLE';
    else if (statuses.some(table => table.status === 'blocked')) result.code = 'SOURCE_BLOCKED';
    else if (statuses.some(table => table.status === 'association-review')) result.code = 'ASSOCIATION_REVIEW_REQUIRED';
    else if (statuses.every(table => table.status === 'absent')) result.code = 'NO_LEGACY_SOURCES';
    else result.ok = true;
    return result;
  }

  function preflight(storage, bridge) {
    return inspectSources(storage, bridge);
  }

  const progressBackupFormat = 'mnhub.legacy-progress/1';

  function validateProgressSnapshot(snapshot) {
    if (!isObject(snapshot) || Object.keys(snapshot).length !== Object.keys(progressSources).length) {
      return { ok: false, code: 'INVALID_PROGRESS_BACKUP' };
    }
    const counts = {};
    for (const source of Object.keys(progressSources)) {
      if (!Object.prototype.hasOwnProperty.call(snapshot, source)) return { ok: false, code: 'INVALID_PROGRESS_BACKUP' };
      const raw = snapshot[source];
      if (raw === null) { counts[source] = 0; continue; }
      if (typeof raw !== 'string') return { ok: false, code: 'INVALID_PROGRESS_BACKUP' };
      let value;
      try { value = JSON.parse(raw); }
      catch (_) { return { ok: false, code: 'INVALID_PROGRESS_BACKUP' }; }
      const plan = planProgress(source, value);
      if (!plan.ok) return { ok: false, code: plan.code };
      counts[source] = plan.count;
    }
    return { ok: true, counts };
  }

  function progressSnapshot(storage) {
    return Object.fromEntries(Object.entries(progressSources).map(([source, key]) => [source, storage.getItem(key)]));
  }

  function progressMatches(storage, snapshot) {
    return Object.entries(progressSources).every(([source, key]) => storage.getItem(key) === snapshot[source]);
  }

  async function createProgressBackup(storage, backup) {
    try {
      const snapshot = progressSnapshot(storage);
      const check = validateProgressSnapshot(snapshot);
      if (!check.ok) return check;
      if (Object.values(snapshot).every(raw => raw === null)) return { ok: false, code: 'NO_PROGRESS_SOURCES' };
      const payload = JSON.stringify(snapshot);
      const hash = await backup.checksum(payload);
      if (!hash.ok) return hash;
      const text = JSON.stringify({ format: progressBackupFormat, payload, sha256: hash.hash });
      if (new global.TextEncoder().encode(text).length > backup.maxBytes) return { ok: false, code: 'BACKUP_TOO_LARGE' };
      if (!progressMatches(storage, snapshot)) return { ok: false, code: 'SOURCE_CHANGED_OR_UNREADABLE' };
      return { ok: true, text, counts: check.counts, sha256: hash.hash };
    } catch (_) { return { ok: false, code: 'PROGRESS_BACKUP_FAILED' }; }
  }

  async function readProgressBackup(backup, text) {
    try {
      if (typeof text !== 'string' || text.length > backup.maxBytes ||
          new global.TextEncoder().encode(text).length > backup.maxBytes) {
        return { ok: false, code: 'BACKUP_TOO_LARGE_OR_INVALID' };
      }
      const envelope = JSON.parse(text);
      if (!envelope || envelope.format !== progressBackupFormat || typeof envelope.payload !== 'string' ||
          typeof envelope.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.sha256)) {
        return { ok: false, code: 'INVALID_PROGRESS_BACKUP' };
      }
      const hash = await backup.checksum(envelope.payload);
      if (!hash.ok) return hash;
      if (hash.hash !== envelope.sha256) return { ok: false, code: 'CHECKSUM_MISMATCH' };
      const snapshot = JSON.parse(envelope.payload);
      const check = validateProgressSnapshot(snapshot);
      if (!check.ok) return check;
      return { ok: true, counts: check.counts, sha256: hash.hash, snapshot };
    } catch (_) { return { ok: false, code: 'PROGRESS_BACKUP_VERIFY_FAILED' }; }
  }

  async function verifyProgressBackup(storage, backup, text) {
    const { snapshot, ...report } = await readProgressBackup(backup, text);
    if (!report.ok) return report;
    try { return { ...report, sourceMatches: progressMatches(storage, snapshot) }; }
    catch (_) { return { ok: false, code: 'SOURCE_READ_FAILED' }; }
  }

  async function rehearseProgressRestore(backup, text, target) {
    const { snapshot, ...report } = await readProgressBackup(backup, text);
    if (!report.ok) return report;
    const rows = Object.entries(snapshot).map(([source, raw]) => {
      const key = 'mnhub.trial.migration.progress.' + source;
      return { store: 'meta', key, value: { key, raw } };
    });
    const verified = await runTrialRows(target, rows, () => true);
    return { ok: verified.ok, code: verified.code, sha256: report.sha256, counts: report.counts,
      archiveReadbackVerified: verified.projectionVerified === true, rollbackVerified: verified.rollbackVerified === true };
  }

  async function runShadowTrial(storage, bridge, target) {
    const rows = [];
    const report = inspectSources(storage, bridge, rows);
    if (!report.sourceStable || (!report.ok && report.code !== 'ASSOCIATION_REVIEW_REQUIRED')) {
      return { ok: false, code: report.code, preflight: report };
    }
    return { ...await runTrialRows(target, rows, rows.sourceStable), migrationVerified: false, preflight: report };
  }

  async function runTrialRows(target, rows, sourceStable) {
    const failResult = (code, details) => ({ ok: false, code, ...details });
    if (!target || target.dbVersion !== 1 ||
        !/^mnhub\.trial\.migration\.[a-z0-9-]+$/.test(target.dbName || '') ||
        typeof target.transaction !== 'function' || typeof target.open !== 'function' ||
        typeof target.close !== 'function') return failResult('ISOLATED_TARGET_REQUIRED');
    if (!rows.length || rows.length > 6000) return failResult('TRIAL_ROW_COUNT');
    const scopes = ['catalog', 'quiz', 'wrongbook', 'mastery', 'recite', 'pins', 'meta'];
    const countOps = scopes.map(store => ({ store, op: 'count' }));
    const counts = Object.fromEntries(scopes.map(store => [store, 0]));
    for (const row of rows) counts[row.store]++;
    let wrote = false, verified = false, rollbackVerified = false;
    async function matches(expectRows) {
      const ops = expectRows ? countOps.concat(rows.map(row => ({
        store: row.store, op: 'get', key: row.key
      }))) : countOps;
      const result = await target.transaction(scopes, 'readonly', ops);
      return result.ok && Array.isArray(result.data) && result.data.length === ops.length &&
        scopes.every((store, index) => result.data[index]?.value === (expectRows ? counts[store] : 0)) &&
        (!expectRows || rows.every((row, index) => JSON.stringify(result.data[scopes.length + index]?.value) ===
          JSON.stringify(row.value)));
    }
    // The receipt aborts this restore if another panel claimed the same
    // isolated target after both panels observed it empty.
    const receiptKey = 'mnhub.trial.migration.receipt';
    rows.push({ store: 'meta', key: receiptKey, value: { key: receiptKey } });
    counts.meta++;
    try {
      const opened = await target.open();
      if (!opened.ok || opened.data?.name !== target.dbName) return failResult('TARGET_OPEN_FAILED');
      if (!(await matches(false))) return failResult('TARGET_NOT_EMPTY_OR_UNREADABLE');
      if (!sourceStable()) return failResult('SOURCE_CHANGED_OR_UNREADABLE');
      const added = await target.transaction(scopes, 'readwrite', rows.map(row => ({
        store: row.store, op: 'add', value: row.value
      })));
      if (!added.ok) return failResult('TRIAL_WRITE_FAILED');
      wrote = true;
      verified = await matches(true);
    } catch (_) {
      if (!wrote) return failResult('TRIAL_STORE_FAILED');
    } finally {
      if (wrote) {
        try {
          const removed = await target.transaction(scopes, 'readwrite', rows.map(row => ({
            store: row.store, op: 'delete', key: row.key
          })));
          rollbackVerified = removed.ok && await matches(false);
        } catch (_) {}
      }
      try { await target.close(); } catch (_) {}
    }
    const stable = sourceStable();
    const outcome = {
      ok: verified && rollbackVerified && stable, projectionVerified: verified, rollbackVerified,
      sourceStable: stable, counts
    };
    if (!rollbackVerified) outcome.code = 'TRIAL_ROLLBACK_UNVERIFIED';
    else if (!verified) outcome.code = 'TRIAL_READBACK_UNVERIFIED';
    else if (!stable) outcome.code = 'SOURCE_CHANGED_OR_UNREADABLE';
    return outcome;
  }

  async function reviewQuestionLinks(storage, api) {
    if (!api || typeof api.batchGet !== 'function') return { status: 'NATIVE_CHECK_UNAVAILABLE' };
    const key = progressSources.questionLinks;
    let raw;
    let value;
    try {
      raw = storage.getItem(key);
      if (raw === null) return { status: 'SOURCE_ABSENT' };
      if (typeof raw !== 'string' || raw.length > maxChars) return { status: 'LIMIT_EXCEEDED' };
      value = JSON.parse(raw);
    } catch (_) {
      return { status: 'SOURCE_READ_FAILED' };
    }
    const plan = planProgress('questionLinks', value);
    if (!plan.ok) return { status: plan.code };
    const endpoints = new Set();
    for (const [question, linked] of Object.entries(value)) {
      endpoints.add(question);
      for (const card of Array.isArray(linked) ? linked : [linked]) endpoints.add(card);
      if (endpoints.size > maxRows) return { status: 'LIMIT_EXCEEDED' };
    }
    const ids = Array.from(endpoints);
    const found = new Set();
    try {
      for (let start = 0; start < ids.length; start += 200) {
        const batch = ids.slice(start, start + 200);
        const requested = new Set(batch);
        const result = await api.batchGet(batch, { addons: [] });
        const items = result && result.data && result.data.items;
        if (!result || result.ok !== true || !Array.isArray(items)) return { status: 'NATIVE_CHECK_FAILED' };
        for (const row of items) {
          if (row && row.found === true && requested.has(row.noteid)) found.add(row.noteid);
        }
        if (storage.getItem(key) !== raw) return { status: 'SOURCE_CHANGED' };
      }
    } catch (_) {
      return { status: 'NATIVE_CHECK_FAILED' };
    }
    let verifiedLinks = 0;
    for (const [question, linked] of Object.entries(value)) {
      if (!found.has(question)) continue;
      for (const card of Array.isArray(linked) ? linked : [linked]) {
        if (found.has(card)) verifiedLinks++;
      }
    }
    return {
      status: verifiedLinks === plan.links && found.size === ids.length ? 'ENDPOINTS_FOUND' : 'ENDPOINTS_UNCONFIRMED',
      links: plan.links, verifiedLinks, endpoints: ids.length, foundEndpoints: found.size
    };
  }

  global.MNMigrationPreflight = {
    preflight, planProgress, reviewQuestionLinks, runShadowTrial, createProgressBackup, verifyProgressBackup,
    rehearseProgressRestore
  };
})(typeof window !== 'undefined' ? window : globalThis);
