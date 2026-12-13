(function (global) {
  'use strict';

  const button = document.getElementById('run');
  const result = document.getElementById('result');
  const backupButton = document.getElementById('backup');
  const archiveInput = document.getElementById('check-backup');
  const download = document.getElementById('download');
  const alternate = document.getElementById('alternate');
  const archiveText = document.getElementById('archive');
  const copy = document.getElementById('copy-backup');
  const select = document.getElementById('select-backup');
  const saveStatus = document.getElementById('save-status');

  function setBusy(busy) {
    button.disabled = backupButton.disabled = archiveInput.disabled = copy.disabled = select.disabled = busy;
  }

  function selectArchive() {
    archiveText.focus();
    archiveText.select();
  }

  select.addEventListener('click', () => {
    selectArchive();
    saveStatus.textContent = '已选中全部 JSON。按 Command+C，再粘贴到纯文本文件保存。';
  });

  copy.addEventListener('click', async () => {
    if (!archiveText.value) return;
    setBusy(true);
    try {
      selectArchive();
      let copied = false;
      try { copied = document.execCommand?.('copy') === true; } catch (_) {}
      if (!copied && global.navigator?.clipboard?.writeText) {
        try {
          await global.navigator.clipboard.writeText(archiveText.value);
          copied = true;
        } catch (_) {}
      }
      saveStatus.textContent = copied ?
        '复制操作已完成。请粘贴到纯文本文件并校验保存后的文件。' :
        '面板未能写入剪贴板。请点「选中 JSON」，再按 Command+C。';
    } finally {
      setBusy(false);
    }
  });

  backupButton.addEventListener('click', async () => {
    setBusy(true);
    if (download.hasAttribute('href')) global.URL.revokeObjectURL(download.href);
    download.removeAttribute('href');
    download.hidden = true;
    archiveText.value = '';
    alternate.hidden = true;
    saveStatus.textContent = '';
    try {
      const { text, ...summary } = await global.MNMigrationPreflight.createProgressBackup(
        global.localStorage, global.MNBackupTrial);
      if (summary.ok) {
        archiveText.value = text;
        alternate.hidden = false;
        saveStatus.textContent = '若下载未生成文件，可复制 JSON 到纯文本文件。';
        try {
          download.href = global.URL.createObjectURL(new Blob([text], { type: 'application/json' }));
          download.hidden = false;
        } catch (_) {}
      }
      result.textContent = JSON.stringify(summary, null, 2);
    } catch (_) {
      result.textContent = '无法生成学习进度备份。';
    } finally {
      setBusy(false);
    }
  });

  archiveInput.addEventListener('change', async () => {
    const file = archiveInput.files[0];
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > global.MNBackupTrial.maxBytes) throw Error('BACKUP_TOO_LARGE');
      const reader = new FileReader();
      const text = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result);
        reader.onerror = reader.onabort = reject;
        reader.readAsText(file);
      });
      const tool = global.MNMigrationPreflight;
      const summary = await tool.verifyProgressBackup(global.localStorage, global.MNBackupTrial, text);
      if (summary.ok || summary.code === 'SOURCE_READ_FAILED') {
        summary.restoreTrial = await tool.rehearseProgressRestore(global.MNBackupTrial, text, global.MNStore);
      }
      result.textContent = JSON.stringify(summary, null, 2);
    } catch (_) {
      result.textContent = '无法读取备份文件。';
    } finally {
      archiveInput.value = '';
      setBusy(false);
    }
  });

  button.addEventListener('click', async () => {
    setBusy(true);
    result.textContent = '正在读取旧库、验证隔离写入并回滚…';
    try {
      const tool = global.MNMigrationPreflight;
      const report = await tool.runShadowTrial(global.localStorage, global.MNStoreBridge, global.MNStore);
      if (report.sourceStable && report.preflight?.code === 'ASSOCIATION_REVIEW_REQUIRED') {
        report.questionLinkNativeCheck = await tool.reviewQuestionLinks(global.localStorage, global.MNAPI);
      }
      result.textContent = JSON.stringify(report, null, 2);
    } catch (_) {
      result.textContent = '演练失败，请重新打开面板后检查。';
    } finally {
      setBusy(false);
    }
  });
})(window);
