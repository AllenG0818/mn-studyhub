(function (global) {
  'use strict';

  const key = 'studyhub.work.focus.v1';
  const review = global.MNFocusSyncReview;
  const stringify = JSON.stringify;
  const same = (a, b) => stringify(a) === stringify(b);
  const maxJournalBytes = 2 * 1024 * 1024;
  const emptyHistory = () => ({ sessions: [], active: null, view: 'flip', minutes: 25 });

  function plan(value, status) {
    if (!status?.role || !Array.isArray(status.records) || !Array.isArray(status.conflicts)) {
      throw Error('请先从隔离库读回本轮会话');
    }
    if (status.conflicts.length) {
      throw Object.assign(Error('隔离库存在待确认冲突，请保留双方版本'), { versions: status.conflicts });
    }
    const known = new Map(review.sessions(value.sessions).map(item => [item.id, item]));
    const incoming = [];
    for (const item of review.sessions(status.records)) {
      if (known.has(item.id)) {
        if (!same(known.get(item.id), item)) {
          throw Object.assign(Error('本机历史有同 ID 的不同记录，已停止合并'),
            { versions: [[known.get(item.id), item]] });
        }
        continue;
      }
      incoming.push(item);
    }
    const ordered = incoming.slice().sort((a, b) => b.endedAt - a.endedAt || a.id.localeCompare(b.id));
    return {
      incoming: ordered,
      before: value,
      after: { ...value, sessions: [...ordered, ...value.sessions] }
    };
  }

  async function connect({ workspace, store, identity, continuous = false, locks }) {
    if (store?.dbName !== global.MNFocusAutoSyncTrial.dbName || !identity) throw Error('缺少独立验收库');
    if (typeof workspace?.read !== 'function' || typeof workspace?.commit !== 'function') {
      throw Error('无法访问正式番茄钟保存入口');
    }
    if (continuous && typeof locks?.request !== 'function') throw Error('设备缺少工作区并发锁，暂不能开启连续写入');
    const journalKey = 'focus-history-merge:' + identity;
    const exclusive = action => continuous ? locks.request('mnhub.focus-merge:' + identity, action) : action();

    async function current() {
      const result = await workspace.read(key);
      if (!result?.ok) throw Error('正式历史读回失败（' + (result?.code || '未收到成功回执') + '）');
      if (result.value === null) return emptyHistory();
      if (!Array.isArray(result.value?.sessions)) throw Error('正式历史记录格式不完整，未写入');
      return result.value;
    }

    async function journal() {
      const result = await store.get('meta', journalKey);
      if (!result?.ok) throw Error('合并备份读取失败');
      const entry = result.data;
      if (entry !== null && (entry.key !== journalKey ||
          !['prepared', 'applied', 'rolledBack'].includes(entry.phase) ||
          (continuous && (!Number.isSafeInteger(entry.sequence) || entry.sequence < 1)) ||
          typeof entry.payload !== 'string' || await review.hash(entry.payload, maxJournalBytes) !== entry.sha256)) {
        throw Error('合并备份校验失败');
      }
      return entry;
    }

    async function saveJournal(previous, payload, sha256, phase, sequence = previous?.sequence) {
      const entry = { key: journalKey, payload, sha256, phase };
      if (continuous) entry.sequence = sequence;
      const saved = await store.compareAndSwap('meta', journalKey, previous, entry);
      if (!saved.ok || !same(await journal(), entry)) throw Error('合并备份写入或读回失败');
      return entry;
    }

    async function write(from, to) {
      const loaded = await workspace.hydrate([key]);
      if (!loaded?.ok) throw Error('正式历史加载失败（' + (loaded?.code || '未收到成功回执') + '）');
      const draft = workspace.draft(key, emptyHistory());
      if (!same(from, draft)) throw Error('正式历史已变更，请重新预览');
      draft.sessions = to.sessions;
      const saved = await workspace.commit(key, draft);
      if (!saved?.ok) throw Error('正式历史写入失败（' + (saved?.code || '未知错误') + '）');
      if (!same(await current(), to)) throw Error('写入后未能独立确认结果，已保留回退备份');
    }

    async function preview(status) {
      return plan(await current(), status);
    }

    async function archive(previous) {
      const key = journalKey + ':archive:' + previous.sequence;
      const snapshot = { ...previous, key };
      const found = await store.get('meta', key);
      if (!found.ok) throw Error('上一批回退备份无法读取');
      if (same(found.data, snapshot)) return;
      if (found.data !== null) throw Error('上一批回退备份出现冲突');
      const saved = await store.compareAndSwap('meta', key, null, snapshot);
      const verified = await store.get('meta', key);
      if (!saved.ok || !verified.ok || !same(verified.data, snapshot)) throw Error('上一批回退备份未能归档');
    }

    async function apply(expected, status, checkpoint = () => true) {
      const latest = await preview(status);
      if (!same(expected, latest)) throw Error('预览内容已变化，请重新预览');
      if (!latest.incoming.length) return 0;
      const previous = await journal();
      if (previous?.phase === 'prepared') throw Error('请先恢复中断的合并');
      if (previous && !continuous && previous.phase !== 'rolledBack') throw Error('已有一条未回退的合并备份');
      if (previous && continuous) await archive(previous);
      const payload = stringify(latest);
      const fingerprint = await review.hash(payload, maxJournalBytes);
      const sequence = (previous?.sequence ?? 0) + 1;
      const pending = await saveJournal(previous, payload, fingerprint, 'prepared', sequence);
      if (checkpoint('before') === false) throw Error('演练已暂停：已备份，尚未写入正式历史。');
      await write(latest.before, latest.after);
      if (checkpoint('after') === false) throw Error('演练已暂停：已写入并读回，尚未登记完成。');
      await saveJournal(pending, payload, fingerprint, 'applied');
      return latest.incoming.length;
    }

    async function recover() {
      if (!continuous) throw Error('当前验收入口不支持连续恢复');
      const previous = await journal();
      if (previous?.phase !== 'prepared') return { state: 'none', count: 0 };
      const { before, after, incoming } = JSON.parse(previous.payload);
      const value = await current();
      let state = 'confirmed';
      if (same(value, before)) {
        await write(before, after);
        state = 'resumed';
      } else if (!same(value, after)) {
        throw Error('中断后正式历史出现其他变化，已保留待恢复批次和备份');
      }
      await saveJournal(previous, previous.payload, previous.sha256, 'applied');
      return { state, count: incoming.length };
    }

    async function rollback() {
      const previous = await journal();
      if (!previous || previous.phase === 'rolledBack') throw Error('没有待回退的合并');
      const { before, after, incoming } = JSON.parse(previous.payload);
      const value = await current();
      if (same(value, before)) {
        await saveJournal(previous, previous.payload, previous.sha256, 'rolledBack');
        return 0;
      }
      if (!same(value, after)) throw Error('合并后历史或计时状态已有变化，已保留当前数据和回退备份');
      await write(after, before);
      await saveJournal(previous, previous.payload, previous.sha256, 'rolledBack');
      return incoming.length;
    }

    async function backupText() {
      const entry = await journal();
      if (!entry) throw Error('尚未生成合并备份');
      const { before } = JSON.parse(entry.payload);
      return stringify({ ok: true, format: 'mnhub.business.workspace/3',
        records: [{ key, value: before }], review: [], quizPins: [] });
    }

    async function autoApply(status, enabled) {
      if (!enabled() || !status?.ready) return 0;
      const expected = await preview(status);
      if (!expected.incoming.length || !enabled()) return 0;
      return apply(expected, status);
    }

    async function syncBatch(status, enabled, checkpoint) {
      if (!continuous || !enabled()) return { state: 'none', count: 0 };
      return exclusive(async () => {
        if (!enabled()) return { state: 'none', count: 0 };
        const resumed = await recover();
        if (resumed.state !== 'none') return resumed;
        if (!status) return { state: 'none', count: 0 };
        const expected = await preview(status);
        if (!expected.incoming.length || !enabled()) return { state: 'none', count: 0 };
        return { state: 'applied', count: await apply(expected, status, checkpoint) };
      });
    }

    return { preview, apply: (expected, status) => exclusive(() => apply(expected, status)),
      rollback: () => exclusive(rollback), backupText, autoApply: (status, enabled) => exclusive(() => autoApply(status, enabled)), syncBatch,
      recover: () => exclusive(recover),
      hasPending: async () => (await journal())?.phase === 'prepared' };
  }

  global.MNFocusHistoryMerge = { connect };
})(typeof window === 'undefined' ? globalThis : window);
