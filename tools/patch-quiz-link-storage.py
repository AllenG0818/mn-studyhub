#!/usr/bin/env python3
"""Wire the Quiz release's own links to an isolated business store."""

import argparse
from pathlib import Path


def patch(html):
    def edit(old, new):
        nonlocal html
        if html.count(old) != 1:
            raise ValueError(f'Quiz storage anchor changed: {old[:90]}')
        html = html.replace(old, new, 1)

    edit("    var KP_MAP_KEY = ADDON + '.kpCardMap.v1';",
         """    var KP_MAP_KEY = ADDON + '.kpCardMap.v1';
    var linkStore = window.MNWorkspaceTrial || null;
    async function updateKpMap(editMap) {
      if (!linkStore) {
        editMap(S.kpMap);
        saveKpMap(); clearKpCaches(true);
        return true;
      }
      var loaded = await linkStore.hydrate([KP_MAP_KEY]);
      var next = loaded.ok ? linkStore.draft(KP_MAP_KEY, {}) : null;
      var result = { ok: false, code: loaded.code || 'READ_FAILED' };
      if (next) { editMap(next); result = await linkStore.commit(KP_MAP_KEY, next); }
      if (!result.ok) { setStatus('题卡关联未保存（' + result.code + '）', true); return false; }
      S.kpMap = next;
      clearKpCaches(true);
      return true;
    }
    if (linkStore) {
      window.MNBusinessQuizLink = async function (id, cardId) {
        if (!await setKpCard(id, cardId)) return { ok: false, code: 'SET_FAILED' };
        var result = await linkStore.read(KP_MAP_KEY);
        return result.ok && Object.prototype.hasOwnProperty.call(result.value, id) &&
          result.value[id] === cardId ? { ok: true } : { ok: false, code: 'READBACK_MISMATCH' };
      };
    }""")
    edit("    function loadKpMap() {", """    async function loadKpMap() {
      if (linkStore) {
        var loaded = await linkStore.hydrate([KP_MAP_KEY]);
        if (loaded.ok) S.kpMap = linkStore.draft(KP_MAP_KEY, {}) || {};
        else setStatus('题卡关联库无法读取（' + loaded.code + '）', true);
        return;
      }""")
    start = html.index('    function setKpCard(id, cardId)')
    end = html.index('    // 在「当前生效知识点集合」', start)
    html = html[:start] + """    function setKpCard(id, cardId) {
      return setKpCards(id, (!cardId || cardId === '__auto__') ? [] : [cardId]);
    }
    function setKpCards(id, arr) {
      if (!id) return Promise.resolve(false);
      var links = (arr || []).filter(Boolean);
      return updateKpMap(function (map) {
        if (!links.length && !linkStore) delete map[id];
        else map[id] = links.length === 1 ? links[0] : links;
      });
    }
""" + html[end:]
    edit("      setKpCards(id, next);", "      return setKpCards(id, next);")
    edit("      var manual = (S.kpMap || {})[id];", "      var manual = kpManualList(id)[0];")
    edit("      var m = (S.kpMap || {})[id];", """      var m = (S.kpMap || {})[id];
      if (linkStore && !Object.prototype.hasOwnProperty.call(S.kpMap, id)) {
        var card = S.cards[id];
        var nativeLinks = card && card.values && card.values.kpCards;
        m = (Array.isArray(nativeLinks) ? nativeLinks : [nativeLinks]).filter(function (cid) {
          return cid && S.nodes[cid];
        });
      }""")
    edit("    function mergeKpFromCards() {", "    function mergeKpFromCards() {\n      if (linkStore) return;")
    edit("    function init() {", "    async function init() {")
    edit("      loadKpMap();", "      await loadKpMap();")
    edit("    function applyKpAssign()", "    async function applyKpAssign()")
    edit("""      ids.forEach(function (id) { S.kpMap[id] = cardId; });
      saveKpMap(); clearKpCaches(true);""", """      if (!await updateKpMap(function (map) {
        ids.forEach(function (id) { map[id] = cardId; });
      })) return;""")
    edit("""    function clearKpAssign() {
      S.kpMap = {}; saveKpMap(); clearKpCaches(true);""", """    async function clearKpAssign() {
      if (!await updateKpMap(function (map) {
        Object.keys(map).forEach(function (id) { delete map[id]; });
      })) return;""")
    edit("setStatus('已清除手动指定，恢复自动关联');",
         "setStatus(linkStore ? '已清除插件内的手动指定' : '已清除手动指定，恢复自动关联');")
    edit("      box.onclick = function (e) {\n        var b;",
         "      box.onclick = async function (e) {\n        var b;")
    edit("          toggleKpCard(b.getAttribute('data-kp-rm'), b.getAttribute('data-kp-rm-card'));",
         "          if (!await toggleKpCard(b.getAttribute('data-kp-rm'), b.getAttribute('data-kp-rm-card'))) return;")
    edit("          setKpCards(b.getAttribute('data-kp-auto'), []);",
         "          if (!await setKpCards(b.getAttribute('data-kp-auto'), [])) return;")
    edit("      box.onchange = function (e) {\n        var sel = hit(e, 'data-w-kp-add');",
         "      box.onchange = async function (e) {\n        var sel = hit(e, 'data-w-kp-add');")
    edit("        toggleKpCard(qid, v);", "        if (!await toggleKpCard(qid, v)) return;")
    edit("        sel.onchange = function () {\n          var id = sel.getAttribute('data-kp-fix');",
         "        sel.onchange = async function () {\n          var id = sel.getAttribute('data-kp-fix');")
    edit("""          if (v === '__auto__') setKpCard(id, '__auto__');
          else setKpCard(id, v);""", """          if (!await setKpCard(id, v)) { renderAnalytics(); return; }""")
    edit("      setStatus('AI 正在匹配错题知识点');\n      aiHttpCall(task, system, user).then(function (r) {",
         "      setStatus('AI 正在匹配错题知识点');\n      aiHttpCall(task, system, user).then(async function (r) {")
    edit("            setKpCard(qid, cand.cards[cardIdx - 1].id);",
         "            if (!await setKpCard(qid, cand.cards[cardIdx - 1].id)) { badCnt++; continue; }")
    edit("    function applyAIKnowledge(knowledge, target)", "    async function applyAIKnowledge(knowledge, target)")
    edit("        setKpCard(S.current, hit.id);", "        if (!await setKpCard(S.current, hit.id)) return;")

    edit("    function wBatchAuto() {", "    async function wBatchAuto() {")
    edit("""      ids.forEach(function (id) { setKpCards(id, []); });
      mindPersistKpBatch(ids);""", """      var desired = Object.create(null);
      ids.forEach(function (id) { desired[id] = []; });
      if (!await writeNativeKp(desired)) return;""")
    edit("    function mindPersistKpBatch(qids) {", """    async function writeNativeKp(desired) {
      var ids = Object.keys(desired);
      if (!linkStore) {
        ids.forEach(function (id) {
          if (desired[id].length) S.kpMap[id] = desired[id];
          else delete S.kpMap[id];
        });
        saveKpMap(); clearKpCaches(true);
        mindPersistKpBatch(ids);
        return true;
      }
      var original = await linkStore.read(KP_MAP_KEY);
      if (!original.ok) { setStatus('题卡关联读取失败，请重试。', true); return false; }
      var before = original.value || {};
      var applied = await mindPersistKpBatch(ids, desired);
      if (applied.length) {
        var conflicts = 0;
        var cleaned = await updateKpMap(function (map) {
          applied.forEach(function (id) {
            if (JSON.stringify(before[id]) === JSON.stringify(map[id])) delete map[id];
            else conflicts++;
          });
        });
        if (!cleaned || conflicts) {
          setStatus('MarginNote 已确认修改，检测到插件关联冲突，请重新打开刷题核对。', true);
          return false;
        }
      }
      if (applied.length !== ids.length) {
        setStatus('MarginNote 确认了 ' + applied.length + '/' + ids.length + ' 条题卡关联修改。', true);
        return false;
      }
      return true;
    }
    function mindPersistKpBatch(qids, desired) {""")
    edit("        var arr = kpManualList(qid);", "        var arr = desired ? desired[qid] : kpManualList(qid);")
    edit("""          calls.push(api('/notes/addon-values', {
            method: 'POST',
            body: { noteIds: g.ids.slice(i, i + 200), values: { kpCards: g.value }, confirm: true }
          }));""", """          (function (ids) {
            calls.push(api('/notes/addon-values', {
              method: 'POST',
              body: { noteIds: ids, values: { kpCards: g.value }, confirm: true }
            }).then(function (response) {
              return { response: response, ids: ids, links: g.value };
            }, function () { return { response: null, ids: ids, links: g.value }; }));
          })(g.ids.slice(i, i + 200));""")
    edit("""        var bad = rs.filter(function (r) {
          return !r.ok || (r.data && r.data.persisted === false);
        });""", """        if (desired) {
          var applied = [];
          rs.forEach(function (row) {
            var r = row.response;
            if (!r || !r.ok || !r.data || r.data.persisted !== true) return;
            row.ids.forEach(function (id) {
              if (S.cards[id]) {
                S.cards[id].values = S.cards[id].values || {};
                S.cards[id].values.kpCards = row.links;
              }
              applied.push(id);
            });
          });
          clearKpCaches(true);
          return applied;
        }
        rs = rs.map(function (row) { return row.response || { ok: false }; });
        var bad = rs.filter(function (r) {
          return !r.ok || (r.data && r.data.persisted === false);
        });""")
    edit("    function mindBatchBind(cid, mode) {", "    async function mindBatchBind(cid, mode) {")
    edit("""      var changed = 0;
      sel.forEach(function (qid) {
        var has = kpCardIds(qid).indexOf(cid) >= 0;
        if ((mode === 'add' && !has) || (mode === 'remove' && has)) {
          toggleKpCard(qid, cid); changed++;
        }
      });""", """      var desired = Object.create(null);
      sel.forEach(function (qid) {
        var links = kpCardIds(qid);
        var has = links.indexOf(cid) >= 0;
        if (mode === 'add' && !has) desired[qid] = links.concat(cid);
        if (mode === 'remove' && has) desired[qid] = links.filter(function (id) { return id !== cid; });
      });
      var changed = Object.keys(desired).length;""")
    edit("      mindPersistKpBatch(sel);", "      if (!await writeNativeKp(desired)) return;")
    return html


def patch_ai(source):
    def edit(old, new, count=1):
        nonlocal source
        if source.count(old) != count:
            raise ValueError(f'AI storage anchor changed: {old[:85]}')
        source = source.replace(old, new)

    edit("  function writeKp(id, cardId) {", """  async function writeKp(id, cardId) {
    if (global.MNWorkspaceTrial) {
      if (typeof global.MNBusinessQuizLink !== 'function') return { ok: false, code: 'NO_SET_FN' };
      return global.MNBusinessQuizLink(id, cardId);
    }""")
    edit("aiAnswer(id, q, cand.text).then(function (ans)", "aiAnswer(id, q, cand.text).then(async function (ans)")
    edit("var wr = writeKp(", "var wr = await writeKp(", 2)
    edit("  function confirmOne(id, cardId)", "  async function confirmOne(id, cardId)")
    edit("  function confirmAll()", "  async function confirmAll()")
    edit("var c = confirmOne(", "var c = await confirmOne(")
    edit("confirmAll(); paintPending();", "confirmAll();")
    return source


def patch_bus(source):
    anchor = """    actions['quiz.wrongbook.get'] = function () {
      var s = get('com.allen.quiz.kpCardMap.v1', {}) || {};
      return { keys: Object.keys(s).length, sample: Object.keys(s).slice(0, 10) };
    };"""
    replacement = """    actions['quiz.wrongbook.get'] = async function () {
      var key = 'com.allen.quiz.kpCardMap.v1';
      var s;
      if (global.MNWorkspaceTrial) {
        var result = await global.MNWorkspaceTrial.read(key);
        if (!result.ok) return result;
        s = result.value || {};
      } else s = get(key, {}) || {};
      var ids = Object.keys(s).filter(function (id) { return !Array.isArray(s[id]) || s[id].length; });
      return { keys: ids.length, sample: ids.slice(0, 10) };
    };"""
    if source.count(anchor) != 1:
        raise ValueError('Quiz bus storage anchor changed')
    return source.replace(anchor, replacement)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    result = patch(args.source.read_text(encoding='utf-8'))
    with args.output.open('x', encoding='utf-8') as out:
        out.write(result)
