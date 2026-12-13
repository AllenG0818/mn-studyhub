/* Coordinates the workspace and review routes. The legacy index bridge is independent. */
(function (global) {
  'use strict';

  const isolated = 'mnhub.trial.business.candidate1';
  const formal = 'mnhub.study.v1';
  const rollbackName = /^mnhub\.trial\.business\.rollback-[a-f0-9]{32}$/;
  const authorityKey = 'mnhub.store.v1.business-authority';
  const lockName = 'mnhub.store.v1.business-cutover';
  const progress = [
    { source: 'vocab.recite.recite.deck.v1', plan: 'recite', collection: 'review', key: 'itemId' },
    { source: 'mn.quiz.recite.pins.v1', plan: 'quizPins', collection: 'quizPins', key: 'id' }
  ];
  const fail = code => ({ ok: false, code, error: { code } });
  const length = archive => archive.records.length + archive.review.length + archive.quizPins.length;
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  const equal = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
  const workspaceMerges = {
    'studyhub.work.docs.v1': { arrays: ['docs'], local: ['activeId', 'ui'] },
    'studyhub.work.pins.v1': { arrays: ['pins', 'recycle', 'folders', 'groups'], local: ['ui', 'uiCap', 'navCap'], seq: true },
    'studyhub.work.vault.v1': { arrays: ['items', 'folders'], local: ['ui'], seq: true }
  };

  function mergeWorkspace(key, old, current) {
    const rule = workspaceMerges[key];
    if (!rule) return fail('LEGACY_WORKSPACE_CONFLICT');
    const merged = { ...current };
    const ignored = new Set(rule.local.concat(rule.arrays));
    if (rule.seq) ignored.add('seq');
    if (key === 'studyhub.work.pins.v1') ignored.add('lastExportAt');
    if (key === 'studyhub.work.vault.v1') ignored.add('lastCollectAt');
    for (const field of new Set([...Object.keys(old), ...Object.keys(current)])) {
      if (!ignored.has(field) && !equal(old[field], current[field])) {
        return { ...fail('LEGACY_WORKSPACE_CONFLICT'), key, field };
      }
    }

    for (const field of rule.arrays) {
      const legacyRows = old[field] === undefined ? [] : old[field];
      const currentRows = current[field] === undefined ? [] : current[field];
      if (!Array.isArray(legacyRows) || !Array.isArray(currentRows)) {
        return { ...fail('LEGACY_WORKSPACE_CONFLICT'), key, field };
      }
      const known = new Map();
      const additions = [];
      for (const row of currentRows) {
        if (!row || typeof row.id !== 'string' || !row.id || known.has(row.id)) {
          return { ...fail('LEGACY_WORKSPACE_CONFLICT'), key, field };
        }
        known.set(row.id, row);
      }
      const oldSeen = new Set();
      for (const row of legacyRows) {
        if (!row || typeof row.id !== 'string' || !row.id || oldSeen.has(row.id) ||
            (known.has(row.id) && !equal(known.get(row.id), row))) {
          return { ...fail('LEGACY_WORKSPACE_CONFLICT'), key, field };
        }
        oldSeen.add(row.id);
        if (!known.has(row.id)) additions.push(row);
      }
      merged[field] = currentRows.concat(additions);
    }

    if (key === 'studyhub.work.pins.v1') {
      const active = new Set(merged.pins.map(row => row.id));
      if (merged.recycle.some(row => active.has(row.id))) {
        return { ...fail('LEGACY_WORKSPACE_CONFLICT'), key, field: 'recycle' };
      }
      if (old.lastExportAt !== current.lastExportAt) merged.lastExportAt = '';
    }
    if (key === 'studyhub.work.vault.v1') {
      const existingSourceKeys = new Map();
      for (const row of merged.items) {
        if (!row.srcKey) continue;
        if (existingSourceKeys.has(row.srcKey) && existingSourceKeys.get(row.srcKey) !== row.id) {
          return { ...fail('LEGACY_WORKSPACE_CONFLICT'), key, field: 'items' };
        }
        existingSourceKeys.set(row.srcKey, row.id);
      }
      if (old.lastCollectAt !== current.lastCollectAt) merged.lastCollectAt = '';
    }
    if (rule.seq) merged.seq = Math.max(Number(old.seq) || 0, Number(current.seq) || 0);
    return { ok: true, value: merged };
  }

  function mergedArchive(archive, legacy) {
    const updates = new Map(legacy.merges.map(row => [row.key, row]));
    return {
      ...archive,
      records: archive.records.map(row => updates.get(row.key) || row).concat(legacy.missing.records),
      review: archive.review.concat(legacy.missing.review),
      quizPins: archive.quizPins.concat(legacy.missing.quizPins)
    };
  }

  function comparable(archive) {
    return JSON.stringify([
      archive.records.slice().sort((a, b) => a.key.localeCompare(b.key)),
      archive.review.slice().sort((a, b) => a.itemId.localeCompare(b.itemId)),
      archive.quizPins.slice().sort((a, b) => a.id.localeCompare(b.id))
    ].map(canonical));
  }

  function make(connection, storage, locks) {
    function readAuthority() {
      const name = storage.getItem(authorityKey);
      if (name === null) return isolated;
      if (name === formal || rollbackName.test(name)) return name;
      throw Error('INVALID_AUTHORITY');
    }

    async function locked(action) {
      if (!locks || typeof locks.request !== 'function') return fail('LOCKS_UNAVAILABLE');
      try { return await locks.request(lockName, { mode: 'exclusive' }, action); }
      catch (_) { return fail('AUTHORITY_OR_STORAGE_UNAVAILABLE'); }
    }

    let selected;
    try { selected = readAuthority(); } catch (_) { selected = isolated; }
    const target = connection(selected);
    const guarded = { dbName: selected, dbVersion: target.dbVersion, close: () => target.close() };
    for (const method of ['open', 'get', 'getAll', 'transaction', 'compareAndSwap']) {
      guarded[method] = (...args) => locked(async () =>
        readAuthority() === selected ? target[method](...args) : fail('REOPEN_REQUIRED'));
    }

    function snapshotStore(name, db = connection(name)) {
      return global.MNBusinessStore.make(db, name === formal);
    }

    async function legacyCheck(source, archive) {
      const baseline = new Map();
      const merges = [];
      const missing = { format: archive.format, records: [], review: [], quizPins: [] };
      function readLegacy(key) {
        const raw = storage.getItem(key);
        baseline.set(key, raw);
        return raw;
      }
      const current = new Map(archive.records.map(row => [row.key, row.value]));
      for (const row of source.legacyRecords(readLegacy)) {
        if (!current.has(row.key)) missing.records.push(row);
        else if (!equal(current.get(row.key), row.value)) {
          const safe = mergeWorkspace(row.key, row.value, current.get(row.key));
          if (!safe.ok) return safe;
          merges.push({ key: row.key, value: safe.value });
        }
      }
      for (const item of progress) {
        const raw = readLegacy(item.source);
        if (raw === null) continue;
        const checked = global.MNMigrationPreflight?.planProgress(item.plan, JSON.parse(raw));
        if (!checked?.ok) return fail('LEGACY_PROGRESS_UNVERIFIED');
        const records = new Map(archive[item.collection].map(row => [row[item.key], row]));
        for (const row of checked.rows) {
          const key = row[item.key];
          if (!records.has(key)) missing[item.collection].push(row);
          else if (JSON.stringify(canonical(row)) !== JSON.stringify(canonical(records.get(key)))) {
            return fail('LEGACY_PROGRESS_CONFLICT');
          }
        }
      }
      const linkKey = 'com.allen.quiz.kpCardMap.v1';
      const linkRaw = baseline.get(linkKey);
      if (linkRaw && Object.keys(JSON.parse(linkRaw)).length) {
        const result = await global.MNMigrationPreflight?.reviewQuestionLinks(storage, global.MNAPI);
        if (result?.status !== 'ENDPOINTS_FOUND') return fail('LEGACY_LINKS_UNVERIFIED');
      }
      return { ok: true, missing, merges, stable: () => Array.from(baseline).every(([key, raw]) => storage.getItem(key) === raw) };
    }

    function uniqueName(prefix) {
      const random = global.crypto.getRandomValues(new Uint8Array(16));
      return 'mnhub.trial.business.' + prefix + Array.from(random, b => b.toString(16).padStart(2, '0')).join('');
    }

    function transition(text, toFormal) {
      return locked(async () => {
        if (typeof text !== 'string' || text.length > 32 * 1024 * 1024) return fail('INVALID_BACKUP_SIZE');
        const from = readAuthority();
        if (from !== selected) return fail('REOPEN_REQUIRED');
        if ((from === formal) === toFormal) return fail('ALREADY_ON_REQUESTED_AUTHORITY');

        const source = snapshotStore(from, target);
        const archive = await source.readBackupSnapshot();
        if (!archive.ok) return archive;
        let file;
        try {
          file = JSON.parse(text);
          if (file.format !== archive.format) return fail('BACKUP_SOURCE_MISMATCH');
        } catch (_) { return fail('INVALID_BACKUP'); }
        const legacy = toFormal ? await legacyCheck(source, archive) : { ok: true, stable: () => true };
        if (!legacy.ok) return legacy;
        const merge = toFormal && legacy.merges.length > 0;
        const expected = merge ? mergedArchive(archive, legacy) : archive;
        try {
          if (comparable(file) !== comparable(expected)) return fail(merge ? 'MERGED_BACKUP_REQUIRED' : 'BACKUP_SOURCE_MISMATCH');
        } catch (_) { return fail('INVALID_BACKUP'); }
        if (toFormal && !merge && length(legacy.missing)) return fail('LEGACY_DATA_MISSING');
        const verifiedBackup = await global.MNBusinessStore.rehearseRestore(connection(uniqueName('restore-')), text);
        if (!verifiedBackup.ok) return fail('BACKUP_REHEARSAL_FAILED');

        const nextName = toFormal ? formal : uniqueName('rollback-');
        const destination = snapshotStore(nextName);
        const before = await destination.readBackupSnapshot();
        if (!before.ok) return before;
        if (length(before) && comparable(before) !== comparable(expected)) return fail('DESTINATION_CONFLICT');
        if (!length(before)) {
          const restored = await destination.restoreBackup(text);
          if (!restored.ok) return restored;
        }
        const after = await destination.readBackupSnapshot();
        const finalSource = await source.readBackupSnapshot();
        if (!after.ok || !finalSource.ok || comparable(after) !== comparable(expected) ||
            comparable(finalSource) !== comparable(archive) || !legacy.stable() || readAuthority() !== from) {
          return fail('SOURCE_OR_DESTINATION_CHANGED');
        }
        storage.setItem(authorityKey, nextName);
        if (readAuthority() !== nextName) return fail('AUTHORITY_WRITE_UNVERIFIED');
        return { ok: true, authority: nextName, count: length(expected), reopenRequired: true };
      });
    }

    function prepareLegacy() {
      return locked(async () => {
        if (readAuthority() !== selected) return fail('REOPEN_REQUIRED');
        if (selected === formal) return fail('ALREADY_ON_REQUESTED_AUTHORITY');
        const source = snapshotStore(selected, target);
        const archive = await source.readBackupSnapshot();
        if (!archive.ok) return archive;
        const legacy = await legacyCheck(source, archive);
        if (!legacy.ok) return legacy;
        if (!legacy.stable()) return fail('LIVE_LEGACY_CHANGED');
        if (legacy.merges.length) {
          const combined = JSON.stringify(mergedArchive(archive, legacy));
          const verified = await global.MNBusinessStore.rehearseRestore(connection(uniqueName('restore-')), combined);
          if (!verified.ok || !legacy.stable()) return fail('BACKUP_REHEARSAL_FAILED');
          return { ok: true, mergedBackup: combined, count: legacy.merges.length + length(legacy.missing) };
        }
        const count = length(legacy.missing);
        if (!count) return { ok: true, count };
        const restored = await source.restoreBackup(JSON.stringify(legacy.missing));
        if (!restored.ok) return restored;
        const after = await source.readBackupSnapshot();
        if (!after.ok) return after;
        const checked = await legacyCheck(source, after);
        if (!checked.ok || length(checked.missing) || !legacy.stable()) return fail('LEGACY_COPY_UNVERIFIED');
        return { ok: true, count, reopenRequired: true };
      });
    }

    return {
      target: guarded,
      store: snapshotStore(selected, guarded),
      selected,
      formal: selected === formal,
      supported: !!locks && typeof locks.request === 'function',
      prepareLegacy,
      promote: text => transition(text, true),
      rollback: text => transition(text, false)
    };
  }

  global.MNBusinessCutover = { make };
})(typeof window !== 'undefined' ? window : globalThis);
