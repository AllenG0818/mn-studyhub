"""Package the focus review on the verified 0.8.27 backup coverage release."""
import argparse
import hashlib
from io import BytesIO
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
baseline = root.parent / '验收包-0.8.27-备份覆盖校验'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--auto', action='store_true', help='build the 0.8.32 automatic sync trial')
parser.add_argument('--merge', action='store_true', help='build the 0.8.33 manual history merge candidate')
parser.add_argument('--auto-history', action='store_true', help='build the 0.8.34 automatic history candidate')
parser.add_argument('--conflict', action='store_true', help='build the 0.8.35 conflict confirmation candidate')
parser.add_argument('--batch', action='store_true', help='build the 0.8.36 continuous sync candidate')
parser.add_argument('--batch-merge', action='store_true', help='build the 0.8.37 batch merge candidate')
parser.add_argument('--continuous-history', action='store_true', help='build the 0.8.38 recovery candidate')
parser.add_argument('--daily', action='store_true', help='build the 0.8.42 daily focus sync candidate')
parser.add_argument('--journal', action='store_true', help='build the 0.8.43 journal sync trial')
parser.add_argument('--storage-center', action='store_true', help='build the 0.8.45 integrated storage candidate')
options = parser.parse_args()
options.journal = options.journal or options.storage_center
options.daily = options.daily or options.journal
options.batch_merge = options.batch_merge or options.continuous_history
options.batch = options.batch or options.batch_merge
options.conflict = options.conflict or options.batch
options.auto_history = options.auto_history or options.conflict or options.daily
options.merge = options.merge or options.auto_history
options.auto = options.auto or options.merge
version = '0.8.45' if options.storage_center else '0.8.43' if options.journal else '0.8.42' if options.daily else '0.8.38' if options.continuous_history else '0.8.37' if options.batch_merge else '0.8.36' if options.batch else '0.8.35' if options.conflict else '0.8.34' if options.auto_history else '0.8.33' if options.merge else '0.8.32' if options.auto else '0.8.30'
round_id = '0834' if options.auto_history else '0831'
db_name = f'mnhub.trial.business.focus-auto-{round_id}'.encode()
output = root.parent / (f'验收包-{version}-存储同步备份' if options.storage_center else f'验收包-{version}-学习日志同步' if options.journal else f'验收包-{version}-专注记录同步')
hub_id = 'com.allen.studyhub'
prefix = f'plugins/{hub_id}/'
title = f'学习中枢 · 存储同步备份 {version}' if options.storage_center else f'学习中枢 · 学习日志同步验收 {version}' if options.journal else f'学习中枢 · 专注同步候选 {version}' if options.daily else f'学习中枢 · 专注记录同步验收 {version}'
modules = ('mn-focus-sync-review.js', 'mn-focus-sync-review-ui.js')
if options.auto:
    modules += ('mn-focus-autosync-store.js', 'mn-focus-autosync-trial.js',
                'mn-focus-autosync-host.js')
    if options.merge:
        modules += ('mn-focus-history-merge.js',)
    if not options.daily:
        modules += ('mn-focus-autosync-ui.js',)
if options.conflict:
    modules += ('mn-focus-conflict-trial.js', 'mn-focus-conflict-trial-ui.js')
if options.batch:
    modules += ('mn-focus-batch-trial.js', 'mn-focus-batch-trial-ui.js')
if options.daily:
    modules += ('mn-focus-daily-sync.js', 'mn-focus-daily-sync-ui.js')
if options.journal:
    modules += ('mn-journal-sync-trial.js', 'mn-journal-sync-trial-ui.js')
if options.storage_center:
    modules += ('mn-storage-center.js', 'mn-storage-center-ui.js')


def json_bytes(data):
    return json.dumps(data, ensure_ascii=False, indent=2).encode()


def read(data):
    with ZipFile(BytesIO(data)) as archive:
        assert archive.testzip() is None
        return {name: archive.read(name) for name in archive.namelist()}


def pack(files):
    stream = BytesIO()
    with ZipFile(stream, 'w') as archive:
        for name, data in files.items():
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    result = stream.getvalue()
    assert read(result) == files
    return result


baseline_hashes = json.loads((baseline / 'SHA清单.json').read_bytes())['packages']
packages = {name: (baseline / name).read_bytes() for name in baseline_hashes}
for name, data in packages.items():
    assert baseline_hashes[name]['sha256'] == hashlib.sha256(data).hexdigest()
hub_name, = [name for name in packages if name.startswith('学习中枢-')]
template_name, = [name for name in packages if name.endswith('.mntemplate')]
hub = read(packages.pop(hub_name))
scene = read(packages.pop(template_name))
assert hub == {path.removeprefix(prefix): data for path, data in scene.items() if path.startswith(prefix)}
addon = json.loads(hub['mnaddon.json'])
addon['version'] = version
hub['mnaddon.json'] = json_bytes(addon)
tags = b''.join(f'<script src="/pkg/{name}"></script>\n'.encode() for name in modules)
html = hub['index.html']
assert html.count(b'</body>') == 1
hub['index.html'] = html.replace(b'</body>', tags + b'</body>')
assert hub['index.html'].replace(tags, b'') == html
for name in modules:
    if name == 'mn-focus-autosync-store.js':
        store = (root / 'common' / 'mn-store.js').read_bytes()
        schema = rb"var SCHEMA = \[.*?\n  \];"
        version_pattern = rb'var DB_VERSION = (\d+);'
        for pattern in (schema, version_pattern):
            assert re.search(pattern, store, re.DOTALL).group() == re.search(
                pattern, hub['mn-store.js'], re.DOTALL).group()
        assert b'compareAndSwap: compareAndSwap' in store
        original = b"var DB_NAME = 'mnhub.study.v1';"
        export = b'global.MNStore = api;'
        assert store.count(original) == 1 and store.count(export) == 1
        hub[name] = store.replace(original, b"var DB_NAME = '" + db_name + b"';", 1
                                  ).replace(export, b'global.MNFocusAutoTrialStore = api;', 1)
    else:
        source = (root / 'common' / name).read_bytes()
        if options.auto_history:
            substitutions = {
                'mn-focus-autosync-trial.js': (b'mnhub.trial.business.focus-auto-0831', db_name),
                'mn-focus-autosync-host.js': (b'focusAutoSyncTrial0831', b'focusAutoSyncTrial0834'),
                'mn-focus-autosync-ui.js': (b'const allowAutoHistory = false;', b'const allowAutoHistory = true;')
            }
            if name in substitutions:
                before, after = substitutions[name]
                assert source.count(before) == 1
                source = source.replace(before, after, 1)
            if name in ('mn-focus-autosync-trial.js', 'mn-focus-autosync-ui.js'):
                for device in ('Mac', 'iPad'):
                    before_title = f'{device} 同步测试'.encode()
                    assert source.count(before_title) == 1
                    source = source.replace(before_title, f'{device} 自动写入测试'.encode(), 1)
        if options.batch_merge and name == 'mn-focus-batch-trial-ui.js':
            marker = b'const allowBatchMerge = false;'
            assert source.count(marker) == 1
            source = source.replace(marker, b'const allowBatchMerge = true;', 1)
        if options.continuous_history:
            substitutions = {
                'mn-focus-autosync-host.js': (b'focusBatchSyncTrial0836', b'focusBatchSyncTrial0838'),
                'mn-focus-batch-trial.js': (b'focus-batch-0836:', b'focus-batch-0838:'),
                'mn-focus-batch-trial-ui.js': (b'const allowContinuousHistory = false;', b'const allowContinuousHistory = true;')
            }
            if name in substitutions:
                marker, replacement = substitutions[name]
                assert source.count(marker) == 1
                source = source.replace(marker, replacement, 1)
        if options.daily and name == 'mn-focus-sync-review-ui.js':
            source = source.replace('专注记录同步验收'.encode(), '专注备份与恢复'.encode())
        hub[name] = source
for name, data in hub.items():
    scene[prefix + name] = data
manifest = json.loads(scene['manifest.json'])
manifest['template']['name'] = title
next(entry for entry in manifest['plugins'] if entry['pluginID'] == hub_id)['version'] = version
scene['manifest.json'] = json_bytes(manifest)
config = json.loads(scene['template.json'])
config['name'] = title
config['versions']['templateVersion'] = version
config['versions']['pluginVersion'][hub_id] = version
scene['template.json'] = json_bytes(config)

package_label = '存储同步备份验收' if options.storage_center else '学习日志同步验收' if options.journal else '专注记录同步验收'
packages[f'学习中枢-{version}-{package_label}.mnaddon'] = pack(hub)
packages[f'学习中枢一体化-{version}-{package_label}.mntemplate'] = pack(scene)
output.mkdir(exist_ok=True)
for name, data in packages.items():
    (output / name).write_bytes(data)
(output / 'SHA清单.json').write_bytes(json_bytes({'packages': {
    name: {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}
    for name, data in packages.items()
}}))
print(output)
