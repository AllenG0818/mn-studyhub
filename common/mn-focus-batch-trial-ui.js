(function () {
  'use strict';

  const allowBatchMerge = false;
  const allowContinuousHistory = false;
  const buttonId = 'focus-batch-trial-button';
  const dialogId = 'focus-batch-trial-dialog';
  let batch;
  let merger;
  let binding;
  let interval = null;
  let busy = false;
  let autoWrite = false;
  let pauseAt = '';
  let historyNotice = '';
  let message = '识别测试卡后，可选择本机并开启同步。';

  async function showStatus() {
    const dialog = document.getElementById(dialogId);
    if (!dialog) return;
    const element = name => dialog.querySelector('#focus-batch-' + name);
    element('notice').textContent = message;
    element('start').disabled = interval !== null;
    element('stop').disabled = interval === null;
    if (allowContinuousHistory) {
      element('auto-write').checked = autoWrite;
      element('pause-at').value = pauseAt;
      element('merge-status').textContent = historyNotice;
    }
    const status = await batch?.status();
    if (!status) return;
    element('role').value = status.role;
    element('role').disabled = true;
    const details = status.records.map(record => record.title + ' · ' + record.actualSec + ' 秒');
    element('state').textContent = '本机队列 ' + status.local + ' 条 · 待写入同步卡 ' + status.pending +
      ' 条 · 对端已读回 ' + status.received + ' 条 · 冲突 ' + status.conflicts + ' 处' +
      (details.length ? '\n' + details.join('\n') : '');
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    try { await action(); }
    catch (error) { message = error.message; }
    finally {
      try { await showStatus(); }
      catch (error) {
        const notice = document.getElementById('focus-batch-notice');
        if (notice) notice.textContent = error.message;
      }
      busy = false;
    }
  }

  function stop() {
    clearInterval(interval);
    interval = null;
    autoWrite = false;
    pauseAt = '';
  }

  function reportWrite(result) {
    if (result.state === 'resumed') return '已恢复写入 ' + result.count + ' 条，独立读回通过。';
    if (result.state === 'confirmed') return '已确认之前写入的 ' + result.count + ' 条，本次跳过重复写入。';
    if (result.state === 'applied') return '本批自动写入 ' + result.count + ' 条，独立读回通过。';
    return '当前没有待恢复的批次。';
  }

  async function check() {
    await batch.tick();
    message = '本轮同步检查完成。';
    if (!allowContinuousHistory || !autoWrite) return;
    try {
      const status = await batch.status();
      const candidates = status?.received ? await batch.forHistory() : null;
      const result = await merger.syncBatch(candidates, () => autoWrite && interval !== null, point => {
        if (point !== pauseAt) return true;
        stop();
        message = '本轮已暂停。可关闭面板，再重开并恢复中断批次。';
        return false;
      });
      if (result.state !== 'none') historyNotice = reportWrite(result);
    } catch (error) {
      autoWrite = false;
      historyNotice = error.message;
      const detail = document.getElementById('focus-batch-diff');
      if (detail && error.versions) detail.textContent = JSON.stringify(error.versions, null, 2);
    }
  }

  function show() {
    if (document.getElementById(dialogId)) return;
    const dialog = document.createElement('dialog');
    dialog.id = dialogId;
    dialog.style.maxWidth = 'min(640px, 88vw)';
    dialog.innerHTML = '<h2>专注记录连续同步验收</h2>' +
      '<p>开启后，新完成的会话标题和计时字段会写入本学习集的专用同步卡。跨设备读回结果保存在验收库。</p>' +
      '<button id="focus-batch-bind">识别原测试卡</button> ' +
      '<label>本机 <select id="focus-batch-role"><option value="">请选择</option><option value="mac">Mac</option><option value="ipad">iPad</option></select></label>' +
      '<p><button id="focus-batch-start">开启或继续同步</button> <button id="focus-batch-stop">停止同步</button> ' +
      '<button id="focus-batch-close">返回学习中枢</button></p>' +
      '<p id="focus-batch-notice" role="status"></p><pre id="focus-batch-state" style="white-space:pre-wrap"></pre>';
    if (allowBatchMerge) {
      dialog.insertAdjacentHTML('beforeend', '<h3>批量合并到正式历史</h3>' +
        '<p><button id="focus-batch-preview">预览本批</button> ' +
        '<button id="focus-batch-apply" disabled>确认写入本批</button> ' +
        '<button id="focus-batch-rollback">回退本批</button> ' +
        '<button id="focus-batch-backup">显示合并前备份</button></p>' +
        '<p id="focus-batch-merge-status" role="status"></p>' +
        '<pre id="focus-batch-diff" style="white-space:pre-wrap"></pre>' +
        '<textarea id="focus-batch-backup-value" aria-label="合并前备份 JSON" rows="4" readonly hidden></textarea>');
    }
    if (allowContinuousHistory) {
      dialog.querySelector('#focus-batch-merge-status').insertAdjacentHTML('beforebegin',
        '<p><label><input type="checkbox" id="focus-batch-auto-write"> 自动写入正式历史</label></p>' +
        '<p><label>中断演练 <select id="focus-batch-pause-at"><option value="">不暂停</option>' +
        '<option value="before">备份后、写入前暂停</option><option value="after">写入后、登记前暂停</option></select></label> ' +
        '<button id="focus-batch-recover">恢复中断批次</button></p>');
    }
    document.body.appendChild(dialog);
    const element = name => dialog.querySelector('#focus-batch-' + name);
    let expected;
    function clearPreview() {
      expected = null;
      if (allowBatchMerge) element('apply').disabled = true;
    }
    element('bind').onclick = () => run(async () => {
      if (interval !== null) throw Error('请先停止同步再识别');
      const next = await window.MNFocusAutoSyncHost.bind();
      const store = window.MNFocusAutoTrialStore;
      const workspace = window.MNWorkspaceTrial;
      const connected = await window.MNFocusBatchTrial.connect({
        store, workspace, identity: next.identity,
        transport: { ...next.batchTrial, ensureStudySet: next.ensureStudySet }
      });
      if (allowBatchMerge) {
        merger = await window.MNFocusHistoryMerge.connect({
          store, workspace, identity: next.identity + (allowContinuousHistory ? ':batch-0838' : ':batch-0837'),
          continuous: allowContinuousHistory, locks: navigator.locks
        });
        if (allowContinuousHistory) {
          historyNotice = await merger.hasPending() ? '有待恢复的批次，请先恢复。' : '';
        }
      }
      binding = next;
      batch = connected;
      clearPreview();
      message = '已识别原测试卡，可以开始本轮或读回本机队列。';
    });
    element('start').onclick = () => run(async () => {
      if (!batch) throw Error('请先识别原测试卡');
      clearPreview();
      await batch.arm(element('role').value);
      interval = setInterval(() => {
        if (!document.hidden) void run(check);
      }, 5000);
      await check();
    });
    element('stop').onclick = () => {
      stop();
      message = '已停止同步，本机队列已保留。';
      void run(async () => {});
    };
    if (allowBatchMerge) {
      function mergeAction(name, runAction) {
        element(name).onclick = () => run(async () => {
          const target = element('merge-status');
          const detail = element('diff');
          detail.textContent = '';
          try {
            if (!merger) throw Error('请先识别原测试卡');
            if (interval !== null) throw Error('请先停止连续同步，再操作正式历史');
            await binding.ensureStudySet();
            const result = await runAction(detail);
            if (allowContinuousHistory) historyNotice = result;
            else target.textContent = result;
          } catch (error) {
            if (allowContinuousHistory) historyNotice = error.message;
            else target.textContent = error.message;
            if (error.versions) detail.textContent = JSON.stringify(error.versions, null, 2);
          }
        });
      }
      if (allowContinuousHistory) {
        element('pause-at').onchange = () => { pauseAt = element('pause-at').value; };
        element('auto-write').onchange = () => {
          if (interval === null || !merger) {
            element('auto-write').checked = false;
            historyNotice = '请先识别原测试卡并开启连续同步。';
            void run(async () => {});
            return;
          }
          autoWrite = element('auto-write').checked;
          historyNotice = autoWrite ? '自动写入已开启。' : '自动写入已关闭。';
          void run(autoWrite ? check : async () => {});
        };
        mergeAction('recover', async () => reportWrite(await merger.recover()));
      }
      mergeAction('preview', async detail => {
        clearPreview();
        const plan = await merger.preview(await batch.forHistory());
        if (!plan.incoming.length) return '对端会话已在正式历史中，无需写入。';
        expected = plan;
        element('apply').disabled = false;
        detail.textContent = plan.incoming.map(item => item.title + ' · ' + item.actualSec + ' 秒').join('\n');
        return '预览新增 ' + plan.incoming.length + ' 条。';
      });
      mergeAction('apply', async () => {
        if (!expected) throw Error('请先预览本批');
        const plan = expected;
        clearPreview();
        const count = await merger.apply(plan, await batch.forHistory());
        return '已备份并写入 ' + count + ' 条 · 正式历史独立读回通过。';
      });
      mergeAction('rollback', async () => {
        clearPreview();
        const count = await merger.rollback();
        return '本批回退读回通过 · 撤回 ' + count + ' 条。';
      });
      mergeAction('backup', async () => {
        const area = element('backup-value');
        area.value = await merger.backupText();
        area.hidden = false;
        area.focus();
        area.select();
        return '合并前备份已选中，可复制保存。';
      });
    }
    element('close').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
    void run(async () => {});
  }

  function mount() {
    const anchor = document.querySelector('[data-act="workspace-full-backup"]');
    if (!anchor || document.getElementById(buttonId)) return;
    const button = document.createElement('button');
    button.id = buttonId;
    button.className = 'btn';
    button.textContent = '专注记录连续同步验收';
    button.onclick = show;
    anchor.after(button);
  }

  mount();
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
})();
