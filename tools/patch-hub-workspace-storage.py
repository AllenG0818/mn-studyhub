#!/usr/bin/env python3
"""Route the released Hub's workspace operations through the isolated adapter."""

import argparse
import re
from pathlib import Path
from importlib import import_module


def patch(html, formal_candidate=False):
    html = import_module('patch-hub-docs-storage').patch(html)

    def edit(old, new):
        nonlocal html
        if html.count(old) != 1:
            raise ValueError(f'workspace anchor changed: {old[:85]}')
        html = html.replace(old, new, 1)

    edit("""    if (!workspaceDocs) return workSave(K.docs, d, action || 'docs-save');
    var stored = await workspaceDocs.commit(K.docs, d);""", """    return saveWorkspace(K.docs, d, action || 'docs-save');
  }
  async function saveWorkspace(key, value, action) {
    if (!workspaceDocs) return workSave(key, value, action);
    var stored = await workspaceDocs.commit(key, value);""")
    edit("""      if (stored.code === 'RECORD_CONFLICT') await workspaceDocs.hydrate([K.docs]);
      toast('学习稿未保存，编辑内容仍可重试（' + esc(stored.code) + '）', 'warn');""", """      if (stored.code === 'RECORD_CONFLICT' && key !== K.docs) await workspaceDocs.hydrate([key]);
      toast('工作区未保存（' + esc(stored.code) + '）。请保留本次编辑内容。', 'warn');""")
    edit("    audit(action || 'docs-save', { key: K.docs });", "    audit(action, { key: key });")
    edit("    if (ok && !workspaceDocs) vaultAutoArchive", "    if (ok) await vaultAutoArchive")
    edit("  var workspaceDocs = window.MNWorkspaceTrial || null;",
         """  var workspaceDocs = window.MNWorkspaceTrial || null;
  var workspaceReady = !workspaceDocs;
  var workspaceKeys = WORK_KEYS.concat('com.allen.quiz.kpCardMap.v1');
  async function loadWorkspace() {
    var seeded = await workspaceDocs.seedWorkbench(function (key) { return window.localStorage.getItem(key); });
    return seeded.ok ? workspaceDocs.hydrate(workspaceKeys) : seeded;
  }""")
    edit("    workspaceDocs.hydrate([K.docs]).then", "    loadWorkspace().then")
    for page in ('Docs', 'Pins', 'Vault', 'Workbench'):
        edit(f'  function view{page}() {{', f"""  function view{page}() {{
    if (!workspaceReady) return '<div class="empty">正在读取统一存储，请稍候。</div>';""")

    edit("""    var d = workLoad(K.pins, null);
    if (!d || !Array.isArray(d.pins)) { d = pinsDefault(); pinsSave(d, 'pins-init'); }""", """    var d = workspaceDocs ? workspaceDocs.draft(K.pins, pinsDefault()) : workLoad(K.pins, null);
    if (!d || !Array.isArray(d.pins)) {
      d = pinsDefault();
      if (!workspaceDocs) pinsSave(d, 'pins-init');
    }""")
    edit("""    var d = workLoad(K.vault, null);
    if (!d || !Array.isArray(d.items) || !Array.isArray(d.folders)) {
      d = vaultDefault(); vaultSave(d, 'vault-init');
    }""", """    var d = workspaceDocs ? workspaceDocs.draft(K.vault, vaultDefault()) : workLoad(K.vault, null);
    if (!d || !Array.isArray(d.items)) {
      d = vaultDefault();
      if (!workspaceDocs) vaultSave(d, 'vault-init');
    }
    if (!Array.isArray(d.folders)) d.folders = vaultDefault().folders;""")
    for key in ('pins', 'vault'):
        edit(f"return workSave(K.{key}, d, action || '{key}-save');",
             f"return saveWorkspace(K.{key}, d, action || '{key}-save');")

    # These boolean checks must observe the completed transaction.
    html, count = re.subn(r'if \((!?)((?:pins|vault)Save\()', r'if (\1await \2', html)
    if count != 26:
        raise ValueError(f'workspace save checks changed: {count}')
    for name in """setPinUI pinAdd pinCopyAsRef pinDelete pinRestore pinPurge pinEmptyRecycle
                   pinFolderAdd pinFolderRemove pinBatchMove pinBatchTag pinBatchFolder pinApplyOrder
                   pinExportText pinImportText pinsSave vaultSave vaultSetUI vaultUpsert vaultEnsurePath
                   vaultAutoArchive vaultArchivePin vaultArchiveDoc vaultArchiveJournal vaultCollect
                   vaultDeleteItem vaultImportText vaultAct pinMove pinAutoSet pinSetUI pinAct""".split():
        edit(f'  function {name}(', f'  async function {name}(')

    for call in ("pinApplyOrder(ord)", "pinExportText(inc)", "vaultCollect()",
                 "vaultSetUI({ folder: id }, false)", "vaultSetUI({ selected: id }, true)",
                 "vaultUpsert('pins:'", "vaultEnsurePath(pinPath", "vaultUpsert('docs:'",
                 "vaultUpsert('journal:'", "vaultUpsert('', 'text'"):
        # Match calls only. vaultCollect and vaultUpsert also appear in declarations.
        html = re.sub(r'(?<!function )' + re.escape(call), 'await ' + call, html)

    for marker in ("var d = pinsLoad(), t = nowISO(), rootId",
                   "if (!yes || !$('vm-folder'))",
                   "t2.updatedAt = nowISO();\n      if (await vaultSave"):
        # The confirmation and host callbacks have separate async boundaries.
        i = html.index(marker)
        j = html.rfind('.then(function (', 0, i)
        if j == -1:
            raise ValueError(f'missing workspace callback: {marker}')
        html = html[:j] + html[j:].replace('.then(function (', '.then(async function (', 1)
    for needle in (
        "var d2 = vaultLoad(), id = newId();",
        "var d2 = vaultLoad(), f2",
        "if (d.ui.folder === id) d.ui.folder = up;",
        "var it = await vaultUpsert('', 'text'",
        "if (sig === d.ui.autoSig) return;",
    ):
        if needle not in html:
            raise ValueError(f'missing workspace callback: {needle}')
        i = html.index(needle)
        j = max(html.rfind('.then(function (', 0, i), html.rfind('.then(async function (', 0, i))
        if j < 0:
            raise ValueError(f'missing workspace callback: {needle}')
        if html.startswith('.then(function (', j):
            html = html[:j] + html[j:].replace('.then(function (', '.then(async function (', 1)

    edit("    if (pinAct(act, el)) return;", "    if (await pinAct(act, el)) return;")
    edit("    if (vaultAct(act, el)) return;", "    if (await vaultAct(act, el)) return;")
    edit("  async function pinAdd(type, data, title, folder) {", "  async function pinAdd(type, data, title, folder, tags) {")
    edit("      note: '', tags: [], createdAt: t, updatedAt: t, pinnedAt: t,",
         "      note: '', tags: tags || [], createdAt: t, updatedAt: t, pinnedAt: t,")
    edit("""      render(); toast('已 Pin · ' + p.title);
    }
    return p;""", """      render(); toast('已 Pin · ' + p.title);
      return p;
    }
    return null;""")
    edit("""      var p = pinAdd(type, data, title, folder);
      if (p) { var d2 = pinsLoad(), q = pinById(d2, p.id); if (q) { q.tags = tags; pinsSave(d2, 'pins-new-tags'); } render(); }""",
         "      pinAdd(type, data, title, folder, tags);")
    edit("    d.lastExportAt = t; pinsSave(d, 'pins-export');",
         "    d.lastExportAt = t;\n    if (!await pinsSave(d, 'pins-export')) return null;")
    edit("  function pinUpdate(id, patch, action) {", "  function pinUpdate(id, patch, action, placement) {")
    edit("    if (!src) return false;\n    var fields =", """    if (!src) return false;
    if (placement) {
      src.folder = placement.folder;
      src.data = src.data || {};
      if (placement.noteid !== undefined) src.data.noteid = placement.noteid;
      if (placement.page !== undefined) src.data.page = placement.page;
    }
    var fields =""")
    edit("confirmDialog('编辑 Pin · ' + p.title, body, false).then(function (yes) {",
         "confirmDialog('编辑 Pin · ' + p.title, body, false).then(async function (yes) {")
    edit("""      var pf = $('pf-folder'); if (pf) p.folder = pf.value;
      var pe = $('pf-text'); if (pe) patch.text = pe.value.slice(0, 20000);
      var pu = $('pf-url'); if (pu) patch.url = pu.value.slice(0, 2000);
      var pn = $('pf-noteid'); if (pn) { if (!p.data) p.data = {}; p.data.noteid = pn.value.trim(); }
      var pp = $('pf-page'); if (pp) { if (!p.data) p.data = {}; p.data.page = Number(pp.value) || 0; }
      var d2 = pinsLoad(), tgt = pinById(d2, id); if (tgt) tgt.folder = p.folder;
      pinsSave(d2, 'pins-edit-folder');
      if (pinUpdate(id, patch, 'pins-edit')) { render(); toast('已保存 Pin'); }""", """      var pf = $('pf-folder'), placement = { folder: pf ? pf.value : p.folder };
      var pe = $('pf-text'); if (pe) patch.text = pe.value.slice(0, 20000);
      var pu = $('pf-url'); if (pu) patch.url = pu.value.slice(0, 2000);
      var pn = $('pf-noteid'); if (pn) placement.noteid = pn.value.trim();
      var pp = $('pf-page'); if (pp) placement.page = Number(pp.value) || 0;
      if (await pinUpdate(id, patch, 'pins-edit', placement)) { render(); toast('已保存 Pin'); }""")
    edit("      var ok = download(txt, 'studyhub-pins-",
         "      if (txt === null) return true;\n      var ok = download(txt, 'studyhub-pins-")
    edit("    if (changed) vaultSave(d, 'vault-ensure-path');",
         "    if (changed && !await vaultSave(d, 'vault-ensure-path')) return null;")
    edit("    var it = await vaultUpsert('pins:'", "    if (!fid) return;\n    var it = await vaultUpsert('pins:'")
    edit("return vaultSave(d, 'vault-upsert') ? it : null;",
         "return await vaultSave(d, 'vault-upsert') ? it : null;")
    edit("        vaultSave(d2, 'vault-item-new');", "        if (!await vaultSave(d2, 'vault-item-new')) return;")
    edit("""      await vaultUpsert('docs:' + doc.id + ':h' + i, 'text', txt, heads[i],
        { srcLabel: '章节标题' }, 'v-docs', it.id);""", """      if (!await vaultUpsert('docs:' + doc.id + ':h' + i, 'text', txt, heads[i],
        { srcLabel: '章节标题' }, 'v-docs', it.id)) return;""")
    for before, after in (
        ("vaultSave(d0, 'vault-toggle'); vaultRefresh();", "if (await vaultSave(d0, 'vault-toggle')) vaultRefresh();"),
        ("vaultSave(ds, 'vault-star'); vaultRefresh();", "if (await vaultSave(ds, 'vault-star')) vaultRefresh();"),
        ("    pinsSave(d, 'pins-auto');", "    if (!await pinsSave(d, 'pins-auto')) return;"),
        ("      pinsSave(d, 'pins-auto-sig');", "      if (!await pinsSave(d, 'pins-auto-sig')) return;"),
        ("    pinsSave(d, 'pins-ui');", "    if (!await pinsSave(d, 'pins-ui')) return;"),
        ("      pinsSave(td, 'pins-tree-toggle'); pinRefreshList();", "      if (await pinsSave(td, 'pins-tree-toggle')) pinRefreshList();"),
        ("nd.ui.folder = np.folder; pinsSave(nd, 'pins-node');", "nd.ui.folder = np.folder; if (!await pinsSave(nd, 'pins-node')) return true;"),
        ("      pinsSave(wd, 'pins-wide'); render();", "      if (await pinsSave(wd, 'pins-wide')) render();"),
        ("await pinApplyOrder(ord); toast('已按当前顺序保存（' + ord.length + ' 项）');", "await pinApplyOrder(ord);"),
        ("if (!await vaultSave(d, 'vault-collect')) return 0;", "if (!await vaultSave(d, 'vault-collect')) return null;"),
        ("var n = await vaultCollect();\n      render();", "var n = await vaultCollect();\n      if (n === null) return true;\n      render();"),
        ("var vn = await vaultCollect(); render();", "var vn = await vaultCollect(); if (vn === null) return true; render();"),
    ):
        edit(before, after)
    edit("      if (result.ok) render();\n      else toast('学习稿 IndexedDB 加载失败，无法保存', 'warn');",
         "      if (result.ok) { workspaceReady = true; render(); if (pinsLoad().ui.auto) pinAutoSet(true); }\n      else toast('IndexedDB 加载失败，工作区暂时无法保存', 'warn');")
    edit("  if (pinsLoad().ui.auto) pinAutoSet(true);", "  if (!workspaceDocs && pinsLoad().ui.auto) pinAutoSet(true);")
    edit("else toast('IndexedDB 加载失败，工作区暂时无法保存', 'warn');",
         "else toast('工作区加载失败（' + esc(result.code) + '），请保留旧数据。', 'warn');")
    edit("  function workLoad(key, fallback) {\n    var v = loadJson(key, null);",
         """  function workLoad(key, fallback) {
    var v = workspaceDocs && (key === K.journal || key === K.tasks || key === K.focus)
      ? workspaceDocs.draft(key, fallback) : loadJson(key, null);""")
    for action in ('saveJournal', 'placeBlock', 'focusBegin', 'focusSetPaused', 'focusFinish'):
        edit(f'  function {action}(', f'  async function {action}(')
    html, count = re.subn(r'if \(workSave\((K\.(?:journal|tasks|focus),)', r'if (await saveWorkspace(\1', html)
    if count != 10:
        raise ValueError(f'workbench mutation anchors changed: {count}')
    edit("""    if (await saveWorkspace(K.journal, j, 'journal-save')) {
      vaultAutoArchive('journal:' + day, 'journal', '学习日志 · ' + day,
        text.slice(0, 20000), { srcLabel: '学习日志' }, 'v-journal');
      delete state.journalDrafts[day]; scan(true); render(); toast('日志已保存 · ' + day);
    }""", """    state.journalDrafts[day] = text;
    if (!await saveWorkspace(K.journal, j, 'journal-save')) return;
    if (state.journalDrafts[day] === text) delete state.journalDrafts[day];
    await vaultAutoArchive('journal:' + day, 'journal', '学习日志 · ' + day,
      text.slice(0, 20000), { srcLabel: '学习日志' }, 'v-journal');
    scan(true); render(); toast('日志已保存 · ' + day);""")
    edit("    workSave(K.focus, f, 'focus-start');", "    if (!await saveWorkspace(K.focus, f, 'focus-start')) return;")
    edit("""    if (!a) return;
    if (paused) { a.elapsed = focusElapsed(a); a.startedAt = null; a.paused = true; }""",
         """    if (!a || a.paused === paused) return;
    if (paused) { a.elapsed = focusElapsed(a); a.startedAt = null; a.paused = true; }""")
    edit("    f.active = a; workSave(K.focus, f, paused ? 'focus-pause' : 'focus-resume');",
         "    if (!await saveWorkspace(K.focus, f, paused ? 'focus-pause' : 'focus-resume')) return;")
    edit("    f.sessions = f.sessions.slice(0, 200);", "    if (!workspaceDocs) f.sessions = f.sessions.slice(0, 200);")
    edit("    workSave(K.focus, f, 'focus-' + status);",
         "    if (!await saveWorkspace(K.focus, f, 'focus-' + status)) return;")
    for call in ("saveJournal()", "placeBlock(state.tlPick", "focusBegin(workFocus()", "focusSetPaused(true)",
                 "focusSetPaused(false)", "focusFinish('aborted')"):
        edit("{ " + call, "{ await " + call)
    edit("if (act === 'focus-finish') { focusFinish('completed');",
         "if (act === 'focus-finish') { await focusFinish('completed');")
    edit("  function tickFocus() {", "  var focusCompletion = null;\n  function tickFocus() {")
    edit("    if (!a.paused && done >= a.plannedSec) focusFinish('completed');",
         """    if (!focusCompletion && !a.paused && done >= a.plannedSec) {
      focusCompletion = focusFinish('completed').finally(function () { focusCompletion = null; });
    }""")
    edit("    var kpMap = val('com.allen.quiz.kpCardMap.v1');", """    var kpKey = 'com.allen.quiz.kpCardMap.v1';
    var kpMap = workspaceDocs ? workspaceDocs.draft(kpKey, {}) : val(kpKey);""")
    edit("  function viewExport() {", """  function workspaceBackupHtml() {
    if (!workspaceDocs) return '';
    return '<div class="card"><h2>统一存储 · 隔离验收</h2>' +
      '<div class="hint">备份包括学习日志、目标与任务、专注记录、学习稿、Pin、资料库、插件题卡关联和背诵进度。' +
      '恢复时遇到已有记录会整批取消。</div>' +
      '<button class="btn" data-act="workspace-backup">生成 JSON</button> ' +
      '<button class="btn" data-act="workspace-copy">复制 JSON</button> ' +
      '<button class="btn" data-act="workspace-rehearse">演练读回与回滚</button> ' +
      '<button class="btn" data-act="workspace-restore">恢复 JSON</button>' +
      '<input type="file" id="workspace-archive" accept=".json,application/json" hidden></div>';
  }
  async function workspaceBackupAction(act) {
    if (act === 'workspace-backup') {
      if (!workspaceReady) { toast('请等工作区载入完成后再备份', 'warn'); return; }
      var snapshot = await workspaceDocs.readBackupSnapshot();
      if (!snapshot.ok) { toast('统一存储备份失败（' + esc(snapshot.code) + '）', 'warn'); return; }
      state.workspaceBackup = JSON.stringify(snapshot);
      toast('备份已生成，请点击「复制 JSON」保存');
    } else if (act === 'workspace-copy') {
      if (!state.workspaceBackup) { toast('请先生成 JSON', 'warn'); return; }
      var copied = legacyCopy(state.workspaceBackup);
      if (!copied && navigator.clipboard && navigator.clipboard.writeText) {
        try { await navigator.clipboard.writeText(state.workspaceBackup); copied = true; } catch (_) {}
      }
      toast(copied ? '已复制 JSON' : '复制失败', copied ? '' : 'warn');
    } else if (act === 'workspace-restore' || act === 'workspace-rehearse') {
      var input = $('workspace-archive');
      input.onchange = async function () {
        var file = input.files && input.files[0];
        input.value = '';
        if (!file) return;
        if (file.size > 32 * 1024 * 1024) { toast('备份文件超过 32 MB', 'warn'); return; }
        try {
          var text = await file.text();
          if (act === 'workspace-rehearse') {
            var check = await window.MNWorkspaceRestoreTrial(text);
            toast('恢复演练 · 读回 ' + (check.archiveReadbackVerified ? '通过' : '失败') +
              ' · 回滚 ' + (check.rollbackVerified ? '通过' : '失败') +
              ' · 来源库 ' + (check.sourceStable ? '一致' : '有变化') +
              (check.code ? '（' + esc(check.code) + '）' : ''), check.ok ? '' : 'warn');
            return;
          }
          if (!await confirmDialog('恢复统一存储', '将备份中的记录写入验收库。存在重名记录时整批取消。', false)) return;
          var result = await workspaceDocs.restoreBackup(text);
          if (!result.ok) { toast('恢复取消（' + esc(result.code) + '）', 'warn'); return; }
          var loaded = await workspaceDocs.hydrate(workspaceKeys);
          if (loaded.ok) render();
          toast('已恢复 ' + result.count + ' 条记录。请重新打开三个面板核对。');
        } catch (_) { toast('备份文件读取失败', 'warn'); }
      };
      input.click();
    }
  }
  function viewExport() {
    return workspaceBackupHtml() + viewLegacyExport();
  }
  function viewLegacyExport() {""")
    edit("  async function onAction(act, el) {", """  async function onAction(act, el) {
    if (workspaceDocs && act.indexOf('workspace-') === 0) {
      await workspaceBackupAction(act);
      return;
    }""")
    if formal_candidate:
        edit("    return '<div class=\"card\"><h2>统一存储 · 隔离验收</h2>' +",
             """    var authority = window.MNBusinessAuthority;
    var mode = authority.formal ? '正式 IndexedDB' : '隔离 IndexedDB';
    return '<div class="card"><h2>统一存储 · ' + mode + '</h2>' +
      (authority.supported
        ? '<p class="hint">切换前打开三个新版面板，并选入刚保存的备份文件。切换完成后退出并重新打开 MarginNote。</p>' +
          (authority.formal
            ? '<button class="btn" data-act="workspace-rollback">回滚到隔离库</button> ' +
              '<button class="btn" data-act="workspace-paste-rollback">粘贴备份回滚</button> '
            : '<button class="btn" data-act="workspace-prepare-legacy">核对并合并旧记录</button> ' +
              '<button class="btn" data-act="workspace-promote">切换到正式库</button> ' +
              '<button class="btn" data-act="workspace-paste-promote">粘贴备份切换</button> ')
        : '<p class="hint">当前环境无法验证三个面板的写入互斥，正式切换不可用。</p>') +
      (authority.supported && state.workspaceBackup && state.workspaceBackup === state.workspaceCopiedBackup
        ? '<button class="btn" data-act="workspace-use-copied">' +
          (authority.formal ? '使用已保存备份回滚' : '使用已保存备份切换') + '</button> ' : '') +
      (state.workspaceReconcileNotice ? '<p class="hint" role="status">' + esc(state.workspaceReconcileNotice) + '</p>' : '') +""")
        edit("act === 'workspace-restore' || act === 'workspace-rehearse'",
             "act === 'workspace-restore' || act === 'workspace-rehearse' || act === 'workspace-promote' || act === 'workspace-rollback'")
        edit("    if (act === 'workspace-backup') {", """    if (act === 'workspace-prepare-legacy') {
      var prepared = await window.MNBusinessPrepareLegacy();
      if (!prepared.ok) {
        state.workspaceReconcileNotice = workspaceTransitionMessage(prepared);
        render();
        toast(state.workspaceReconcileNotice, 'warn');
        return;
      }
      if (prepared.mergedBackup) {
        state.workspaceBackup = prepared.mergedBackup;
        state.workspaceReconcileNotice = '合并备份已通过独立读回。请点「复制 JSON」保存这份文件。切换后会保留两边各自独有的记录。';
        render();
        toast('合并备份已生成');
        return;
      }
      state.workspaceBackup = '';
      var loaded = await workspaceDocs.hydrate(workspaceKeys);
      state.workspaceReconcileNotice = '';
      if (loaded.ok) render();
      toast(prepared.count ? '已补入 ' + prepared.count + ' 条旧记录。请重新打开相关面板并生成新备份。' : '没有待补的旧记录。');
      return;
    }
    if (act === 'workspace-paste-promote' || act === 'workspace-paste-rollback') {
      var toFormal = act === 'workspace-paste-promote';
      var paste = confirmDialog(toFormal ? '粘贴备份切换' : '粘贴备份回滚',
        '<label for="workspace-transition-json">粘贴已保存的备份 JSON</label>' +
        '<textarea class="out" id="workspace-transition-json" aria-label="粘贴已保存的备份 JSON"></textarea>', false);
      var field = $('workspace-transition-json');
      if (field) field.focus();
      if (await paste && field && field.value) await applyWorkspaceTransition(field.value, toFormal);
      return;
    }
    if (act === 'workspace-use-copied') {
      var backup = state.workspaceBackup;
      if (!backup || backup !== state.workspaceCopiedBackup) { toast('请先生成、复制并保存备份。', 'warn'); return; }
      var promote = !window.MNBusinessAuthority.formal;
      if (await confirmDialog('确认备份已保存',
          '请确认刚复制的 JSON 已另存为本机文件。确认后仍会核对备份和数据库。', false)) {
        await applyWorkspaceTransition(backup, promote);
      }
      return;
    }
    if (act === 'workspace-backup') {""")
        edit("      toast(copied ? '已复制 JSON' : '复制失败', copied ? '' : 'warn');",
             """      if (copied) {
        state.workspaceCopiedBackup = state.workspaceBackup;
        render();
      }
      toast(copied ? '已复制 JSON' : '复制失败', copied ? '' : 'warn');""")
        edit("  async function workspaceBackupAction(act) {", """  function workspaceTransitionMessage(result) {
    var code = result.code;
    var messages = {
      THREE_PANELS_REQUIRED: '请打开同一正式包中的学习中枢、刷题和背诵助手，再试一次。',
      LEGACY_DATA_MISSING: '还有旧记录待补入，请先补入旧记录并重新生成备份。',
      LEGACY_WORKSPACE_CONFLICT: '旧工作区与当前记录存在差异。已保留两边的数据。',
      MERGED_BACKUP_REQUIRED: '请先核对旧记录并选入刚生成的合并备份。',
      LEGACY_PROGRESS_CONFLICT: '旧学习进度与当前记录存在差异。已保留两边的数据。',
      LEGACY_LINKS_UNVERIFIED: '部分旧题卡关联尚未在 MarginNote 中找到对应卡片。',
      BACKUP_SOURCE_MISMATCH: '备份与当前记录不同，请重新生成并保存最新备份。',
      DESTINATION_CONFLICT: '目标库已有不同记录。已保留两边的数据。',
      REOPEN_REQUIRED: '存储状态已变化，请完整退出并重新打开 MarginNote。'
    };
    var detail = result.key ? ' 数据项 ' + result.key + (result.field ? ' / ' + result.field : '') + '。' : '';
    return (messages[code] || ('操作暂未完成（' + code + '）')) + detail;
  }
  async function applyWorkspaceTransition(text, toFormal) {
    var label = toFormal ? '切换到正式 IndexedDB' : '回滚到隔离 IndexedDB';
    var changed = await window.MNBusinessTransition(text, toFormal);
    if (!changed.ok) {
      state.workspaceReconcileNotice = workspaceTransitionMessage(changed);
      render();
      toast(state.workspaceReconcileNotice, 'warn');
      return;
    }
    workspaceReady = false;
    state.workspaceReconcileNotice = label + '已完成，请退出并重开 MarginNote。';
    render();
    toast(state.workspaceReconcileNotice);
  }
  async function workspaceBackupAction(act) {""")
        edit("          var text = await file.text();", """          var text = await file.text();
          if (act === 'workspace-promote' || act === 'workspace-rollback') {
            var toFormal = act === 'workspace-promote';
            var label = toFormal ? '切换到正式 IndexedDB' : '回滚到隔离 IndexedDB';
            if (!await confirmDialog(label, '将核对所选文件、源库和目标库。合并备份会保留两边各自独有的记录。确认后请完整退出并重开 MarginNote。', false)) return;
            await applyWorkspaceTransition(text, toFormal);
            return;
          }""")
    return html


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    result = patch(args.source.read_text(encoding='utf-8'))
    with args.output.open('x', encoding='utf-8') as out:
        out.write(result)
