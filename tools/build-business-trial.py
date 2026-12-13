#!/usr/bin/env python3
"""Assemble the three-plugin business trial from the verified 0.8.20 release."""

import argparse
import json
import re
import subprocess
import tempfile
from importlib import import_module
from pathlib import Path

repack = import_module('repack-v13-storage')
hub_patch = import_module('patch-hub-workspace-storage')
quiz_patch = import_module('patch-quiz-link-storage')
ROOT = Path(__file__).resolve().parent.parent
SOURCE_SHA = '36f6715d1c9cb8c466effbf20e0720b71db69ad62169d9d8567229113a955843'
VERSIONS = {'com.allen.studyhub': '0.8.22', 'com.allen.quiz': '0.9.73', 'vocab.recite': '0.2.35'}
FORMAL_VERSIONS = {'com.allen.studyhub': '0.8.23', 'com.allen.quiz': '0.9.74', 'vocab.recite': '0.2.36'}
RELEASE_VERSIONS = {'com.allen.studyhub': '0.8.27', 'com.allen.quiz': '0.9.78', 'vocab.recite': '0.2.40'}
TRIAL = 'mn-business-trial.js'


def source(name):
    return (ROOT / 'common' / name).read_bytes()


def startup(cutover_version=None):
    original = b"var DB_NAME = 'mnhub.study.v1';"
    current = source('mn-store.js')
    assert current.count(original) == 1
    trial = current.replace(original, b"var DB_NAME = trialName;")
    code = (source('mn-business-store.js') +
            b'\n(function (global) {\n  function connection(trialName) {\n' +
            b'    var production = global.MNStore;\n    try {\n' + trial +
            b'\n      return global.MNStore;\n' +
            b'    } finally { global.MNStore = production; }\n  }\n' +
            b'''  global.MNStudyReviewTrialStore = connection('mnhub.trial.business.candidate1');
  global.MNWorkspaceTrial = global.MNBusinessStore.make(global.MNStudyReviewTrialStore);
  global.MNWorkspaceRestoreTrial = async function (text) {
    var bytes = global.crypto.getRandomValues(new Uint8Array(16));
    var suffix = Array.from(bytes, function (value) { return value.toString(16).padStart(2, '0'); }).join('');
    var before = await global.MNWorkspaceTrial.readBackupSnapshot();
    var result = await global.MNBusinessStore.rehearseRestore(connection('mnhub.trial.business.restore-' + suffix), text);
    var after = await global.MNWorkspaceTrial.readBackupSnapshot();
    result.sourceStable = before.ok && after.ok && JSON.stringify(before) === JSON.stringify(after);
    result.ok = result.ok && result.sourceStable;
    return result;
  };
})(window);
''')
    if not cutover_version:
        return code
    old = b"""  global.MNStudyReviewTrialStore = connection('mnhub.trial.business.candidate1');
  global.MNWorkspaceTrial = global.MNBusinessStore.make(global.MNStudyReviewTrialStore);"""
    new = b"""  var authority = global.MNBusinessCutover.make(connection, global.localStorage, global.navigator.locks);
  global.MNBusinessAuthority = Object.freeze({
    target: authority.target, formal: authority.formal, supported: authority.supported
  });
  global.MNStudyReviewTrialStore = authority.target;
  global.MNWorkspaceTrial = authority.store;
  var release = 'CUTOVER_RELEASE';
  function registerAuthorityStatus() {
    var mesh = global.MNMesh;
    if (!mesh) return;
    mesh.action('business.authority.check', function (request) {
      return { ok: authority.supported, release: release, selected: authority.selected, challenge: request && request.challenge };
    });
  }
  if (global.MNMesh) registerAuthorityStatus();
  else global.document.addEventListener('DOMContentLoaded', registerAuthorityStatus, { once: true });
  global.MNBusinessPrepareLegacy = function () {
    if (!global.MNMesh || global.MNMesh.id !== 'com.allen.studyhub') return Promise.resolve({ ok: false, code: 'HUB_REQUIRED' });
    return authority.prepareLegacy();
  };
  global.MNBusinessTransition = async function (text, toFormal) {
    var mesh = global.MNMesh;
    if (!authority.supported) return { ok: false, code: 'LOCKS_UNAVAILABLE' };
    if (!mesh || mesh.id !== 'com.allen.studyhub') return { ok: false, code: 'HUB_REQUIRED' };
    var challenge = Array.from(global.crypto.getRandomValues(new Uint8Array(16))).join('.');
    var peers;
    try {
      peers = await Promise.all(['com.allen.quiz', 'vocab.recite'].map(function (id) {
        return mesh.request(id, 'business.authority.check', { challenge: challenge }, 12000);
      }));
    } catch (_) { return { ok: false, code: 'THREE_PANELS_REQUIRED' }; }
    if (!peers.every(function (peer) {
      return peer && peer.ok && peer.challenge === challenge && peer.release === release && peer.selected === authority.selected;
    })) return { ok: false, code: 'THREE_PANELS_REQUIRED' };
    return toFormal ? authority.promote(text) : authority.rollback(text);
  };"""
    new = new.replace(b'CUTOVER_RELEASE', cutover_version.encode())
    assert code.count(old) == 1
    return source('mn-business-cutover.js') + b'\n' + code.replace(old, new, 1)


def panel_update(panel, pid, version, old, config, cutover_version):
    html = panel['index.html'].decode()
    if pid == 'com.allen.studyhub':
        html = hub_patch.patch(html, bool(cutover_version))
        html = html.replace("var HUB_VER = '0.8.11';", f"var HUB_VER = '{version}';")
        html = html.replace(f'学习中枢 {old} · MarginNote', f'学习中枢 {version} · MarginNote')
    if pid == 'com.allen.quiz':
        html = quiz_patch.patch(html)
    panel['mn-ai-match.js'] = quiz_patch.patch_ai(panel['mn-ai-match.js'].decode()).encode()
    panel['mn-mesh-bus.js'] = quiz_patch.patch_bus(panel['mn-mesh-bus.js'].decode()).encode()
    if 'mn-review-trial-store.js' in panel:
        del panel['mn-review-trial-store.js']
        tag = '<script src="/pkg/mn-review-trial-store.js"></script>'
        assert html.count(tag) == 1
        html = html.replace(tag, f'<script src="/pkg/{TRIAL}"></script>')
        for key, prefix in (('modules', ''), ('links', '/pkg/')):
            entries = config[key]
            entries[entries.index(prefix + 'mn-review-trial-store.js')] = prefix + TRIAL
    else:
        html = repack.append_script(html.encode(), 'mn-store-bridge.js', TRIAL).decode()
        for key, prefix in (('modules', ''), ('links', '/pkg/')):
            entries = config[key]
            entries.insert(entries.index(prefix + 'mn-store-bridge.js') + 1, prefix + TRIAL)
    panel[TRIAL] = startup(cutover_version)
    panel['index.html'] = html.encode()
    enhanced = source('mn-study-enhance.js')
    for token, value in (('__SELF_ID__', pid), ('__SELF_NAME__', config['name']), ('__SELF_VERSION__', version)):
        assert enhanced.count(token.encode()) == 1
        enhanced = enhanced.replace(token.encode(), value.encode())
    panel['mn-study-enhance.js'] = enhanced
    for module in ('mn-mesh-bus.js', 'mn-ai-match.js'):
        identity = f"var VERSION = '{old}';".encode()
        assert panel[module].count(identity) == 1
        panel[module] = panel[module].replace(identity, f"var VERSION = '{version}';".encode())
    original = json.loads(panel['mnaddon.json'])
    panel['mnaddon.json'] = repack.json_bytes({**original, 'version': version})
    return panel


def verify_scripts(addons):
    with tempfile.TemporaryDirectory(prefix='mnhub-script-') as scratch:
        for panel in addons.values():
            scripts = [body for _, body in re.findall(r'<script([^>]*)>(.*?)</script>', panel['index.html'].decode(),
                                                        re.IGNORECASE | re.DOTALL) if body.strip()]
            scripts.extend(panel[name].decode() for name in (TRIAL, 'mn-study-enhance.js',
                                                             'mn-mesh-bus.js', 'mn-ai-match.js'))
            for index, body in enumerate(scripts):
                p = Path(scratch) / f'script-{index}.js'
                p.write_text(body, encoding='utf-8')
                subprocess.run(['node', '--check', str(p)], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('output', type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--formal-candidate', action='store_true')
    mode.add_argument('--formal-release', action='store_true')
    args = parser.parse_args()
    if args.output.exists():
        parser.error('output directory already exists')

    manifest = json.loads((args.baseline / 'SHA清单.json').read_bytes())['packages']
    for name, record in manifest.items():
        data = (args.baseline / name).read_bytes()
        assert len(data) == record['bytes'] and repack.sha(data) == record['sha256'], name
    template_file, = args.baseline.glob('*.mntemplate')
    assert repack.sha(template_file.read_bytes()) == SOURCE_SHA
    template = repack.read_archive(template_file)
    config_path = 'engineering/config/plugins.json'
    config = json.loads(template[config_path])
    config['sharedIdenticalModules'].append(TRIAL)
    old_versions = json.loads(template['template.json'])['versions']['pluginVersion']
    addons = {}
    if args.formal_release:
        versions, label, title_label = RELEASE_VERSIONS, '正式版', '统一存储 · 正式版'
    elif args.formal_candidate:
        versions, label, title_label = FORMAL_VERSIONS, '正式切换候选', '统一存储 · 正式切换候选'
    else:
        versions, label, title_label = VERSIONS, '统一存储隔离验收', '统一存储 · 隔离验收'
    hub = versions['com.allen.studyhub']
    cutover_version = hub if args.formal_candidate or args.formal_release else None
    for name in manifest:
        if not name.endswith('.mnaddon'):
            continue
        panel = repack.read_archive(args.baseline / name)
        meta = json.loads(panel['mnaddon.json'])
        pid = meta['addonid']
        version = versions[pid]
        prefix = 'plugins/' + pid + '/'
        original = {key[len(prefix):]: data for key, data in template.items() if key.startswith(prefix)}
        assert original == panel
        panel_update(panel, pid, version, meta['version'], config['plugins'][pid], cutover_version)
        assert panel['mn-store.js'] == original['mn-store.js']
        assert {key: data for key, data in panel.items() if key.startswith('assets/')} == {
            key: data for key, data in original.items() if key.startswith('assets/')}
        for key in original.keys() - panel.keys():
            del template[prefix + key]
        for key, data in panel.items():
            template[prefix + key] = data
        addons[f"{meta['title']}-{version}-{label}.mnaddon"] = panel
    assert len(addons) == len(versions)
    verify_scripts(addons)
    for name in ('manifest.json', 'template.json', 'engineering/config/versions.json'):
        data = template[name]
        for pid, old in old_versions.items():
            data = data.replace(old.encode(), versions[pid].encode())
        data = data.replace('（统一工程 · 数据安全）'.encode(), f'（{title_label}）'.encode())
        json.loads(data)
        template[name] = data
    output_path = 'engineering/config/build.json'
    build = json.loads(template[output_path])
    build['businessTrialCandidate'] = True
    if args.formal_release:
        build['businessCutoverRelease'] = True
    elif args.formal_candidate:
        build['businessCutoverCandidate'] = True
    build.pop('reviewTrialCandidate', None)
    template[output_path] = repack.json_bytes(build)
    template[config_path] = repack.json_bytes(config)
    template['engineering/common/' + TRIAL] = startup(cutover_version)
    if cutover_version:
        template['engineering/common/mn-business-cutover.js'] = source('mn-business-cutover.js')
    template['engineering/common/mn-business-store.js'] = source('mn-business-store.js')
    template['engineering/common/mn-study-enhance.js'] = source('mn-study-enhance.js')
    for filename in ('build-business-trial.py', 'patch-hub-docs-storage.py', 'patch-hub-workspace-storage.py',
                     'patch-quiz-link-storage.py'):
        template['engineering/tools/' + filename] = (ROOT / 'tools' / filename).read_bytes()
    outputs = {f'学习中枢一体化-{hub}-{label}.mntemplate': template, **addons}
    timestamp = (2026, 1, 1, 0, 0, 0)
    args.output.mkdir(parents=True)
    records = {}
    for name, files in outputs.items():
        packed = repack.archive_bytes(files, timestamp)
        (args.output / name).write_bytes(packed)
        records[name] = {'sha256': repack.sha(packed), 'bytes': len(packed)}
    (args.output / 'SHA清单.json').write_bytes(repack.json_bytes({
        'baselineSha256': SOURCE_SHA,
        'manualCutover': bool(cutover_version),
        'packages': records,
    }))


if __name__ == '__main__':
    main()
