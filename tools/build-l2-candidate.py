#!/usr/bin/env python3
"""Build the opt-in L2 integration candidate in a disposable project copy."""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
BRIDGE = 'mn-store-bridge.js'
STORE = 'mn-store.js'
PREFLIGHT = 'mn-migration-preflight.js'
REVIEW_TRIAL = 'mn-review-trial-store.js'


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, payload):
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def configure(project, review_trial):
    config = project / 'config'
    plugin_path = config / 'plugins.json'
    plugins = read_json(plugin_path)
    plugins['sharedIdenticalModules'].append(BRIDGE)
    for panel in plugins['plugins'].values():
        modules = panel['modules']
        modules.insert(modules.index(STORE) + 1, BRIDGE)
        links = panel['links']
        links.insert(links.index('/pkg/' + STORE) + 1, '/pkg/' + BRIDGE)
    if review_trial:
        source = (project / 'common' / STORE).read_text(encoding='utf-8')
        needle = "var DB_NAME = 'mnhub.study.v1';"
        assert source.count(needle) == 1
        isolated = source.replace(needle, "var DB_NAME = 'mnhub.trial.review-state.candidate1';")
        (project / 'common' / REVIEW_TRIAL).write_text(
            '(function (global) {\nvar productionStore = global.MNStore;\n' + isolated +
            '\n global.MNStudyReviewTrialStore = global.MNStore;\n global.MNStore = productionStore;\n})(window);\n',
            encoding='utf-8',
        )
        for plugin in ('com.allen.quiz', 'vocab.recite'):
            panel = plugins['plugins'][plugin]
            panel['modules'].insert(panel['modules'].index(BRIDGE) + 1, REVIEW_TRIAL)
            panel['links'].insert(panel['links'].index('/pkg/' + BRIDGE) + 1, '/pkg/' + REVIEW_TRIAL)
    hub = plugins['plugins']['com.allen.studyhub']
    hub['modules'].append(PREFLIGHT)
    hub_link = '/pkg/mn-hub-console.js'
    hub['links'].insert(hub['links'].index(hub_link) + 1, '/pkg/' + PREFLIGHT)
    shutil.copy2(project / 'tools' / PREFLIGHT, project / 'common' / PREFLIGHT)
    write_json(plugin_path, plugins)

    path = config / 'build.json'
    build = read_json(path)
    build['storageBridgeCandidate'] = True
    if review_trial:
        build['reviewTrialCandidate'] = True
    build['output']['template'] = build['output']['template'].replace('目录层级强化v1.5', '存储装配候选')
    build['output']['addons'] = {
        plugin: filename.replace('目录层级强化v1.5', '存储装配候选')
        for plugin, filename in build['output']['addons'].items()
    }
    write_json(path, build)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='New directory for validation artifacts')
    parser.add_argument('--versions', help='Comma-separated Hub, Quiz, Recite, and template versions')
    parser.add_argument('--review-trial', action='store_true', help='Enable the isolated review state database')
    args = parser.parse_args()
    output = args.output.resolve()
    if output.exists():
        parser.error('output directory already exists')

    with tempfile.TemporaryDirectory(prefix='mnhub-l2-candidate-') as work:
        project = Path(work)
        for name in ('common', 'config', 'tools', 'tests', 'src', 'docs', 'design', 'assets'):
            shutil.copytree(ROOT / name, project / name, ignore=shutil.ignore_patterns('__pycache__', '.DS_Store'))
        for path in ROOT.glob('*.py'):
            shutil.copy2(path, project / path.name)
        for name in ('ENGINEERING.md', 'README.md'):
            shutil.copy2(ROOT / name, project / name)

        build = read_json(project / 'config' / 'build.json')
        baseline = Path(build['baseline'])
        (project / baseline.parent).mkdir()
        shutil.copy2(ROOT / baseline, project / baseline)

        configure(project, args.review_trial)
        version_command = [sys.executable, 'tools/bump-version.py']
        if args.versions:
            version_command.extend(['--set', args.versions])
        subprocess.run(version_command, cwd=project, check=True)
        subprocess.run([sys.executable, 'build.py'], cwd=project, check=True)

        outputs = read_json(project / 'config' / 'build.json')['output']
        paths = [outputs['template'], *outputs['addons'].values()]
        output.mkdir(parents=True, exist_ok=False)
        for name in paths:
            artifact = output / Path(name).name
            shutil.copy2(project / name, artifact)
            print(f"{hashlib.sha256(artifact.read_bytes()).hexdigest()}  {artifact}")


if __name__ == '__main__':
    main()
