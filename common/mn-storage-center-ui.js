(function () {
  'use strict';
  const api = window.MNStorageCenter;
  const id = 'storage-center-dialog';
  const bindButton = 'storage-center-button';
  let interval = null;

  function show() {
    if (document.getElementById(id)) return;
    const dialog = document.createElement('dialog');
    dialog.id = id;
    dialog.style.maxWidth = 'min(700px, 90vw)';
    dialog.innerHTML = '<h2>存储、同步与备份</h2>' +
      '<h3>统一工作区备份</h3><p><button id="sc-capacity">查看存储容量</button> ' +
      '<button id="sc-full">导出完整备份（含可读外刊）</button></p><p><button id="sc-export">生成备份</button> <button id="sc-download">保存 JSON</button> ' +
      '<label>选入文件 <input id="sc-file" type="file" accept=".json,.txt,application/json"></label></p>' +
      '<label>工作区备份 JSON<br><textarea id="sc-text" rows="4" style="width:97%"></textarea></label>' +
      '<p><button id="sc-preview">校验并预览</button> <button id="sc-restore">隔离恢复并回滚</button> ' +
      '<button id="sc-restore-apply" disabled>备份并恢复缺失记录</button> ' +
      '<button id="sc-restore-backup">显示恢复前备份</button></p>' +
      '<h3>学习日志与任务云同步</h3><p>原同步卡将保存日志和任务内容。请在专用学习集中开启。</p>' +
      '<p><button id="sc-bind">识别原同步卡</button> ' +
      '<label>本机 <select id="sc-role"><option value="">请选择</option><option value="mac">Mac</option><option value="ipad">iPad</option></select></label> ' +
      '<button id="sc-cloud">收发一次</button> <button id="sc-auto">开启前台同步</button> <button id="sc-stop">停止</button></p>' +
      '<p><label>合并类型 <select id="sc-category"><option value="studyhub.work.journal.v1">学习日志</option>' +
      '<option value="studyhub.work.tasks.v1">任务</option></select></label> ' +
      '<label>遇到冲突 <select id="sc-choice"><option value="">等待确认</option>' +
      '<option value="local">保留本机</option><option value="remote">采用对端</option></select></label> ' +
      '<button id="sc-plan">预览合并</button> <button id="sc-apply" disabled>备份并写入</button> ' +
      '<button id="sc-rollback">回退该类型最近合并</button></p>' +
      '<p id="sc-status" role="status"></p><pre id="sc-details" style="white-space:pre-wrap;max-height:25vh;overflow:auto"></pre>' +
      '<button id="sc-close">关闭</button>';
    document.body.appendChild(dialog);
    const node = name => dialog.querySelector('#sc-' + name);
    const workspace = window.MNWorkspaceTrial;
    const store = window.MNFocusAutoTrialStore;
    const deps = { workspace, store, locks: navigator.locks };
    let cloud;
    let incoming = [];
    let lastPeerPacket;
    let expected;
    let restorePreview;
    let busy = false;
    const clearPlan = () => { expected = null; node('apply').disabled = true; };

    async function run(action) {
      if (busy) return;
      busy = true;
      try { node('status').textContent = await action(); }
      catch (error) { node('status').textContent = error.message; }
      finally { busy = false; }
    }

    function on(name, action) { node(name).onclick = () => void run(action); }
    on('capacity', async () => {
      const value = await navigator.storage?.estimate?.();
      if (!value || !Number.isFinite(value.usage) || !Number.isFinite(value.quota)) return '当前宿主未报告容量估算。';
      const mib = amount => (amount / (1024 * 1024)).toFixed(1) + ' MiB';
      return '当前 WebView 估算用量 ' + mib(value.usage) + '，配额 ' + mib(value.quota) + '。';
    });
    node('full').onclick = () => {
      const original = document.querySelector('[data-act="workspace-full-backup"]');
      dialog.close();
      original?.click();
    };
    on('export', async () => {
      clearRestorePreview();
      node('text').value = await api.exportFile(workspace);
      node('text').focus();
      node('text').select();
      return '备份已生成，可保存 JSON 或复制到纯文本文件。';
    });
    on('download', async () => {
      const value = node('text').value.trim();
      await api.checkFile(value);
      const url = URL.createObjectURL(new Blob([value], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = '学习中枢-统一工作区-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      return '已请求保存，请在系统文件中确认。若宿主未弹窗，可复制完整 JSON。';
    });
    node('file').onchange = () => void run(async () => {
      const file = node('file').files[0];
      if (!file || file.size > api.fileLimit) throw Error('请选择容量范围内的备份文件');
      clearRestorePreview();
      node('text').value = await file.text();
      return '已读入备份，请校验并预览。';
    });
    function clearRestorePreview() {
      restorePreview = null;
      node('restore-apply').disabled = true;
    }
    node('text').oninput = clearRestorePreview;
    on('preview', async () => {
      clearRestorePreview();
      const raw = node('text').value.trim();
      const remote = await api.checkFile(raw);
      const baseline = await api.read(workspace);
      const report = api.compare(baseline, remote);
      if (!report.conflicts.length && Object.values(report.counts).some(count => count.added > 0)) {
        restorePreview = { raw, baseline };
        node('restore-apply').disabled = false;
      }
      incoming = remote.records.filter(row => row.key === 'studyhub.work.journal.v1' ||
        row.key === 'studyhub.work.tasks.v1');
      clearPlan();
      node('details').textContent = JSON.stringify({ 对照: report.counts,
        冲突: report.conflicts.map(({ scope, id }) => ({ 范围: scope, ID: id })) }, null, 2);
      return '文件校验通过，共 ' + report.conflicts.length + ' 处与本机版本不同。';
    });
    on('restore-apply', async () => {
      if (!restorePreview || node('text').value.trim() !== restorePreview.raw) throw Error('请先校验并预览当前备份');
      const { raw, baseline } = restorePreview;
      clearRestorePreview();
      const count = await api.applyMissing({ ...deps, restore: window.MNWorkspaceRestoreTrial }, raw, baseline);
      return '已备份并恢复 ' + count + ' 条缺失记录，正式工作区独立读回通过。';
    });
    on('restore-backup', async () => {
      clearRestorePreview();
      node('text').value = await api.lastRestoreBackup(store);
      node('text').focus();
      node('text').select();
      return '已读回并校验恢复前备份，可保存 JSON。';
    });
    on('restore', async () => {
      const snapshot = await api.checkFile(node('text').value.trim());
      const count = await api.restoreTrial(snapshot, window.MNWorkspaceRestoreTrial);
      return '隔离恢复、读回和回滚通过 · ' + count + ' 条 · 来源库一致。';
    });

    async function cloudCycle() {
      if (!cloud) throw Error('请先识别原同步卡');
      const role = node('role').value;
      if (role !== 'mac' && role !== 'ipad') throw Error('请选择本机设备');
      if (!navigator.locks?.request) throw Error('同步并发锁不可用');
      return navigator.locks.request('storage-center-cloud:' + cloud.identity, async () => {
        await cloud.ensureStudySet();
        const opened = await store.open();
        if (!opened?.ok || opened.data?.name !== window.MNFocusAutoSyncTrial.dbName) throw Error('同步队列打不开');
        const key = 'storage-center-cloud:' + cloud.identity;
        const tracked = await store.get('meta', key);
        if (!tracked?.ok || (tracked.data && tracked.data.role !== role)) throw Error('同步绑定的设备角色不一致');
        const peer = role === 'mac' ? 'ipad' : 'mac';
        const previous = await cloud.storageCenter.read(role);
        const peerPacket = await cloud.storageCenter.read(peer) ?? tracked.data?.peerPacket;
        const received = await api.readCloud(peerPacket, cloud.identity, peer);
        if (peerPacket !== undefined) {
          const digest = await window.MNFocusSyncReview.hash(peerPacket);
          const receiptKey = key + ':received:' + digest;
          const receipt = await store.get('meta', receiptKey);
          if (!receipt?.ok) throw Error('对端快照存储不可用');
          if (receipt.data === null) {
            const saved = await store.compareAndSwap('meta', receiptKey, null, { key: receiptKey, peerPacket });
            const back = await store.get('meta', receiptKey);
            if (!saved?.ok || !back?.ok || back.data?.peerPacket !== peerPacket) throw Error('对端快照读回失败');
          }
        }
        if (peerPacket !== lastPeerPacket) {
          incoming = received;
          lastPeerPacket = peerPacket;
          clearPlan();
        }
        const packet = await api.cloudPacket(workspace, cloud.identity, role);
        if (tracked.data === null) {
          const saved = await store.compareAndSwap('meta', key, null, { key, role });
          if (!saved?.ok) throw Error('本机同步角色保存失败');
        }
        await api.readCloud(previous, cloud.identity, role);
        if (packet !== previous &&
            (await cloud.storageCenter.write(role, previous, packet) !== true ||
            await cloud.storageCenter.read(role) !== packet)) throw Error('本机同步卡写入读回未确认');
        const next = { key, role, peerPacket };
        if (tracked.data?.peerPacket !== peerPacket) {
          const before = await store.get('meta', key);
          if (!before?.ok || before.data?.role !== role) throw Error('同步设备角色已变化');
          const saved = await store.compareAndSwap('meta', key, before.data, next);
          if (!saved?.ok) throw Error('最近收到的快照未能登记');
        }
        return '本机同步卡已核对，对端已读回 ' + received.length + ' 类数据。';
      });
    }

    on('bind', async () => {
      cloud = await window.MNFocusAutoSyncHost.bind();
      const opened = await store.open();
      if (!opened?.ok || opened.data?.name !== window.MNFocusAutoSyncTrial.dbName) throw Error('同步库打开失败');
      const result = await store.get('meta', 'storage-center-cloud:' + cloud.identity);
      if (!result?.ok) throw Error('本机同步状态读回失败');
      if (result.data) {
        node('role').value = result.data.role;
        node('role').disabled = true;
        const peer = result.data.role === 'mac' ? 'ipad' : 'mac';
        incoming = await api.readCloud(result.data.peerPacket, cloud.identity, peer);
      } else {
        node('role').disabled = false;
        incoming = [];
      }
      lastPeerPacket = result.data?.peerPacket;
      clearPlan();
      return '同步卡已识别，对端快照已读回 ' + incoming.length + ' 类。';
    });
    on('cloud', cloudCycle);
    on('auto', async () => {
      const message = await cloudCycle();
      clearInterval(interval);
      interval = setInterval(() => {
        if (!document.hidden) void run(cloudCycle);
      }, 15000);
      return message;
    });
    on('stop', async () => { clearInterval(interval); interval = null; return '已停止前台收发。'; });
    node('category').onchange = clearPlan;
    node('choice').onchange = clearPlan;
    on('plan', async () => {
      clearPlan();
      const row = incoming.find(item => item.key === node('category').value);
      const plan = await api.planWork(workspace, row, node('choice').value);
      node('details').textContent = JSON.stringify(plan.conflicts, null, 2);
      if ((plan.appended || plan.replaced) && (!plan.conflicts.length || plan.choice)) {
        expected = { plan, row };
        node('apply').disabled = false;
      }
      return '新增 ' + plan.appended + ' 项，替换 ' + plan.replaced + ' 项，发现差异 ' + plan.conflicts.length + ' 处。';
    });
    on('apply', async () => {
      if (!expected) throw Error('请先预览');
      const { plan, row } = expected;
      clearPlan();
      const count = await api.applyWork(deps, plan, row);
      return '已备份并写入 ' + count + ' 项，写后读回通过。';
    });
    on('rollback', async () => {
      clearPlan();
      await api.rollbackWork(deps, node('category').value);
      return '本次合并回退并独立读回通过。';
    });
    node('close').onclick = () => dialog.close();
    dialog.addEventListener('close', () => { clearInterval(interval); interval = null; dialog.remove(); }, { once: true });
    dialog.showModal();
  }

  function mount() {
    const anchor = document.querySelector('[data-act="workspace-full-backup"]');
    if (!anchor || document.getElementById(bindButton)) return;
    const button = document.createElement('button');
    button.id = bindButton;
    button.className = 'btn';
    button.textContent = '存储、同步与备份';
    button.onclick = show;
    anchor.after(button);
  }
  mount();
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
})();
