(function (global) {
  'use strict';
  const archiveFormat = 'mnhub.business.workspace/3';
  const fileLimit = 40 * 1024 * 1024;
  const cardLimit = 24 * 1024;
  const journalKey = 'studyhub.work.journal.v1';
  const taskKey = 'studyhub.work.tasks.v1';
  const supported = [journalKey, taskKey];
  const scopes = ['records', 'review', 'quizPins'];
  const keyOf = { records: row => row.key, review: row => row.itemId, quizPins: row => row.id };
  const text = JSON.stringify;

  function equal(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((item, index) => equal(item, b[index]));
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
  }

  function validate(snapshot) {
    if (snapshot?.format !== archiveFormat || !scopes.every(scope => Array.isArray(snapshot[scope]))) {
      throw Error('工作区快照格式不支持');
    }
    for (const scope of scopes) {
      const seen = new Set();
      for (const row of snapshot[scope]) {
        if (!row || typeof row !== 'object') throw Error('备份记录无效');
        const key = keyOf[scope](row);
        if (typeof key !== 'string' || !key || seen.has(key)) throw Error('备份存在无效或重复的记录 ID');
        seen.add(key);
      }
    }
    return Object.fromEntries([['format', archiveFormat], ...scopes.map(scope => [scope, snapshot[scope]])]);
  }

  async function read(workspace) {
    const value = await workspace.readBackupSnapshot();
    if (!value?.ok) throw Error('工作区备份读取失败（' + (value?.code || '无回执') + '）');
    return validate(value);
  }

  async function seal(format, body, limit) {
    const payload = text(body);
    const sha256 = await global.MNFocusSyncReview.hash(payload, limit);
    const raw = text({ format, payload, sha256 });
    if (new global.TextEncoder().encode(raw).length > limit) throw Error('文件或同步包超过容量');
    return raw;
  }

  async function open(raw, format, limit) {
    if (typeof raw !== 'string' || raw.length > limit ||
        new global.TextEncoder().encode(raw).length > limit) throw Error('文件或同步包超过容量');
    let outer;
    try { outer = JSON.parse(raw); }
    catch (_) { throw Error('JSON 无法解析，请选入完整备份文件'); }
    if (outer?.format !== format || typeof outer.payload !== 'string' ||
        outer.sha256 !== await global.MNFocusSyncReview.hash(outer.payload, limit)) {
      throw Error('备份格式或 SHA-256 校验不符');
    }
    return JSON.parse(outer.payload);
  }

  async function exportFile(workspace) {
    return seal('mnhub.storage-center/1', await read(workspace), fileLimit);
  }

  async function checkFile(raw) {
    return validate(await open(raw, 'mnhub.storage-center/1', fileLimit));
  }

  function compare(local, remote) {
    const merged = { format: archiveFormat };
    const counts = {};
    const conflicts = [];
    const missing = { format: archiveFormat };
    for (const scope of scopes) {
      missing[scope] = [];
      const table = new Map(local[scope].map(row => [keyOf[scope](row), row]));
      let added = 0;
      let duplicates = 0;
      for (const incoming of remote[scope]) {
        const id = keyOf[scope](incoming);
        if (!table.has(id)) { table.set(id, incoming); missing[scope].push(incoming); added++; }
        else if (equal(table.get(id), incoming)) duplicates++;
        else conflicts.push({ scope, id, local: table.get(id), remote: incoming });
      }
      counts[scope] = { source: remote[scope].length, added, duplicates };
      merged[scope] = [...table.values()];
    }
    return { merged, missing, counts, conflicts };
  }

  async function restoreTrial(snapshot, restore) {
    const result = await restore(text(validate(snapshot)));
    if (!result?.ok || !result.archiveReadbackVerified || !result.rollbackVerified || !result.sourceStable) {
      throw Error('隔离恢复、写后读回、回滚或来源核对未通过');
    }
    return result.count;
  }

  async function applyMissing({ workspace, store, locks, restore }, raw, baseline) {
    if (store?.dbName !== global.MNFocusAutoSyncTrial.dbName || typeof locks?.request !== 'function') {
      throw Error('工作区恢复备份库或并发锁不可用');
    }
    if (typeof workspace.restoreBackup !== 'function') throw Error('当前工作区未提供事务恢复接口');
    const snapshot = await checkFile(raw);
    return locks.request('mnhub.storage-center:whole-restore', async () => {
      const before = await read(workspace);
      if (!equal(before, baseline)) throw Error('本机工作区已有变化，请重新预览');
      const plan = compare(before, snapshot);
      if (plan.conflicts.length) throw Error('备份与本机有同 ID 的不同版本，请先核对');
      const count = scopes.reduce((sum, scope) => sum + plan.missing[scope].length, 0);
      if (!count) return 0;
      if (plan.missing.records.some(row => row.key === 'studyhub.work.focus.v1' && row.value?.active)) {
        throw Error('备份含进行中的计时器，请先完成原设备会话并重新导出');
      }
      await restoreTrial(plan.missing, restore);
      const opened = await store.open();
      if (!opened?.ok || opened.data?.name !== store.dbName) throw Error('恢复前备份库无法打开');
      const backup = await seal('mnhub.storage-center/1', before, fileLimit);
      const fingerprint = await global.MNFocusSyncReview.hash(backup, fileLimit);
      const key = 'storage-center-before-restore:' + fingerprint;
      const existing = await store.get('meta', key);
      if (!existing?.ok) throw Error('恢复前备份读取失败');
      if (existing.data === null) {
        const saved = await store.compareAndSwap('meta', key, null, { key, backup });
        if (!saved?.ok) throw Error('恢复前备份保存失败');
      }
      const verified = await store.get('meta', key);
      if (!verified?.ok || verified.data?.backup !== backup) throw Error('恢复前备份读回失败');
      const pointerKey = 'storage-center-last-restore-backup';
      const pointer = await store.get('meta', pointerKey);
      if (!pointer?.ok) throw Error('恢复前备份索引读取失败');
      if (pointer.data?.backupKey !== key) {
        const saved = await store.compareAndSwap('meta', pointerKey, pointer.data, { key: pointerKey, backupKey: key });
        const back = await store.get('meta', pointerKey);
        if (!saved?.ok || !back?.ok || back.data?.backupKey !== key) throw Error('恢复前备份索引未确认');
      }
      if (!equal(await read(workspace), before)) throw Error('工作区在备份后有变化，请重新预览');
      const result = await workspace.restoreBackup(text(plan.missing));
      if (!result?.ok) throw Error('正式追加恢复失败（' + (result?.code || '无回执') + '）');
      const after = await read(workspace);
      const check = compare(after, plan.merged);
      if (check.conflicts.length || scopes.some(scope => check.counts[scope].added)) {
        throw Error('正式写入后的快照尚未确认，请重新预览并核对恢复前备份');
      }
      return count;
    });
  }

  async function lastRestoreBackup(store) {
    if (store?.dbName !== global.MNFocusAutoSyncTrial.dbName) throw Error('恢复前备份库不可用');
    const opened = await store.open();
    if (!opened?.ok || opened.data?.name !== store.dbName) throw Error('恢复前备份库无法打开');
    const pointer = await store.get('meta', 'storage-center-last-restore-backup');
    const key = pointer?.data?.backupKey;
    if (!pointer?.ok || !/^storage-center-before-restore:[a-f0-9]{64}$/.test(key ?? '')) {
      throw Error('本机尚未生成恢复前备份');
    }
    const record = await store.get('meta', key);
    const backup = record?.data?.backup;
    if (!record?.ok || typeof backup !== 'string' ||
        key !== 'storage-center-before-restore:' + await global.MNFocusSyncReview.hash(backup, fileLimit)) {
      throw Error('恢复前备份读回失败');
    }
    await checkFile(backup);
    return backup;
  }

  function mergeWork(local, remote, key, choice) {
    const result = JSON.parse(text(local));
    const conflicts = [];
    let appended = 0;
    let replaced = 0;
    function append(map, rid, row, scope) {
      if (!map.has(rid)) { map.set(rid, row); appended++; }
      else if (!equal(map.get(rid), row)) {
        conflicts.push({ scope, id: rid, local: map.get(rid), remote: row });
        if (choice === 'remote') { map.set(rid, row); replaced++; }
      }
    }
    if (key === journalKey) {
      const days = new Map(Object.entries(local.days ?? {}));
      for (const [day, row] of Object.entries(remote.days ?? {})) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof row?.text !== 'string' ||
            row.text.length > 20000 || typeof row.updatedAt !== 'string') throw Error('日志项格式异常');
        append(days, day, row, 'days');
      }
      result.days = Object.fromEntries(days);
    } else if (key === taskKey) {
      for (const scope of ['goals', 'tasks', 'blocks']) {
        if (!Array.isArray(local[scope]) || !Array.isArray(remote[scope])) throw Error('任务快照格式异常');
        const table = new Map(local[scope].map(row => [row?.id, row]));
        if (table.size !== local[scope].length || table.has(undefined)) throw Error('本机有无效或重复任务 ID');
        const seen = new Set();
        for (const row of remote[scope]) {
          if (typeof row?.id !== 'string' || !row.id || seen.has(row.id)) throw Error('对端有无效或重复任务 ID');
          seen.add(row.id);
          append(table, row.id, row, scope);
        }
        result[scope] = [...table.values()];
      }
      const goals = new Set(result.goals.map(row => row.id));
      const tasks = new Set(result.tasks.map(row => row.id));
      for (const task of result.tasks) if (task.goalId && !goals.has(task.goalId)) throw Error('任务关联的目标缺失');
      for (const block of result.blocks) if (!tasks.has(block.taskId)) throw Error('时间块关联的任务缺失');
    } else throw Error('该类型使用整库备份入口');
    return { result, conflicts, appended, replaced };
  }

  const empty = key => key === journalKey ? { days: {} } : { goals: [], tasks: [], blocks: [] };

  async function planWork(workspace, row, choice = '') {
    if (!supported.includes(row?.key)) throw Error('请选择学习日志或任务');
    if (!['', 'local', 'remote'].includes(choice)) throw Error('冲突处理选项无效');
    const current = await workspace.read(row.key);
    if (!current?.ok) throw Error('正式记录读回失败');
    const from = current.value ?? empty(row.key);
    return { key: row.key, from, choice, ...mergeWork(from, row.value, row.key, choice) };
  }

  async function cloudPacket(workspace, identity, role) {
    const records = (await read(workspace)).records.filter(row => supported.includes(row.key));
    return seal('mnhub.storage-cloud/1', { identity, role, records }, cardLimit);
  }

  async function readCloud(raw, identity, role) {
    if (raw === undefined) return [];
    const packet = await open(raw, 'mnhub.storage-cloud/1', cardLimit);
    if (packet.identity !== identity || packet.role !== role || !Array.isArray(packet.records) ||
        packet.records.some(row => !supported.includes(row?.key))) throw Error('同步卡绑定或数据范围不一致');
    return validate({ format: archiveFormat, records: packet.records, review: [], quizPins: [] }).records;
  }

  async function applyWork({ workspace, store, locks }, expected, row) {
    if (typeof locks?.request !== 'function' || store?.dbName !== global.MNFocusAutoSyncTrial.dbName) {
      throw Error('合并备份库或并发锁不可用');
    }
    return locks.request('mnhub.storage-center:' + row.key, async () => {
      const current = await planWork(workspace, row, expected.choice);
      if (!equal(current, expected)) throw Error('数据已变化，请重新预览');
      if (current.conflicts.length && !current.choice) throw Error('存在冲突，请先核对两个版本');
      if (!current.appended && !current.replaced) return 0;
      const opened = await store.open();
      if (!opened?.ok || opened.data?.name !== store.dbName) throw Error('合并备份库打开失败');
      const payload = text(current);
      const digest = await global.MNFocusSyncReview.hash(payload, fileLimit);
      const key = 'storage-center-merge:' + row.key;
      const previous = await store.get('meta', key);
      if (!previous?.ok || previous.data?.phase === 'prepared') throw Error('上一次合并待核对，请先检查或回退');
      if (previous.data) {
        const archiveKey = key + ':archive:' + previous.data.digest;
        const archived = await store.get('meta', archiveKey);
        if (!archived?.ok) throw Error('上一批备份无法归档');
        if (archived.data === null) {
          const saved = await store.compareAndSwap('meta', archiveKey, null, { ...previous.data, key: archiveKey });
          if (!saved?.ok) throw Error('上一批备份无法归档');
        }
      }
      const ticket = { key, payload, digest, phase: 'prepared' };
      const written = await store.compareAndSwap('meta', key, previous.data, ticket);
      const verified = await store.get('meta', key);
      if (!written?.ok || !verified?.ok || !equal(verified.data, ticket)) throw Error('合并前备份未确认');
      await commitWork(workspace, row.key, current.from, current.result);
      const completed = await store.compareAndSwap('meta', key, ticket, { ...ticket, phase: 'applied' });
      if (!completed?.ok) throw Error('正式记录已读回，完成状态待核对');
      return current.appended + current.replaced;
    });
  }

  async function commitWork(workspace, key, from, to) {
    if (!(await workspace.hydrate([key]))?.ok) throw Error('正式记录加载失败');
    const draft = workspace.draft(key, empty(key));
    if (!equal(draft, from)) throw Error('正式记录已变化，请重新核对');
    const fields = key === journalKey ? ['days'] : ['goals', 'tasks', 'blocks'];
    for (const field of fields) draft[field] = to[field];
    const write = await workspace.commit(key, draft);
    if (!write?.ok) throw Error('正式记录写入失败（' + (write?.code || '无回执') + '）');
    const back = await workspace.read(key);
    if (!back?.ok || !equal(back.value, to)) throw Error('写后读回未确认，备份仍可核对');
  }

  async function rollbackWork({ workspace, store, locks }, category) {
    if (!supported.includes(category) || store?.dbName !== global.MNFocusAutoSyncTrial.dbName ||
        typeof locks?.request !== 'function') throw Error('回退目标不可用');
    return locks.request('mnhub.storage-center:' + category, async () => {
      const key = 'storage-center-merge:' + category;
      const opened = await store.open();
      if (!opened?.ok || opened.data?.name !== store.dbName) throw Error('合并备份库打开失败');
      const receipt = await store.get('meta', key);
      const backup = receipt?.data;
      if (!receipt?.ok || !backup || !['prepared', 'applied'].includes(backup.phase)) throw Error('没有待回退的合并');
      if (await global.MNFocusSyncReview.hash(backup.payload, fileLimit) !== backup.digest) throw Error('回退备份校验失败');
      const { from, result, key: sourceKey } = JSON.parse(backup.payload);
      if (sourceKey !== category) throw Error('回退备份范围不符');
      const current = await workspace.read(category);
      if (!current?.ok) throw Error('正式记录读回失败');
      const value = current.value ?? empty(category);
      if (!equal(value, from)) {
        if (!equal(value, result)) throw Error('正式记录已有后续修改，请保留现状和回退备份');
        await commitWork(workspace, category, result, from);
      }
      const marked = await store.compareAndSwap('meta', key, backup, { ...backup, phase: 'rolledBack' });
      if (!marked?.ok) throw Error('回退结果未能登记，请重新核对');
    });
  }

  global.MNStorageCenter = { exportFile, checkFile, read, compare, restoreTrial, planWork,
    cloudPacket, readCloud, applyWork, rollbackWork, applyMissing, lastRestoreBackup, fileLimit };
})(typeof window === 'undefined' ? globalThis : window);
