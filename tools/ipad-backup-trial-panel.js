(function () {
  'use strict';

  const source = window.MNTrialSource;
  const target = window.MNStore;
  const trial = window.MNBackupTrial;
  const make = document.getElementById('make');
  const share = document.getElementById('share');
  const saveStatus = document.getElementById('save-status');
  const download = document.getElementById('download');
  const fileInput = document.getElementById('restore');
  const output = document.getElementById('result');
  const fileName = download.download;
  const session = Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  const marker = 'mnhub.trial.ipad-backup.source-session';
  const fixtures = {
    catalog: Array.from({ length: 105 }, (_, i) => ({ id: `synthetic-${i}`, raw: `合成索引 ${i}` })),
    quiz: [{ id: 'synthetic-quiz', title: '合成练习' }],
    wrongbook: [{ id: 'synthetic-wrong', noteid: 'synthetic-note', linkedWrong: 1 }],
    mastery: [{ itemId: 'synthetic-mastery', grade: 'good' }]
  };
  let shareFile = null;

  function publish(status, details) {
    output.textContent = JSON.stringify({ status, session, time: new Date().toISOString(), ...details }, null, 2);
  }

  async function run(operation) {
    make.disabled = true;
    share.disabled = true;
    fileInput.disabled = true;
    publish('running');
    try {
      if (!trial || source?.dbName !== 'mnhub.trial.backup-source.ipad1' ||
          target?.dbName !== 'mnhub.trial.backup-target.ipad1') throw new Error('ISOLATED_STORES_REQUIRED');
      await operation();
    } catch (error) {
      publish('failed', { code: error.message });
    } finally {
      make.disabled = false;
      fileInput.disabled = false;
      share.disabled = !shareFile;
    }
  }

  function enableExport(backup) {
    const blob = new Blob([backup.text], { type: 'application/json' });
    const previous = download.getAttribute('href');
    if (previous) URL.revokeObjectURL(previous);
    download.href = URL.createObjectURL(blob);
    document.getElementById('archive').value = backup.text;
    document.getElementById('alternatives').hidden = false;
    shareFile = null;
    try {
      if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && typeof File === 'function') {
        const file = new File([blob], fileName, { type: blob.type });
        if (navigator.canShare({ files: [file] })) shareFile = file;
      }
    } catch (error) {}
    saveStatus.textContent = shareFile ? '在分享面板选「存储到文件」。' : '当前面板未开放文件分享，请展开其他保存方式。';
  }

  make.addEventListener('click', () => run(async () => {
    const opened = await source.open();
    if (!opened.ok) throw new Error(opened.error.code);
    let backup;
    try {
      for (const [table, rows] of Object.entries(fixtures)) {
        const seeded = await source.batchPut(table, rows);
        if (!seeded.ok) throw new Error(seeded.error.code);
      }
      backup = await trial.backup(source);
      if (!backup.ok) throw new Error(backup.code);
      const saved = await source.put('meta', { key: marker, session, sha256: backup.sha256 }, { verify: true });
      if (!saved.ok || !saved.meta.verified) throw new Error('SOURCE_MARKER_VERIFY_FAILED');
    } finally {
      await source.close();
    }
    enableExport(backup);
    publish('backup_verified', { counts: backup.counts, sha256: backup.sha256, canShareFile: !!shareFile });
  }));

  share.addEventListener('click', async () => {
    if (!shareFile) return;
    try {
      await navigator.share({ files: [shareFile] });
      saveStatus.textContent = '分享面板已结束。请在「文件」中核对并从下方导入。';
    } catch (error) {
      saveStatus.textContent = error.name === 'AbortError' ? '已取消分享。' : '无法分享文件，请展开其他保存方式。';
    }
  });

  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('FILE_READ_FAILED'));
      reader.onabort = () => reject(new Error('FILE_READ_ABORTED'));
      reader.readAsText(file);
    });
  }

  async function readSourceMarker() {
    const opened = await source.open();
    if (!opened.ok) return null;
    try {
      const result = await source.get('meta', marker);
      return result.ok ? result.data : null;
    } finally {
      await source.close();
    }
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    if (!file) return;
    return run(async () => {
      try {
        if (file.size > trial.maxBytes) throw new Error('BACKUP_TOO_LARGE');
        const text = await readFile(file);
        const restored = await trial.restore(target, text, { openTarget: true });
        if (!restored.ok) {
          publish('restore_rejected', restored);
          return;
        }
        const sha256 = JSON.parse(text).sha256;
        const previous = await readSourceMarker().catch(() => null);
        const matchesLocalBackup = previous?.sha256 === sha256;
        publish('restore_verified', { ...restored, sha256, matchesLocalBackup,
          newPanelSession: matchesLocalBackup && previous.session !== session });
      } finally {
        await target.close();
        fileInput.value = '';
      }
    });
  });
})();
