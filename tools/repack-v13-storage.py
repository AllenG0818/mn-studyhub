#!/usr/bin/env python3
"""Merge the tested storage modules into the user's v13 release packages."""

import argparse
import hashlib
import io
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


VERSIONS = {"com.allen.studyhub": "0.8.17", "com.allen.quiz": "0.9.68", "vocab.recite": "0.2.30"}
DONOR_VERSIONS = {"0.8.16": "0.8.17", "0.9.67": "0.9.68", "0.2.29": "0.2.30"}
DONOR_SHA = "71ecc4ba3d4ac728b08b1ef8f59a4732c45e1d29d286d0464eb6ee6541a47de5"
STORAGE = ("mn-data-boundary.js", "mn-hub-core.js", "mn-study-enhance.js", "mn-store-bridge.js")
EXCLUSIVE = {
    "com.allen.studyhub": ("mn-hub-console.js", "mn-migration-preflight.js"),
    "com.allen.quiz": ("mn-study-zone.js",),
    "vocab.recite": (),
}


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_archive(path):
    with ZipFile(path) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def archive_bytes(files, timestamp):
    output = io.BytesIO()
    with ZipFile(output, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name in sorted(files):
            info = ZipInfo(name, timestamp)
            archive.writestr(info, files[name], compress_type=ZIP_DEFLATED, compresslevel=9)
    return output.getvalue()


def append_script(html, after, module):
    anchor = f'<script src="/pkg/{after}"></script>'.encode()
    assert html.count(anchor) == 1
    return html.replace(anchor, anchor + f'\n<script src="/pkg/{module}"></script>'.encode(), 1)


def bumped_donor(data, version_changes):
    for old, new in version_changes.items():
        data = data.replace(f"'{old}'".encode(), f"'{new}'".encode())
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("donor", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--donor-sha256", help="Use the plugin versions of this verified donor")
    args = parser.parse_args()
    baseline_manifest = json.loads((args.baseline / "SHA清单.json").read_bytes())["packages"]
    for filename, record in baseline_manifest.items():
        data = (args.baseline / filename).read_bytes()
        assert len(data) == record["bytes"] and sha(data) == record["sha256"], filename

    baseline_template = next(name for name in baseline_manifest if name.endswith(".mntemplate"))
    template = read_archive(args.baseline / baseline_template)
    baseline = template.copy()
    donor_file, = args.donor.glob("*.mntemplate")
    assert sha(donor_file.read_bytes()) == (args.donor_sha256 or DONOR_SHA)
    donor = read_archive(donor_file)
    donor_versions = json.loads(donor["template.json"])["versions"]
    versions, version_changes = VERSIONS, DONOR_VERSIONS
    timestamp = (1980, 1, 1, 0, 0, 0)
    if args.donor_sha256:
        versions, version_changes = donor_versions["pluginVersion"], {}
        assert set(versions) == set(VERSIONS)
        assert versions["com.allen.studyhub"] == donor_versions["templateVersion"]
        timestamp = (2026, 1, 1, 0, 0, 0)
    else:
        assert donor_versions["templateVersion"] == "0.8.16"
    template_meta = json.loads(template["template.json"])
    old_versions = template_meta["versions"]["pluginVersion"].copy()
    build_config = json.loads(template["engineering/config/build.json"])
    review_trial = json.loads(donor["engineering/config/build.json"]).get("reviewTrialCandidate") is True
    plugins_config = json.loads(template["engineering/config/plugins.json"])
    addons = {}
    for filename in baseline_manifest:
        if not filename.endswith(".mnaddon"):
            continue
        original = read_archive(args.baseline / filename)
        plugin = json.loads(original["mnaddon.json"])
        pid = plugin["addonid"]
        prefix = f"plugins/{pid}/"
        assert original == {name[len(prefix):]: data for name, data in baseline.items() if name.startswith(prefix)}
        old, new = plugin["version"], versions[pid]
        assert old == old_versions[pid]
        package = original.copy()
        additions = [("mn-store.js", "mn-store-bridge.js")]
        if pid == "com.allen.studyhub":
            additions.append(("mn-hub-console.js", "mn-migration-preflight.js"))
        elif review_trial:
            additions.append(("mn-store-bridge.js", "mn-review-trial-store.js"))
        panel_config = plugins_config["plugins"][pid]
        for key, item in (("modules", "mn-idb-safe-probe.js"), ("links", "/pkg/mn-idb-safe-probe.js")):
            if item in panel_config[key]:
                panel_config[key].remove(item)
        for anchor, module in additions:
            package["index.html"] = append_script(package["index.html"], anchor, module)
            for key, prefix_path in (("modules", ""), ("links", "/pkg/")):
                files = panel_config[key]
                files.insert(files.index(prefix_path + anchor) + 1, prefix_path + module)
        trial_modules = ("mn-review-trial-store.js",) if review_trial and pid != "com.allen.studyhub" else ()
        for module in (*STORAGE, *EXCLUSIVE[pid], *trial_modules):
            package[module] = bumped_donor(donor[prefix + module], version_changes)
            source = f"engineering/common/{module}"
            template[source] = bumped_donor(donor.get(source, donor[prefix + module]), version_changes)
        for module in ("mn-mesh-bus.js", "mn-ai-match.js"):
            identity = f"var VERSION = '{old}';".encode()
            assert package[module].count(identity) == 1
            package[module] = package[module].replace(identity, f"var VERSION = '{new}';".encode(), 1)
        package["mnaddon.json"] = original["mnaddon.json"].replace(f'"{old}"'.encode(), f'"{new}"'.encode(), 1)
        assert json.loads(package["mnaddon.json"]) == {**plugin, "version": new}
        original_html = package["index.html"]
        for _, module in reversed(additions):
            tag = f'\n<script src="/pkg/{module}"></script>'.encode()
            assert original_html.count(tag) == 1
            original_html = original_html.replace(tag, b"", 1)
        assert original_html == original["index.html"]
        if args.donor_sha256 and pid == "com.allen.studyhub":
            old_footer = '<div class="foot">学习中枢 0.7.4 · MarginNote 5 场景插件 · iOS / iPadOS 27.1 (WKWebView)</div>'.encode()
            new_footer = f'<div class="foot">学习中枢 {new} · MarginNote 5 场景插件</div>'.encode()
            assert package["index.html"].count(old_footer) == 1
            package["index.html"] = package["index.html"].replace(old_footer, new_footer, 1)
        for name, data in package.items():
            template[prefix + name] = data
        addons[f'{plugin["title"]}-{new}-外刊403与存储保护.mnaddon'] = package

    hub = versions["com.allen.studyhub"]
    for name in ("manifest.json", "template.json", "engineering/config/versions.json"):
        for pid, old in old_versions.items():
            template[name] = template[name].replace(old.encode(), versions[pid].encode())
        json.loads(template[name])
    assert json.loads(template["template.json"])["id"] == template_meta["id"]
    assert json.loads(template["template.json"])["pluginConfigs"] == template_meta["pluginConfigs"]
    plugins_config["sharedIdenticalModules"].append("mn-store-bridge.js")
    if "mn-idb-safe-probe.js" in plugins_config["sharedIdenticalModules"]:
        plugins_config["sharedIdenticalModules"].remove("mn-idb-safe-probe.js")
    template["engineering/config/plugins.json"] = json_bytes(plugins_config)
    build_config["storageBridgeCandidate"] = True
    if review_trial:
        build_config["reviewTrialCandidate"] = True
    build_config["omitStorageProbe"] = True
    template["engineering/config/build.json"] = json_bytes(build_config)
    template["engineering/tools/repack-v13-storage.py"] = Path(__file__).read_bytes()
    outputs = {f"学习中枢一体化-{hub}-外刊403与存储保护.mntemplate": template, **addons}
    args.output.mkdir(parents=True)
    records = {}
    for name, files in outputs.items():
        packed = archive_bytes(files, timestamp)
        (args.output / name).write_bytes(packed)
        records[name] = {"sha256": sha(packed), "bytes": len(packed)}
    (args.output / "SHA清单.json").write_bytes(json_bytes({
        "baselineTemplate": {"name": baseline_template, **baseline_manifest[baseline_template]},
        "donorTemplate": {"name": donor_file.name, "sha256": sha(donor_file.read_bytes())},
        "packages": records,
    }))


if __name__ == "__main__":
    main()
