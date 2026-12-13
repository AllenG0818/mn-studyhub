#!/usr/bin/env python3
"""Package the confirmed article coverage fix on the Chinese serif release."""

import argparse
from importlib import import_module
import json
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
PACK = import_module('repack-v13-storage')
MODULE = 'mn-article-backup-scan.js'
HUB = 'com.allen.studyhub'


def replace(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f'Backup patch anchor changed: {old[:65]}')
    return source.replace(old, new, 1)


def patch_html(html, scanner):
    start = html.index('/* v0.8.27-icloud 完整备份')
    end = html.index('</script>', start)
    script = html[start:end]
    left = script.index('  function articles() {')
    right = script.index('  /* 其余本机键', left)
    script = script[:left] + scanner + '\n' + script[right:]
    script = replace(script, 'art = articles();', 'art = scanArticleBackup(ls(), ART_INDEX, ART_PREFIX);')
    script = replace(script, 'cloud: null, articles: art.pack, local: loc.data,',
                     'cloud: null, articles: art.pack, articleCoverage: art.coverage, local: loc.data,')
    script = replace(script, 'return Promise.resolve(ws).then(function (snapshot) {',
                     """return Promise.resolve(ws).catch(function () {
      return { ok: false, code: 'WORKSPACE_READ_FAILED' };
    }).then(function (snapshot) {""")
    script = replace(script, '        articles: pack.articles.items.length,',
                     """        review: pack.workspace && Array.isArray(pack.workspace.review) ? pack.workspace.review.length : null,
        quizPins: pack.workspace && Array.isArray(pack.workspace.quizPins) ? pack.workspace.quizPins.length : null,
        articles: pack.articles.items.length,""")
    script = replace(script, '  function showBox(text) {', '  function showBox(text, scope) {')
    script = replace(script, "head.textContent = '完整备份 JSON 已生成。系统不一定会弹出「存储到文件」，请不要等它：' +",
                     "head.textContent = scope + '。系统可能不会弹出「存储到文件」，' +")
    script = replace(script, '''      showBox(text);
      var c = pack.counts;
      toast('完整备份已生成（正式库 ' + c.workspaceRecords + ' 条 · 外刊 ' + c.articles + ' 篇）。' +''',
                     '''      var c = pack.counts, coverage = pack.articleCoverage;
      var workspaceOk = pack.workspace.ok === true;
      var scope = (workspaceOk ? '统一库记录 ' + c.workspaceRecords + ' 条，背诵进度 ' + c.review +
        ' 条，刷题置顶 ' + c.quizPins + ' 条' : '统一存储读取失败') + '。' +
        (coverage.status === 'unknown' ? '本面板未读到外刊正文，请从背诵助手单独导出' :
          '外刊已导出 ' + coverage.exported + '/' + coverage.visibleIds + ' 篇（本面板可见范围）');
      if (coverage.status === 'partial') scope += '，有缺项，请查看 JSON 的 articleCoverage 和 omitted';
      showBox(text, scope);
      toast('备份文件已生成。' + scope + '。' +''')
    script = replace(script, "      if (!c.articles) toast('未读到外刊正文，请另用背诵助手「文库 → 备份全部」单独导出。', 'warn');",
                     """      if (coverage.status !== 'visible-verified') {
        toast('外刊备份范围有缺项或未确认，请另用背诵助手「文库 → 备份全部」单独导出。', 'warn');
      }""")
    subprocess.run(['node', '--check', '-'], input=script.encode(), check=True)
    return html[:start] + script + html[end:]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    manifest = json.loads((args.baseline / 'SHA清单.json').read_text())['packages']
    payloads = {}
    for name, entry in manifest.items():
        payloads[name] = (args.baseline / name).read_bytes()
        assert len(payloads[name]) == entry['bytes'] and PACK.sha(payloads[name]) == entry['sha256']
    assert len(payloads) == 4
    hub, = [name for name in payloads if name.startswith('学习中枢-') and name.endswith('.mnaddon')]
    scene, = [name for name in payloads if name.endswith('.mntemplate')]
    panel = PACK.read_archive(args.baseline / hub)
    template = PACK.read_archive(args.baseline / scene)
    prefix = 'plugins/' + HUB + '/'
    assert panel == {key[len(prefix):]: val for key, val in template.items() if key.startswith(prefix)}
    panel['index.html'] = patch_html(panel['index.html'].decode(), (ROOT / 'common' / MODULE).read_text()).encode()
    template[prefix + 'index.html'] = panel['index.html']
    for name, contents in [(hub, panel), (scene, template)]:
        payloads[name] = PACK.archive_bytes(contents, (2026, 1, 1, 0, 0, 0))
    args.output.mkdir(parents=True)
    for name, content in payloads.items():
        dest = args.output / name
        dest.write_bytes(content)
        with ZipFile(dest) as archive:
            assert archive.testzip() is None
    records = {name: {'bytes': len(data), 'sha256': PACK.sha(data)} for name, data in payloads.items()}
    (args.output / 'SHA清单.json').write_bytes(PACK.json_bytes({'packages': records}))


if __name__ == '__main__':
    main()
