/* Offline backup and recovery drill for disposable IndexedDB databases. */
(function (global) {
  'use strict';

  const format = 'mnhub.trial.backup/1';
  const tables = { catalog: 'id', quiz: 'id', wrongbook: 'id', mastery: 'itemId' };
  const names = Object.keys(tables);
  const maxRows = 6000;
  const maxBytes = 8 * 1024 * 1024;
  const pageSize = 100;
  const restoreReceiptKey = 'mnhub.trial.backup.restore-receipt';

  function failure(code) { return { ok: false, code }; }

  function isTrial(store, kind) {
    const namespace = kind === 'source' ? /^mnhub\.trial\.backup-source\.[a-z0-9-]+$/ :
      /^mnhub\.trial\.backup-target\.[a-z0-9-]+$/;
    return store && typeof store.dbName === 'string' && namespace.test(store.dbName) && store.dbVersion === 1;
  }

  async function digest(text) {
    if (text.length > maxBytes) return failure('BACKUP_TOO_LARGE');
    if (!global.crypto || !global.crypto.subtle || !global.TextEncoder) return failure('SHA256_UNAVAILABLE');
    const bytes = new global.TextEncoder().encode(text);
    if (bytes.length > maxBytes) return failure('BACKUP_TOO_LARGE');
    const buffer = await global.crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
    return { ok: true, hash };
  }

  function prepare(payload) {
    if (!payload || payload.version !== 1 || !Array.isArray(payload.tables) || payload.tables.length !== names.length) {
      return failure('INVALID_MANIFEST');
    }
    const entries = [];
    const counts = Object.create(null);
    for (let index = 0; index < names.length; index++) {
      const name = names[index];
      const table = payload.tables[index];
      if (!table || table.name !== name || !Number.isInteger(table.count) || table.count < 0 ||
          !Array.isArray(table.batches)) return failure('INVALID_MANIFEST');
      const seen = new Set();
      for (const batch of table.batches) {
        if (!Array.isArray(batch) || !batch.length || batch.length > pageSize) return failure('INVALID_BATCH');
        for (const row of batch) {
          const key = row && row[tables[name]];
          if (!row || typeof row !== 'object' || Array.isArray(row) ||
              typeof key !== 'string' || !key || seen.has(key)) return failure('INVALID_OR_DUPLICATE_ROW');
          if (entries.length === maxRows) return failure('BACKUP_TOO_LARGE');
          seen.add(key);
          entries.push({ store: name, key, value: row });
        }
      }
      if (seen.size !== table.count) return failure('COUNT_MISMATCH');
      counts[name] = table.count;
    }
    return { ok: true, entries, counts };
  }

  function countOps(scope) { return scope.map(store => ({ store, op: 'count' })); }

  async function verify(store, scope, entries, counts) {
    const ops = countOps(scope).concat(entries.map(row => ({ store: row.store, op: 'get', key: row.key })));
    const readback = await store.transaction(scope, 'readonly', ops);
    if (!readback.ok || !Array.isArray(readback.data) || readback.data.length !== ops.length) return false;
    return scope.every((name, index) => readback.data[index]?.value === (counts[name] || 0)) &&
      entries.every((row, index) => JSON.stringify(readback.data[scope.length + index]?.value) === JSON.stringify(row.value));
  }

  async function backup(source) {
    if (!isTrial(source, 'source')) return failure('ISOLATED_SOURCE_REQUIRED');
    try {
      const start = await source.transaction(names, 'readonly', countOps(names));
      if (!start.ok) return failure(start.error?.code || 'SOURCE_READ_FAILED');
      if (!Array.isArray(start.data) || start.data.length !== names.length || start.data.some(entry =>
        !entry || !Number.isInteger(entry.value) || entry.value < 0)) return failure('SOURCE_READ_FAILED');
      const expected = start.data.map(entry => entry.value);
      if (expected.reduce((sum, total) => sum + total, 0) > maxRows) return failure('BACKUP_TOO_LARGE');

      const payload = { version: 1, tables: [] };
      let size = 0;
      for (let index = 0; index < names.length; index++) {
        const name = names[index];
        const count = expected[index];
        const batches = [];
        for (let offset = 0; offset < count; offset += pageSize) {
          const page = await source.paginate(name, { page: offset / pageSize + 1, pageSize });
          if (!page.ok) return failure(page.error?.code || 'SOURCE_READ_FAILED');
          const items = page.data?.items;
          if (!Array.isArray(items) || items.length !== Math.min(pageSize, count - offset) ||
              page.data.hasMore !== (offset + pageSize < count)) return failure('SOURCE_CHANGED');
          size += JSON.stringify(items).length;
          if (size > maxBytes) return failure('BACKUP_TOO_LARGE');
          batches.push(items);
        }
        payload.tables.push({ name, count, batches });
      }
      const prepared = prepare(payload);
      if (!prepared.ok) return prepared;
      if (!(await verify(source, names, prepared.entries, prepared.counts))) return failure('SOURCE_VERIFY_FAILED');

      const serialized = JSON.stringify(payload);
      const hash = await digest(serialized);
      if (!hash.ok) return hash;
      const text = JSON.stringify({ format, payload: serialized, sha256: hash.hash });
      if (new global.TextEncoder().encode(text).length > maxBytes) return failure('BACKUP_TOO_LARGE');
      return { ok: true, text, counts: prepared.counts, sha256: hash.hash };
    } catch (error) {
      return failure('BACKUP_FAILED');
    }
  }

  async function inspect(text) {
    if (typeof text !== 'string') return failure('INVALID_BACKUP');
    if (text.length > maxBytes) return failure('BACKUP_TOO_LARGE');
    if (!global.TextEncoder) return failure('SHA256_UNAVAILABLE');
    if (new global.TextEncoder().encode(text).length > maxBytes) return failure('BACKUP_TOO_LARGE');
    let envelope;
    try { envelope = JSON.parse(text); } catch (error) { return failure('INVALID_BACKUP'); }
    if (!envelope || envelope.format !== format || typeof envelope.payload !== 'string' ||
        typeof envelope.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.sha256)) return failure('INVALID_BACKUP');
    const hash = await digest(envelope.payload);
    if (!hash.ok) return hash;
    if (hash.hash !== envelope.sha256) return failure('CHECKSUM_MISMATCH');
    let payload;
    try { payload = JSON.parse(envelope.payload); } catch (error) { return failure('INVALID_MANIFEST'); }
    return prepare(payload);
  }

  async function restore(target, text, options) {
    if (!isTrial(target, 'target')) return failure('ISOLATED_TARGET_REQUIRED');
    let committed = false;
    try {
      const prepared = await inspect(text);
      if (!prepared.ok) return prepared;
      if (options?.openTarget === true) {
        const opened = await target.open();
        if (!opened.ok || opened.data?.name !== target.dbName) return failure('TARGET_OPEN_FAILED');
      }
      const scope = target.stores();
      if (!(await verify(target, scope, [], Object.create(null)))) return failure('TARGET_NOT_EMPTY_OR_UNREADABLE');
      // Two restores can both observe an empty database. The fixed key makes
      // acceptance exclusive even when the files' business keys are disjoint.
      const receipt = { store: 'meta', key: restoreReceiptKey, value: { key: restoreReceiptKey } };
      const entries = [...prepared.entries, receipt];
      const ops = entries.map(row => ({ store: row.store, op: 'add', value: row.value }));
      const written = await target.transaction([...names, 'meta'], 'readwrite', ops);
      if (!written.ok) return failure(written.error?.code || 'RESTORE_WRITE_FAILED');
      committed = true;
      if (!(await verify(target, scope, entries, { ...prepared.counts, meta: 1 }))) {
        return { ok: false, code: 'RESTORE_VERIFY_FAILED', committed };
      }
      return { ok: true, counts: prepared.counts, restored: prepared.entries.length };
    } catch (error) {
      return { ok: false, code: 'RESTORE_FAILED', committed };
    }
  }

  global.MNBackupTrial = { backup, restore, checksum: digest, maxBytes };
})(typeof window !== 'undefined' ? window : globalThis);
