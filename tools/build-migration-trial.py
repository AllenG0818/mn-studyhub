#!/usr/bin/env python3
"""Package the standalone MarginNote shadow migration and rollback drill."""

import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


PROJECT = Path(__file__).resolve().parent.parent
VERSION = '0.1.4'
ZIP_TIMESTAMP = (2026, 1, 1, 0, 0, 0)


def write_package(output, entries):
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, 'x') as archive:
        for name, data in entries.items():
            archive.writestr(ZipInfo(name, ZIP_TIMESTAMP), data, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(output) as archive:
        assert archive.testzip() is None
        assert archive.namelist() == list(entries)
        assert all(info.date_time == ZIP_TIMESTAMP for info in archive.infolist())
        assert all(archive.read(name) == data for name, data in entries.items())


def write_scene(output, addon, manifest):
    plugin_id = manifest['addonid']
    version = manifest['version']
    scene_id = 'u-study-hub-migration-trial'
    name = f'学习中枢 · 迁移验收 {version}'
    tool = f'addon.{plugin_id}.primary'
    template = {
        'id': scene_id, 'name': name, 'minAppVersion': manifest['marginnote_version_min'],
        'home': 'studyset', 'plugins': [plugin_id], 'pluginConfigs': {plugin_id: {}},
        'bottom': {'modes': [{'id': 'read', 'title': '阅读', 'behavior': 'read',
                              'tools': [tool, 'theme', 'titleLinks']}]},
        'surfaces': {'nav': {'visible': ['act.doc.toggle', 'act.doc.list', 'act.map.toggle', 'act.nav.search']},
                     'navShowsStudySetName': True},
        'versions': {'templateVersion': version, 'pluginVersion': {plugin_id: version}},
    }
    entries = {
        'manifest.json': {
            'format': 1, 'app': 'MarginNote', 'appVersion': manifest['marginnote_version_min'],
            'exportedAt': 1795824000, 'template': {'id': scene_id, 'name': name},
            'plugins': [{'pluginID': plugin_id, 'folder': plugin_id, 'version': version,
                         'title': manifest['title']}],
        },
        'template.json': template,
        'localizations.json': {'zh-Hans': {name: name, '阅读': '阅读'}},
    }
    files = {path: json.dumps(data, ensure_ascii=False).encode() for path, data in entries.items()}
    files.update({f'plugins/{plugin_id}/{path}': data for path, data in addon.items()})
    write_package(output, files)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='new .mnaddon path')
    parser.add_argument('--scene-output', type=Path, help='optional companion .mntemplate path')
    args = parser.parse_args()
    manifest = {
        'addonid': 'com.allen.migrationtrial', 'author': 'Allen',
        'title': '学习中枢迁移演练', 'version': VERSION, 'marginnote_version_min': '4.5.0',
        'immersiveOnly': True, 'panel': 'index.html', 'icon': 'icon.png',
        'panelWidth': 560, 'panelMaxHeight': 900, 'events': [],
    }
    store = (PROJECT / 'common/mn-store.js').read_bytes()
    assert store.count(b"var DB_NAME = 'mnhub.study.v1';") == 1
    files = {
        'mnaddon.json': json.dumps(manifest, ensure_ascii=False).encode(),
        'icon.png': (PROJECT.parent / 'P0.5-独立探针/icon.png').read_bytes(),
        'mn-store.js': store.replace(b'mnhub.study.v1', b'mnhub.trial.migration.shadow1'),
        'mn-api.js': (PROJECT / 'common/mn-api.js').read_bytes(),
        'mn-store-bridge.js': (PROJECT / 'common/mn-store-bridge.js').read_bytes(),
        'mn-backup-trial.js': (PROJECT / 'tools/mn-backup-trial.js').read_bytes(),
        'mn-migration-preflight.js': (PROJECT / 'tools/mn-migration-preflight.js').read_bytes(),
        'mn-migration-trial-panel.js': (PROJECT / 'tools/mn-migration-trial-panel.js').read_bytes(),
    }
    scripts = ''.join(f'<script src="/pkg/{name}"></script>\n' for name in files if name.endswith('.js'))
    files['index.html'] = ('''<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>学习中枢迁移演练</title>
<style>body{font:16px system-ui;padding:16px}button{font:inherit;padding:8px 12px}
textarea{box-sizing:border-box;width:100%}pre{white-space:pre-wrap;overflow-wrap:anywhere}
[hidden]{display:none}</style></head><body>
<h1>学习中枢迁移演练</h1>
<p>读取现有旧库，在隔离 IndexedDB 中写入、逐条读回并回滚。</p>
<button id="run" type="button">开始隔离演练</button>
<h2>学习进度备份</h2>
<button id="backup" type="button">生成进度备份</button>
<a id="download" download="mnhub-legacy-progress.json" hidden>保存 JSON</a>
<section id="alternate" hidden>
<p><button id="copy-backup" type="button">复制 JSON</button>
<button id="select-backup" type="button">选中 JSON</button></p>
<textarea id="archive" readonly rows="5" aria-label="进度备份 JSON"></textarea></section>
<p id="save-status" role="status"></p>
<p><label>校验备份并演练恢复 <input id="check-backup" type="file" accept=".json,application/json"></label></p>
<pre id="result" aria-live="polite"></pre>
''' + scripts + '</body></html>\n').encode()
    # Match the standalone Mac backup drill that imported successfully.
    # In particular, avoid the ZipInfo default of 1980-01-01.
    entry_order = ['mnaddon.json', 'index.html']
    entry_order.extend(name for name in files if name.endswith('.js'))
    entry_order.append('icon.png')
    assert set(entry_order) == set(files)
    addon = {name: files[name] for name in entry_order}
    write_package(args.output, addon)
    if args.scene_output:
        write_scene(args.scene_output, addon, manifest)


if __name__ == '__main__':
    main()
