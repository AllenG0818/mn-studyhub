(function (global) {
  'use strict';

  const key = 'studyhub.work.focus.v1';
  const format = 'mnhub.focus.sessions/1';
  const limit = 512 * 1024;
  const statuses = new Set(['completed', 'aborted']);
  const fields = ['id', 'title', 'day', 'plannedSec', 'actualSec', 'startedAt', 'endedAt', 'status'];

  function sessions(rows) {
    if (!Array.isArray(rows) || rows.length > 5000) throw Error('专注记录列表缺失或超出验收范围');
    const seen = new Set();
    return rows.map(row => {
      if (!row || typeof row.id !== 'string' || !row.id || row.id.length > 128 ||
          seen.has(row.id) || typeof row.title !== 'string' || row.title.length > 40 ||
          typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
          !statuses.has(row.status) || !fields.slice(3, 7).every(field =>
            Number.isFinite(row[field]) && row[field] >= 0)) throw Error('专注记录格式异常或存在重复 ID');
      seen.add(row.id);
      return Object.fromEntries(fields.map(field => [field, row[field]]));
    });
  }

  async function read(workspace) {
    if (typeof workspace?.read !== 'function') throw Error('无法访问学习中枢统一存储');
    const result = await workspace.read(key);
    if (!result?.ok) throw Error('读取专注记录失败');
    return sessions(result.value === null ? [] : result.value?.sessions);
  }

  async function hash(payload, byteLimit = limit) {
    const bytes = new global.TextEncoder().encode(payload);
    if (bytes.length > byteLimit) throw Error('备份超过验收容量');
    if (!global.crypto?.subtle) throw Error('设备无法计算 SHA-256');
    const buffer = await global.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function exportText(workspace) {
    const payload = JSON.stringify(await read(workspace));
    const text = JSON.stringify({ format, payload, sha256: await hash(payload) });
    if (new global.TextEncoder().encode(text).length > limit) throw Error('备份超过验收容量');
    return text;
  }

  async function preview(workspace, text) {
    if (typeof text !== 'string' || !text.trim()) throw Error('请先选入或粘贴专注记录备份');
    if (new global.TextEncoder().encode(text).length > limit) throw Error('备份超过验收容量');
    let packet;
    try { packet = JSON.parse(text); }
    catch (_) { throw Error('备份 JSON 无法解析'); }
    if (packet?.format !== format || typeof packet.payload !== 'string' || typeof packet.sha256 !== 'string') {
      throw Error('这份文件不是专注记录验收备份');
    }
    if (await hash(packet.payload) !== packet.sha256) throw Error('备份校验失败');
    const incoming = sessions(JSON.parse(packet.payload));
    const local = await read(workspace);
    const byId = new Map(local.map(row => [row.id, row]));
    let added = 0;
    let identical = 0;
    const conflicts = [];
    for (const remote of incoming) {
      const previous = byId.get(remote.id);
      if (!previous) {
        byId.set(remote.id, remote);
        added++;
      } else if (JSON.stringify(previous) === JSON.stringify(remote)) {
        identical++;
      } else {
        conflicts.push({ local: previous, remote });
      }
    }
    return { local, incoming, added, identical, conflicts, merged: [...byId.values()] };
  }

  async function rehearse(workspace, restoreTrial, text) {
    if (typeof restoreTrial !== 'function') throw Error('隔离恢复入口不可用');
    const result = await preview(workspace, text);
    if (result.conflicts.length) throw Error('存在同 ID 的不同版本，请先核对差异');
    const archive = {
      format: 'mnhub.business.workspace/3',
      records: [{ key, value: { sessions: result.merged, active: null } }],
      review: [], quizPins: []
    };
    const restored = await restoreTrial(JSON.stringify(archive));
    if (!restored?.ok || !restored.archiveReadbackVerified || !restored.rollbackVerified || !restored.sourceStable) {
      throw Error('隔离恢复、读回、回滚或来源校验未通过');
    }
    return result.merged.length;
  }

  global.MNFocusSyncReview = { exportText, preview, rehearse, limit, read, sessions, hash };
})(typeof window === 'undefined' ? globalThis : window);
