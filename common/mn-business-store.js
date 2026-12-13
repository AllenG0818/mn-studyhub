/* IndexedDB transactions for plugin-owned records. No startup or legacy I/O. */
(function (global) {
  'use strict';

  const workbenchRoutes = new Map([
    ['studyhub.work.journal.v1', { table: 'journal', objectFields: ['days'] }],
    ['studyhub.work.tasks.v1', { table: 'tasks', arrayFields: ['goals', 'tasks', 'blocks'] }],
    ['studyhub.work.focus.v1', { table: 'focus', arrayFields: ['sessions'] }]
  ]);
  const routes = new Map([
    ['studyhub.work.docs.v1', { table: 'docs', field: 'docs' }],
    ['studyhub.work.pins.v1', { table: 'pins', field: 'pins' }],
    ['studyhub.work.vault.v1', { table: 'vault', field: 'items' }],
    ['com.allen.quiz.kpCardMap.v1', { table: 'meta' }],
    ...workbenchRoutes
  ]);
  const paper = global.MNPaperModel;
  if (paper) routes.set(paper.key, { table: 'attempts', validate: paper.validate, indexedOnly: true });
  const limit = 16 * 1024 * 1024;
  const archiveLimit = 32 * 1024 * 1024;
  const archiveFormat = 'mnhub.business.workspace/3';
  const previousArchiveFormat = 'mnhub.business.workspace/2';
  const denied = new Set(['__proto__', 'prototype', 'constructor']);
  const failure = code => ({ ok: false, code });
  const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
  function cardId(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 512 && !denied.has(value);
  }

  function validate(route, value) {
    if (!object(value)) return false;
    if (route.validate) return route.validate(value);
    if (route.field) return Array.isArray(value[route.field]);
    if (route.objectFields) return route.objectFields.every(field => object(value[field]));
    if (route.arrayFields) {
      return route.arrayFields.every(field => Array.isArray(value[field]) && value[field].every(object)) &&
        (route.table !== 'focus' || value.active == null || object(value.active));
    }
    return Object.keys(value).every(key => {
      const links = value[key];
      return cardId(key) && (cardId(links) ||
        (Array.isArray(links) && links.every(cardId)));
    });
  }

  function make(target, formal = false) {
    const snapshots = new Map();
    const drafts = new WeakMap();
    const revisions = new Map();
    if (!target || !(formal ? target.dbName === 'mnhub.study.v1' : /^mnhub\.trial\.business\.[a-z0-9-]+$/.test(target.dbName || '')) ||
        typeof target.open !== 'function' || typeof target.get !== 'function' ||
        typeof target.compareAndSwap !== 'function') throw Error('ISOLATED_TARGET_REQUIRED');

    async function hydrate(keys) {
      const selected = Array.from(new Set(keys));
      if (selected.length === 0 || selected.some(key => !routes.has(key))) return failure('OUT_OF_SCOPE');
      try {
        const opened = await target.open();
        if (!opened.ok || opened.data?.name !== target.dbName) return failure('OPEN_FAILED');
        const loaded = await Promise.all(selected.map(async key => {
          const revision = (revisions.get(key) || 0) + 1;
          revisions.set(key, revision);
          const route = routes.get(key);
          const result = await target.get(route.table, key);
          if (!result.ok || (result.data !== null && !validate(route, result.data.value))) {
            throw Error('READ_FAILED');
          }
          return { key, record: result.data, revision };
        }));
        if (loaded.some(row => revisions.get(row.key) !== row.revision)) return failure('READ_SUPERSEDED');
        for (const row of loaded) snapshots.set(row.key, row.record);
        return { ok: true };
      } catch (_) { return failure('READ_FAILED'); }
    }

    function draft(key, empty) {
      if (!snapshots.has(key)) return null;
      const current = snapshots.get(key);
      const value = JSON.parse(JSON.stringify(current ? current.value : empty));
      if (!validate(routes.get(key), value)) return null;
      drafts.set(value, { key, previous: current });
      return value;
    }

    async function read(key) {
      const route = routes.get(key);
      if (!route) return failure('OUT_OF_SCOPE');
      try {
        const opened = await target.open();
        if (!opened.ok || opened.data?.name !== target.dbName) return failure('OPEN_FAILED');
        const result = await target.get(route.table, key);
        if (!result.ok || (result.data !== null && !validate(route, result.data.value))) {
          return failure('READ_FAILED');
        }
        return { ok: true, value: result.data?.value ?? null };
      } catch (_) { return failure('READ_FAILED'); }
    }

    async function commit(key, value) {
      const route = routes.get(key);
      const context = object(value) && drafts.get(value);
      if (!route || !context || context.key !== key || !validate(route, value)) return failure('INVALID_DRAFT');
      const keyField = route.table === 'meta' ? 'key' : 'id';
      try {
        const json = JSON.stringify(value);
        if (json.length > limit || (global.TextEncoder && new global.TextEncoder().encode(json).length > limit)) {
          return failure('BUSINESS_RECORD_TOO_LARGE');
        }
        const replacement = { [keyField]: key, value: JSON.parse(json) };
        if (!validate(route, replacement.value)) return failure('INVALID_DRAFT');
        const saved = await target.compareAndSwap(route.table, key, context.previous, replacement);
        if (!saved.ok) {
          return failure(saved.error?.code === 'RECORD_CONFLICT' ? 'RECORD_CONFLICT' : 'WRITE_FAILED');
        }
        snapshots.set(key, replacement);
        revisions.set(key, (revisions.get(key) || 0) + 1);
        drafts.set(value, { key, previous: replacement });
        return { ok: true };
      } catch (_) { return failure('WRITE_FAILED'); }
    }

    function normalizeRows(archive) {
      if (!archive || (archive.format !== archiveFormat && archive.format !== previousArchiveFormat) ||
          !Array.isArray(archive.records) || !Array.isArray(archive.review) || !Array.isArray(archive.quizPins)) {
        return null;
      }
      const rows = [];
      const seen = new Set();
      function add(store, key, value) {
        const digest = JSON.stringify([store, key]);
        if (seen.has(digest)) return false;
        seen.add(digest);
        rows.push({ store, key, value });
        return true;
      }
      for (const row of archive.records) {
        const route = row && routes.get(row.key);
        if (!route || !validate(route, row.value) || JSON.stringify(row.value).length > limit) return null;
        const keyPath = route.table === 'meta' ? 'key' : 'id';
        if (!add(route.table, row.key, { [keyPath]: row.key, value: row.value })) return null;
      }
      for (const row of archive.review) {
        if (!object(row) || !cardId(row.itemId) || !add('recite', row.itemId, row)) return null;
      }
      for (const row of archive.quizPins) {
        if (!object(row) || row.ownerPlugin !== 'com.allen.quiz' || !cardId(row.noteid) ||
            row.id !== 'quiz:' + row.noteid || !Number.isFinite(row.at) || !add('pins', row.id, row)) return null;
      }
      return rows;
    }

    async function readBackupSnapshot() {
      try {
        const opened = await target.open();
        if (!opened.ok || opened.data?.name !== target.dbName) return failure('OPEN_FAILED');
        const scope = Array.from(new Set([...Array.from(routes.values(), route => route.table), 'recite']));
        const operations = Array.from(routes, ([key, route]) => ({ store: route.table, op: 'get', key }));
        operations.push({ store: 'recite', op: 'getAll' }, { store: 'pins', op: 'getAll' });
        const snapshot = await target.transaction(scope, 'readonly', operations);
        if (!snapshot.ok || !Array.isArray(snapshot.data) || snapshot.data.length !== operations.length) {
          return failure('BACKUP_READ_FAILED');
        }
        const records = [];
        for (let i = 0; i < routes.size; i++) {
          const key = operations[i].key;
          const row = snapshot.data[i]?.value;
          if (row === null) continue;
          if (!row || !validate(routes.get(key), row.value)) return failure('INVALID_BACKUP_ROW');
          records.push({ key, value: row.value });
        }
        const review = snapshot.data[routes.size]?.value;
        const pins = snapshot.data[routes.size + 1]?.value;
        if (!Array.isArray(pins)) return failure('INVALID_BACKUP_ROW');
        const quizPins = pins.filter(row => row && row.ownerPlugin === 'com.allen.quiz');
        const archive = { ok: true, format: archiveFormat, records, review, quizPins };
        if (!normalizeRows(archive)) return failure('INVALID_BACKUP_ROW');
        if (JSON.stringify(archive).length > archiveLimit) return failure('BACKUP_TOO_LARGE');
        return archive;
      } catch (_) { return failure('BACKUP_READ_FAILED'); }
    }

    async function restoreBackup(text) {
      if (typeof text !== 'string' || text.length > archiveLimit) return failure('INVALID_BACKUP_SIZE');
      try {
        const archive = JSON.parse(text);
        const rows = normalizeRows(archive);
        if (!rows) return failure('INVALID_BACKUP');
        const opened = await target.open();
        if (!opened.ok || opened.data?.name !== target.dbName) return failure('OPEN_FAILED');
        if (rows.length) {
          const scope = Array.from(new Set(rows.map(row => row.store)));
          const operations = rows.map(row => ({ store: row.store, op: 'add', value: row.value }));
          const restored = await target.transaction(scope, 'readwrite', operations);
          if (!restored.ok) return failure('RESTORE_CONFLICT_OR_WRITE_FAILED');
        }
        for (const key of routes.keys()) {
          snapshots.delete(key);
          revisions.set(key, (revisions.get(key) || 0) + 1);
        }
        return { ok: true, count: rows.length };
      } catch (_) { return failure('RESTORE_FAILED'); }
    }

    async function seedWorkbench(readLegacy) {
      try {
        const records = [];
        for (const key of workbenchRoutes.keys()) {
          const current = await read(key);
          if (!current.ok) return current;
          if (current.value !== null) continue;
          const text = readLegacy(key);
          if (text == null) continue;
          const value = JSON.parse(text);
          const route = workbenchRoutes.get(key);
          if (!object(value)) return failure('INVALID_LEGACY_WORKBENCH');
          for (const field of route.objectFields || []) if (value[field] == null) value[field] = {};
          for (const field of route.arrayFields || []) if (value[field] == null) value[field] = [];
          if (!validate(route, value)) return failure('INVALID_LEGACY_WORKBENCH');
          records.push({ key, value });
        }
        if (!records.length) return { ok: true };
        const result = await restoreBackup(JSON.stringify({ format: archiveFormat, records, review: [], quizPins: [] }));
        if (!result.ok && result.code !== 'RESTORE_CONFLICT_OR_WRITE_FAILED') return result;
        for (const row of records) {
          const checked = await read(row.key);
          if (!checked.ok) return checked;
          if (checked.value === null || (result.ok && JSON.stringify(checked.value) !== JSON.stringify(row.value))) {
            return failure('WORKBENCH_READBACK_FAILED');
          }
        }
        return { ok: true };
      } catch (_) { return failure('INVALID_LEGACY_WORKBENCH'); }
    }

    function legacyRecords(readLegacy) {
      const rows = [];
      for (const [key, route] of routes) {
        if (route.indexedOnly) continue;
        const raw = readLegacy(key);
        if (raw === null) continue;
        const value = JSON.parse(raw);
        if (!object(value)) throw Error('INVALID_LEGACY_RECORD');
        for (const field of route.objectFields || []) if (value[field] == null) value[field] = {};
        for (const field of route.arrayFields || []) if (value[field] == null) value[field] = [];
        if (!validate(route, value)) throw Error('INVALID_LEGACY_RECORD');
        rows.push({ key, value });
      }
      return rows;
    }

    return { hydrate, draft, read, commit, readBackupSnapshot, restoreBackup, seedWorkbench, legacyRecords };
  }

  async function rehearseRestore(target, text) {
    if (!target || !/^mnhub\.trial\.business\.restore-[a-f0-9]{32}$/.test(target.dbName)) {
      return failure('RESTORE_SANDBOX_REQUIRED');
    }
    try {
      const store = make(target);
      const archive = JSON.parse(text);
      const prior = await store.readBackupSnapshot();
      if (!prior.ok || prior.records.length || prior.review.length || prior.quizPins.length) {
        return failure('RESTORE_SANDBOX_NOT_EMPTY');
      }
      const restored = await store.restoreBackup(text);
      if (!restored.ok) return restored;
      const readback = await store.readBackupSnapshot();
      const comparable = snapshot => [
        snapshot.records.slice().sort((a, b) => a.key.localeCompare(b.key)),
        snapshot.review.slice().sort((a, b) => a.itemId.localeCompare(b.itemId)),
        snapshot.quizPins.slice().sort((a, b) => a.id.localeCompare(b.id))
      ];
      const archiveReadbackVerified = readback.ok && JSON.stringify(comparable(readback)) === JSON.stringify(comparable(archive));
      const operations = archive.records.map(row => ({ store: routes.get(row.key).table, op: 'delete', key: row.key }));
      operations.push(...archive.review.map(row => ({ store: 'recite', op: 'delete', key: row.itemId })));
      operations.push(...archive.quizPins.map(row => ({ store: 'pins', op: 'delete', key: row.id })));
      const scope = Array.from(new Set(operations.map(row => row.store)));
      const rolledBack = !operations.length || (await target.transaction(scope, 'readwrite', operations)).ok;
      const after = await store.readBackupSnapshot();
      const rollbackVerified = rolledBack && after.ok && !after.records.length && !after.review.length && !after.quizPins.length;
      return { ok: archiveReadbackVerified && rollbackVerified, count: restored.count, archiveReadbackVerified, rollbackVerified };
    } catch (_) { return failure('RESTORE_REHEARSAL_FAILED'); }
    finally { await target.close(); }
  }

  global.MNBusinessStore = { make, rehearseRestore };
})(typeof window !== 'undefined' ? window : globalThis);
