/* Pure T4 association plan. Callers must supply globally complete observations. */
(function (global) {
  'use strict';

  const location = ['topicid', 'parent', 'bookmd5', 'page'];

  function index(rows) {
    if (!Array.isArray(rows)) return null;
    const result = new Map();
    for (const row of rows) {
      if (!row || typeof row.noteid !== 'string' || !row.noteid || result.has(row.noteid) ||
          typeof row.topicid !== 'string' || !row.topicid) return null;
      result.set(row.noteid, row);
    }
    return result;
  }

  function placement(row) {
    return Object.fromEntries(location.map(key => [key, row[key] ?? null]));
  }

  function reconcile(previous, observation) {
    if (!observation || observation.complete !== true || typeof observation.scanId !== 'string' || !observation.scanId) {
      return { ok: false, code: 'INCOMPLETE_NATIVE_SCAN' };
    }
    const old = index(previous);
    const current = index(observation.rows);
    if (!old || !current) return { ok: false, code: 'AMBIGUOUS_NATIVE_IDENTITY' };
    const checks = observation.confirmations || {};
    const next = [], changes = [];
    for (const [noteid, row] of current) {
      const prior = old.get(noteid);
      const record = { noteid, ...placement(row), title: row.title, digest: row.digest, state: 'ACTIVE' };
      next.push(record);
      if (!prior || prior.state === 'DELETED') {
        changes.push({ noteid, kind: prior ? 'restored' : 'added', to: placement(record) });
        continue;
      }
      if (location.some(key => (prior[key] ?? null) !== record[key])) {
        changes.push({ noteid, kind: 'moved', from: placement(prior), to: placement(record) });
      }
      if (typeof row.title === 'string' && typeof prior.title === 'string' && row.title !== prior.title) {
        changes.push({ noteid, kind: 'renamed' });
      }
      if (row.digest && prior.digest && row.digest !== prior.digest) changes.push({ noteid, kind: 'changed' });
    }

    for (const [noteid, prior] of old) {
      if (current.has(noteid)) continue;
      if (prior.state === 'DELETED') { next.push({ ...prior }); continue; }
      const confirmed = Object.prototype.hasOwnProperty.call(checks, noteid) && checks[noteid] === 'not-found';
      const second = confirmed && prior.state === 'SUSPECT' && prior.missingScan && prior.missingScan !== observation.scanId;
      if (second) {
        next.push({ ...prior, state: 'DELETED', missingScan: observation.scanId });
        changes.push({ noteid, kind: 'deleted' });
      } else {
        next.push({ ...prior, state: 'SUSPECT', missingScan: confirmed ? observation.scanId : null });
      }
    }
    return { ok: true, changes, next };
  }

  global.MNNativeAssociationPlan = { reconcile };
})(typeof window !== 'undefined' ? window : globalThis);
