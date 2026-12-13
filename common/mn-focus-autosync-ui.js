(function () {
  'use strict';

  const allowAutoHistory = false;
  const trial = window.MNFocusAutoSyncTrial;
  const host = window.MNFocusAutoSyncHost;
  const buttonId = 'focus-autosync-trial-button';
  const dialogId = 'focus-autosync-trial-dialog';
  let transport;
  let runner;
  let merger;
  let planned;
  let timer = null;
  let busy = false;
  let autoHistory = false;
  let historyNotice = '';
  let conflictVersions = [];

  function showHistoryError(error) {
    historyNotice = error.message;
    conflictVersions = error.versions ?? [];
  }
  let notice = '请识别两张测试卡，选择本机，再开启自动同步。';

  function display(result) {
    const dialog = document.getElementById(dialogId);
    if (!dialog) return;
    dialog.querySelector('#focus-auto-status').textContent = notice;
    dialog.querySelector('#focus-auto-start').disabled = timer !== null;
    dialog.querySelector('#focus-auto-stop').disabled = timer === null;
    if (allowAutoHistory) {
      dialog.querySelector('#focus-auto-write').checked = autoHistory;
      dialog.querySelector('#focus-auto-merge-result').textContent = historyNotice;
      dialog.querySelector('#focus-auto-conflicts').textContent = conflictVersions.length
        ? JSON.stringify(conflictVersions, null, 2) : '';
    }
    const select = dialog.querySelector('#focus-auto-role');
    if (result) {
      if (result.role) select.value = result.role;
      select.disabled = Boolean(result.role);
      const records = result.records.map(record => record.title + ' · ' + record.actualSec + ' 秒');
      dialog.querySelector('#focus-auto-records').textContent =
        '隔离库读回 ' + records.length + ' 份版本 · 待确认冲突 ' + result.conflicts.length + ' 处' +
        (records.length ? '\n' + records.join('\n') : '');
    }
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    try { await action(); }
    catch (error) { notice = error.message; }
    finally {
      let result;
      try { result = await runner?.status(); }
      catch (error) { notice = error.message; }
      display(result);
      busy = false;
    }
  }

  async function cycle() {
    await transport.ensureStudySet();
    await runner.tick();
    notice = '本轮同步检查完成。';
    if (!allowAutoHistory || !autoHistory || !merger) return;
    try {
      const status = await runner.status();
      const count = await merger.autoApply(status, () => autoHistory && timer !== null);
      if (count) historyNotice = '已自动写入 ' + count + ' 条 · 正式历史独立读回通过。';
    } catch (error) {
      autoHistory = false;
      showHistoryError(error);
    }
  }

  function show() {
    if (document.getElementById(dialogId)) return;
    const dialog = document.createElement('dialog');
    dialog.id = dialogId;
    dialog.style.maxWidth = 'min(640px, 88vw)';
    dialog.innerHTML = '<h2>专注记录自动同步验收</h2>' +
      '<p>开启同步后，完成本机指定标题的番茄钟。Mac 填「Mac 同步测试」，iPad 填「iPad 同步测试」。</p>' +
      '<button id="focus-auto-bind">识别两张测试卡</button> ' +
      '<label>本机 <select id="focus-auto-role"><option value="">请选择</option><option value="mac">Mac</option><option value="ipad">iPad</option></select></label>' +
      '<p><button id="focus-auto-start">开启自动同步</button> <button id="focus-auto-stop">停止自动同步</button> ' +
      '<button id="focus-auto-close">返回学习中枢</button></p>' +
      '<p id="focus-auto-status" role="status"></p><pre id="focus-auto-records" style="white-space:pre-wrap"></pre>';
    if (window.MNFocusHistoryMerge) {
      dialog.insertAdjacentHTML('beforeend', '<h3>合并到番茄钟历史</h3>' +
        '<p><button id="focus-auto-preview">预览合并</button> ' +
        '<button id="focus-auto-apply" disabled>确认写入正式历史</button> ' +
        '<button id="focus-auto-rollback">回退上次合并</button> ' +
        '<button id="focus-auto-backup">显示回退备份 JSON</button></p>' +
        '<p id="focus-auto-merge-result" role="status"></p>' +
        '<textarea id="focus-auto-backup-text" aria-label="回退备份 JSON" rows="4" readonly hidden></textarea>');
    }
    if (allowAutoHistory) {
      const status = dialog.querySelector('#focus-auto-merge-result');
      status.insertAdjacentHTML('beforebegin',
        '<p><label><input type="checkbox" id="focus-auto-write"> 自动写入正式历史</label></p>');
      status.insertAdjacentHTML('afterend', '<pre id="focus-auto-conflicts" style="white-space:pre-wrap"></pre>');
    }
    document.body.appendChild(dialog);
    const element = name => dialog.querySelector('#focus-auto-' + name);
    element('bind').onclick = () => run(async () => {
      if (timer !== null) throw Error('请先停止同步，再重新识别');
      autoHistory = false;
      historyNotice = '';
      conflictVersions = [];
      const binding = await host.bind();
      const connected = await trial.connect({
        store: window.MNFocusAutoTrialStore,
        workspace: window.MNWorkspaceTrial,
        transport: binding,
        identity: binding.identity
      });
      await connected.status();
      if (window.MNFocusHistoryMerge) {
        merger = await window.MNFocusHistoryMerge.connect({
          workspace: window.MNWorkspaceTrial, store: window.MNFocusAutoTrialStore, identity: binding.identity
        });
        planned = null;
        element('apply').disabled = true;
        element('merge-result').textContent = '';
      }
      transport = binding;
      runner = connected;
      notice = '已识别两张测试卡。';
    });
    element('start').onclick = () => run(async () => {
      if (!runner) throw Error('请先识别两张测试卡');
      await transport.ensureStudySet();
      planned = null;
      if (element('apply')) element('apply').disabled = true;
      await runner.arm(element('role').value);
      timer = setInterval(() => {
        if (!document.hidden) void run(cycle);
      }, 5000);
      await cycle();
    });
    element('stop').onclick = () => {
      clearInterval(timer);
      timer = null;
      autoHistory = false;
      notice = '自动同步已停止。';
      display();
    };
    if (allowAutoHistory) {
      element('write').onchange = () => {
        const enabled = element('write').checked;
        if (!runner || timer === null) {
          autoHistory = false;
          historyNotice = '请先识别测试卡并开启自动同步。';
          display();
          return;
        }
        autoHistory = enabled;
        historyNotice = enabled ? '自动写入已开启，等待两端新测试会话。' : '已停止自动写入。';
        conflictVersions = [];
        display();
        if (enabled) void run(cycle);
      };
    }
    if (window.MNFocusHistoryMerge) {
      function mergeAction(operation) {
        void run(async () => {
          const result = element('merge-result');
          try {
            if (!merger) throw Error('请先识别两张测试卡');
            if (timer !== null) throw Error('请先停止自动同步');
            await transport.ensureStudySet();
            const message = await operation();
            if (allowAutoHistory) {
              historyNotice = message;
              conflictVersions = [];
            } else result.textContent = message;
          } catch (error) {
            if (allowAutoHistory) showHistoryError(error);
            else result.textContent = error.message;
          }
        });
      }
      element('preview').onclick = () => mergeAction(async () => {
        planned = null;
        element('apply').disabled = true;
        planned = await merger.preview(await runner.status());
        element('apply').disabled = planned.incoming.length === 0;
        return planned.incoming.length ? '预计新增 ' + planned.incoming.length + ' 条：' +
          planned.incoming.map(record => record.title).join('、') : '这些记录已在正式历史中，无需写入。';
      });
      element('apply').onclick = () => mergeAction(async () => {
        if (!planned) throw Error('请先预览合并');
        const expected = planned;
        planned = null;
        element('apply').disabled = true;
        const count = await merger.apply(expected, await runner.status());
        return '已备份并写入 ' + count + ' 条，正式历史独立读回通过。';
      });
      element('rollback').onclick = () => mergeAction(async () => {
        planned = null;
        element('apply').disabled = true;
        const count = await merger.rollback();
        return '回退并读回通过，撤回 ' + count + ' 条。';
      });
      element('backup').onclick = () => mergeAction(async () => {
        const text = element('backup-text');
        text.value = await merger.backupText();
        text.hidden = false;
        text.focus();
        text.select();
        return '合并前的专注数据备份已选中，可复制保存。';
      });
    }
    element('close').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
    display();
    if (runner && !busy) void run(async () => {});
  }

  function mount() {
    const anchor = document.querySelector('[data-act="workspace-full-backup"]');
    if (!anchor || document.getElementById(buttonId)) return;
    const button = document.createElement('button');
    button.id = buttonId;
    button.className = 'btn';
    button.textContent = '专注记录自动同步验收';
    button.onclick = show;
    anchor.after(button);
  }

  mount();
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
})();
