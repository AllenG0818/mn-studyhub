'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');

const context = vm.createContext({ crypto: webcrypto, TextEncoder, structuredClone });
for (const entry of ['mn-focus-sync-review.js', 'mn-focus-autosync-trial.js', 'mn-storage-center.js']) {
  vm.runInContext(readFileSync(path.join(__dirname, '..', 'common', entry), 'utf8'), context);
}
const api = context.MNStorageCenter;
const journal = 'studyhub.work.journal.v1';
const tasks = 'studyhub.work.tasks.v1';
const day = '2026-12-13';
const note = text => ({ text, updatedAt: '2026-12-13T05:00:00.000Z' });
const archive = records => ({ ok: true, format: 'mnhub.business.workspace/3', records, review: [], quizPins: [] });

test('verifies unified backups, distinguishes case-by-ID and invokes existing isolated restore', async () => {
  const key = 'studyhub.work.docs.v1';
  const snapshot = archive([{ key, value: { docs: [{ id: 'd1' }] } }]);
  snapshot.review.push({ itemId: 'review-1' });
  const workspace = { async readBackupSnapshot() { return snapshot; } };
  const file = await api.exportFile(workspace);
  const verified = await api.checkFile(file);
  assert.equal(verified.review[0].itemId, 'review-1');
  await assert.rejects(api.checkFile(file.replace('review-1', 'review-2')), /SHA-256/);
  assert.equal(api.compare(archive([]), verified).counts.review.added, 1);
  assert.equal(api.compare(snapshot, verified).counts.records.duplicates, 1);
  assert.equal(await api.restoreTrial(verified, async raw => {
    assert.equal(JSON.parse(raw).records[0].key, key);
    return { ok: true, sourceStable: true, archiveReadbackVerified: true, rollbackVerified: true, count: 2 };
  }), 2);
  await assert.rejects(api.restoreTrial(verified, async () => ({ ok: true })), /隔离恢复/);
});

test('checks cloud binding and excludes unrelated records from the journal/task snapshot', async () => {
  const raw = await api.cloudPacket({ async readBackupSnapshot() {
    return archive([{ key: journal, value: { days: {} } },
      { key: 'studyhub.work.docs.v1', value: { docs: [] } }]);
  } }, 'pair-a', 'mac');
  const received = await api.readCloud(raw, 'pair-a', 'mac');
  assert.equal(received.length, 1);
  assert.equal(received[0].key, journal);
  await assert.rejects(api.readCloud(raw, 'other', 'mac'), /绑定/);
});

test('journals stay intact across same-day conflict, explicit merge, backup and rollback', async () => {
  const original = { days: { [day]: note('本机正文') } };
  let local = structuredClone(original);
  const state = new Map();
  const workspace = {
    async read() { return { ok: true, value: structuredClone(local) }; },
    async hydrate() { return { ok: true }; },
    draft() { return structuredClone(local); },
    async commit(key, value) {
      assert.equal(key, journal);
      assert.ok([...state.values()].some(ticket => ['prepared', 'applied'].includes(ticket.phase)));
      local = structuredClone(value);
      return { ok: true };
    }
  };
  const dbName = context.MNFocusAutoSyncTrial.dbName;
  const store = { dbName, async open() { return { ok: true, data: { name: dbName } }; },
    async get(_, key) { return { ok: true, data: state.get(key) ?? null }; },
    async compareAndSwap(_, key, old, updated) {
      assert.equal(state.get(key) ?? null, old);
      state.set(key, updated);
      return { ok: true };
    }
  };
  const deps = { workspace, store, locks: { async request(_, action) { return action(); } } };
  const peer = { key: journal, value: { days: { [day]: note('对端正文'), '2026-12-12': note('补充') } } };
  const pending = await api.planWork(workspace, peer);
  assert.equal(pending.conflicts.length, 1);
  await assert.rejects(api.applyWork(deps, pending, peer), /存在冲突/);
  assert.deepEqual(local, original);
  const picked = await api.planWork(workspace, peer, 'remote');
  assert.equal(await api.applyWork(deps, picked, peer), 2);
  assert.equal(local.days[day].text, '对端正文');
  await api.rollbackWork(deps, journal);
  assert.deepEqual(local, original);
});

test('task merge verifies time-block references and exposes conflicting task versions', async () => {
  const workspace = { async read() { return { ok: true, value: {
    goals: [{ id: 'g' }], tasks: [{ id: 't', goalId: 'g', done: true }], blocks: []
  } }; } };
  const update = { key: tasks, value: { goals: [],
    tasks: [{ id: 't', goalId: 'g', done: false }], blocks: [{ id: 'b', taskId: 't' }] } };
  const plan = await api.planWork(workspace, update);
  assert.equal(plan.conflicts[0].scope, 'tasks');
  assert.equal(plan.result.tasks[0].done, true);
  update.value.blocks[0].taskId = 'missing';
  await assert.rejects(api.planWork(workspace, update), /关联的任务缺失/);
});

test('restores only missing rows through the existing transaction after verified backup and rehearsal', async () => {
  const existing = { key: journal, value: { days: { [day]: note('已有正文') } } };
  const fresh = { key: tasks, value: { tasks: [], goals: [], blocks: [] } };
  const local = archive([existing]);
  const remote = archive([existing, fresh]);
  const meta = new Map();
  let rehearsals = 0;
  let writes = 0;
  const workspace = {
    async readBackupSnapshot() { return structuredClone(local); },
    async restoreBackup(raw) {
      assert.equal(meta.size, 2);
      assert.equal(rehearsals, 1);
      const planned = JSON.parse(raw);
      assert.deepEqual(planned.records, [fresh]);
      local.records.push(...planned.records);
      writes++;
      return { ok: true };
    }
  };
  const dbName = context.MNFocusAutoSyncTrial.dbName;
  const store = { dbName,
    async open() { return { ok: true, data: { name: dbName } }; },
    async get(_, key) { return { ok: true, data: meta.get(key) ?? null }; },
    async compareAndSwap(_, key, previous, current) {
      assert.equal(meta.get(key) ?? null, previous);
      meta.set(key, current);
      return { ok: true };
    }
  };
  const deps = { workspace, store, locks: { async request(_, action) { return action(); } },
    async restore(raw) {
      rehearsals++;
      assert.deepEqual(JSON.parse(raw).records, [fresh]);
      return { ok: true, sourceStable: true, archiveReadbackVerified: true, rollbackVerified: true, count: 1 };
    }
  };
  const file = await api.exportFile({ async readBackupSnapshot() { return remote; } });
  const baseline = await api.read(workspace);
  assert.equal(await api.applyMissing(deps, file, baseline), 1);
  assert.equal(await api.applyMissing(deps, file, await api.read(workspace)), 0);
  await assert.rejects(api.applyMissing(deps, file, baseline), /已有变化/);
  assert.equal(writes, 1);
  const backup = await api.lastRestoreBackup(store);
  assert.deepEqual(JSON.parse(JSON.parse(backup).payload).records, [existing]);
  const mismatch = await api.exportFile({ async readBackupSnapshot() {
    return archive([{ ...existing, value: { days: { [day]: note('冲突正文') } } }]);
  } });
  await assert.rejects(api.applyMissing(deps, mismatch, await api.read(workspace)), /不同版本/);
  assert.equal(writes, 1);
});
