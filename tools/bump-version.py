#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""每交付一版必须执行的版本号递增工具（唯一入口）。

规则（用户 2026-11-15 确认）：
    每次更新一版 → 三个 pluginVersion 与 templateVersion 各递增末位，
    四个发布包文件名同步变更；coreVersion / meshProtocolVersion /
    meshProtocolRevision / schemaVersion 只在数据格式或协议实质变更时才动。

用法：
    python3 tools/bump-version.py                # 末位 +1（默认）
    python3 tools/bump-version.py --dry-run      # 只看会改成什么，不落盘
    python3 tools/bump-version.py --set 0.8.1,0.9.52,0.2.14,0.8.1
                                                # 显式指定（顺序：中枢,刷题,背诵,模板）

改完只动 4 类文件：config/versions.json、config/build.json 的四个输出文件名、
common/ 与 src/ 里 mn-card-color.js 的模块版本串。其余版本串都由 config 驱动
（build.py 的 injection / VERSION_PATCH / 断言、tools/check.py 的默认路径、
tests/_versions.js 供全部测试读取），不要再手工散改。

升号后仍需人工：更新 docs/0.8.0/14-性能与安全检查报告.md §9 的包名、
                  README 的发布包说明，然后 python3 build.py 两次验证幂等。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERSIONS = ROOT / "config" / "versions.json"
BUILD = ROOT / "config" / "build.json"
COLOR = ROOT / "common" / "mn-card-color.js"
COLOR_SRC = ROOT / "src" / "mn-card-color.js"

PIDS = ["com.allen.studyhub", "com.allen.quiz", "vocab.recite"]


def parse(v: str) -> tuple[int, int, int]:
    parts = v.split(".")
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        raise ValueError(f"版本号必须是三段数字: {v}")
    return tuple(int(p) for p in parts)  # type: ignore[return-value]


def bump(v: str) -> str:
    a, b, c = parse(v)
    return f"{a}.{b}.{c + 1}"


def main() -> int:
    args = sys.argv[1:]
    dry = "--dry-run" in args
    explicit = None
    if "--set" in args:
        vals = args[args.index("--set") + 1].split(",")
        if len(vals) != 4:
            print("--set 需要 4 个版本：中枢,刷题,背诵,模板")
            return 2
        explicit = vals

    vd = json.loads(VERSIONS.read_text(encoding="utf-8"))
    bd = json.loads(BUILD.read_text(encoding="utf-8"))
    old = {p: vd["pluginVersion"][p] for p in PIDS}
    old_tpl = vd["templateVersion"]
    new = {p: (explicit[i] if explicit else bump(old[p])) for i, p in enumerate(PIDS)}
    new_tpl = explicit[3] if explicit else bump(old_tpl)

    for p in PIDS:
        if parse(new[p]) <= parse(old[p]):
            print(f"拒绝：{p} 新版本 {new[p]} 未高于旧版本 {old[p]}")
            return 2
    if parse(new_tpl) <= parse(old_tpl):
        print(f"拒绝：templateVersion 新版本 {new_tpl} 未高于旧版本 {old_tpl}")
        return 2

    print("=== 版本递增 ===")
    for p in PIDS:
        print(f"  {p:24s} {old[p]} → {new[p]}")
    print(f"  {'templateVersion':24s} {old_tpl} → {new_tpl}")

    # 1) config/versions.json
    for p in PIDS:
        vd["pluginVersion"][p] = new[p]
    vd["templateVersion"] = new_tpl

    # 2) config/build.json 四个输出文件名（按各自对应的版本替换）
    out = bd["output"]
    pairs = [(out, "template", old_tpl, new_tpl)]
    for p in PIDS:
        pairs.append((out["addons"], p, old[p], new[p]))
    for container, key, o, n in pairs:
        path = container[key]
        token = f"-{o}-"
        if token not in path:
            print(f"拒绝：{path} 中找不到版本串 {token}（请先用 --set 或手工对齐）")
            return 2
        container[key] = path.replace(token, f"-{n}-", 1)
        print(f"  {path}  →  {container[key]}")

    # 3) 颜色模块内部版本串（与 templateVersion 对齐，common/ 与 src/ 镜像同步）
    color_old = f"version: '{old_tpl}'"
    color_new = f"version: '{new_tpl}'"
    ct = COLOR.read_text(encoding="utf-8")
    if ct.count(color_old) != 1:
        print(f"拒绝：{COLOR.name} 中 {color_old} 出现 {ct.count(color_old)} 次，锚点不唯一")
        return 2

    if not dry:
        VERSIONS.write_text(json.dumps(vd, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        BUILD.write_text(json.dumps(bd, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        ct2 = ct.replace(color_old, color_new, 1)
        COLOR.write_text(ct2, encoding="utf-8")
        COLOR_SRC.write_text(ct2, encoding="utf-8")
        print("\n已落盘。下一步：python3 build.py 两次（验证幂等与版本一致性守卫）。")
    else:
        print("\n--dry-run：未写入任何文件。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
