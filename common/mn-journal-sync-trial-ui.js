(function () {
  'use strict';

  function show() {
    if (document.getElementById('journal-trial-dialog')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'journal-trial-dialog';
    dialog.style.maxWidth = 'min(640px, 88vw)';
    dialog.innerHTML = '<h2>学习日志同步验收</h2>' +
      '<p>两端各自在正式学习日志保存同一天的短测试正文后，再发布各自的版本。</p>' +
      '<p><label>日期 <input id="journal-trial-day" type="date"></label> ' +
      '<label>本机 <select id="journal-trial-role"><option value="">请选择</option>' +
      '<option value="mac">Mac</option><option value="ipad">iPad</option></select></label></p>' +
      '<p><button id="journal-trial-bind">识别测试卡并选定日期</button> ' +
      '<button id="journal-trial-send">发布本机日志</button> ' +
      '<button id="journal-trial-read">读回两端日志</button> ' +
      '<button id="journal-trial-close">关闭</button></p>' +
      '<p id="journal-trial-status" role="status"></p><pre id="journal-trial-versions" style="white-space:pre-wrap"></pre>';
    document.body.appendChild(dialog);
    const node = id => dialog.querySelector('#journal-trial-' + id);
    let trial;
    let busy = false;
    const date = new Date();
    const part = value => String(value).padStart(2, '0');
    node('day').value = [date.getFullYear(), part(date.getMonth() + 1), part(date.getDate())].join('-');

    function display(row) {
      node('day').value = row.day;
      node('role').value = row.owner;
      node('day').disabled = true;
      node('role').disabled = true;
      const { mac, ipad } = row.versions;
      const parts = [];
      if (mac) parts.push('Mac\n' + mac.text);
      if (ipad) parts.push('iPad\n' + ipad.text);
      node('versions').textContent = parts.join('\n\n');
      node('status').textContent = mac && ipad
        ? (mac.text === ipad.text ? '两端正文一致，已分别读回。' : '同日正文有差异，两份均已保留，待确认。')
        : (parts.length ? '已保留一份，等待另一端。' : '已选定日期，等待发布。');
    }

    async function run(action) {
      if (busy) return;
      busy = true;
      try { display(await action()); }
      catch (error) { node('status').textContent = error.message; }
      finally { busy = false; }
    }

    node('bind').onclick = () => run(async () => {
      const binding = await window.MNFocusAutoSyncHost.bind();
      const connected = await window.MNJournalSyncTrial.connect({
        store: window.MNFocusAutoTrialStore, workspace: window.MNWorkspaceTrial, locks: navigator.locks,
        identity: binding.identity, transport: { ...binding.journalTrial, ensureStudySet: binding.ensureStudySet }
      });
      const previous = await connected.saved();
      const row = previous ?? await connected.select(node('day').value, node('role').value);
      trial = connected;
      return row;
    });
    node('send').onclick = () => run(async () => {
      if (!trial) throw Error('请先识别测试卡并选定日期');
      return trial.publish();
    });
    node('read').onclick = () => run(async () => {
      if (!trial) throw Error('请先识别测试卡并选定日期');
      return trial.refresh();
    });
    node('close').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
  }

  function mount() {
    const anchor = document.querySelector('[data-act="workspace-full-backup"]');
    if (!anchor || document.getElementById('journal-sync-trial-button')) return;
    const button = document.createElement('button');
    button.id = 'journal-sync-trial-button';
    button.className = 'btn';
    button.textContent = '学习日志同步验收';
    button.onclick = show;
    anchor.after(button);
  }
  mount();
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
})();
