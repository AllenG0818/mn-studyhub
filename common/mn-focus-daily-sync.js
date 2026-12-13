(function (global) {
  'use strict';

  const review = global.MNFocusSyncReview;
  const format = 'mnhub.focus.daily/2';
  const maxFrameBytes = 24 * 1024;
  const maxFrameRows = 16;
  const maxHistory = 5000;
  const roles = ['mac', 'ipad'];
  const encode = JSON.stringify;
  const same = (a, b) => encode(a) === encode(b);
  const safeIndex = value => Number.isSafeInteger(value) && value >= 0 && value <= maxHistory;

  async function connect({ store, workspace, transport, identity, locks }) {
    if (store?.dbName !== global.MNFocusAutoSyncTrial.dbName || !identity) throw Error('专注同步库不可用');
    if (typeof locks?.request !== 'function') throw Error('当前设备缺少工作区并发锁');
    const opened = await store.open();
    if (!opened.ok || opened.data?.name !== store.dbName) throw Error('专注同步库打开失败');
    const key = 'focus-daily-0842:' + identity;
    const legacyKey = 'focus-daily-0839:' + identity;
    const exclusive = action => locks.request(key, action);

    function checked(rows) {
      const validated = review.sessions(rows);
      if (validated.some(record => record.status !== 'completed')) throw Error('同步包包含未完成的会话');
      return validated;
    }

    async function read(recordKey = key) {
      const result = await store.get('meta', recordKey);
      if (!result.ok) throw Error('同步状态读取失败');
      const row = result.data;
      if (row === null) return null;
      if (row.key !== recordKey || !roles.includes(row.role) || !Number.isFinite(row.startedAt) ||
          !Array.isArray(row.baseline) || !row.baseline.every(id => typeof id === 'string') ||
          !safeIndex(row.ack) || !safeIndex(row.offered) || row.ack > row.offered ||
          row.offered > checked(row.outgoing).length || !Array.isArray(row.kept) ||
          !row.kept.every(value => typeof value === 'string')) throw Error('本机同步状态校验失败');
      checked(row.incoming);
      if (recordKey === key) checked(row.priorIncoming);
      return row;
    }

    async function save(previous, next) {
      if (same(previous, next)) return previous;
      const written = await store.compareAndSwap('meta', key, previous, next);
      if (!written.ok || !same(await read(), next)) throw Error('同步状态写入或独立读回失败');
      return next;
    }

    async function loadOrFail() {
      const row = await read();
      if (!row) throw Error('请选择本机并启用专注同步');
      return row;
    }

    async function arm(role) {
      if (!roles.includes(role)) throw Error('请选择本机设备');
      return exclusive(async () => {
        const row = await read();
        if (row) {
          if (row.role !== role) throw Error('这台设备已绑定另一角色');
          return;
        }
        const startedAt = Date.now();
        const baseline = (await review.read(workspace)).map(record => record.id);
        await save(null, { key, role, startedAt, baseline, outgoing: [], incoming: [], ack: 0,
          offered: 0, priorIncoming: [], kept: [], lastProgressAt: null });
      });
    }

    async function encodeFrame(frame) {
      const payload = encode(frame);
      const envelope = encode({ payload, sha256: await review.hash(payload, maxFrameBytes) });
      if (new global.TextEncoder().encode(envelope).length > maxFrameBytes) {
        throw Error('单个同步分片超过容量');
      }
      return envelope;
    }

    async function decodeFrame(text, role) {
      if (text === undefined) return null;
      if (typeof text !== 'string' || text.length > maxFrameBytes ||
          new global.TextEncoder().encode(text).length > maxFrameBytes) throw Error('同步卡数据大小不符');
      let envelope;
      try { envelope = JSON.parse(text); }
      catch (_) { throw Error('同步卡数据无法解析'); }
      if (typeof envelope?.payload !== 'string' ||
          envelope.sha256 !== await review.hash(envelope.payload, maxFrameBytes)) throw Error('同步卡校验和不符');
      const frame = JSON.parse(envelope.payload);
      if (frame?.format !== format || frame.identity !== identity || frame.role !== role ||
          !safeIndex(frame.offset) || !safeIndex(frame.ack) ||
          !Array.isArray(frame.records) || frame.records.length > maxFrameRows ||
          !safeIndex(frame.offset + frame.records.length)) throw Error('同步分片协议或设备绑定不匹配');
      return { ...frame, records: checked(frame.records) };
    }

    async function capture(row) {
      const excluded = new Set([...row.baseline, ...row.outgoing.map(item => item.id)]);
      const received = new Map([...row.priorIncoming, ...row.incoming].map(item => [item.id, item]));
      const fresh = (await review.read(workspace)).filter(record => record.status === 'completed' &&
        record.endedAt >= row.startedAt && !excluded.has(record.id) && !same(received.get(record.id), record));
      fresh.sort((a, b) => a.endedAt - b.endedAt || a.id.localeCompare(b.id));
      if (row.outgoing.length + fresh.length > maxHistory) throw Error('本机会话达到同步存储上限，额外会话仍在番茄钟历史');
      return fresh.length ? save(row, { ...row, outgoing: [...row.outgoing, ...fresh] }) : row;
    }

    async function receive(row) {
      const peer = row.role === 'mac' ? 'ipad' : 'mac';
      const frame = await decodeFrame(await transport.read(peer), peer);
      if (!frame) return row;
      if (frame.ack > row.offered) {
        throw Error('对端回执超出本机已发布范围（对端回执 ' + frame.ack + '，本机发布上限 ' + row.offered + '）');
      }
      if (frame.offset > row.incoming.length) throw Error('对端分片出现缺口，先保留已收到的记录');
      const overlap = Math.min(frame.records.length, row.incoming.length - frame.offset);
      if (!same(frame.records.slice(0, overlap), row.incoming.slice(frame.offset, frame.offset + overlap))) {
        throw Error('对端分片与已收到的记录不一致');
      }
      const incoming = [...row.incoming, ...frame.records.slice(overlap)];
      checked(incoming);
      const ack = Math.max(row.ack, frame.ack);
      if (ack === row.ack && incoming.length === row.incoming.length) return row;
      return save(row, { ...row, incoming, ack, lastProgressAt: Date.now() });
    }

    async function publish(row) {
      const old = await transport.read(row.role);
      const previous = await decodeFrame(old, row.role);
      if (previous && (previous.offset + previous.records.length > row.offered ||
          !same(previous.records, row.outgoing.slice(previous.offset, previous.offset + previous.records.length)) ||
          previous.ack > row.incoming.length)) throw Error('本机卡上已有其他同步队列，已停止写入');
      const slice = row.outgoing.slice(row.ack, row.ack + maxFrameRows);
      if (!slice.length && !row.incoming.length && old === undefined) return;
      let wire;
      let count = slice.length;
      while (wire === undefined) {
        try {
          wire = await encodeFrame({ format, identity, role: row.role, offset: row.ack,
            ack: row.incoming.length, records: slice.slice(0, count) });
        } catch (error) {
          if (count <= 1 || !/超过/.test(error.message)) throw error;
          count--;
        }
      }
      if (old === wire) return;
      const offered = Math.max(row.offered, row.ack + count);
      if (offered !== row.offered) await save(row, { ...row, offered });
      if (await transport.write(row.role, old, wire) !== true ||
          await transport.read(row.role) !== wire) throw Error('本机分片发布未确认，队列保留待重试');
    }

    async function tick() {
      return exclusive(async () => {
        let row = await capture(await loadOrFail());
        await transport.ensureStudySet?.();
        row = await receive(row);
        await publish(row);
      });
    }

    async function conflictsAndCandidates(row) {
      const local = new Map((await review.read(workspace)).map(record => [record.id, record]));
      const conflicts = [];
      const candidates = new Map();
      for (const remote of [...row.priorIncoming, ...row.incoming]) {
        const current = local.get(remote.id) ?? candidates.get(remote.id);
        if (current && !same(current, remote)) {
          const fingerprint = await review.hash(encode([current, remote]));
          if (!row.kept.includes(fingerprint)) conflicts.push({ fingerprint, local: current, remote });
        } else candidates.set(remote.id, remote);
      }
      return { conflicts, records: [...candidates.values()] };
    }

    async function status() {
      const row = await read();
      if (!row) return null;
      const { conflicts, records } = await conflictsAndCandidates(row);
      return { role: row.role, pending: row.outgoing.length - row.ack,
        acknowledged: row.ack, received: new Set([...row.priorIncoming, ...row.incoming].map(item => item.id)).size, lastProgressAt: row.lastProgressAt,
        conflicts, history: { role: row.role, conflicts: [], records } };
    }

    async function keepLocal(fingerprint) {
      return exclusive(async () => {
        const row = await loadOrFail();
        const { conflicts } = await conflictsAndCandidates(row);
        if (!conflicts.some(item => item.fingerprint === fingerprint)) throw Error('冲突版本已变化，请重新查看');
        await save(row, { ...row, kept: [...row.kept, fingerprint] });
      });
    }

    async function diagnose() {
      const row = await read();
      const bindingCode = (await review.hash(identity)).slice(0, 12);
      const cards = {};
      for (const role of roles) {
        try {
          const frame = await decodeFrame(await transport.read(role), role);
          cards[role] = frame === null ? null : {
            offset: frame.offset, count: frame.records.length, end: frame.offset + frame.records.length,
            ack: frame.ack
          };
        } catch (error) {
          cards[role] = { error: error.message };
        }
      }
      return { bindingCode, role: row?.role ?? null,
        local: row ? { queued: row.outgoing.length, offered: row.offered, ack: row.ack,
          received: new Set([...row.priorIncoming, ...row.incoming].map(item => item.id)).size } : null, cards };
    }

    // Old cards can outlive the locally recorded publishing range.
    // Copy the queues into the new stream before publishing from offset zero.
    await exclusive(async () => {
      if (await read()) return;
      const legacy = await read(legacyKey);
      if (!legacy) return;
      await save(null, { ...legacy, key, ack: 0, offered: 0, incoming: [],
        priorIncoming: legacy.incoming, lastProgressAt: null });
    });

    return { arm, tick, status, keepLocal, diagnose };
  }

  global.MNFocusDailySync = { connect, maxFrameRows };
})(typeof window === 'undefined' ? globalThis : window);
