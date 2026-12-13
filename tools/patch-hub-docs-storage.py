#!/usr/bin/env python3
"""Apply the approved storage-only changes to the released Hub HTML."""

import argparse
from pathlib import Path


def patch(html):
    def edit(old, new):
        nonlocal html
        if html.count(old) != 1:
            raise ValueError(f'storage anchor changed: {old[:85]}')
        html = html.replace(old, new, 1)

    edit("  function docsLoad() {\n    var d = loadJson(K.docs, null);", """  var workspaceDocs = window.MNWorkspaceTrial || null;
  var initialDocs = { v: 1, docs: [], activeId: '', ui: {} };
  function docsLoad() {
    var d = workspaceDocs ? workspaceDocs.draft(K.docs, initialDocs) : loadJson(K.docs, null);""")
    edit("    if (!d || typeof d !== 'object' || !Array.isArray(d.docs)) d = { v: 1, docs: [], activeId: '', ui: {} };",
         """    if (!d || typeof d !== 'object' || !Array.isArray(d.docs)) {
      d = workspaceDocs ? JSON.parse(JSON.stringify(initialDocs)) : { v: 1, docs: [], activeId: '', ui: {} };
    }""")
    edit("      docsSave(d, 'docs-init');", """      if (!workspaceDocs) docsSave(d, 'docs-init');
      else if (!initialDocs.docs.length) initialDocs = JSON.parse(JSON.stringify(d));""")
    edit("  function docsSave(d, action) {", "  async function docsSave(d, action) {")
    edit("    return workSave(K.docs, d, action || 'docs-save');", """    if (!workspaceDocs) return workSave(K.docs, d, action || 'docs-save');
    var stored = await workspaceDocs.commit(K.docs, d);
    if (!stored.ok) {
      if (stored.code === 'RECORD_CONFLICT') await workspaceDocs.hydrate([K.docs]);
      toast('学习稿未保存，编辑内容仍可重试（' + esc(stored.code) + '）', 'warn');
      return false;
    }
    audit(action || 'docs-save', { key: K.docs });
    return true;""")
    edit("  function setDocUI(patch, msg) {", "  async function setDocUI(patch, msg) {")
    edit("    if (!docsSave(d, 'docs-ui')) return;", "    if (!await docsSave(d, 'docs-ui')) return false;")
    edit("    if (msg) toast(msg);\n  }\n  function docCurrentMd()",
         "    if (msg) toast(msg);\n    return true;\n  }\n  function docCurrentMd()")
    edit("  function keepDocDraft() {\n    var ta = $('doc-md');\n    if (ta) { state.docDraft = ta.value.slice(0, DOC_MAX_CHARS); docSaveNow(true); }\n  }",
         """  function keepDocDraft() {
    var ta = $('doc-md');
    if (ta) state.docDraft = ta.value.slice(0, DOC_MAX_CHARS);
    return docSaveNow(true);
  }""")
    edit("  function docSaveNow(silent) {\n    if (state.docDraft === null || state.docDraft === undefined) return;",
         "  async function docSaveNow(silent) {\n    if (state.docDraft === null || state.docDraft === undefined) return true;")
    edit("    var ok = docsSave(d, 'docs-save');\n    if (ok) vaultAutoArchive",
         "    var ok = await docsSave(d, 'docs-save');\n    if (ok && !workspaceDocs) vaultAutoArchive")
    edit("    if (ok && !silent) toast('学习稿已保存');", "    if (ok && !silent) toast('学习稿已保存');\n    return ok;")
    edit("    fr.onload = function () {\n      var d = docsLoad(), t = nowISO(), id = newId();",
         "    fr.onload = async function () {\n      if (!await keepDocDraft()) return;\n      var d = docsLoad(), t = nowISO(), id = newId();")
    edit("      d.activeId = id; state.docDraft = null; state.docEdit = -1;\n      if (docsSave(d, 'docs-import')) { render(); toast('已导入学习稿'); }",
         "      d.activeId = id;\n      if (await docsSave(d, 'docs-import')) { state.docDraft = null; state.docEdit = -1; render(); toast('已导入学习稿'); }")
    edit("  function onAction(act, el) {", "  async function onAction(act, el) {")
    edit("      keepDocDraft(); state.docDraft = null; state.docEdit = -1;\n      var dTab = docsLoad();",
         "      if (!await keepDocDraft()) return;\n      var dTab = docsLoad();")
    edit("      if (docsSave(dTab, 'docs-switch')) render();",
         "      if (await docsSave(dTab, 'docs-switch')) { state.docDraft = null; state.docEdit = -1; render(); }")
    edit("      keepDocDraft();\n      var dNew", "      if (!await keepDocDraft()) return;\n      var dNew")
    edit("      dNew.activeId = idNew; state.docDraft = null; state.docEdit = -1;\n      if (docsSave(dNew, 'docs-new')) { render(); toast('已新建学习稿'); }",
         "      dNew.activeId = idNew;\n      if (await docsSave(dNew, 'docs-new')) { state.docDraft = null; state.docEdit = -1; render(); toast('已新建学习稿'); }")
    edit("      if (docsSave(dR, 'docs-rename'))", "      if (await docsSave(dR, 'docs-rename'))")
    edit("      confirmDialog('删除学习稿', '只删除中枢自己保存的这篇学习稿，不会触碰两个子插件或 MN 卡片。', true).then(function (yes) {",
         "      confirmDialog('删除学习稿', '只删除中枢自己保存的这篇学习稿，不会触碰两个子插件或 MN 卡片。', true).then(async function (yes) {")
    edit("        state.docDraft = null; state.docEdit = -1;\n        if (docsSave(dD, 'docs-delete')) { render(); toast('学习稿已删除'); }",
         "        if (await docsSave(dD, 'docs-delete')) { state.docDraft = null; state.docEdit = -1; render(); toast('学习稿已删除'); }")
    edit("      if (docUI().continuous) setDocUI({ continuous: false });\n      if (docUI().mode === 'read') setDocUI({ mode: 'split' });",
         "      var patch = {};\n      if (docUI().continuous) patch.continuous = false;\n      if (docUI().mode === 'read') patch.mode = 'split';\n      if (Object.keys(patch).length && !await setDocUI(patch)) return;")
    edit("  state.journalDay = todayKey();\n  state.tlDate = todayKey();",
         """  if (workspaceDocs) {
    workspaceDocs.hydrate([K.docs]).then(function (result) {
      if (result.ok) render();
      else toast('学习稿 IndexedDB 加载失败，无法保存', 'warn');
    });
  }
  state.journalDay = todayKey();
  state.tlDate = todayKey();""")
    return html


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    with args.output.open('x', encoding='utf-8') as out:
        out.write(patch(args.source.read_text(encoding='utf-8')))
