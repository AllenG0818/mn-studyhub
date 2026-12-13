/* MN Hub Console v1 · 学习中枢「数据中心」
 * ---------------------------------------------------------------------------
 * 只注入学习中枢插件。把稳定互联内核的注册中心、原生数据源、自有存储
 * 和后续插件接入方式变成可见、可查、可维护的中枢界面。
 *
 * 设计取向：平时不打扰。入口是右下角一枚低调按钮，点开才展开；
 * 面板只读观察为主，导出 / 导入 / 清理都是用户显式动作，且只作用于
 * 插件自有存储，MN 原生卡片、标签、正文一律不动。
 *
 * 1.1.0：新增「学习稿 / Pin / 资料库」镜像视图与「iCloud 云同步」（由 MNCloud 提供），
 * 并修掉右下角胶囊遮挡页面底部、定时重绘清空输入框两处 UI 问题。
 */
(function (global) {
  'use strict';

  var VER = '1.1.0';
  var doc = global.document;
  var core = global.MNCore;
  if (!doc || !core || !core.hub || !core.hub.isHub) return;

  var launch = null, panel = null, timer = null, openState = false;
  var dlgText = '', minimized = false, miniEl = null, savedDisplay = null;
  var idbUsage = null, checkingCapacity = false;
  var migrationSummary = '', checkingMigration = false;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function n(v) { v = Number(v); return isFinite(v) ? v : 0; }
  function displayBytes(bytes) {
    return bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + ' MiB' : bytes + ' B';
  }
  function capacityText(info) {
    if (checkingCapacity) return '正在读取';
    if (!info) return '尚未检查';
    var detail = info.available ? '可用约 ' + displayBytes(info.free) + ' / 总配额约 ' +
      displayBytes(info.quota) : '配额估算不可用';
    if (info.stores) {
      var rows = Object.keys(info.stores).reduce(function (total, name) {
        return total + n(info.stores[name]);
      }, 0);
      detail += ' · 新库 ' + rows + ' 条记录';
    } else {
      detail += ' · 新库记录数未读取';
    }
    if (info.available) detail += info.persistent ? ' · 已有持久存储权限' : ' · 未确认持久存储权限';
    return detail;
  }

  var CSS = [
    '#mnhc-launch{position:fixed;right:14px;bottom:14px;z-index:2147483000;',
    'display:inline-flex;align-items:center;gap:4px;',
    'font:11px/1.3 -apple-system,"PingFang SC",sans-serif;',
    'padding:4px 8px;border-radius:999px;border:1px solid var(--line-strong,#cfd5e2);',
    'background:var(--card-bg,rgba(255,255,255,.92));color:var(--text,#1c2028);',
    'box-shadow:0 3px 14px rgba(40,60,110,.12);opacity:.68}',
    '#mnhc-launch:hover{opacity:1;border-color:var(--accent,#3b6fd4)}',
    '#mnhc-launch span.dot{width:6px;height:6px;border-radius:50%;',
    'background:var(--ok,#1f8a5b);display:inline-block}',
    '#mnhc-launch button{font:11px/1.3 inherit;font-family:inherit;cursor:pointer;',
    'border:0;background:transparent;color:inherit;padding:2px 5px;border-radius:6px;opacity:.75}',
    '#mnhc-launch button:hover{opacity:1;background:var(--accent-soft,#e8effd)}',
    '#mnhc-mini{position:fixed;right:14px;bottom:14px;z-index:2147483000;display:none;',
    'align-items:center;gap:6px;font:11px/1.3 -apple-system,"PingFang SC",sans-serif;',
    'padding:5px 10px;border-radius:999px;border:1px solid var(--line-strong,#cfd5e2);',
    'background:var(--card-bg,rgba(255,255,255,.95));color:var(--text,#1c2028);',
    'box-shadow:0 3px 14px rgba(40,60,110,.14);opacity:.8;cursor:pointer}',
    '#mnhc-mini:hover{opacity:1;border-color:var(--accent,#3b6fd4)}',
    '#mnhc-mini span.dot{width:6px;height:6px;border-radius:50%;background:var(--ok,#1f8a5b)}',
    '#mnhc-panel{position:fixed;right:14px;bottom:56px;z-index:2147483100;',
    'width:min(520px,calc(100vw - 28px));max-height:min(70vh,680px);overflow:auto;',
    'background:var(--card-bg,rgba(255,255,255,.97));color:var(--text,#1c2028);',
    'border:1px solid var(--line-strong,#cfd5e2);border-radius:16px;padding:16px 18px;',
    'box-shadow:0 18px 52px rgba(30,50,100,.22);',
    'font:12px/1.6 -apple-system,"PingFang SC",sans-serif}',
    '#mnhc-panel h3{margin:0 0 4px;font-size:15px;font-weight:600}',
    '#mnhc-panel h4{margin:16px 0 6px;font-size:12px;font-weight:600;',
    'color:var(--muted,#6b7280);border-bottom:1px solid var(--line,#e3e6ee);padding-bottom:5px}',
    '#mnhc-panel .sub{color:var(--muted,#6b7280);font-size:11px;margin:0 0 8px}',
    '#mnhc-panel table{width:100%;border-collapse:collapse;font-size:11px}',
    '#mnhc-panel th,#mnhc-panel td{text-align:left;padding:5px 6px;',
    'border-bottom:1px solid var(--line,#e3e6ee);vertical-align:top}',
    '#mnhc-panel th{color:var(--muted,#6b7280);font-weight:500}',
    '#mnhc-panel .tag{display:inline-block;border-radius:6px;padding:1px 6px;margin:1px 3px 1px 0;',
    'background:var(--accent-soft,#e8effd);color:var(--accent,#3b6fd4);font-size:10px}',
    '#mnhc-panel .ok{color:var(--ok,#1f8a5b)}#mnhc-panel .off{color:var(--muted,#6b7280)}',
    '#mnhc-panel kbd{font:11px/1 ui-monospace,monospace;background:var(--panel-2,#f8f9fc);',
    'border:1px solid var(--line,#e3e6ee);border-radius:4px;padding:1px 4px}',
    '#mnhc-panel pre{white-space:pre-wrap;word-break:break-all;background:var(--panel-2,#f8f9fc);',
    'border:1px solid var(--line,#e3e6ee);border-radius:8px;padding:9px;font-size:10.5px;margin:6px 0}',
    '#mnhc-panel textarea{width:100%;min-height:76px;box-sizing:border-box;',
    'font:10.5px/1.5 ui-monospace,monospace;background:var(--panel-2,#f8f9fc);',
    'color:inherit;border:1px solid var(--line,#e3e6ee);border-radius:8px;padding:8px}',
    '#mnhc-panel button{font:11px/1.3 inherit;font-family:inherit;cursor:pointer;',
    'border:1px solid var(--line-strong,#cfd5e2);background:var(--panel-2,#f8f9fc);',
    'color:inherit;border-radius:8px;padding:5px 9px;margin:2px 3px 2px 0}',
    '#mnhc-panel button:hover{border-color:var(--accent,#3b6fd4)}',
    '#mnhc-panel button.pri{background:var(--accent,#3b6fd4);color:#fff;border-color:var(--accent,#3b6fd4)}',
    '#mnhc-panel .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}',
    '#mnhc-panel .cell{background:var(--panel-2,#f8f9fc);border-radius:9px;padding:8px;text-align:center}',
    '#mnhc-panel .cell b{display:block;font-size:18px;color:var(--accent,#3b6fd4);line-height:1.3}',
    '#mnhc-panel .cell span{font-size:10px;color:var(--muted,#6b7280)}',
    '#mnhc-panel .foot{margin-top:14px;color:var(--muted,#6b7280);font-size:10.5px;',
    'border-top:1px solid var(--line,#e3e6ee);padding-top:8px}',
    '#mnhc-panel .close{float:right;font-size:14px;padding:2px 8px}',
    /* 1.1.0：常驻胶囊不再压住页面底部内容；两个胶囊与面板必须同步抬高 */
    '#mnhc-launch,#mnhc-mini{bottom:calc(14px + env(safe-area-inset-bottom))}',
    '#mnhc-panel{bottom:calc(56px + env(safe-area-inset-bottom))}',
    '.wrap{padding-bottom:calc(56px + env(safe-area-inset-bottom))!important}',
    '#mnhc-panel input[type=text]{font:11px/1.3 inherit;font-family:inherit;',
    'border:1px solid var(--line-strong,#cfd5e2);border-radius:8px;padding:5px 8px;',
    'background:var(--panel-2,#f8f9fc);color:inherit;width:min(230px,58%);box-sizing:border-box}',
    '#mnhc-panel .warn{color:#b45309}',
    '#mnhc-panel .pill{display:inline-block;border-radius:999px;padding:2px 8px;font-size:10px;',
    'background:var(--accent-soft,#e8effd);color:var(--accent,#3b6fd4)}',
    '#mnhc-panel .sync-note{font-size:10.5px;color:var(--muted,#6b7280);line-height:1.6;margin:7px 0}'
  ].join('');

  function injectStyle() {
    if (doc.getElementById('mnhc-style')) return;
    var st = doc.createElement('style');
    st.id = 'mnhc-style';
    st.textContent = CSS;
    try { (doc.head || doc.body).appendChild(st); } catch (e) {}
  }

  function fmtTime(t) {
    if (!t) return '—';
    try {
      var d = new Date(n(t));
      return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) +
        ':' + ('0' + d.getSeconds()).slice(-2);
    } catch (e) { return '—'; }
  }

  function pluginRows(list) {
    if (!list.length) return '<tr><td colspan="5" class="off">尚未发现插件</td></tr>';
    var h = '', i, j;
    for (i = 0; i < list.length; i++) {
      var r = list[i], cs = r.capabilities || [], tags = '';
      for (j = 0; j < cs.length && j < 6; j++) tags += '<span class="tag">' + esc(cs[j]) + '</span>';
      if (!tags) tags = '<span class="off">—</span>';
      h += '<tr><td>' + esc(r.title || r.id) + '<br><span class="off">' + esc(r.id) + '</span></td>' +
        '<td>' + esc(r.version) + '</td><td>' + (r.role === 'hub' ? '中枢' : '子插件') + '</td>' +
        '<td class="' + (r.online ? 'ok' : 'off') + '">' + (r.online ? '在线' : '离线') +
        '<br><span class="off">' + fmtTime(r.at) + '</span></td><td>' + tags + '</td></tr>';
    }
    return h;
  }

  function bodyHtml() {
    var src = {}, regs = [], i;
    try { src = core.hub.sources() || {}; } catch (e) { src = {}; }
    try { regs = core.registry() || []; } catch (e) { regs = []; }
    var nat = src.native || {}, su = src.store || {};
    var snaps = src.snapshotNames || [];
    var cs = core.caps() || {};
    var capKeys = Object.keys(cs);
    var nss = su.namespaces || [], nsRows = '';
    try { nss = core.store.namespaces(); } catch (e) {}
    for (i = 0; i < nss.length; i++) {
      var keys = [];
      try { keys = core.store.keys(nss[i]); } catch (e) {}
      nsRows += '<tr><td>' + esc(nss[i]) + '</td><td>' + keys.length + '</td>' +
        '<td>' + esc(keys.slice(0, 3).join(', ')) + (keys.length > 3 ? ' …' : '') + '</td></tr>';
    }
    if (!nsRows) nsRows = '<tr><td colspan="3" class="off">自有存储为空</td></tr>';

    var h = '<button type="button" class="close" data-hc="close" title="收起">×</button>';
    h += '<h3>数据中心</h3><p class="sub">协议 mnhub.core.v1 · 内核 ' + esc(core.version) +
      ' · 当前插件 ' + esc(core.id) + '</p>';
    var on = src.hub || { online: false, plugins: 0, mirrors: 0 };
    h += '<div class="ok" style="font-size:11px">通道：' + esc(src.channel || '中枢优先托管转发') + '</div>';
    h += '<p class="sub" style="margin-top:5px">中枢是大脑：在线时数据经中枢托管转发；中枢不在时自动回退共享快照与 MN 原生，' +
      '绝不等待子插件响应。原生内容变化在后台静默重建，不需要手动同步，也不会打断当前操作。</p>';
    h += '<p class="sub">中枢在线：<b class="' + (on.online ? 'ok' : 'off') + '">' +
      (on.online ? '在线' : '离线') + '</b> · 托管 ' + n(on.mirrors) + ' 项 · 登记 ' + n(on.plugins) +
      ' 个插件 · 最小化常驻后保活不停</p>';

    h += '<h4>数据源构成</h4><div class="grid">' +
      '<div class="cell"><b>' + n(nat.reads) + '</b><span>原生读取</span></div>' +
      '<div class="cell"><b>' + n(nat.cacheHits) + '</b><span>缓存直返</span></div>' +
      '<div class="cell"><b>' + n(nat.fallbacks) + '</b><span>失败回退</span></div>' +
      '<div class="cell"><b>' + n(nat.rebuilt) + '</b><span>静默重建</span></div></div>';
    h += '<div class="grid" style="margin-top:7px">' +
      '<div class="cell"><b>' + n(src.plugins) + '</b><span>已登记插件</span></div>' +
      '<div class="cell"><b>' + n(src.online) + '</b><span>在线</span></div>' +
      '<div class="cell"><b>' + n(snaps.length) + '</b><span>共享快照</span></div>' +
      '<div class="cell"><b>' + n(su.keys) + '</b><span>自有存储键</span></div></div>';

    h += '<h4>插件注册表（自动发现，无需改白名单）</h4>' +
      '<table><thead><tr><th>插件</th><th>版本</th><th>角色</th><th>心跳</th><th>能力</th></tr></thead>' +
      '<tbody>' + pluginRows(regs) + '</tbody></table>';
    if (capKeys.length) {
      var capHtml = '';
      for (i = 0; i < capKeys.length && i < 14; i++) {
        capHtml += '<span class="tag">' + esc(capKeys[i]) + '</span>';
      }
      h += '<p class="sub" style="margin-top:7px">能力目录：' + capHtml + '</p>';
    }

    h += '<h4>共享快照</h4>';
    if (!snaps.length) h += '<p class="sub">暂无快照。任一插件写入后，其它插件立即可读，不要求它在线。</p>';
    else {
      h += '<table><thead><tr><th>名称</th><th>写入方</th><th>时间</th><th>状态</th></tr></thead><tbody>';
      for (i = 0; i < snaps.length; i++) {
        var s = null;
        try { s = core.readSnapshot(snaps[i]); } catch (e) {}
        h += '<tr><td>' + esc(snaps[i]) + '</td><td>' + esc(s && s.by || '—') + '</td>' +
          '<td>' + fmtTime(s && s.at) + '</td><td class="' + (s && s.slim ? 'off' : 'ok') + '">' +
          (s && s.slim ? '已精简' : '完整') + '</td></tr>';
      }
      h += '</tbody></table>';
    }

    h += '<h4>自有存储（仅 MN 无法承载的数据）</h4>' +
      '<table><thead><tr><th>命名空间</th><th>键数</th><th>示例</th></tr></thead>' +
      '<tbody>' + nsRows + '</tbody></table>';
    h += '<p class="sub">占用 ' + n(su.chars) + ' 字符 / ' + n(su.keys) +
      ' 键。原生卡片、标签、正文、摘录一律从 MN 读取，不复制到这里，也不会因清理而丢失。</p>';
    h += '<button type="button" data-hc="export">导出自有存储</button>' +
      '<button type="button" data-hc="import">导入</button>' +
      '<button type="button" data-hc="clear-cache">清理原生缓存</button>' +
      '<button type="button" data-hc="privacy-clear">清除本机 AI 密钥</button>' +
      '<button type="button" data-hc="minimize">' + (minimized ? '还原中枢窗口' : '最小化常驻') + '</button>';
    /* 第五阶段：容量用量 / 写入失败 / 密钥键数量如实可见，不伪造健康状态 */
    var DB = global.MNDataBoundary;
    if (DB && DB.quota) {
      try {
        var qh = DB.quota.health();
        var sec = DB.privacy ? DB.privacy.scanSecrets() : [];
        h += '<p class="sub">旧存储占用（localStorage 字符估算）：' + n(qh.usage.chars) + ' 字符 / ' +
          n(qh.usage.keys) + ' 键 · 用量 ' + Math.round(qh.usage.ratio * 100) +
          '% · 状态 ' + esc(qh.usage.level) + ' · 写入失败 ' + n(qh.failures.length) +
          ' 条 · 含密钥键 ' + n(sec.length) + ' 个' +
          (qh.lastFailure ? ' · 最近失败：' + esc(qh.lastFailure.key) : '') + '</p>';
        if (typeof DB.quota.usageIDB === 'function') {
          h += '<p class="sub">IndexedDB 可用空间（WebView 来源估算）：' + esc(capacityText(idbUsage)) +
            ' <button type="button" data-hc="capacity-refresh"' + (checkingCapacity ? ' disabled' : '') +
            '>检查新库容量</button></p>';
        }
      } catch (e) {}
    }
    if (global.MNMigrationPreflight && global.MNStoreBridge) {
      h += '<button type="button" data-hc="migration-preflight">检查现有插件数据（只读）</button>';
      if (migrationSummary) h += '<pre role="status">' + esc(migrationSummary) + '</pre>';
    }
    if (dlgText) h += '<pre>' + esc(dlgText) + '</pre>' +
      '<textarea id="mnhc-io" placeholder="把导出的 JSON 粘贴到这里，再点「导入」">' +
      esc(dlgText) + '</textarea>';

    /* ---- 1.1.0：学习稿 / Pin / 资料库已存入数据中心 ---- */
    var C = global.MNCloud, CS = null;
    if (C) { try { CS = C.summary(); } catch (e) { CS = null; } }
    if (CS) {
      var cc = CS.counts || {};
      h += '<h4>学习稿 / Pin / 资料库（已存入数据中心）</h4>' +
        '<div class="grid">' +
        '<div class="cell"><b>' + n(cc.docs) + '</b><span>学习稿</span></div>' +
        '<div class="cell"><b>' + n(cc.pins) + '</b><span>Pin</span></div>' +
        '<div class="cell"><b>' + n(cc.vault) + '</b><span>资料库</span></div>' +
        '<div class="cell"><b>' + n(CS.storeKeys) + '</b><span>存储键</span></div></div>';
      h += '<p class="sub">这三块内容随中枢保存自动镜像进 <kbd>studyhub.*</kbd> 命名空间，' +
        '在「自有存储」表里可见、可导出；镜像时间 ' + fmtTime(CS.mirroredAt) +
        '。MN 原生卡片 / 标签 / 摘录仍只读，不复制、不改写。</p>';
      h += '<button type="button" data-hc="cloud-mirror">立即镜像</button>' +
        '<button type="button" class="pri" data-hc="cloud-export">导出到 iCloud</button>' +
        '<button type="button" data-hc="cloud-import">从 iCloud 导入</button>';

      /* ---- 1.1.0：iCloud 云同步 ---- */
      var cl = CS.cloud || {}, auto = !!CS.auto;
      h += '<h4>iCloud 云同步</h4>' +
        '<p class="sync-note">同步对象是<b>数据中心本身</b>：自有存储 + 上面三块镜像。' +
        '自动通道把同步包写进 MN 卡片的插件字段，随 MarginNote 的 CloudKit 同步到其它设备；' +
        '文件通道导出 .json 后存进 iCloud Drive / 隔空投送，另一台设备从这里导入。' +
        '面板无权直接写 iCloud Drive，自动写入还需要 MarginNote Max 权限与一张同步锚点卡。</p>';
      h += '<table><tbody>' +
        '<tr><th>CloudKit</th><td>' + esc(cl.state || '未查询') +
        (cl.attention ? ' <span class="warn">需要留意</span>' : '') +
        ' · 文档通道 ' + esc(cl.documents || '—') + '</td></tr>' +
        '<tr><th>自动通道</th><td><span class="' + (auto ? 'ok' : 'off') + '">' +
        (auto ? '已开启' : '关闭') + '</span> · ' +
        (CS.anchor ? '锚点 ' + esc(CS.anchor.slice(0, 22)) : '未绑定锚点卡') + '</td></tr>' +
        '<tr><th>本机设备</th><td>' + esc(CS.device) + ' · 待同步 ' +
        (CS.pending ? '<span class="warn">是</span>' : '<span class="ok">否</span>') + '</td></tr>' +
        '<tr><th>最近写入 / 拉取</th><td>' + fmtTime(CS.lastPushAt) + ' / ' + fmtTime(CS.lastPullAt) + '</td></tr>' +
        '<tr><th>最近导出 / 导入</th><td>' + fmtTime(CS.lastExportAt) + ' / ' + fmtTime(CS.lastImportAt) +
        ' · ' + n(CS.lastSize) + ' 字符</td></tr></tbody></table>';
      h += '<p class="sub">最近结果：' + esc(CS.lastResult) + '</p>';
      h += '<button type="button" data-hc="cloud-auto">' + (auto ? '关闭自动同步' : '开启自动同步') + '</button>' +
        '<button type="button" data-hc="cloud-sync">立即同步</button>' +
        '<button type="button" data-hc="cloud-bind">绑定当前卡片</button>' +
        (CS.anchor ? '<button type="button" data-hc="cloud-unbind">解绑</button>' : '');
      h += '<div style="margin-top:6px"><input type="text" id="mnhc-anchor" ' +
        'placeholder="或粘贴同步锚点卡片 ID" value="' + esc(CS.anchor) + '">' +
        '<button type="button" data-hc="cloud-bind-id">绑定此 ID</button></div>';
      h += '<p class="sync-note">自动通道只写这一张卡的插件字段，不改正文 / 标签 / 摘录；' +
        '不可用时静默保留本机数据并提示改用文件导出，不打断使用。合并按条目 ID + 更新时间，' +
        '同 ID 保留较新的一份，不会覆盖本机更新的内容。</p>';
    } else {
      h += '<h4>iCloud 云同步</h4><p class="sub">云同步模块尚未加载；' +
        '请确认场景模板是 0.7.9 及以上版本。</p>';
    }

    h += '<h4>后续插件接入（一行）</h4><pre>' + esc(core.hub.attachSnippet()) + '</pre>';
    h += '<p class="sub">把 <kbd>/pkg/mn-hub-core.js</kbd> 放进插件包并在入口引入即可。' +
      '中枢与已有插件会自动发现它、自动加入通信对象；用 ' +
      '<kbd>MNCore.snapshot()</kbd> 发布数据、<kbd>MNCore.read()</kbd> 读取，永不等待对端。</p>';
    h += '<div class="foot">学习中枢 · 数据中心 ' + VER +
      ' · 只读 MN 原生内容，不修改用户卡片 · 数据默认留在本机，可按需同步到 iCloud</div>';
    return h;
  }

  function render() {
    if (!panel) return;
    /* 面板每 5 秒自动刷新一次；重绘前记住用户正在输入的内容，避免被清空 */
    var io = panel.querySelector('#mnhc-io'), ioVal = io ? io.value : null;
    var an = panel.querySelector('#mnhc-anchor'), anVal = an ? an.value : null;
    panel.innerHTML = bodyHtml();
    if (ioVal != null) {
      var io2 = panel.querySelector('#mnhc-io');
      if (io2) io2.value = ioVal;
    }
    if (anVal != null) {
      var an2 = panel.querySelector('#mnhc-anchor');
      if (an2) an2.value = anVal;
    }
  }

  /* 最小化常驻：只切 display，不改 DOM 结构、不卸载 React、不抢焦点。
     隐藏的只是界面，心跳 / 托管 / 转发全部继续，在线状态不掉。 */
  function minimize(on) {
    minimized = !!on;
    var nodes = [], i, a = doc.querySelector('.wrap'), b = doc.querySelector('.drag-guard');
    if (a) nodes.push(a);
    if (b) nodes.push(b);
    if (!savedDisplay) {
      savedDisplay = [];
      for (i = 0; i < nodes.length; i++) savedDisplay.push(nodes[i].style.display || '');
    }
    for (i = 0; i < nodes.length; i++) {
      nodes[i].style.display = minimized ? 'none' : (savedDisplay[i] || '');
    }
    if (!miniEl) {
      miniEl = doc.createElement('div');
      miniEl.id = 'mnhc-mini';
      miniEl.innerHTML = '<span class="dot"></span><span>中枢在线 · 点此还原</span>';
      miniEl.addEventListener('click', function () { minimize(false); });
      try { doc.body.appendChild(miniEl); } catch (e) {}
    }
    miniEl.style.display = minimized ? 'inline-flex' : 'none';
    if (launch) launch.style.display = minimized ? 'none' : 'inline-flex';
    /* 立即补一次心跳；之后 core 的 4 秒心跳 + storage 唤醒继续保活 */
    try { core.hub.keepAlive(); } catch (e) {}
  }

  function toggle(force) {
    openState = force == null ? !openState : !!force;
    if (!panel) {
      panel = doc.createElement('div');
      panel.id = 'mnhc-panel';
      try { doc.body.appendChild(panel); } catch (e) { return; }
      panel.addEventListener('click', onClick);
    }
    panel.style.display = openState ? 'block' : 'none';
    if (openState) render();
  }

  function onClick(e) {
    var t = e && e.target;
    var el = t;
    while (el && el !== panel && !(el.getAttribute && el.getAttribute('data-hc'))) el = el.parentNode;
    var a = el && el.getAttribute ? el.getAttribute('data-hc') : '';
    if (!a) return;
    if (a === 'close') { toggle(false); return; }
    if (a === 'minimize') { minimize(!minimized); toggle(false); render(); return; }
    if (a === 'migration-preflight') {
      if (checkingMigration) return;
      try {
        var summary = global.MNMigrationPreflight.preflight(global.localStorage, global.MNStoreBridge);
        migrationSummary = JSON.stringify(summary, null, 2);
        if (summary.sourceStable && summary.progress.questionLinks &&
            summary.progress.questionLinks.status === 'association-review') {
          checkingMigration = true;
          global.MNMigrationPreflight.reviewQuestionLinks(global.localStorage, global.MNAPI).then(function (review) {
            summary.questionLinkNativeCheck = review;
            migrationSummary = JSON.stringify(summary, null, 2);
          }).catch(function () {
            summary.questionLinkNativeCheck = { status: 'NATIVE_CHECK_FAILED' };
            migrationSummary = JSON.stringify(summary, null, 2);
          }).finally(function () {
            checkingMigration = false;
            if (openState) render();
          });
        }
      } catch (error) {
        migrationSummary = '现有存储暂时无法读取';
      }
      render(); return;
    }
    if (a === 'capacity-refresh') {
      var quota = global.MNDataBoundary && global.MNDataBoundary.quota;
      if (checkingCapacity || !quota || typeof quota.usageIDB !== 'function') return;
      checkingCapacity = true;
      render();
      Promise.resolve().then(function () { return quota.usageIDB(); }).then(function (result) {
        idbUsage = result;
      }, function () {
        idbUsage = { available: false };
      }).then(function () {
        checkingCapacity = false;
        if (openState) render();
      });
      return;
    }
    if (a === 'export') {
      try { dlgText = JSON.stringify(core.store.exportAll()); }
      catch (err) { dlgText = '导出失败：' + err; }
      render(); return;
    }
    if (a === 'import') {
      var ta = panel.querySelector('#mnhc-io');
      var raw = ta && ta.value ? ta.value : '';
      try {
        var n2 = core.store.importAll(JSON.parse(raw));
        dlgText = n2 < 0
          ? '导入已拒绝：这是脱敏后的导出包（含 __REDACTED__ 占位符），不能回灌本机'
          : '已导入 ' + n2 + ' 个键';
      } catch (err) { dlgText = '导入失败：JSON 格式不正确'; }
      render(); return;
    }
    /* 第五阶段（F34）：背诵助手原本没有清除密钥入口，在中枢数据中心提供
       三插件通用的清除动作，并把容量 / 隐私状态如实显示出来。 */
    if (a === 'privacy-clear') {
      var P = global.MNDataBoundary && global.MNDataBoundary.privacy;
      if (!P) { dlgText = '隐私模块未加载'; render(); return; }
      var res = P.clearSecrets();
      dlgText = res.ok
        ? '已清除 ' + res.count + ' 个本机 AI 密钥键：' + (res.removed.join('、') || '（当前没有密钥）')
        : '清除失败：' + res.code;
      render(); return;
    }
    if (a === 'clear-cache') {
      var cache = global.MNDataBoundary && global.MNDataBoundary.cache;
      if (global.MNStudyL2Enabled === true || global.MNStoreBridge ||
          (cache && cache.isCleanupBlocked && cache.isCleanupBlocked())) {
        dlgText = '本机旧存储仍在使用，已保留原生缓存。'; render(); return;
      }
      var ks = [], i;
      try { ks = core._keys(); } catch (err) {}
      var cnt = 0;
      for (i = 0; i < ks.length; i++) {
        if (ks[i].indexOf(core.keys.cache) === 0) { core._del(ks[i]); cnt++; }
      }
      dlgText = '已清理 ' + cnt + ' 项原生读缓存；下次读取会重新从 MN 取得，用户数据不受影响';
      render(); return;
    }
    /* ---- 1.1.0：数据中心 iCloud 云同步动作 ---- */
    var C = global.MNCloud;
    if (!C) return;
    if (a === 'cloud-mirror') {
      var mm = C.mirror();
      dlgText = '已镜像：学习稿 ' + mm.docs + ' 篇 / Pin ' + mm.pins +
        ' 个 / 资料库 ' + mm.vault + ' 条，可在「自有存储」里查看';
      render(); return;
    }
    if (a === 'cloud-export') { C.download(); render(); return; }
    if (a === 'cloud-import') { C.pickFile(function () { render(); }); return; }
    if (a === 'cloud-auto') { C.setAuto(!C.summary().auto); render(); return; }
    if (a === 'cloud-sync') { C.syncNow(); render(); return; }
    if (a === 'cloud-bind') { C.bindAnchor(function () { render(); }); return; }
    if (a === 'cloud-unbind') { C.unbind(); render(); return; }
    if (a === 'cloud-bind-id') {
      var ai = panel.querySelector('#mnhc-anchor');
      C.bindId(ai ? ai.value : '');
      render(); return;
    }
  }

  function install() {
    if (!doc.body) return;
    injectStyle();
    if (doc.getElementById('mnhc-launch')) return;
    launch = doc.createElement('div');
    launch.id = 'mnhc-launch';
    launch.title = '学习中枢 · 常驻在线（点「数据中心」查看，点「最小化」缩成小胶囊）';
    launch.innerHTML = '<span class="dot"></span>' +
      '<button type="button" data-hc="open">数据中心</button>' +
      '<button type="button" data-hc="minimize">最小化</button>';
    launch.addEventListener('click', function (e) {
      var target = e && e.target;
      var act = target && target.getAttribute ? target.getAttribute('data-hc') : '';
      if (act === 'minimize') { minimize(true); return; }
      toggle();
    });
    try { doc.body.appendChild(launch); } catch (e) {}
    try {
      timer = global.setInterval(function () {
        if (openState) render();
        try { core.register(); } catch (e) {}
        /* 最小化常驻时额外补心跳：面板被系统节流也能被 storage 唤醒续上 */
        if (minimized) { try { core.hub.keepAlive(); } catch (e) {} }
      }, 5000);
    } catch (e) {}
  }

  global.MNHubConsole = { version: VER, open: function () { toggle(true); },
    close: function () { toggle(false); }, render: render,
    minimize: minimize, minimized: function () { return minimized; },
    _timer: function () { return timer; } };

  if (doc.readyState === 'loading') {
    try { doc.addEventListener('DOMContentLoaded', install); } catch (e) { install(); }
  } else install();

})(typeof window !== 'undefined' ? window : this);
