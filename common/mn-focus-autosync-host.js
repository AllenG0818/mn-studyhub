(function (global) {
  'use strict';
  const addon = 'com.allen.studyhub';
  const field = 'focusAutoSyncTrial0831';
  const conflictField = 'focusConflictTrial0835';
  const decisionField = 'focusConflictDecision0835';
  const batchField = 'focusBatchSyncTrial0836';
  const dailyField = 'focusDailySync0842';
  const journalField = 'journalSyncTrial0843';
  const centerField = 'storageCenterSync0844';
  const titles = {
    mac: '学习中枢分卡验收 Mac 014',
    ipad: '学习中枢分卡验收 iPad 014'
  };
  const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(id);

  async function api(path, method, body) {
    const reply = await global.mn.api(path, body ? { method, body } : { method });
    const data = reply?.data ?? reply;
    if (!data || reply.ok === false || data.ok === false || reply.error || data.error) {
      throw Error('MarginNote 接口未确认 ' + path.split('?')[0]);
    }
    return { reply, data };
  }

  async function topic() {
    const { data } = await api('/ui-state', 'GET');
    const id = data.state?.topicid ?? data.topicid;
    if (!validId(id)) throw Error('无法识别当前学习集');
    return id;
  }

  async function bind() {
    const studySet = await topic();
    const route = '/study-sets/' + encodeURIComponent(studySet) + '/tree?sort=document&limit=1000';
    const found = { mac: new Set(), ipad: new Set() };
    const seen = new Set();
    let cursor = '';
    for (let page = 0; page < 32; page++) {
      const { data } = await api(route + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), 'GET');
      if (!Array.isArray(data.nodes)) throw Error('学习集目录读取失败');
      for (const node of data.nodes) {
        const id = node?.noteid ?? node?.noteId ?? node?.id;
        const title = node?.title ?? node?.noteTitle;
        if (!validId(id) || typeof title !== 'string') continue;
        for (const role of Object.keys(found)) {
          if (title.trim() === titles[role]) found[role].add(id);
          if (found[role].size > 1) throw Error('存在同名测试卡，请在学习集中核对');
        }
      }
      if (data.nextCursor === undefined || data.nextCursor === null || data.nextCursor === '') {
        const [mac] = found.mac;
        const [ipad] = found.ipad;
        if (!mac || !ipad || mac === ipad) throw Error('当前学习集未识别到原来的两张专用测试卡');
        const ids = { mac, ipad };
        async function fields(role) {
          const id = ids[role];
          const { data } = await api('/notes/batch-get', 'POST', { noteIds: [id], addons: [addon] });
          const items = data.items ?? data.notes;
          const item = Array.isArray(items) && items.length === 1 ? items[0] : null;
          if (!item || item.found === false || (item.noteid ?? item.noteId ?? item.id) !== id ||
              (item.title ?? item.noteTitle)?.trim() !== titles[role]) throw Error('验收卡 ID 或标题已变化');
          const values = item.addonValues?.[addon] ?? {};
          if (typeof values !== 'object' || Array.isArray(values)) throw Error('验收卡字段格式异常');
          return values;
        }
        await fields('mac');
        await fields('ipad');
        async function readField(role, key) { return (await fields(role))[key]; }
        async function writeField(role, key, text, previous) {
          const values = await fields(role);
          if (values[key] === text) return true;
          if (values[key] !== previous) return false;
          const { reply, data } = await api('/notes/addon-values', 'POST', {
            addon, noteIds: [ids[role]], values: { ...values, [key]: text }
          });
          return reply.persisted === true || data.persisted === true;
        }
        return {
          identity: [studySet, mac, ipad].join(':'),
          async ensureStudySet() {
            if (await topic() !== studySet) throw Error('已离开验收学习集，暂停同步');
          },
          read(role) { return readField(role, field); },
          write(role, text) { return writeField(role, field, text); },
          storageCenter: {
            read(role) { return readField(role, centerField); },
            write(role, previous, text) { return writeField(role, centerField, text, previous); }
          },
          journalTrial: {
            read(role) { return readField(role, journalField); },
            write(role, text) { return writeField(role, journalField, text); }
          },
          daily: {
            read(role) { return readField(role, dailyField); },
            write(role, previous, text) { return writeField(role, dailyField, text, previous); }
          },
          batchTrial: {
            read(role) { return readField(role, batchField); },
            write(role, previous, text) { return writeField(role, batchField, text, previous); }
          },
          conflictTrial: {
            read(role) { return readField(role, conflictField); },
            write(role, text) { return writeField(role, conflictField, text); },
            readDecision() { return readField('mac', decisionField); },
            writeDecision(text) { return writeField('mac', decisionField, text); }
          }
        };
      }
      cursor = String(data.nextCursor);
      if (seen.has(cursor)) throw Error('学习集目录分页异常');
      seen.add(cursor);
    }
    throw Error('学习集目录超过本轮验收范围');
  }

  global.MNFocusAutoSyncHost = { bind };
})(window);
