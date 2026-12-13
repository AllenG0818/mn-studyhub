(function (global) {
  'use strict';
  const format = 'mnhub.journal.trial/1';
  const limit = 24 * 1024;
  const roles = ['mac', 'ipad'];
  const encode = JSON.stringify;
  const hash = text => global.MNFocusSyncReview.hash(text, limit);
  const validDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    new Date(day + 'T00:00:00Z').toJSON()?.slice(0, 10) === day;

  function entry(value) {
    if (typeof value?.text !== 'string' || value.text.length > 20000 ||
        typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) {
      throw Error('选定日期没有可验证的已保存日志');
    }
    return { text: value.text, updatedAt: value.updatedAt };
  }

  async function connect({ store, workspace, transport, identity, locks }) {
    if (store?.dbName !== global.MNFocusAutoSyncTrial.dbName || !identity || typeof locks?.request !== 'function') {
      throw Error('日志验收隔离库不可用');
    }
    const opened = await store.open();
    if (!opened.ok || opened.data?.name !== store.dbName) throw Error('日志验收库无法打开');
    const key = 'journal-sync-trial-0843:' + identity;
    const exclusive = action => locks.request(key, action);

    async function saved() {
      const result = await store.get('meta', key);
      if (!result.ok) throw Error('日志验收库读取失败');
      const row = result.data;
      if (row === null) return null;
      if (row.key !== key || !validDay(row.day) || !roles.includes(row.owner) ||
          !row.versions || Object.keys(row.versions).some(role => !roles.includes(role))) {
        throw Error('已保存的验收状态异常');
      }
      for (const value of Object.values(row.versions)) entry(value);
      return row;
    }

    async function save(before, row) {
      if (encode(before) === encode(row)) return row;
      const result = await store.compareAndSwap('meta', key, before, row);
      if (!result.ok || encode(await saved()) !== encode(row)) throw Error('日志验收写后读回失败');
      return row;
    }

    async function unpack(text, day, role) {
      if (text === undefined) return null;
      if (typeof text !== 'string' || new global.TextEncoder().encode(text).length > limit) {
        throw Error('同步卡上的日志超出本轮验收容量');
      }
      const envelope = JSON.parse(text);
      if (typeof envelope?.payload !== 'string' || envelope.sha256 !== await hash(envelope.payload)) {
        throw Error('日志版本校验失败');
      }
      const packet = JSON.parse(envelope.payload);
      if (packet?.format !== format || packet.identity !== identity || packet.day !== day || packet.role !== role) {
        throw Error('同步卡上的日期、设备或绑定与本轮不一致');
      }
      return entry(packet.entry);
    }

    async function receive(row) {
      const versions = { ...row.versions };
      for (const role of roles) {
        const value = await unpack(await transport.read(role), row.day, role);
        if (value === null) continue;
        if (versions[role] && encode(versions[role]) !== encode(value)) {
          throw Error('已保存的日志版本出现变化，本机保留原版本');
        }
        versions[role] = value;
      }
      return save(row, { ...row, versions });
    }

    async function select(day, owner) {
      if (!validDay(day) || !roles.includes(owner)) throw Error('请选择实际日期和本机设备');
      return exclusive(async () => {
        const previous = await saved();
        if (previous && (previous.day !== day || previous.owner !== owner)) {
          throw Error('此绑定已选定验收日期和设备');
        }
        return save(previous, previous ?? { key, day, owner, versions: {} });
      });
    }

    async function publish() {
      return exclusive(async () => {
        const row = await saved();
        if (!row) throw Error('请先选定验收日期');
        await transport.ensureStudySet?.();
        const result = await workspace.read('studyhub.work.journal.v1');
        if (!result?.ok) throw Error('正式学习日志读取失败');
        const value = entry(result.value?.days?.[row.day]);
        if (row.versions[row.owner] && encode(row.versions[row.owner]) !== encode(value)) {
          throw Error('本机本轮版本已保存，请保留原版本');
        }
        const payload = encode({ format, identity, day: row.day, role: row.owner, entry: value });
        const text = encode({ payload, sha256: await hash(payload) });
        if (new global.TextEncoder().encode(text).length > limit) throw Error('这条日志超过本轮传输容量，请使用短测试正文');
        if (await transport.write(row.owner, text) !== true || await transport.read(row.owner) !== text) {
          throw Error('发布未获确认，或同步卡已保存其他日志');
        }
        return receive(row);
      });
    }

    async function refresh() {
      return exclusive(async () => {
        const row = await saved();
        if (!row) throw Error('请先选定验收日期');
        await transport.ensureStudySet?.();
        return receive(row);
      });
    }

    return { saved, select, publish, refresh };
  }
  global.MNJournalSyncTrial = { connect };
})(typeof window === 'undefined' ? globalThis : window);
