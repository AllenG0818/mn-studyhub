(function () {
  'use strict';

  const buttonId = 'focus-conflict-trial-button';
  const dialogId = 'focus-conflict-trial-dialog';

  function show() {
    if (document.getElementById(dialogId)) return;
    const dialog = document.createElement('dialog');
    dialog.id = dialogId;
    dialog.style.maxWidth = 'min(640px, 88vw)';
    dialog.innerHTML = '<h2>专注记录冲突确认验收</h2>' +
      '<p>从 0.8.34 的 Mac 测试会话生成一条专用验收记录。两端各发一个版本，由 Mac 确认。</p>' +
      '<p><button id="focus-conflict-bind">识别原测试卡</button> ' +
      '<button id="focus-conflict-publish">发布本机版本</button> ' +
      '<button id="focus-conflict-refresh">立即读回</button> ' +
      '<label><input id="focus-conflict-watch" type="checkbox">自动读回</label></p>' +
      '<p><label>采用 <select id="focus-conflict-choice"><option value="">请选择</option>' +
      '<option value="mac">Mac 25 秒</option><option value="ipad">iPad 45 秒</option></select></label> ' +
      '<button id="focus-conflict-resolve">在 Mac 确认</button></p>' +
      '<p><button id="focus-conflict-apply">写入已确认的测试会话</button> ' +
      '<button id="focus-conflict-undo">回退测试会话</button> ' +
      '<button id="focus-conflict-close">关闭</button></p>' +
      '<p id="focus-conflict-state" role="status"></p><p id="focus-conflict-notice" role="status"></p>';
    document.body.appendChild(dialog);

    const element = name => dialog.querySelector('#focus-conflict-' + name);
    let binding;
    let trial;
    let merger;
    let timer = null;
    let busy = false;
    let role;

    function display(row) {
      const labels = [];
      if (row.versions.mac) labels.push('Mac 25 秒');
      if (row.versions.ipad) labels.push('iPad 45 秒');
      element('state').textContent = labels.join(' · ') +
        (row.chosen ? ' · 已确认 ' + row.versions[row.chosen].actualSec + ' 秒' : labels.length === 2 ?
          ' · 同一 ID，两份版本均已保留，待确认' : labels.length ? ' · 等待另一端' : '等待两端发布');
      element('resolve').disabled = role !== 'mac' || labels.length < 2 || Boolean(row.chosen);
      element('apply').disabled = !row.chosen;
    }

    async function run(action) {
      if (busy) return;
      busy = true;
      try {
        await action();
        if (trial) display(await trial.read());
      } catch (error) {
        element('notice').textContent = error.message;
      } finally {
        busy = false;
      }
    }

    async function perform(action) {
      if (!trial) throw Error('请先识别原测试卡');
      await binding.ensureStudySet();
      return action();
    }

    function click(name, action) { element(name).onclick = () => void run(action); }
    element('resolve').disabled = true;
    element('apply').disabled = true;
    click('bind', async () => {
      const next = await window.MNFocusAutoSyncHost.bind();
      const store = window.MNFocusAutoTrialStore;
      const workspace = window.MNWorkspaceTrial;
      const source = await window.MNFocusAutoSyncTrial.connect({
        store, workspace, transport: next, identity: next.identity
      });
      const status = await source.status();
      const connected = await window.MNFocusConflictTrial.connect({
        store, transport: next.conflictTrial, identity: next.identity, status
      });
      merger = await window.MNFocusHistoryMerge.connect({
        store, workspace, identity: next.identity + ':conflict-0835'
      });
      binding = next;
      trial = connected;
      role = status.role;
      element('notice').textContent = role === 'mac' ? '已识别本机为 Mac。' : '已识别本机为 iPad。';
    });
    click('publish', async () => {
      await perform(() => trial.publish());
      element('notice').textContent = '本机版本已发布并独立读回。';
    });
    click('refresh', () => perform(() => trial.refresh()));
    element('watch').onchange = () => {
      clearInterval(timer);
      timer = null;
      if (!element('watch').checked) return;
      if (!trial) {
        element('watch').checked = false;
        element('notice').textContent = '请先识别原测试卡。';
        return;
      }
      const refresh = () => {
        if (!document.hidden) void run(() => perform(() => trial.refresh()));
      };
      timer = setInterval(refresh, 5000);
      refresh();
    };
    click('resolve', async () => {
      await perform(() => trial.resolve(element('choice').value));
      element('notice').textContent = '确认决定已发布并独立读回。';
    });
    click('apply', () => perform(async () => {
      const status = await trial.forHistory();
      const count = await merger.apply(await merger.preview(status), status);
      element('notice').textContent = count
        ? '已写入 1 条确认后的测试会话，正式历史独立读回通过。'
        : '正式历史已有同一条测试会话，无需写入。';
    }));
    click('undo', () => perform(async () => {
      const count = await merger.rollback();
      element('notice').textContent = '回退并读回通过，撤回 ' + count + ' 条。';
    }));
    element('close').onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      clearInterval(timer);
      dialog.remove();
    }, { once: true });
    dialog.showModal();
  }

  function mount() {
    const anchor = document.querySelector('[data-act="workspace-full-backup"]');
    if (!anchor || document.getElementById(buttonId)) return;
    const button = document.createElement('button');
    button.id = buttonId;
    button.className = 'btn';
    button.textContent = '专注记录冲突确认验收';
    button.onclick = show;
    anchor.after(button);
  }

  mount();
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
})();
