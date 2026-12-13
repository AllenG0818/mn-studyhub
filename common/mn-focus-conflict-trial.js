(function (global) {
  'use strict';

  const review = global.MNFocusSyncReview;
  const roles = ['mac', 'ipad'];
  const encode = JSON.stringify;

  async function connect({ store, transport, identity, status }) {
    if (store?.dbName !== global.MNFocusAutoSyncTrial.dbName || !identity) {
      throw Error('只允许使用已有的验收隔离库');
    }
    if (!roles.includes(status?.role) || !status.ready || status.conflicts.length) {
      throw Error('请先在本机从 0.8.34 验收库读回两条原始测试会话');
    }
    const seed = review.sessions(status.records).find(row =>
      row.title === 'Mac 自动写入测试' && row.status === 'completed');
    if (!seed) throw Error('缺少 0.8.34 的 Mac 原始测试会话');
    const pair = await review.hash(encode([identity, seed]));
    const key = 'focus-conflict-0835:' + pair;
    const variants = Object.fromEntries(roles.map(role => {
      const actualSec = role === 'mac' ? 25 : 45;
      return [role, { ...seed, id: 'focus-conflict-0835-' + pair, title: '专注冲突验收 0.8.35',
        actualSec, endedAt: seed.startedAt + actualSec * 1000 }];
    }));
    const draft = role => encode({ format: 'mnhub.focus.conflict-draft/1', pair, role, session: variants[role] });
    const decision = chosen => encode({ format: 'mnhub.focus.conflict-decision/1', pair, chosen,
      seconds: variants[chosen].actualSec });

    async function read() {
      const result = await store.get('meta', key);
      if (!result.ok) throw Error('冲突验收记录读取失败');
      const row = result.data;
      if (row === null) return { key, versions: {}, chosen: null };
      if (row.key !== key || !row.versions || Object.entries(row.versions).some(([role, value]) =>
          !roles.includes(role) || encode(value) !== encode(variants[role])) ||
          (row.chosen !== null && (!roles.includes(row.chosen) ||
            !roles.every(role => row.versions[role])))) throw Error('隔离冲突记录校验失败');
      return row;
    }

    async function save(previous, next) {
      if (encode(previous) === encode(next)) return;
      const expected = Object.keys(previous.versions).length ? previous : null;
      const result = await store.compareAndSwap('meta', key, expected, next);
      if (!result.ok || encode(await read()) !== encode(next)) throw Error('冲突验收记录写后读回失败');
    }

    async function publish() {
      const value = draft(status.role);
      const current = await transport.read(status.role);
      if (current !== undefined && current !== value) throw Error('本机验收字段已有不同内容');
      if (current === undefined && await transport.write(status.role, value) !== true) {
        throw Error('宿主未确认本机版本写入');
      }
      if (await transport.read(status.role) !== value) throw Error('本机版本独立读回失败');
      return refresh();
    }

    async function refresh() {
      const previous = await read();
      const versions = { ...previous.versions };
      for (const role of roles) {
        const value = await transport.read(role);
        if (value === undefined) continue;
        if (value !== draft(role)) throw Error('收到不同轮次或未知的验收版本');
        versions[role] = variants[role];
      }
      const result = await transport.readDecision();
      let chosen = previous.chosen;
      if (result !== undefined) {
        const matched = roles.find(role => result === decision(role));
        if (!matched || (chosen && chosen !== matched)) throw Error('收到未知或相互冲突的确认决定');
        if (roles.every(role => versions[role])) chosen = matched;
      }
      const next = { key, versions, chosen };
      await save(previous, next);
      return next;
    }

    async function resolve(chosen) {
      if (status.role !== 'mac') throw Error('本轮由 Mac 确认，iPad 接收结果');
      if (!roles.includes(chosen)) throw Error('请选择要采用的版本');
      const previous = await refresh();
      for (const role of roles) {
        if (await transport.read(role) !== draft(role)) throw Error('请先同步到两份版本');
      }
      if (previous.chosen && previous.chosen !== chosen) throw Error('本轮已有其他确认结果');
      const value = decision(chosen);
      if (await transport.writeDecision(value) !== true) throw Error('宿主未确认决定，或已存在不同决定');
      if (await transport.readDecision() !== value) throw Error('确认决定的独立读回失败');
      return refresh();
    }

    async function forHistory() {
      const row = await read();
      if (!row.chosen) throw Error('请先同步并确认冲突版本');
      return { role: status.role, records: [row.versions[row.chosen]], conflicts: [] };
    }

    return { read, publish, refresh, resolve, forHistory };
  }

  global.MNFocusConflictTrial = { connect };
})(typeof window === 'undefined' ? globalThis : window);
