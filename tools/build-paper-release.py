#!/usr/bin/env python3
"""Build the paper workspace on the verified index and sidebar fix release."""

import argparse
import json
from importlib import import_module
from pathlib import Path

business = import_module('build-business-trial')
pack = business.repack
ROOT = business.ROOT
BASELINE_SHA = 'd62e8c8f6fd312695ff1de418183792e481940a6ea5bcd03bfab68c4e55e6cc6'
VERSIONS = {'com.allen.studyhub': '0.8.29', 'com.allen.quiz': '0.9.80', 'vocab.recite': '0.2.42'}
UI = 'mn-paper-ui.js'
MODEL = 'mn-paper-model.js'

PAPER_STYLE = """<style>
.paper-panel { display:grid; gap:.75rem; max-width:850px; margin:auto; padding:1rem; overflow-wrap:anywhere }
.paper-panel h2,.paper-panel h3,.paper-panel p { margin:0 }
.paper-row { display:flex; gap:.5rem; flex-wrap:wrap; align-items:center }
.paper-panel label { display:grid; gap:.3rem }
.paper-panel select,.paper-panel textarea,.paper-panel input { width:100%; max-width:100%; padding:.4rem; font:inherit; color:inherit; background:transparent; border:1px solid currentColor; border-radius:.35rem; box-sizing:border-box }
.paper-panel select option { color:CanvasText; background:Canvas }
.paper-panel .paper-row input { width:7rem }
.paper-panel textarea { resize:vertical }
.paper-panel .paper-status:empty { display:none }
.paper-panel .paper-status { font-weight:600 }
.paper-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(49px,1fr)); gap:.3rem }
.paper-grid button[aria-current="true"] { outline:2px solid currentColor; font-weight:bold }
.paper-grid button[data-paper-state="blank"] { opacity:.68 }
.paper-panel .paper-text { white-space:pre-wrap }
.paper-panel .paper-text img { max-width:100%; height:auto }
.paper-panel .paper-options { display:grid; gap:.45rem }
.paper-panel .paper-options button { text-align:left; white-space:normal }
.paper-panel .paper-options button[aria-pressed="true"] { outline:2px solid currentColor; font-weight:bold }
.paper-history { list-style:none; margin:0; padding:0 }
.paper-history li { display:flex; align-items:center; justify-content:space-between; gap:.5rem; padding:.25rem 0 }
.paper-panel .paper-confirm { padding:.5rem; border:1px solid currentColor; border-radius:.4rem }
.paper-panel .paper-confirm button { margin:.3rem .3rem 0 0 }
</style>"""

QUIZ_GLUE = """    var paperCenter;
    var paperAnswerIndex;
    function paperBook(card) {
      var anchor = card && (card.sourceAnchor || (card.raw && card.raw.sourceAnchor));
      return anchor && anchor.bookmd5;
    }

    function paperCardText(card, includeAnswers) {
      var raw = card.raw || card;
      var parts = [raw.title, raw.preview];
      var texts = (raw.texts || []).slice();
      if (raw !== card && !includeAnswers) {
        texts = texts.concat((card.texts || []).filter(function (item) { return item && item.kind === 'excerpt_image'; }));
      }
      texts.forEach(function (item) {
        if (item && (!includeAnswers || item.kind !== 'excerpt_image')) parts.push(item.text);
      });
      if (includeAnswers) (raw.comments || []).forEach(function (item) { if (item) parts.push(item.text); });
      // Keep printed numbers when the shared text cleaner removes Markdown list markers.
      var normalized = parts.map(function (value) {
        return stripTags(String(value || '').replace(/(^|>)([ \t]*\\d{1,4})([.)])(?=[ \t])/gm,
          function (_, prefix, digits, separator) { return prefix + digits + (separator === '.' ? '．' : '）'); }));
      });
      return Array.from(new Set(normalized.filter(Boolean))).join('\\n');
    }

    function paperQuestion(id) {
      var card = S.cards[id];
      if (!card || !isQuestion(card)) return null;
      var model = window.MNPaperModel;
      var stem = model.questionText(paperCardText(card, false));
      var parsed = model.optionsIn(stem);
      var options = parsed ? parsed.options : extractOptions(stem);
      var type = 'subjective';
      var override = S.typeOverride[id];
      if (override === 'judge') type = 'judge';
      else if (override !== 'subjective') {
        var bits = (card.hashtags || []).concat(card.hashtagPaths || []);
        var parent = S.nodes[id] && S.nodes[id].parent;
        for (var hops = 0; parent && parent !== '__root__' && S.nodes[parent] && hops < 8; hops++) {
          bits.push(nodeTitle(parent));
          parent = S.nodes[parent].parent;
        }
        var hints = [stem.slice(0, 100)].concat(bits).join(' ');
        if (options.length >= 2) type = /多选|多项选择|不定项/.test(hints) ? 'multi' : 'single';
        else if (JUDGE_EXPLICIT.test(stem) || bits.some(function (hint) { return JUDGE_CHAPTER.test(hint); })) type = 'judge';
      }
      if (type === 'subjective' || type === 'judge') options = [];
      var raw = card.raw || card;
      var richParts = Array.from(new Set([raw.title, raw.preview].concat((raw.texts || []).map(function (item) {
        return item && item.text;
      })).filter(Boolean)));
      var hasAnswer = richParts.some(function (part) {
        var plain = window.MNRich ? window.MNRich.plain(part) : String(part || '');
        return model.questionText(plain) !== plain.trim();
      });
      var rich = !hasAnswer && window.MNRich ? window.MNRich.renderOr(richParts.join('\\n\\n'), '') : '';
      return { type: type, options: options, rich: rich,
        stem: (parsed && options.length ? parsed.stem : stem) || '请在 MarginNote 查看完整原题。' };
    }

    function paperAnswerIds(card) {
      return ((card && card.children) || []).filter(isAnswerCard);
    }

    function paperTextAnswer(text) {
      return { text: text, key: null };
    }

    function paperExternalAnswer(book, number, questionId) {
      var card = questionId && S.cards[questionId];
      var related = paperAnswerIds(card).filter(function (id) { return paperBook(S.cards[id]) === book; });
      if (related.length) return paperLinkedAnswer(questionId, related);
      if (!paperAnswerIndex || paperAnswerIndex.cards !== S.cards || paperAnswerIndex.book !== book) {
        var rows = new Map();
        Object.keys(S.cards).filter(isAnswerCard).forEach(function (id) {
          var answer = S.cards[id];
          if (paperBook(answer) !== book) return;
          window.MNPaperModel.numberedAnswers(paperCardText(answer, true)).forEach(function (row) {
            var previous = rows.get(row.number);
            if (!previous) rows.set(row.number, row);
            else if (previous.text !== row.text) rows.set(row.number, {
              text: previous.text + '\\n\\n' + row.text,
              key: previous.key === row.key ? row.key : null
            });
          });
        });
        paperAnswerIndex = { cards: S.cards, book: book, rows: rows };
      }
      var printed = card && /^(?:第\\s*)?(\\d{1,4})\\s*(?:题|[.．、:：)）])/.exec(paperCardText(card, false));
      var answer = paperAnswerIndex.rows.get(printed ? Number(printed[1]) : number);
      if (!answer || !card) return answer;
      var question = paperQuestion(questionId);
      if (!question || question.type === 'subjective') return paperTextAnswer(answer.text);
      if (!answer.key || (question.type === 'judge' ? !/^(?:true|false)$/.test(answer.key) :
          !answer.key.split('').every(function (key) {
            return question.options.some(function (opt) { return opt.key === key; });
          }))) return paperTextAnswer(answer.text);
      if (question.type === 'single' && answer.key.length !== 1) return paperTextAnswer(answer.text);
      return answer;
    }

    function paperLinkedAnswer(id, linked) {
      var card = S.cards[id];
      var question = paperQuestion(id);
      if (!question) return null;
      var answerTexts = (linked || paperAnswerIds(card)).map(function (aid) {
        return paperCardText(S.cards[aid], true);
      }).filter(Boolean);
      var keys = question.options.map(function (option) { return option.key; });
      var answers = answerTexts.map(function (text) {
        if (question.type === 'judge') return strictBinaryKey(text.split(/\\n/)[0]);
        if (question.type === 'subjective') return null;
        var parsed = parseAnswerKeys(text, keys).join('');
        if (question.type === 'single' && parsed.length !== 1) return null;
        return window.MNPaperModel.objective(parsed);
      });
      return { text: answerTexts.join('\\n\\n'),
        key: answers.length && answers[0] && answers.every(function (key) { return key === answers[0]; }) ? answers[0] : null };
    }

    async function paperOpenInk(id, topic) {
      if (!S.cards[id] || topic !== S.topicid) return false;
      var notes = await api('/notes/batch-get', { method: 'POST', body: { noteIds: [id], comments: true } });
      var note = notes.ok && notes.data && (notes.data.items || [])[0];
      if (!note || !note.found || !note.commentsRevision || topic !== S.topicid) return false;
      var result = await api('/notes/' + encodeURIComponent(id) + '/annotation-editor', {
        method: 'POST', readOnly: true,
        body: { expectedRevision: note.commentsRevision, practice: { topic: topic }, confirm: true }
      });
      return !!(result.ok && result.data && result.data.ok !== false && result.data.editorOpened !== false);
    }

    function paperWorkspace() {
      if (!paperCenter) {
        paperCenter = window.MNPaperUI.mount(el('view-paper'), {
          context: function () {
            return { topic: S.topicid, title: S.topicTitle, ids: questionIds() };
          },
          cardsFor: function (book) {
            return questionIds().filter(function (id) { return paperBook(S.cards[id]) === book; });
          },
          documents: async function (topic) {
            var result = await api('/study-sets/' + encodeURIComponent(topic) + '/documents');
            var items = result.ok && result.data && result.data.items;
            if (!Array.isArray(items)) return { ok: false };
            var seen = new Set();
            var docs = [];
            items.forEach(function (doc) {
              if (!doc || typeof doc.bookmd5 !== 'string' || !doc.bookmd5.trim() || seen.has(doc.bookmd5)) return;
              seen.add(doc.bookmd5);
              docs.push({ id: doc.bookmd5, title: String(doc.title || doc.name || '未命名文档') });
            });
            return { ok: true, items: docs };
          },
          question: function (id, showAnswer) {
            var question = paperQuestion(id);
            if (question && showAnswer) question.answer = paperLinkedAnswer(id).text;
            return question;
          },
          correctAnswer: function (id) {
            var answer = paperLinkedAnswer(id);
            return answer && answer.key;
          },
          reference: paperExternalAnswer,
          openInk: paperOpenInk,
          locate: async function (source, id, page) {
            if (source.topic !== S.topicid) return false;
            var path = source.kind === 'cards' ? '/notes/' + encodeURIComponent(id) + '/focus'
              : '/documents/' + encodeURIComponent(source.id) + '/locate';
            var body = { topicid: source.topic };
            if (source.kind === 'document') Object.assign(body, { page: page, pageIndex: page, currpage: page, booklocation: { currpage: page } });
            var result = await api(path, { method: 'POST', body: body });
            return result.ok && result.data && result.data.ok !== false &&
              result.data.located !== false && result.data.navigated !== false;
          },
          newId: function () {
            var bytes = window.crypto.getRandomValues(new Uint8Array(16));
            return Array.from(bytes, function (value) { return value.toString(16).padStart(2, '0'); }).join('');
          },
          fit: fitPanel
        }, window.MNWorkspaceTrial);
        if (typeof mn !== 'undefined' && typeof mn.on === 'function') {
          mn.on('practice', function (event) { void paperCenter.nativeSaved(event); });
        }
      }
      return paperCenter;
    }

"""


def replace_exact(html, old, new):
    if html.count(old) != 1:
        raise ValueError(f'Paper patch anchor changed: {old[:70]}')
    return html.replace(old, new, 1)


def quiz_html(html):
    for old, new in (
        ('</head>', PAPER_STYLE + '\n</head>'),
        ('<div class="tab" data-view="quiz">刷题</div>',
         '<div class="tab" data-view="quiz">刷题</div>\n        <div class="tab" data-view="paper">试卷</div>'),
        ('<section id="view-quiz">', '<section id="view-paper" class="hidden"></section>\n      <section id="view-quiz">'),
        ("['quiz', 'wrong', 'mind', 'graph', 'analytics', 'settings', 'docs', 'recite'].forEach",
         "['quiz', 'wrong', 'mind', 'graph', 'analytics', 'settings', 'docs', 'recite', 'paper'].forEach"),
        ('    function showView(name) {', QUIZ_GLUE + '    function showView(name) {'),
        ("      if (name === 'quiz') renderQuiz();", "      if (name === 'quiz') renderQuiz();\n      if (name === 'paper') paperWorkspace().show();"),
        ("            if (v0 === 'quiz') renderQuiz();",
         "            if (v0 === 'quiz') renderQuiz();\n            else if (v0 === 'paper') paperWorkspace().show();"),
        ("                if (currentView() === 'quiz') renderQuiz();\n                renderToc();\n                renderWrong();",
         "                if (currentView() === 'quiz') renderQuiz();\n                if (currentView() === 'paper') paperWorkspace().show();\n                renderToc();\n                renderWrong();"),
        ("          renderQuiz();\n          return;\n        }\n        setStatus('读取「'",
         "          renderQuiz();\n          if (currentView() === 'paper') paperWorkspace().show();\n          return;\n        }\n        setStatus('读取「'"),
    ):
        html = replace_exact(html, old, new)
    return pack.append_script(html.encode(), 'mn-quiz-ui.js', UI)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    baseline = args.baseline
    manifest = json.loads((baseline / 'SHA清单.json').read_bytes())['packages']
    for filename, record in manifest.items():
        content = (baseline / filename).read_bytes()
        assert len(content) == record['bytes'] and pack.sha(content) == record['sha256']
    base_template, = baseline.glob('*.mntemplate')
    assert pack.sha(base_template.read_bytes()) == BASELINE_SHA
    template = pack.read_archive(base_template)
    configs = json.loads(template['engineering/config/plugins.json'])
    old_versions = json.loads(template['template.json'])['versions']['pluginVersion']
    bundle = business.source(MODEL) + b'\n' + business.startup(VERSIONS['com.allen.studyhub'])
    addons = {}
    for name in manifest:
        if not name.endswith('.mnaddon'):
            continue
        panel = pack.read_archive(baseline / name)
        metadata = json.loads(panel['mnaddon.json'])
        pid = metadata['addonid']
        prefix = 'plugins/' + pid + '/'
        assert panel == {key[len(prefix):]: data for key, data in template.items() if key.startswith(prefix)}
        old, new = old_versions[pid], VERSIONS[pid]
        panel['mnaddon.json'] = pack.json_bytes({**metadata, 'version': new})
        panel[business.TRIAL] = bundle
        for module in ('mn-ai-match.js', 'mn-mesh-bus.js', 'mn-study-enhance.js'):
            needle = f"var VERSION = '{old}';".encode()
            assert panel[module].count(needle) == 1, module
            panel[module] = panel[module].replace(needle, f"var VERSION = '{new}';".encode())
        if pid == 'com.allen.quiz':
            panel['index.html'] = quiz_html(panel['index.html'].decode())
            panel[UI] = business.source(UI)
            config = configs['plugins'][pid]
            config['modules'].append(UI)
            links = config['links']
            links.insert(links.index('/pkg/mn-quiz-ui.js') + 1, '/pkg/' + UI)
        if pid == 'com.allen.studyhub':
            html = panel['index.html'].decode()
            html = replace_exact(html, f"var HUB_VER = '{old}';", f"var HUB_VER = '{new}';")
            html = replace_exact(html, f'学习中枢 {old} · MarginNote', f'学习中枢 {new} · MarginNote')
            html = replace_exact(html, '插件题卡关联和背诵进度。', '插件题卡关联、背诵进度和试卷记录。')
            panel['index.html'] = html.encode()
        for key, data in panel.items():
            template[prefix + key] = data
        addons[f"{metadata['title']}-{new}-试卷版.mnaddon"] = panel
    assert len(addons) == 3
    business.verify_scripts(addons)
    for path in ('manifest.json', 'template.json', 'engineering/config/versions.json'):
        for pid, old in old_versions.items():
            template[path] = template[path].replace(old.encode(), VERSIONS[pid].encode())
        template[path] = template[path].replace('统一存储 · 正式版'.encode(), '统一存储 · 试卷版'.encode())
        json.loads(template[path])
    template['engineering/config/plugins.json'] = pack.json_bytes(configs)
    for module in (MODEL, UI, 'mn-business-store.js'):
        template['engineering/common/' + module] = business.source(module)
    template['engineering/common/' + business.TRIAL] = bundle
    template['engineering/tools/build-paper-release.py'] = Path(__file__).read_bytes()
    filename = f"学习中枢一体化-{VERSIONS['com.allen.studyhub']}-试卷版.mntemplate"
    args.output.mkdir(parents=True)
    records = {}
    for name, content in {filename: template, **addons}.items():
        data = pack.archive_bytes(content, (2026, 1, 1, 0, 0, 0))
        (args.output / name).write_bytes(data)
        records[name] = {'sha256': pack.sha(data), 'bytes': len(data)}
    (args.output / 'SHA清单.json').write_bytes(pack.json_bytes({'baselineSha256': BASELINE_SHA, 'packages': records}))


if __name__ == '__main__':
    main()
