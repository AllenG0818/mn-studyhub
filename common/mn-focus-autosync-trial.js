(function (global) {
  'use strict';

  const review = global.MNFocusSyncReview;
  const dbName = 'mnhub.trial.business.focus-auto-0831';
  const titles = { mac: 'Mac 同步测试', ipad: 'iPad 同步测试' };
  const peerOf = role => role === 'mac' ? 'ipad' : 'mac';
  const encode = JSON.stringify;
  const roles = Object.keys(titles);

  function checkedSession(session, role) {
    const [record] = review.sessions([session]);
    if (record.title !== titles[role] || record.status !== 'completed') {
      throw Error('只接收本轮指定标题的已完成会话');
    }
    return record;
  }

  async function packet(identity, role, session) {
    const payload = encode({ format: 'mnhub.focus.auto/1', identity, role, session });
    return encode({ payload, sha256: await review.hash(payload) });
  }

  async function decode(text, identity, role) {
    if (typeof text !== 'string' || text.length > 4096) throw Error('对端同步包格式异常');
    const envelope = JSON.parse(text);
    if (typeof envelope?.payload !== 'string' ||
        envelope.sha256 !== await review.hash(envelope.payload)) throw Error('对端同步包校验失败');
    const entry = JSON.parse(envelope.payload);
    if (entry.format !== 'mnhub.focus.auto/1' || entry.identity !== identity || entry.role !== role) {
      throw Error('对端同步包与当前卡片绑定不匹配');
    }
    return checkedSession(entry.session, role);
  }

  async function connect({ store, workspace, transport, identity }) {
    if (store?.dbName !== dbName) throw Error('只允许打开自动同步隔离库');
    if (typeof store.compareAndSwap !== 'function') throw Error('验收库存储接口缺失，请更新验收包');
    const opened = await store.open();
    if (!opened.ok || opened.data?.name !== dbName) throw Error('自动同步隔离库打开失败');
    const id = 'focus-auto:' + identity;

    async function read() {
      const result = await store.get('focus', id);
      if (!result.ok) throw Error('隔离库读回失败');
      const row = result.data;
      if (row !== null) {
        if (row.id !== id || !roles.includes(row.role) || !Number.isFinite(row.armedAt) ||
            !Array.isArray(row.baseline) || !Array.isArray(row.incoming) || row.incoming.length > 8 ||
            row.baseline.some(entry => typeof entry !== 'string')) throw Error('隔离状态校验失败');
        if (row.outgoing !== null) checkedSession(row.outgoing, row.role);
        for (const record of row.incoming) checkedSession(record, peerOf(row.role));
      }
      return row;
    }

    async function save(before, next) {
      if (encode(before) === encode(next)) return;
      const receipt = await store.compareAndSwap('focus', id, before, next);
      if (!receipt.ok) throw Error('隔离记录已有变化或写入失败，请重试');
      if (encode(await read()) !== encode(next)) throw Error('隔离库写后读回不一致');
    }

    async function arm(role) {
      if (!roles.includes(role)) throw Error('请选择本机设备');
      const row = await read();
      if (row) {
        if (row.role !== role) throw Error('本机已绑定另一设备角色');
        return;
      }
      const armedAt = Date.now();
      const baseline = (await review.read(workspace)).map(session => session.id);
      await save(null, { id, role, armedAt, baseline, outgoing: null, incoming: [] });
    }

    async function tick() {
      let row = await read();
      if (!row) throw Error('请先开启自动同步');
      if (!row.outgoing) {
        const local = (await review.read(workspace)).find(session => session.title === titles[row.role] &&
          session.status === 'completed' && session.startedAt >= row.armedAt && !row.baseline.includes(session.id));
        if (local) {
          const next = { ...row, outgoing: local };
          await save(row, next);
          row = next;
        }
      }
      if (row.outgoing) {
        const expected = await packet(identity, row.role, row.outgoing);
        const published = await transport.read(row.role);
        if (published !== undefined && published !== expected) throw Error('本机测试卡已有其他值，停止发布');
        if (published === undefined) {
          if (await transport.write(row.role, expected) !== true) throw Error('宿主尚未确认发布');
          if (await transport.read(row.role) !== expected) throw Error('发布后独立读回不一致');
        }
      }
      const peer = peerOf(row.role);
      const received = await transport.read(peer);
      if (received === undefined) return;
      const record = await decode(received, identity, peer);
      if (row.incoming.some(old => encode(old) === encode(record))) return;
      if (row.incoming.length >= 8) throw Error('对端版本超过本轮保留上限');
      await save(row, { ...row, incoming: [...row.incoming, record] });
    }

    async function status() {
      const row = await read();
      if (!row) return { role: '', records: [], conflicts: [], ready: false };
      const groups = new Map();
      for (const record of [row.outgoing, ...row.incoming].filter(Boolean)) {
        const versions = groups.get(record.id) ?? [];
        if (!versions.some(version => encode(version) === encode(record))) versions.push(record);
        groups.set(record.id, versions);
      }
      const entries = Array.from(groups.values());
      return { role: row.role, records: entries.flat(), conflicts: entries.filter(versions => versions.length > 1),
        ready: row.outgoing !== null && row.incoming.length > 0 };
    }

    return { arm, tick, status };
  }

  global.MNFocusAutoSyncTrial = { connect, dbName };
})(typeof window === 'undefined' ? globalThis : window);
