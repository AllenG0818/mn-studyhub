(function () {
  'use strict';

  const api = window.MNFocusSyncReview;
  const id = 'focus-sync-review-button';

  function show() {
    if (document.getElementById('focus-sync-review-dialog')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'focus-sync-review-dialog';
    dialog.style.maxWidth = 'min(640px, 88vw)';
    dialog.innerHTML = '<h2>专注记录同步验收</h2>' +
      '<p>导出已结束的会话，或选入另一端的备份查看差异。</p>' +
      '<label>备份 JSON<br><textarea id="focus-review-text" rows="5" style="width:97%"></textarea></label>' +
      '<p><label>选入文件 <input id="focus-review-file" type="file" accept=".json,.txt,application/json,text/plain"></label></p>' +
      '<p><button id="focus-review-export">生成备份</button> <button id="focus-review-preview">查看差异</button> ' +
      '<button id="focus-review-restore">隔离恢复演练</button> <button id="focus-review-close">关闭</button></p>' +
      '<p id="focus-review-status" role="status"></p><pre id="focus-review-conflicts" style="white-space:pre-wrap"></pre>';
    document.body.appendChild(dialog);
    const element = name => dialog.querySelector('#focus-review-' + name);
    const output = element('text');
    const details = element('conflicts');
    let busy = false;
    async function run(operation) {
      if (busy) return;
      busy = true;
      details.textContent = '';
      try { element('status').textContent = await operation(); }
      catch (error) { element('status').textContent = error.message; }
      finally { busy = false; }
    }
    element('export').onclick = () => run(async () => {
      output.value = await api.exportText(window.MNWorkspaceTrial);
      output.focus();
      output.select();
      return '备份已生成并选中。复制完整 JSON 保存为纯文本文件。';
    });
    element('file').onchange = () => run(async () => {
      const file = element('file').files[0];
      element('file').value = '';
      if (!file) return '请选择备份文件。';
      if (file.size > api.limit) throw Error('备份超过验收容量');
      output.value = await file.text();
      return '文件已载入，可以查看差异。';
    });
    element('preview').onclick = () => run(async () => {
      const report = await api.preview(window.MNWorkspaceTrial, output.value);
      details.textContent = report.conflicts.length ? JSON.stringify(report.conflicts, null, 2) : '';
      return '本机 ' + report.local.length + ' 条，新增 ' + report.added + ' 条，重复 ' +
        report.identical + ' 条，冲突 ' + report.conflicts.length + ' 条。';
    });
    element('restore').onclick = () => run(async () => {
      const count = await api.rehearse(window.MNWorkspaceTrial, window.MNWorkspaceRestoreTrial, output.value);
      return '隔离读回与回滚通过 · ' + count + ' 条 · 来源库一致。';
    });
    element('close').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
  }

  function mount() {
    const anchor = document.querySelector('[data-act="workspace-full-backup"]');
    if (!anchor || document.getElementById(id)) return;
    const button = document.createElement('button');
    button.id = id;
    button.className = 'btn';
    button.textContent = '专注记录同步验收';
    button.onclick = show;
    anchor.after(button);
  }

  mount();
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
})();
