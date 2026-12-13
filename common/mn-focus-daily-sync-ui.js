(function () {
  'use strict';

  const buttonId = 'focus-daily-sync-button';
  const dialogId = 'focus-daily-sync-dialog';
  const settingKey = 'focus-daily-settings-0839';
  const db = window.MNFocusAutoTrialStore;
  let binding;
  let sync;
  let merger;
  let interval = null;
  let enabled = false;
  let busy = false;
  let message = '识别同步卡后可开启专注同步。';

  async function setting() {
    const opened = await db.open();
    if (!opened.ok || opened.data?.name !== window.MNFocusAutoSyncTrial.dbName) throw Error('同步设置读取失败');
    const result = await db.get('meta', settingKey);
    if (!result.ok) throw Error('同步设置读取失败');
    return result.data;
  }

  async function setEnabled(value) {
    const before = await setting();
    if (!value && !before) return;
    const after = { key: settingKey, identity: value ? binding.identity : before.identity, enabled: value };
    const saved = await db.compareAndSwap('meta', settingKey, before, after);
    const verified = await db.get('meta', settingKey);
    if (!saved.ok || !verified.ok || JSON.stringify(verified.data) !== JSON.stringify(after)) {
      throw Error('同步开关未能确认保存');
    }
  }

  async function connect(next) {
    const workspace = window.MNWorkspaceTrial;
    const locks = navigator.locks;
    const runner = await window.MNFocusDailySync.connect({ workspace, store: db, identity: next.identity, locks,
      transport: { ...next.daily, ensureStudySet: next.ensureStudySet } });
    const history = await window.MNFocusHistoryMerge.connect({ workspace, store: db,
      identity: next.identity + ':daily-0839', continuous: true, locks });
    binding = next;
    sync = runner;
    merger = history;
  }

  async function render() {
    const dialog = document.getElementById(dialogId);
    if (!dialog) return;
    const node = name => dialog.querySelector('#focus-daily-' + name);
    node('notice').textContent = message;
    node('start').disabled = enabled;
    node('bind').disabled = enabled;
    node('stop').disabled = !enabled && !(await setting())?.enabled;
    const report = await sync?.status();
    const selector = node('role');
    if (report?.role) selector.value = report.role;
    selector.disabled = Boolean(report?.role);
    node('status').textContent = report
      ? '待对端确认 ' + report.pending + ' 条 · 对端已确认 ' + report.acknowledged +
        ' 条 · 已收到 ' + report.received + ' 条 · 待确认冲突 ' + report.conflicts.length + ' 处。' +
        (report.lastProgressAt ? ' 最近收发进展 ' + new Date(report.lastProgressAt).toLocaleString() + '。' : '')
      : '';
    const conflicts = node('conflicts');
    conflicts.replaceChildren();
    for (const item of report?.conflicts ?? []) {
      const row = document.createElement('div');
      const details = document.createElement('pre');
      details.style.whiteSpace = 'pre-wrap';
      details.textContent = JSON.stringify({ 本机: item.local, 对端: item.remote }, null, 2);
      const keep = document.createElement('button');
      keep.textContent = '保留本机版本';
      keep.onclick = () => void run(async () => {
        await sync.keepLocal(item.fingerprint);
        message = '已确认保留本机版本。对端版本仍在本机同步库。';
      });
      row.append(details, keep);
      conflicts.appendChild(row);
    }
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    try { await action(); }
    catch (error) { message = error.message; }
    finally {
      try { await render(); }
      catch (error) {
        const notice = document.getElementById('focus-daily-notice');
        if (notice) notice.textContent = error.message;
      }
      busy = false;
    }
  }

  async function check() {
    if (!enabled) return;
    const active = await setting();
    if (!active?.enabled || active.identity !== binding.identity) {
      enabled = false;
      clearInterval(interval);
      interval = null;
      message = '专注同步已停止。';
      return;
    }
    await sync.tick();
    const result = await sync.status();
    if (result.conflicts.length) {
      message = '发现同一记录的不同版本。请选择是否保留本机版本。';
      return;
    }
    const write = await merger.syncBatch(result.history.records.length ? result.history : null, () => enabled);
    if (write.state === 'applied' || write.state === 'resumed') {
      message = '已写入并独立读回 ' + write.count + ' 条会话。';
    } else if (write.state === 'confirmed') {
      message = '已确认上次写入的 ' + write.count + ' 条会话，跳过重复写入。';
    } else {
      message = '专注同步已开启。';
    }
  }

  async function start() {
    enabled = true;
    clearInterval(interval);
    interval = setInterval(() => {
      if (!document.hidden) void run(check);
    }, 5000);
    await check();
  }

  function show() {
    if (document.getElementById(dialogId)) return;
    const dialog = document.createElement('dialog');
    dialog.id = dialogId;
    dialog.style.maxWidth = 'min(680px, 88vw)';
    dialog.innerHTML = '<h2>专注同步</h2>' +
      '<p>选择专用学习集的两张同步卡。开启后，新完成会话的标题和计时信息会通过这两张卡同步到另一台设备。</p>' +
      '<p><button id="focus-daily-bind">识别同步卡</button> ' +
      '<label>本机 <select id="focus-daily-role"><option value="">请选择</option><option value="mac">Mac</option><option value="ipad">iPad</option></select></label></p>' +
      '<p><button id="focus-daily-start">开启同步</button> <button id="focus-daily-stop">停止同步</button> ' +
      '<button id="focus-daily-rollback">回退最近一批</button> ' +
      '<button id="focus-daily-diagnose">检查同步卡和队列</button> <button id="focus-daily-close">关闭</button></p>' +
      '<p id="focus-daily-notice" role="status"></p><p id="focus-daily-status" role="status"></p>' +
      '<pre id="focus-daily-diagnostics" style="white-space:pre-wrap" hidden></pre>' +
      '<div id="focus-daily-conflicts"></div>';
    document.body.appendChild(dialog);
    const node = name => dialog.querySelector('#focus-daily-' + name);
    node('bind').onclick = () => void run(async () => {
      await connect(await window.MNFocusAutoSyncHost.bind());
      message = '已识别同步卡。请选择本机并开启同步。';
    });
    node('start').onclick = () => void run(async () => {
      if (!sync) throw Error('请先识别同步卡');
      await binding.ensureStudySet();
      await sync.arm(node('role').value);
      await setEnabled(true);
      await start();
    });
    node('stop').onclick = () => void run(async () => {
      enabled = false;
      clearInterval(interval);
      interval = null;
      await setEnabled(false);
      message = '已停止同步，待发送的记录仍在本机。';
    });
    node('rollback').onclick = () => void run(async () => {
      if (!merger) throw Error('请先识别同步卡');
      if (enabled || (await setting())?.enabled) throw Error('请先停止同步再回退');
      await binding.ensureStudySet();
      message = '最近一批回退并读回通过，撤回 ' + await merger.rollback() + ' 条。';
    });
    node('diagnose').onclick = () => void run(async () => {
      if (!sync) await connect(await window.MNFocusAutoSyncHost.bind());
      await binding.ensureStudySet();
      const report = await sync.diagnose();
      const local = report.local;
      const lines = ['绑定校验码 ' + report.bindingCode + ' · 本机 ' + (report.role || '未启用')];
      lines.push(local ? '本机队列 ' + local.queued + ' · 已发布范围 ' + local.offered +
        ' · 对端已确认 ' + local.ack + ' · 已收到 ' + local.received : '本机尚无同步队列');
      for (const [role, frame] of Object.entries(report.cards)) {
        const label = role === 'mac' ? 'Mac 卡' : 'iPad 卡';
        lines.push(label + '：' + (frame === null ? '未读到同步字段' : frame.error ||
          '起点 ' + frame.offset + ' · 本片 ' + frame.count + ' 条 · 发布到 ' + frame.end +
          ' · 给对端回执 ' + frame.ack));
      }
      const output = node('diagnostics');
      output.textContent = lines.join('\n');
      output.hidden = false;
    });
    node('close').onclick = () => dialog.close();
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
    button.textContent = '专注同步';
    button.onclick = show;
    anchor.after(button);
  }

  mount();
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
  void run(async () => {
    const active = await setting();
    if (!active?.enabled) return;
    const next = await window.MNFocusAutoSyncHost.bind();
    if (next.identity !== active.identity) throw Error('当前学习集与同步设置不符，已暂停');
    await connect(next);
    await start();
  });
})();
