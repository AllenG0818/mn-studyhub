(function (global) {
  'use strict';

  const review = global.MNFocusSyncReview;
  const format = 'mnhub.focus.batch-trial/1';
  const maxBytes = 24 * 1024;
  const maxRecords = 32;
  const capacityMessage = '已达到本轮传输上限，超出的会话仍保存在正式历史';
  const roles = ['mac', 'ipad'];
  const encode = JSON.stringify;

  function prefix(before, after) {
    return before.length <= after.length && before.every((record, index) => encode(record) === encode(after[index]));
  }

  function records(value) {
    const checked = review.sessions(value);
    if (checked.length > maxRecords || checked.some(record => record.status !== 'completed')) {
      throw Error('同步包超出验收范围或包含未完成会话');
    }
    return checked;
  }

  async function connect({ store, workspace, transport, identity }) {
    if (store?.dbName !== global.MNFocusAutoSyncTrial.dbName || !identity) throw Error('只允许使用独立验收库');
    const opened = await store.open();
    if (!opened.ok || opened.data?.name !== store.dbName) throw Error('验收库打开失败');
    const key = 'focus-batch-0836:' + identity;

    async function packet(role, queue) {
      const payload = encode({ format, identity, role, records: queue });
      const result = encode({ payload, sha256: await review.hash(payload, maxBytes) });
      if (new global.TextEncoder().encode(result).length > maxBytes) throw Error('本轮同步包超过容量');
      return result;
    }

    async function decode(text, role) {
      if (text === undefined) return [];
      if (typeof text !== 'string' || text.length > maxBytes || new global.TextEncoder().encode(text).length > maxBytes) {
        throw Error('同步包格式或大小异常');
      }
      let envelope;
      try { envelope = JSON.parse(text); }
      catch (_) { throw Error('同步包无法解析'); }
      if (typeof envelope?.payload !== 'string' ||
          envelope.sha256 !== await review.hash(envelope.payload, maxBytes)) throw Error('同步包校验失败');
      const data = JSON.parse(envelope.payload);
      if (data.format !== format || data.identity !== identity || data.role !== role) {
        throw Error('同步包与当前学习集、卡片或设备角色不匹配');
      }
      return records(data.records);
    }

    async function read() {
      const result = await store.get('meta', key);
      if (!result.ok) throw Error('连续同步验收库读取失败');
      const row = result.data;
      if (row === null) return null;
      if (row.key !== key || !roles.includes(row.role) || !Number.isFinite(row.startedAt) ||
          !Array.isArray(row.baseline) || !row.baseline.every(id => typeof id === 'string') ||
          !Number.isSafeInteger(row.published) || row.published < 0 ||
          row.published > records(row.outgoing).length) throw Error('本机同步队列校验失败');
      records(row.incoming);
      return row;
    }

    async function save(before, next) {
      if (encode(before) === encode(next)) return next;
      const result = await store.compareAndSwap('meta', key, before, next);
      if (!result.ok || encode(await read()) !== encode(next)) throw Error('队列并发更新或写后读回失败，请重试');
      return next;
    }

    async function arm(role) {
      if (!roles.includes(role)) throw Error('请选择本机设备');
      const previous = await read();
      if (previous) {
        if (previous.role !== role) throw Error('这台设备已有不同的验收角色');
        return;
      }
      const startedAt = Date.now();
      const baseline = (await review.read(workspace)).map(session => session.id);
      await save(null, { key, role, startedAt, baseline, outgoing: [], incoming: [], published: 0 });
    }

    async function capture() {
      const previous = await read();
      if (!previous) throw Error('请先开启或继续同步');
      const seen = new Set([...previous.baseline, ...previous.outgoing.map(session => session.id)]);
      const receivedById = new Map(previous.incoming.map(session => [session.id, session]));
      const fresh = (await review.read(workspace)).filter(session =>
        session.status === 'completed' && session.endedAt >= previous.startedAt && !seen.has(session.id) &&
        encode(receivedById.get(session.id)) !== encode(session));
      if (!fresh.length) return previous;
      const room = maxRecords - previous.outgoing.length;
      const outgoing = [...previous.outgoing];
      // Chronological ordering keeps the published prefix stable across polls and restarts.
      fresh.sort((a, b) => a.endedAt - b.endedAt || a.id.localeCompare(b.id));
      for (const session of fresh.slice(0, room)) {
        try { await packet(previous.role, [...outgoing, session]); }
        catch (error) {
          if (!/超过/.test(error.message)) throw error;
          break;
        }
        outgoing.push(session);
      }
      if (outgoing.length > previous.outgoing.length) await save(previous, { ...previous, outgoing });
      if (outgoing.length - previous.outgoing.length < fresh.length) {
        throw Error(capacityMessage);
      }
      return { ...previous, outgoing };
    }

    async function tick() {
      let capacityIssue;
      try { await capture(); }
      catch (error) {
        if (error.message !== capacityMessage) throw error;
        capacityIssue = error;
      }
      await transport.ensureStudySet?.();
      let row = await read();
      const previousWire = await transport.read(row.role);
      const published = await decode(previousWire, row.role);
      if (!prefix(published, row.outgoing)) throw Error('本机同步卡存在其他版本，已保留队列');
      if (published.length < row.outgoing.length) {
        const expected = await packet(row.role, row.outgoing);
        if (await transport.write(row.role, previousWire, expected) !== true) throw Error('本轮发布失败，队列已保留');
        if (await transport.read(row.role) !== expected) throw Error('本轮发布独立读回失败，队列已保留');
      }
      if (row.published !== row.outgoing.length) {
        row = await save(row, { ...row, published: row.outgoing.length });
      }
      const peer = row.role === 'mac' ? 'ipad' : 'mac';
      const incoming = await decode(await transport.read(peer), peer);
      if (!prefix(incoming, row.incoming)) {
        if (!prefix(row.incoming, incoming)) throw Error('对端同步包出现分歧，已保留先前收到的记录');
        await save(row, { ...row, incoming });
      }
      if (capacityIssue) throw capacityIssue;
    }

    async function status() {
      const row = await read();
      if (!row) return null;
      const groups = new Map();
      for (const record of [...row.outgoing, ...row.incoming]) {
        const versions = groups.get(record.id) ?? [];
        if (!versions.some(version => encode(version) === encode(record))) versions.push(record);
        groups.set(record.id, versions);
      }
      return { role: row.role, local: row.outgoing.length, received: row.incoming.length,
        pending: row.outgoing.length - row.published, records: [...groups.values()].flat(),
        conflicts: [...groups.values()].filter(versions => versions.length > 1).length };
    }

    async function forHistory() {
      const row = await read();
      if (!row?.incoming.length) throw Error('请先读回对端会话');
      const localById = new Map(row.outgoing.map(session => [session.id, session]));
      const conflicts = [];
      for (const remote of row.incoming) {
        const local = localById.get(remote.id);
        if (local && encode(local) !== encode(remote)) conflicts.push([local, remote]);
      }
      return { role: row.role, records: row.incoming, conflicts };
    }

    return { arm, capture, tick, status, forHistory };
  }

  global.MNFocusBatchTrial = { connect, maxRecords };
})(typeof window === 'undefined' ? globalThis : window);
