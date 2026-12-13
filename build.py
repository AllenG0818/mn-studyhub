#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""MN Mesh 0.8.0 —— 统一构建器（唯一入口）。

    python3 build.py

设计（对应任务书第一阶段「工程基础」）：
  1. 以 release/学习中枢一体化-0.7.12-文档中心与AI比对.mntemplate 为唯一基准，
     保留其全部 HTML / CSS / 业务脚本 / 图标 / 多语言，不重写、不删功能。
     刷题侧只允许「真机反馈修复」显式登记的 6 处可逆补丁，其余字节不动。
  2. common/*.js 是每个公共模块的唯一主源码；config/plugins.json 描述三个插件的
     身份、角色、模块清单与加载顺序；config/versions.json 是五类版本的唯一事实来源。
  3. 构建期按插件注入身份常量与构建期数据（文档中心 / 知识点分区样式 / 学习集快照），
     生成三个插件各自的 /pkg/*.js，绝不再从旧产物里读总线当源码。
  4. 把构建脚本、配置、主源码、检查器、测试与文档作为正式工程文件打进
     .mntemplate 的 engineering/ 目录，交付的是「可继续开发的工程」而不只是压缩包。
  5. 每次构建自动跑 21 套单测（含第二阶段恢复策略演练、真机反馈修复演练、
     第五阶段容量/隐私边界专项、0.8.2 知识点目录容量二次修复专项、
     0.8.3 缓存清理与配额释放专项、0.8.7 索引化目录、0.8.8 知识点迁入刷题、
     0.8.9 背诵原生页签与真机色板、0.9.0 阶段 0 安全探针、
     0.9.0 阶段 1 MNStore API 专项）、
     JS 语法、tools/check.py、产物级 VM 冒烟；固定 ZIP 时间戳与 exportedAt，
     重跑字节一致；历史发布包字节不得改动。

用法：改 common/ 里的主源码 → 执行本脚本 → 四个发布包同步更新。
历史构建器保留为 build-v1.py ~ build-v8.py，勿删除。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RELEASE = ROOT / "release"
COMMON = ROOT / "common"
CONFIG = ROOT / "config"
TOOLS = ROOT / "tools"
TESTS = ROOT / "tests"
DOCS080 = ROOT / "docs" / "0.8.0"
ASSETS = ROOT / "assets"
# Node 可执行文件：优先 MN_NODE 环境变量，其次 PATH 中的 node，最后回落本机默认路径，
# 使同一构建脚本在本机与云端/异机沙箱均可执行，不改变任何构建逻辑。
NODE = (os.environ.get("MN_NODE") or shutil.which("node")
        or "node")

notes: list[str] = []
errors: list[str] = []


def check(cond: bool, msg: str) -> None:
    (notes if cond else errors).append(msg)
    if not cond:
        print("  FAIL " + msg)


def jload(b) -> dict:
    return json.loads(b.decode("utf-8") if isinstance(b, bytes) else b)


def jdump(o) -> bytes:
    return json.dumps(o, ensure_ascii=False, indent=2).encode("utf-8")


def unzip(path: Path) -> dict[str, bytes]:
    with zipfile.ZipFile(path) as z:
        return {n: z.read(n) for n in z.namelist() if not n.endswith("/")}


def zipout(path: Path, files: dict[str, bytes]) -> None:
    """固定 ZIP 条目时间戳 / 属性，保证同一份源码永远产出同一份字节。"""
    fixed_dt = (2026, 1, 1, 0, 0, 0)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for n in sorted(files):
            zi = zipfile.ZipInfo(n, date_time=fixed_dt)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            zi.create_system = 3
            z.writestr(zi, files[n], compresslevel=9)


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def syntax_check(data: bytes, label: str) -> None:
    tmp = RELEASE / (".syntax-" + re.sub(r"[^A-Za-z0-9]+", "-", label) + ".js")
    tmp.write_bytes(data)
    try:
        r = subprocess.run([NODE, "--check", str(tmp)], capture_output=True, text=True)
        check(r.returncode == 0, label + " JS 语法" + ("" if r.returncode == 0 else " :: " + r.stderr[:260]))
    finally:
        tmp.unlink(missing_ok=True)


def strip_comments(s: str) -> str:
    s = re.sub(r"/\*[\s\S]*?\*/", "", s)
    s = re.sub(r"(?m)^\s*//.*$", "", s)
    return s


# --------------------------------------------------------------------------
# 配置（唯一事实来源）
# --------------------------------------------------------------------------
VERSIONS = jload((CONFIG / "versions.json").read_bytes())
PLUGINS = jload((CONFIG / "plugins.json").read_bytes())
BUILD = jload((CONFIG / "build.json").read_bytes())
L2_CANDIDATE = BUILD.get("storageBridgeCandidate") is True
REVIEW_TRIAL_CANDIDATE = BUILD.get("reviewTrialCandidate") is True
BRIDGE_MODULE = "mn-store-bridge.js"
REVIEW_TRIAL_TAG = '\n<script src="/pkg/mn-review-trial-store.js"></script>'
PREFLIGHT_TAG = '\n<script src="/pkg/mn-migration-preflight.js"></script>'
HUB_CONSOLE_TAG = '<script src="/pkg/mn-hub-console.js"></script>'
PEERS: list[str] = PLUGINS["peers"]
HUB, QUIZ, VOCAB = "com.allen.studyhub", "com.allen.quiz", "vocab.recite"
PV: dict[str, str] = VERSIONS["pluginVersion"]
FEATURES: dict[str, bool] = BUILD["features"]
BASE_TPL = ROOT / BUILD["baseline"]
OUT_TPL = BUILD["output"]["template"]
OUT_ADDONS = BUILD["output"]["addons"]
OUT_TPL_PATH = ROOT / OUT_TPL                       # config 里的输出路径相对工程根
OUT_ADDON_PATHS = {pid: ROOT / p for pid, p in OUT_ADDONS.items()}
TPL_NAME = f"学习中枢 · 互联互通 {VERSIONS['templateVersion']}（统一工程 · 数据安全）"
TEST_SUITES = ["mesh", "enhance", "zone", "core", "exercise", "cloud", "v8",
               "v080", "v080-relay", "v080-realbridge", "stage2-recovery", "ux-fixes",
               "ai-stage4", "stage5-boundary", "stage6-catalog-capacity",
               "stage7-cache-cleanup",                "v087-index-catalog", "v088-recite-move",
               "v089-recite-tab", "v090-safe-probe", "v091-mn-store",
               "v092-bridge", "v092-quiz-ui"]
UI_VIEW_JS = "mn-ui-view.js"               # 第六阶段第一步：视觉作用域同步（内联，不占 script src 顺序）
UI_NAV_JS = "mn-ui-nav.js"                 # 第六阶段第二步：导航 / 右栏只读脚本（内联）
UI_NAV_CSS = "mn-ui-nav.css"               # 第六阶段第二步：四项设计决策落地样式
UI_THEME_JS = "mn-ui-theme.js"             # 第六阶段第 6 步：仅背诵助手的主题落 DOM 只读桥接（内联）
BODY_GRID_TAG = '<div class="body-grid">'
MAIN_ANCHOR = '<main class="main" id="main"></main>'

# 全部为新增节点：只用 mn- 前缀与 data-mn-*，绝不带 data-act，
# 不进基线 document 级 [data-act] 事件委托链。右栏内容由 mn-ui-nav.js
# 只读镜像当前 DOM 填充；次要信息块固定为空状态，不含任何统计数字。
# 真机反馈修复（2026-11-14）：右栏里那一整片「只读镜像当前 DOM / 未读取
# localStorage / 当前无可显示的上下文信息」是开发期调试说明，最终用户会看到
# 一坨无样式文字压在面板上。这里保留全部 id / class / 交互节点，只把静态文案
# 换成精简空态，不改变面板结构与只读脚本的镜像行为。
CTX_HTML = """<aside class="mn-ctx" id="mn-ctx" aria-label="上下文面板">
  <div class="mn-ctx__head">
    <div class="mn-ctx__title">上下文</div>
    <button class="mn-icon-btn" data-mn-toggle="ctx-off" title="收起右栏" aria-label="收起右栏">×</button>
  </div>
  <div class="mn-ctx__body">
    <div class="mn-ctx__block">
      <span class="mn-ctx__label">当前内容</span>
      <div class="mn-ctx__row"><span>当前视图</span><strong id="mn-mirror-view" class="mn-ctx__mirror"></strong></div>
      <div class="mn-ctx__row"><span>主区可见区块</span><strong id="mn-mirror-blocks" class="mn-ctx__mirror"></strong></div>
    </div>
    <div class="mn-ctx__block">
      <span class="mn-ctx__label">标签</span>
      <div class="mn-chips" id="mn-mirror-chips"></div>
    </div>
    <span class="mn-ctx__label">更多</span>
    <button class="mn-disclosure" data-mn-fold="context" aria-expanded="false" aria-controls="mn-fold-context">更多<span class="mn-disclosure__count">3 项</span></button>
    <div class="mn-fold" id="mn-fold-context" data-mn-fold-body="context" hidden>
      <div class="mn-ctx__block"><span class="mn-ctx__label">关联知识点</span><div class="mn-empty-mini">暂无内容</div></div>
      <div class="mn-ctx__block"><span class="mn-ctx__label">学习统计</span><div class="mn-empty-mini">暂无内容</div></div>
      <div class="mn-ctx__block"><span class="mn-ctx__label">操作记录</span><div class="mn-empty-mini">暂无内容</div></div>
    </div>
  </div>
</aside>"""
RESTORE_HTML = """<button class="mn-ctx-restore" data-mn-toggle="ctx-on" title="显示上下文面板" aria-label="显示上下文面板">‹ 上下文</button>
"""

DOCS = jload((ASSETS / "merged-docs.json").read_bytes())
SETS = jload((ASSETS / "study-sets.json").read_bytes())
ZONE_CSS = (ASSETS / "zone-theme.css").read_text(encoding="utf-8")


def js_lit(o) -> str:
    return (json.dumps(o, ensure_ascii=False)
            .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))


def injection(pid: str) -> dict[str, str]:
    p = PLUGINS["plugins"][pid]
    return {
        "__SELF_PREFIXES__": js_lit(p["prefixes"]),
        "__SELF_VERSION__": PV[pid],
        "__SELF_NAME__": p["name"],
        "__SELF_ID__": pid,
        "__CORE_VERSION__": VERSIONS["coreVersion"],
        "__PROTO_VERSION__": str(VERSIONS["meshProtocolVersion"]),
        "__PROTO_REVISION__": str(VERSIONS["meshProtocolRevision"]),
        "__SCHEMA_VERSION__": str(VERSIONS["schemaVersion"]),
        "__TEMPLATE_VERSION__": VERSIONS["templateVersion"],
        "__RELAY_ID__": PLUGINS["relay"],
        "__PEERS__": js_lit(PEERS),
        "__ROLE__": p["role"],
        "__BUILD_AT__": "2026-01-01T00:00:00Z",
    }


def module_source(pid: str, mod: str) -> bytes:
    """从 common/ 唯一主源码生成某插件的产物；身份与构建期数据都在这里注入。"""
    t = (COMMON / mod).read_text(encoding="utf-8")
    if mod == "mn-hub-docs.js":
        check("__MERGED_DOCS__" in t, "文档中心主源码含构建期数据占位符")
        t = t.replace("__MERGED_DOCS__", js_lit(DOCS))
    if mod == "mn-study-zone.js":
        check("__STUDY_SETS__" in t and "__ZONE_THEME_CSS__" in t,
              "知识点分区主源码含两个构建期数据占位符")
        t = t.replace("__STUDY_SETS__", js_lit(SETS))
        t = t.replace("__ZONE_THEME_CSS__", js_lit(ZONE_CSS))
    vals = injection(pid)
    for k in sorted(vals, key=len, reverse=True):
        t = t.replace(k, vals[k])
    left = [k for k in vals if k in t]
    check(not left, f"{pid}/{mod} 占位符全部替换" + (" :: " + ",".join(left) if left else ""))
    check(not re.search(r"https?://(?!127\.0\.0\.1|localhost)", strip_comments(t)),
          f"{pid}/{mod} 可执行代码无外部网络地址")
    return t.encode("utf-8")


# --------------------------------------------------------------------------
# HTML / 元数据补丁（最小改动：只动版本串与新增两个脚本标签）
# --------------------------------------------------------------------------
RICH_TAG = '<script src="/pkg/mn-rich-core.js"></script>'
ADDED_TAGS = ('\n<script src="/pkg/mn-api.js"></script>'
              + '\n<script src="/pkg/mn-schema.js"></script>'
              + '\n<script src="/pkg/mn-object-schema.js"></script>'
              + '\n<script src="/pkg/mn-card-color.js"></script>'
              + '\n<script src="/pkg/mn-data-boundary.js"></script>'
              + '\n<script src="/pkg/mn-store.js"></script>')
if L2_CANDIDATE:
    ADDED_TAGS += f'\n<script src="/pkg/{BRIDGE_MODULE}"></script>'
NEW_TAGS = RICH_TAG + ADDED_TAGS
UI_LINK = '<link rel="stylesheet" href="assets/%s">'
# 0.8.8：知识点背诵分区整体迁入刷题。基线 HTML 里背诵助手有 ZONE_TAG、
# 刷题没有；这里一处删除一处插入，都登记成可逆补丁（占位注释保证可还原）。
ZONE_TAG = '<script src="/pkg/mn-study-zone.js"></script>'
ENH_TAG = '<script src="/pkg/mn-study-enhance.js"></script>'
ZONE_MOVED_MARK = '<!-- mnhub-0.8.8: knowledge recite moved to com.allen.quiz -->'
# 目标值一律取 config/versions.json（PV），升号时只改配置，不再散落硬编码。
# old 串是 0.7.12 基线 HTML 里的原始版本，保持不变。
VERSION_PATCH = {
    HUB: [
        ("var HUB_VER = '0.7.12';", f"var HUB_VER = '{PV[HUB]}';"),
        ("version: '0.9.50'", f"version: '{PV[QUIZ]}'"),
        ("version: '0.2.12'", f"version: '{PV[VOCAB]}'"),
    ],
    QUIZ: [("var ADDON_VER = '0.9.50';", f"var ADDON_VER = '{PV[QUIZ]}';")],
    VOCAB: [],
}

# --------------------------------------------------------------------------
# 真机反馈修复（2026-11-14）：刷题插件图谱 / 脑图的显式功能补丁
# --------------------------------------------------------------------------
# 与「只追加视觉层」的旧约束不同，这次是用户明确要求的功能改动：
#   ① 去掉图谱页顶部 0.9.36 长篇操作「提示词」；
#   ② 图谱节点改成参考截图里的原生「关系网络」胶囊造型；
#   ③ 图谱节点 / 列表形式按 MN 原生卡片颜色着色。
# 全部按「唯一锚点 → 精确替换 → 记录 undo → 逐字节还原基线」处理：
# 任何补丁锚点不唯一都会让构建失败，且不会静默改坏业务内联 JS。
KPG_HINT_RE = re.compile(r'        <div class="kpg-hint glass">.*?</div>\n\n', re.S)
KPG_HINT_PLACEHOLDER = "        <!-- mn-graph-hint-removed -->\n\n"

# --------------------------------------------------------------------------
# 第五阶段（F34 / R9）：中枢「分析归档 / 快照导出」脱敏的 4 处可逆补丁。
# 关键取舍：只对「导出 / 下载」路径脱敏；createSnapshot() 存进本机 localStorage
# 的快照供「受控回写」消费，必须保持原值，否则会把 __REDACTED__ 写回真实密钥。
# 因此补丁给 collectItems 增加 forExport 形参，只有 buildBackup() 与
# snap-export 传 true；其余调用点（快照、回写）行为逐字节不变。
# --------------------------------------------------------------------------
HUB_PRIVACY_PATCHES = [
    (
        "  function collectItems(scope) {",
        "  function collectItems(scope, forExport) {",
        "collectItems 增加导出标记形参",
    ),
    (
        "      items.push({ key: r.key, owner: r.owner, value: readRaw(r.key) || (state.chan[r.owner] && state.chan[r.owner].items ? state.chan[r.owner].items[r.key] : '') || '', bytes: r.bytes, hash: r.hash });",
        "      var __raw = readRaw(r.key) || (state.chan[r.owner] && state.chan[r.owner].items ? state.chan[r.owner].items[r.key] : '') || '';\n"
        "      var __val = (forExport && window.MNDataBoundary && window.MNDataBoundary.privacy)\n"
        "        ? window.MNDataBoundary.privacy.redactValue(r.key, __raw) : __raw;\n"
        "      items.push({ key: r.key, owner: r.owner, value: __val, bytes: r.bytes, hash: r.hash, redacted: __val !== __raw });",
        "导出时按存储键脱敏明文密钥",
    ),
    (
        "      items: collectItems('all')",
        "      items: collectItems('all', true),\n"
        "      privacy: { redacted: true, placeholder: '__REDACTED__',\n"
        "        note: 'API 密钥等敏感值已替换；本归档不可用于密钥回写，也不含可用于回灌的占位符值' }",
        "分析归档标记导出脱敏",
    ),
    (
        "      download(JSON.stringify(s, null, 2), 'studyhub-snapshot-' + s.meta.id + '.json');",
        "      var __safe = (window.MNDataBoundary && window.MNDataBoundary.privacy)\n"
        "        ? window.MNDataBoundary.privacy.redactBundle(s).value : s;\n"
        "      download(JSON.stringify(__safe, null, 2), 'studyhub-snapshot-' + s.meta.id + '.json');",
        "下载快照整包脱敏",
    ),
]
KPG_NODE_FN_RE = re.compile(
    r"    function kpgNodeSvg\(n\) \{.*?\n    \}\n\n    function kpgRowHtml\(n\) \{", re.S)

KPG_ADD_OLD = "          depth: lv - 1, tint: tintOf(book), locatable: !!locatable, kind: kind\n"
KPG_ADD_NEW = ("          depth: lv - 1, tint: tintOf(book), locatable: !!locatable, kind: kind,\n"
               "          cardColor: (window.MNCardColor ? window.MNCardColor.read(\n"
               "            (typeof S !== 'undefined' && S && S.nodes) ? S.nodes[id] : null) : null)\n")
KPG_KP_OLD = "        n.tint = tintOf(book); n.locatable = true;\n"
KPG_KP_NEW = ("        n.tint = tintOf(book); n.locatable = true;\n"
              "        n.cardColor = window.MNCardColor ? (window.MNCardColor.read(\n"
              "          (typeof S !== 'undefined' && S && S.nodes) ? S.nodes[n.id] : null) ||\n"
              "          window.MNCardColor.read(n)) : null;\n")
KPG_ROW_OLD = ("        '<span class=\"kpg-dotmini\" style=\"background:' + "
               "(n.tint || (n.wrong ? lv.color : 'rgba(150,160,175,.4)')) + '\"></span>' +\n")
KPG_ROW_NEW = ("        '<span class=\"kpg-dotmini\" style=\"background:' + "
               "((n.cardColor && n.cardColor.hex) || n.tint || "
               "(n.wrong ? lv.color : 'rgba(150,160,175,.4)')) + '\"></span>' +\n")
KPG_MIND_OLD = ("        '<span class=\"mind-ico\" title=\"' + kind + '\">' + ico + '</span>' +\n")
KPG_MIND_NEW = ("        '<span class=\"mind-ico\" title=\"' + kind + '\">' + ico + '</span>' +\n"
                "        (window.MNCardColor ? window.MNCardColor.swatch(\n"
                "          (typeof S !== 'undefined' && S && S.nodes) ? S.nodes[id] : null,\n"
                "          'mind-card-dot') : '') +\n")

KPG_NODE_SKIN_FN = """    function kpgNodeSvg(n) {
      /* 真机反馈修复：参考 MN 原生「关系网络」——半透明圆角胶囊节点、
         细连线与柔和阴影；节点描边优先用 MN 原生卡片颜色，读不到才回退书本着色。 */
      var nx = isFinite(n.x) ? n.x : 0, ny = isFinite(n.y) ? n.y : 0;
      var CC = window.MNCardColor || null;
      var rawNode = (typeof S !== 'undefined' && S && S.nodes) ? S.nodes[n.id] : null;
      var card = n.cardColor || (CC ? CC.read(rawNode) : null);
      var lab = n.label.length > 10 ? n.label.slice(0, 9) + '…' : n.label;
      var w = Math.max(56, Math.min(168, kpgLabW(n) + 22)), h = 26, half = w / 2;
      var fill = card ? (CC ? CC.tint(card.hex, .9) : card.hex) : 'rgba(255,255,255,.94)';
      var stroke = card ? card.hex : 'rgba(120,142,172,.55)';
      var numTx = n.wrong ? '<circle class="kpg-wrong-badge" cx="' + (-half + 11).toFixed(1) +
        '" cy="0" r="8"/><text class="kpg-num" x="' + (-half + 11).toFixed(1) +
        '" y="0" dominant-baseline="central">' + n.wrong + '</text>' : '';
      return '<g class="kpg-node' + (KP_GRAPH.focusId === n.id ? ' kpg-focus' : '') +
        '" data-id="' + esc(n.id) + '" transform="translate(' + nx.toFixed(1) + ',' + ny.toFixed(1) + ')">' +
        '<rect class="kpg-cap" x="' + (-half).toFixed(1) + '" y="' + (-h / 2).toFixed(1) +
        '" width="' + w.toFixed(1) + '" height="' + h + '" rx="' + (h / 2) +
        '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.4"/>' +
        '<text class="kpg-cap-tag" x="0" y="' + (-h / 2 - 5).toFixed(1) + '">L' +
        (n.lv || 1) + (card ? ' · ' + card.label : '') + '</text>' +
        '<text class="kpg-cap-lab" x="0" y="0" dominant-baseline="central">' + esc(lab) + '</text>' +
        numTx +
        (n.wrong && n.locatable !== false ? '<g class="kpg-loc" transform="translate(' +
          (half - 9).toFixed(1) + ',' + (-h / 2 - 1).toFixed(1) +
          ')"><circle class="kpg-loc-bg" r="7"/><text class="kpg-loc-tx" y="3.5" text-anchor="middle">⌖</text></g>' : '') +
        (KP_GRAPH.hier && n.hasChildren ? '<g class="kpg-collapse" data-kpg-collapse="' + esc(n.id) +
          '" transform="translate(' + (half - 8).toFixed(1) + ',' + (h / 2 + 1).toFixed(1) +
          ')"><circle class="kpg-col-bg" r="6.5"/><text class="kpg-col-tx" y="3.5" text-anchor="middle">' +
          (KP_GRAPH.collapsed && KP_GRAPH.collapsed[n.id] ? '+' : '−') + '</text></g>' : '') +
        '</g>';
    }"""

# 皮肤样式作为 tail 的一部分注入，随 tail 一起摘除即可逆向还原。
GRAPH_SKIN_CSS = """<style data-mn-skin="graph">
/* 真机反馈修复：知识图谱原生「关系网络」造型（只作用于 .kpg-* 画布） */
.kpg-svg{background:linear-gradient(135deg,#f2f8f7 0%,#eaf3f4 42%,#e9f1fa 100%);
  border:1px solid rgba(120,142,172,.28);border-radius:14px}
.kpg-edge{stroke:rgba(118,142,172,.5);stroke-width:1.1}
.kpg-edge.hot{stroke:#2f6fd0;stroke-width:2}
.kpg-frame{stroke:rgba(118,142,172,.45);stroke-width:1;opacity:.5}
.kpg-cap{filter:drop-shadow(0 2px 3px rgba(52,74,102,.18));
  transition:stroke-width .12s ease,filter .12s ease}
.kpg-node.hot .kpg-cap,.kpg-focus .kpg-cap{stroke:#2f6fd0;stroke-width:2.4;
  filter:drop-shadow(0 3px 6px rgba(47,111,208,.28))}
.kpg-cap-lab{font-size:11px;fill:#2c3b4e;text-anchor:middle;pointer-events:none;font-weight:600}
.kpg-cap-tag{font-size:8.5px;fill:#7b8ba0;text-anchor:middle;pointer-events:none}
.kpg-wrong-badge{fill:#ff6b5b;stroke:#fff;stroke-width:1.2}
.kpg-num{font-size:9px;fill:#fff;text-anchor:middle;font-weight:700;pointer-events:none}
/* 脑图页目录行：MN 原生卡片颜色色标（未着色的行不渲染任何标记） */
.mind-row .mn-card-dot{display:inline-block;width:8px;height:8px;border-radius:50%;
  margin:0 5px 0 1px;vertical-align:middle;border:1px solid rgba(0,0,0,.14);
  box-shadow:0 0 0 1px rgba(255,255,255,.6) inset;flex:none}
@media (prefers-color-scheme:dark){
  .kpg-svg{background:linear-gradient(135deg,#1b2733,#1f2c35 45%,#202c3c)}
  .kpg-cap-lab{fill:#e8eef5}.kpg-cap-tag{fill:#9fb0c4}
}
</style>
"""

# --------------------------------------------------------------------------
# 0.8.9：知识点背诵从「左下角悬浮 chip + 全屏覆盖层」升级成刷题顶部
# 第 8 个原生页签里的内嵌视图；同时把分析页知识卡片接上真实 MN 色板。
# 与 0.7.12 基线逐字节可逆：四处补丁全部走「唯一锚点 → 记录 undo →
# 逆向还原后 == original」，不进历史 feature_undo / move_undo 的计数。
# --------------------------------------------------------------------------
RECITE_TAB_OLD = ('        <div class="tab" data-view="docs" '
                  'title="三插件文档中心：教程 + 开发日志（已迁到学习中枢）">文档</div>\n')
RECITE_TAB_NEW = (RECITE_TAB_OLD +
                  '        <div class="tab" data-view="recite" '
                  'title="知识点背诵：目录 / 层级 / 总览 / 背诵卡（刷题原生页签）">背诵</div>\n')
RECITE_VIEW_OLD = '      </section>\n      </main>\n'
RECITE_VIEW_NEW = ('      </section>\n'
                   '      <!-- mnhub-0.8.9: 背诵知识点作为刷题原生页签内嵌视图 -->\n'
                   '      <section id="view-recite" class="hidden">'
                   '<div id="mnz-slot"></div></section>\n'
                   '      </main>\n')
SHOWVIEW_OLD = ("      ['quiz', 'wrong', 'mind', 'graph', 'analytics', 'settings', 'docs'].forEach(function (v) {\n"
                "        el('view-' + v).classList.toggle('hidden', v !== name);\n"
                "      });\n")
SHOWVIEW_NEW = ("      ['quiz', 'wrong', 'mind', 'graph', 'analytics', 'settings', 'docs', 'recite'].forEach(function (v) {\n"
                "        el('view-' + v).classList.toggle('hidden', v !== name);\n"
                "      });\n"
                "      if (window.MNZone && window.MNZone.inst && window.MNZone.inst.onView) {\n"
                "        try { window.MNZone.inst.onView(name); } catch (e) {}\n"
                "      }\n")
AZ_ROW_OLD = ("' 次（点此在错题本里查看）\">' + esc(g.label) +\n"
              "          (cs.isCard ? '<span class=\"kp-tag\">知识卡片</span>' : '') + '</span>' +\n")
AZ_ROW_NEW = ("' 次（点此在错题本里查看）\">' +\n"
              "          (window.MNCardColor ? window.MNCardColor.swatch(\n"
              "            (typeof S !== 'undefined' && S && S.nodes) ?\n"
              "              (S.nodes[g.key] || (S.cards && S.cards[g.key])) : null,\n"
              "            'az-card-dot') : '') + esc(g.label) +\n"
              "          (cs.isCard ? '<span class=\"kp-tag\">知识卡片</span>' : '') + '</span>' +\n")

# 随 tail 一起注入 / 摘除，不碰基线 CSS 一个字节。
RECITE_TAB_CSS = """<style data-mn-skin="recite-tab">
/* 0.8.9：顶部第 8 个页签 + 背诵内嵌视图（不改基线 CSS，只追加覆盖） */
.seg { flex: 0 0 468px; }
@media (max-width: 700px) { .seg { flex: 0 0 336px; } }
#view-recite { padding-top: 2px; }
#mnz-slot { position: relative; width: 100%; height: calc(100dvh - 96px);
  min-height: 380px; box-sizing: border-box; }
#mnz-host { width: 100%; height: 100%; }
#mnz-tools { position: absolute; }
.az-card-dot { display:inline-block;width:8px;height:8px;border-radius:50%;
  margin-right:5px;vertical-align:middle;border:1px solid rgba(0,0,0,.14);
  box-shadow:0 0 0 1px rgba(255,255,255,.6) inset;flex:none }
</style>
"""


def patch_html(html: str, pid: str) -> str:
    """第六阶段视觉层注入 + 真机反馈修复的 6 处可逆补丁。

    原「最终效果不能影响其功能性」阶段：只追加公共样式 <link>、两段只读脚本
    与右栏 / 恢复入口节点，业务 HTML / 内联 JS / 事件绑定一个字节都不改。
    2026-11-14 用户明确要求修六项真机问题后，刷题插件额外允许 6 处**显式登记**
    的功能补丁（去提示词 / 胶囊节点 / 三处颜色接线），每处都校验锚点唯一并
    记录 undo；下面用「摘除新增片段 + 逆向还原补丁后是否逐字节回到基线」自证。

    第二步（四项决策）：具备 .body-grid + #main 的中枢把右栏作为第三列
    追加到 .body-grid 内（只追加新节点，不移动任何既有按钮）；刷题 /
    背诵助手没有三栏 DOM，右栏与恢复入口追加在 </body> 前，由只读脚本
    标记抽屉模式并默认隐藏，绝不改动两个子插件的既有布局。
    """
    original = html
    feature_undo: list[tuple[str, str]] = []
    privacy_undo: list[tuple[str, str]] = []
    if pid == HUB:
        # 第五阶段：分析归档 / 快照导出的 4 处脱敏补丁（仅中枢，显式登记）
        for old, new, label in HUB_PRIVACY_PATCHES:
            n_old = html.count(old)
            check(n_old == 1, f"中枢{label}锚点唯一（实测 {n_old} 处）")
            if n_old == 1:
                html = html.replace(old, new, 1)
                privacy_undo.append((new, old))
        check(len(privacy_undo) == 4, "中枢第五阶段脱敏补丁共 4 处全部命中")
    if pid == QUIZ:
        # ① 去掉图谱页顶部长篇操作「提示词」（保留唯一注释占位，便于逆向还原）
        m = KPG_HINT_RE.search(html)
        check(m is not None, "刷题图谱提示词锚点唯一")
        if m:
            html = html[:m.start()] + KPG_HINT_PLACEHOLDER + html[m.end():]
            feature_undo.append((KPG_HINT_PLACEHOLDER, m.group(0)))
        # ② 节点造型：小圆点 + 外部标签 → 原生关系网络胶囊节点
        m = KPG_NODE_FN_RE.search(html)
        check(m is not None, "刷题图谱节点渲染函数锚点唯一")
        if m:
            new_fn = KPG_NODE_SKIN_FN + "\n\n    function kpgRowHtml(n) {"
            html = html[:m.start()] + new_fn + html[m.end():]
            feature_undo.append((new_fn, m.group(0)))
        # ③ MN 原生卡片颜色：目录节点 / 知识卡片 / 列表色点三条链路
        for old, new, label in (
            (KPG_ADD_OLD, KPG_ADD_NEW, "目录节点颜色字段"),
            (KPG_KP_OLD, KPG_KP_NEW, "知识卡片颜色字段"),
            (KPG_ROW_OLD, KPG_ROW_NEW, "图谱列表色点"),
            (KPG_MIND_OLD, KPG_MIND_NEW, "脑图行原生颜色色标"),
        ):
            n_old = html.count(old)
            check(n_old == 1, f"刷题{label}锚点唯一（实测 {n_old} 处）")
            if n_old == 1:
                html = html.replace(old, new, 1)
                feature_undo.append((new, old))
        check(len(feature_undo) == 6, "刷题真机反馈补丁共 6 处全部命中")
    # 0.8.8：知识点背诵迁出背诵助手、迁入刷题。两处 script 增删都显式登记，
    # 与上面的功能补丁分开记账，避免打乱「刷题 6 处反馈补丁」的历史校验。
    move_undo: list[tuple[str, str]] = []
    if pid == VOCAB:
        n_zone = html.count(ZONE_TAG)
        check(n_zone == 1, f"背诵助手基线含唯一知识点分区脚本（实测 {n_zone} 处）")
        if n_zone == 1:
            html = html.replace(ZONE_TAG, ZONE_MOVED_MARK, 1)
            move_undo.append((ZONE_MOVED_MARK, ZONE_TAG))
    if pid == QUIZ:
        n_enh = html.count(ENH_TAG)
        check(n_enh == 1, f"刷题基线含唯一增强层脚本锚点（实测 {n_enh} 处）")
        if n_enh == 1:
            # 分区模块必须先于增强层加载：enhance boot 时检测 window.MNZone
            zone_before_enh = ZONE_TAG + "\n" + ENH_TAG
            html = html.replace(ENH_TAG, zone_before_enh, 1)
            move_undo.append((zone_before_enh, ENH_TAG))
    # 0.8.9：顶部第 8 个原生页签 + main 内嵌视图 + showView 联动 + 分析页色标。
    # 单独记账，不污染「刷题 6 处真机反馈补丁」与 0.8.8 迁移补丁的历史断言。
    tab_undo: list[tuple[str, str]] = []
    if pid == QUIZ:
        for old, new, label in (
            (RECITE_TAB_OLD, RECITE_TAB_NEW, "顶部第 8 个背诵页签"),
            (RECITE_VIEW_OLD, RECITE_VIEW_NEW, "main 内嵌背诵视图"),
            (SHOWVIEW_OLD, SHOWVIEW_NEW, "showView 视图清单与 onView 回调"),
            (AZ_ROW_OLD, AZ_ROW_NEW, "分析页知识卡片原生色标"),
        ):
            n_old = html.count(old)
            check(n_old == 1, f"刷题{label}锚点唯一（实测 {n_old} 处）")
            if n_old == 1:
                html = html.replace(old, new, 1)
                tab_undo.append((new, old))
        check(len(tab_undo) == 4, "刷题 0.8.9 背诵页签补丁共 4 处全部命中")
    styles = PLUGINS["plugins"][pid].get("styles", [])
    for old, new in VERSION_PATCH[pid]:
        check(html.count(old) == 1, f"{pid} 版本串锚点唯一：{old}")
        html = html.replace(old, new, 1)
    check(html.count(RICH_TAG) == 1, f"{pid} 富文本内核脚本锚点唯一")
    html = html.replace(RICH_TAG, NEW_TAGS, 1)
    if REVIEW_TRIAL_CANDIDATE and pid in (QUIZ, VOCAB):
        html = html.replace(NEW_TAGS, NEW_TAGS + REVIEW_TRIAL_TAG, 1)
    if L2_CANDIDATE and pid == HUB:
        check(html.count(HUB_CONSOLE_TAG) == 1, "中枢候选预检脚本插入点唯一")
        html = html.replace(HUB_CONSOLE_TAG, HUB_CONSOLE_TAG + PREFLIGHT_TAG, 1)

    links = "\n".join(UI_LINK % n for n in styles)
    if styles:
        check(html.count("</head>") == 1, f"{pid} </head> 锚点唯一（样式注入点）")
        html = html.replace("</head>", links + "\n</head>", 1)

    view_js = (COMMON / UI_VIEW_JS).read_text(encoding="utf-8")
    nav_js = (COMMON / UI_NAV_JS).read_text(encoding="utf-8")
    scripts = ("<script>\n" + view_js + "\n</script>\n"
               + "<script>\n" + nav_js + "\n</script>\n")
    # 第 6 步：背诵助手的 mn.theme 从未落到 DOM，深色样式不生效。这里只给
    # vocab 追加一段只读桥接脚本（把同一个宿主值同步到 html[data-theme]），
    # 不改业务 assets/index.js 一个字节，也不给另外两个插件增加脚本。
    theme_js = ""
    if pid == VOCAB:
        theme_js = (COMMON / UI_THEME_JS).read_text(encoding="utf-8")
        scripts += "<script>\n" + theme_js + "\n</script>\n"
        theme_code = strip_comments(theme_js)
        check("MutationObserver" not in theme_code,
              f"{pid} 主题桥接脚本不引入 DOM 观察器")
        check(not re.search(r"preventDefault|stopPropagation|innerHTML|localStorage|"
                            r"sessionStorage|fetch\(|XMLHttpRequest|setAttribute\('data-act'",
                            theme_code),
              f"{pid} 主题桥接脚本不触碰事件 / 存储 / 网络 / 业务属性")
        check("setAttribute('data-theme'" in theme_code and "window.mn" in theme_code,
              f"{pid} 主题桥接只把宿主 mn.theme 同步到 data-theme")
    # 0.9.0 阶段 0：安全版 IndexedDB 探针，三插件共用 common/ 里同一份主源码
    # （零身份占位符 → 三插件产物字节一致，登记在 sharedIdenticalModules）。
    # 旧 mn-idb-probe.js 累计约 86MiB 写入、只注入刷题，已停止注入；源码保留
    # 不删，但产物里不得残留。只追加一个 script src，进 tail 后可逐字节还原。
    probe_tag = '<script src="/pkg/mn-idb-safe-probe.js"></script>\n'
    col_fragment = None
    if BODY_GRID_TAG in html and MAIN_ANCHOR in html:
        check(html.count(MAIN_ANCHOR) == 1, f"{pid} 三栏 main 锚点唯一")
        col_fragment = MAIN_ANCHOR + "\n    " + CTX_HTML
        html = html.replace(MAIN_ANCHOR, col_fragment, 1)
        ctx_tail = ""
    else:
        ctx_tail = CTX_HTML + "\n"
    tail = ctx_tail + RESTORE_HTML + "\n" + scripts + probe_tag
    if pid == QUIZ:
        # 图谱皮肤 / 背诵页签样式都随 tail 一起注入 / 摘除，可逆性由下方自证
        tail += GRAPH_SKIN_CSS + RECITE_TAB_CSS
        # 刷题区 UI 升级：只追加一个 script src，顺序与 config/plugins.json
        # 的 links 末项一致；摘除 tail 后逐字节回到 0.7.12 基线。
        tail += '<script src="/pkg/mn-quiz-ui.js"></script>\n'
    check(html.count("</body>") == 1, f"{pid} </body> 锚点唯一（新增节点 / 脚本注入点）")
    html = html.replace("</body>", tail + "</body>", 1)

    # 逐一摘除新增片段，必须逐字节回到基线（业务 HTML / 内联 JS 零改动）
    restored = html.replace(tail, "", 1)
    if col_fragment:
        restored = restored.replace(col_fragment, MAIN_ANCHOR, 1)
    if styles:
        restored = restored.replace(links + "\n", "", 1)
    restored = restored.replace(ADDED_TAGS, "", 1)
    if REVIEW_TRIAL_CANDIDATE and pid in (QUIZ, VOCAB):
        restored = restored.replace(REVIEW_TRIAL_TAG, "", 1)
    if L2_CANDIDATE and pid == HUB:
        restored = restored.replace(PREFLIGHT_TAG, "", 1)
    for old, new in VERSION_PATCH[pid]:
        restored = restored.replace(new, old, 1)
    # 0.8.9 背诵页签补丁最后应用，逆向时最先撤销
    for new, old in reversed(tab_undo):
        restored = restored.replace(new, old, 1)
    # 0.8.8 迁移补丁后于功能补丁应用，逆向时先撤销
    for new, old in reversed(move_undo):
        restored = restored.replace(new, old, 1)
    # 逆向还原本次真机反馈的 6 处功能补丁，验证「补丁之外一个字节都没动」
    for new, old in reversed(feature_undo):
        restored = restored.replace(new, old, 1)
    # 第五阶段：中枢 4 处导出脱敏补丁同样必须可逐字节还原
    for new, old in reversed(privacy_undo):
        restored = restored.replace(new, old, 1)
    check(restored == original,
          f"{pid} 功能补丁可逐字节逆向还原基线（补丁之外业务 HTML / JS 未变）")
    check(re.findall(r'data-act="([^"]+)"', restored) ==
          re.findall(r'data-act="([^"]+)"', original),
          f"{pid} 所有 data-act 入口清单未增删改")
    check(re.findall(r'\bid="([^"]+)"', restored) ==
          re.findall(r'\bid="([^"]+)"', original),
          f"{pid} 所有既有 id 清单未增删改")
    check("data-act" not in CTX_HTML and "data-act" not in RESTORE_HTML,
          f"{pid} 新增节点不带 data-act（不进基线事件委托链）")
    nav_code = strip_comments(nav_js)
    check("MutationObserver" not in nav_code,
          f"{pid} 第二步只读脚本未引入 DOM 观察器（A 零侵入）")
    check(not re.search(r"localStorage|fetch\(|XMLHttpRequest|preventDefault|stopPropagation|innerHTML", nav_code),
          f"{pid} 第二步只读脚本不碰业务能力 / 存储 / 网络 / 事件")
    srcs = re.findall(r'<script[^>]*src="([^"]+)"', html)
    want = PLUGINS["plugins"][pid]["links"]
    check(srcs == want, f"{pid} 脚本顺序与 config/plugins.json 完全一致" +
          ("" if srcs == want else " :: " + str(srcs)))
    return html


def patch_vocab_js(js: bytes) -> bytes:
    t = js.decode("utf-8")
    old, new = '" · 0.2.12"', f'" · {PV[VOCAB]}"'
    check(t.count(old) == 1, "背诵助手页脚版本串锚点唯一")
    return t.replace(old, new, 1).encode("utf-8")


def build_plugin(pid: str, base: dict[str, bytes]) -> dict[str, bytes]:
    prefix = "plugins/" + pid + "/"
    files = {n[len(prefix):]: b for n, b in base.items() if n.startswith(prefix)}
    check(len(files) >= 6, f"基线含 {pid} 插件文件 {len(files)} 个")
    cfg = PLUGINS["plugins"][pid]
    for mod in cfg["modules"]:
        files[mod] = module_source(pid, mod)
        syntax_check(files[mod], f"{pid}-{mod}")
    for excl in cfg["exclusive"]:
        check(excl in files, f"{pid} 独占模块 {excl} 已生成")
    # 0.9.0 阶段 0：旧 90MB 探针停止注入。即便 0.7.12 基线自带该文件，
    # 产物里也必须彻底移除，否则「HTML 不引用」但包里仍可被手动加载。
    files.pop("mn-idb-probe.js", None)
    check("mn-idb-probe.js" not in files,
          pid + " 产物已移除旧 90MB IndexedDB 探针")
    if pid == VOCAB:
        # 0.8.8：0.7.12 基线里带 mn-study-zone.js，迁移后产物必须彻底移除。
        files.pop("mn-study-zone.js", None)
        check("mn-study-zone.js" not in files,
              "背诵助手产物已彻底移除知识点分区模块")
    files["index.html"] = patch_html(files["index.html"].decode("utf-8"), pid).encode("utf-8")
    for sty in cfg.get("styles", []):
        src = COMMON / sty
        check(src.exists(), f"公共样式主源码存在 {sty}")
        files["assets/" + sty] = src.read_bytes()
    blocks = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>",
                        files["index.html"].decode("utf-8"), re.S)
    if pid != VOCAB:
        check(len(blocks) >= 1, f"{pid} 内联主脚本可读")
        if blocks:
            syntax_check(max(blocks, key=len).encode("utf-8"), f"{pid}-inline")
    if pid == VOCAB:
        files["assets/index.js"] = patch_vocab_js(files["assets/index.js"])
    addon = jload(files["mnaddon.json"])
    addon["version"] = PV[pid]
    files["mnaddon.json"] = jdump(addon)
    check(jload(files["mnaddon.json"])["version"] == PV[pid], f"{pid} mnaddon 版本升到 {PV[pid]}")
    return files


def build_meta(base: dict[str, bytes], patched: dict[str, dict[str, bytes]]) -> dict[str, bytes]:
    tpl = jload(base["template.json"])
    man = jload(base["manifest.json"])
    tpl["name"] = TPL_NAME
    tpl["versions"] = {
        "pluginVersion": PV,
        "coreVersion": VERSIONS["coreVersion"],
        "meshProtocolVersion": VERSIONS["meshProtocolVersion"],
        "meshProtocolRevision": VERSIONS["meshProtocolRevision"],
        "schemaVersion": VERSIONS["schemaVersion"],
        "templateVersion": VERSIONS["templateVersion"],
        "compatibility": {
            "coreMustMatchAcrossPlugins": True,
            "protocolMustMatchAcrossPlugins": True,
            "minAppVersion": VERSIONS["minAppVersion"],
            "note": "公共内核与通信协议三插件必须一致；pluginVersion 独立，不参与数据格式判定。",
        },
        "features": FEATURES,
    }
    man["template"]["name"] = TPL_NAME
    for p in man["plugins"]:
        check(p["pluginID"] in PV, "manifest 插件 " + p["pluginID"] + " 在版本配置中")
        p["version"] = PV[p["pluginID"]]
    files: dict[str, bytes] = {
        "template.json": jdump(tpl),
        "manifest.json": jdump(man),      # exportedAt 沿用基线，保证可复现
        "localizations.json": base["localizations.json"],
    }
    for pid in PEERS:
        files["plugins/" + pid + "/mnaddon.json"] = patched[pid]["mnaddon.json"]
    return files


def engineering_files() -> dict[str, bytes]:
    out: dict[str, bytes] = {"engineering/build.py": (ROOT / "build.py").read_bytes()}
    for f in sorted(CONFIG.glob("*.json")):
        out["engineering/config/" + f.name] = f.read_bytes()
    for f in sorted(COMMON.glob("*.js")):
        out["engineering/common/" + f.name] = f.read_bytes()
    for f in sorted(COMMON.glob("*.css")):
        out["engineering/common/" + f.name] = f.read_bytes()
    out["engineering/tools/check.py"] = (TOOLS / "check.py").read_bytes()
    out["engineering/tools/bump-version.py"] = (TOOLS / "bump-version.py").read_bytes()
    for name in ("mn-backup-trial.js", "mn-migration-preflight.js", "ipad-backup-trial-panel.js",
                 "mn-native-association-plan.js"):
        out["engineering/tools/" + name] = (TOOLS / name).read_bytes()
    for f in sorted(TESTS.glob("*.js")):
        out["engineering/tests/" + f.name] = f.read_bytes()
    for f in sorted(DOCS080.glob("*.md")):
        out["engineering/docs/0.8.0/" + f.name] = f.read_bytes()
    # 用稳定的工程说明，不用项目根 README（README 含交付包哈希，会形成自指导致模板字节抖动）
    if (ROOT / "ENGINEERING.md").exists():
        out["engineering/README.md"] = (ROOT / "ENGINEERING.md").read_bytes()
    return out


def old_engineering(tpl: Path) -> dict[str, bytes]:
    """从上一版一体化模板取回随包交付的工程输入，作为「输入是否变化」的基线。

    不额外引入状态文件：0.8.0 起交付包自带自己的构建输入，天然可自证。
    """
    if not tpl.exists():
        return {}
    try:
        with zipfile.ZipFile(tpl) as z:
            return {n: z.read(n) for n in z.namelist()
                    if n.startswith("engineering/") and not n.endswith("/")}
    except (zipfile.BadZipFile, OSError):
        return {}


# --------------------------------------------------------------------------
def run_tests() -> None:
    for t in TEST_SUITES:
        r = subprocess.run([NODE, str(TESTS / (t + ".test.js"))], capture_output=True, text=True)
        last = (r.stdout.strip().splitlines() or ["(无输出)"])[-1]
        print(f"  → {t}.test.js: {last}")
        if r.returncode != 0:
            print(r.stdout[-1800:], r.stderr[-600:])
        check(r.returncode == 0, t + ".test.js 全部断言通过")


def artifact_smoke(tpl_path: Path) -> None:
    tmp = Path(tempfile.mkdtemp(prefix="mn080-artifact-"))
    try:
        with zipfile.ZipFile(tpl_path) as z:
            z.extractall(tmp)
        r = subprocess.run([NODE, str(TESTS / "artifact-080.js"), str(tmp)],
                           capture_output=True, text=True)
        print(r.stdout[-2400:])
        if r.returncode != 0:
            print(r.stderr[-800:])
        check(r.returncode == 0, "产物级 VM 冒烟全部通过")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> int:
    print("=== MN Mesh 0.8.0 统一构建（阶段二数据安全 / 阶段三 Star-Relay） ===")
    print("1/8 单测")
    run_tests()

    print("2/8 配置一致性")
    check(set(PV) == set(PEERS), "pluginVersion 覆盖且仅覆盖三个插件")
    # 每交付一版必须升号（用户 2026-11-15 规则）：文件名里的版本串必须与
    # config/versions.json 完全一致，防止改了配置却忘了改输出文件名。
    check(f"-{VERSIONS['templateVersion']}-" in OUT_TPL,
          "一体化模板文件名版本串与 templateVersion 一致")
    for pid in PEERS:
        check(f"-{PV[pid]}-" in OUT_ADDONS[pid],
              f"{pid} 插件包文件名版本串与 pluginVersion 一致")
    check((ROOT / "tools" / "bump-version.py").exists(),
          "版本递增唯一入口 tools/bump-version.py 随工程交付")
    check(set(PLUGINS["plugins"]) == set(PEERS), "plugins.json 覆盖且仅覆盖三个插件")
    check(PLUGINS["relay"] == HUB, "星型中继节点仍为学习中枢")
    check(all(FEATURES[k] is True for k in
              ["relayAck", "relayRetry", "relayIdempotency",
               "relayOfflineRecovery", "relayScanOptimization",
               "nativeAddonContract"]),
          "第三阶段五项能力与真机 addon 契约修复已声明落地（与实现一致）")
    check(all(FEATURES[k] is True for k in
              ["aiWriteVerification", "aiStatsSeparation"]),
          "第四阶段 AI 写入验证与统计分离已声明落地（与实现一致）")
    check(all(FEATURES[k] is True for k in
              ["storageQuota", "privacyBoundary"]),
          "第五阶段容量管理与隐私边界已声明落地（与实现一致）")
    check(all(FEATURES[k] is False for k in
              ["schemaMigration",
               "uiDesignSystem", "i18nComplete", "docsCenterSync"]),
          "第六 / 七阶段剩余能力明确标为未落地，不冒充已实现")
    # 第二阶段：业务对象 schema / 迁移 / 恢复引擎的装配与零侵入硬约束
    OBJ_MOD = "mn-object-schema.js"
    check((COMMON / OBJ_MOD).exists(), "第二阶段业务对象数据安全主源码存在")
    check((COMMON / "mn-store.js").exists() and
          "mn-store.js" in PLUGINS["sharedIdenticalModules"],
          "阶段 1 MNStore 主源码存在且登记为三插件字节一致模块")
    for _pid in PEERS:
        _cfg = PLUGINS["plugins"][_pid]
        check("mn-store.js" in _cfg["modules"] and
              "/pkg/mn-store.js" in _cfg["links"],
              _pid + " 模块与脚本清单均登记 MNStore")
        check("/pkg/mn-store.js" in _cfg["links"] and
              _cfg["links"].index("/pkg/mn-store.js") <
              _cfg["links"].index("/pkg/mn-mesh-bus.js"),
              _pid + " MNStore 加载顺序固定在总线之前")
        check(_cfg["links"].index("/pkg/mn-store.js") ==
              _cfg["links"].index("/pkg/mn-data-boundary.js") + 1,
              _pid + " MNStore 紧随数据边界层加载")
        if L2_CANDIDATE:
            start = _cfg["links"].index("/pkg/mn-store.js")
            expected_after_store = ["/pkg/" + BRIDGE_MODULE]
            if REVIEW_TRIAL_CANDIDATE and _pid in (QUIZ, VOCAB):
                expected_after_store.append("/pkg/mn-review-trial-store.js")
            expected_after_store.append("/pkg/mn-mesh-bus.js")
            check(_cfg["modules"].count(BRIDGE_MODULE) == 1 and
                  _cfg["links"][start + 1:start + 1 + len(expected_after_store)] == expected_after_store,
                  _pid + " L2 候选 Bridge 严格位于 MNStore 与 Star-Relay 之间")
    check(OBJ_MOD in PLUGINS["sharedIdenticalModules"],
          "业务对象引擎登记为三插件字节一致的共享主源码")
    for p in PEERS:
        cfg = PLUGINS["plugins"][p]
        check(cfg["modules"].count(OBJ_MOD) == 1 and
              cfg["links"].count("/pkg/" + OBJ_MOD) == 1,
              f"{p} 业务对象模块与脚本引用各登记一次")
        check(cfg["links"].index("/pkg/" + OBJ_MOD) ==
              cfg["links"].index("/pkg/mn-schema.js") + 1,
              f"{p} 业务对象层加载在数据内核之后、业务脚本之前")
    obj_src = (COMMON / OBJ_MOD).read_text(encoding="utf-8")
    obj_code = strip_comments(obj_src)
    check(not re.search(r"https?://|fetch\(|XMLHttpRequest|document\.|MutationObserver|"
                        r"addEventListener|preventDefault|stopPropagation", obj_code),
          "业务对象引擎不碰网络 / DOM / 事件（纯存储层）")
    check(not re.search(r"\b(debugger|console\.log\()", obj_code),
          "业务对象引擎无遗留调试代码")
    check(all(x in obj_src for x in
              ["function readSafe", "function assessImport", "function recover",
               "function apply", "function backup", "function verifyBackup"]),
          "业务对象引擎含读取端校验 / 覆盖评估 / 恢复 / 迁移 / 备份 / 独立回读")
    check(len(re.findall(r"key: '", obj_src)) >= 15,
          "业务对象注册表覆盖 15 类业务对象（含插件自有键与墓碑）")
    check("readSafe" in (COMMON / "mn-study-enhance.js").read_text(encoding="utf-8") and
          "assessImport" in (COMMON / "mn-cloud-sync.js").read_text(encoding="utf-8"),
          "读取端与导入端已接入业务对象数据安全层")
    check(BASE_TPL.exists(), f"唯一基准存在：{BASE_TPL.name}")
    check(len(DOCS.get("groups", [])) >= 5 and len(DOCS.get("changelog", [])) >= 50,
          "文档中心构建期数据完整（章节与开发日志）")
    check(len(SETS) >= 30 and "--accent" in ZONE_CSS,
          "学习集快照与知识点分区样式可读")
    # 第六阶段第 1–7 步：每步先原型 + 截图，再把同一份 CSS 注册进产物
    check(all("styles" in PLUGINS["plugins"][p] for p in PEERS),
          "三插件公共样式清单已在 config/plugins.json 登记")
    check(PLUGINS["plugins"][HUB]["styles"] ==
          ["mn-ui-tokens.css", "mn-ui-home.css", UI_NAV_CSS,
           "mn-ui-data.css", "mn-ui-docs.css", "mn-ui-shell.css"],
          "中枢 styles = 第 1 / 2 步 + 第 3 步数据中心 + 第 4 步文档资料库 + 第 7 步收尾")
    check(PLUGINS["plugins"][QUIZ]["styles"] ==
          ["mn-ui-tokens.css", UI_NAV_CSS, "mn-ui-quiz.css", "mn-ui-shell.css",
           "mn-quiz-ui.css"],
          "刷题 styles = 第 1 / 2 步 + 第 5 步刷题 + 第 7 步收尾 + 刷题区 UI 升级")
    check(PLUGINS["plugins"][VOCAB]["styles"] ==
          ["mn-ui-tokens.css", UI_NAV_CSS, "mn-ui-vocab.css", "mn-ui-shell.css"],
          "背诵 styles = 第 1 / 2 步 + 第 6 步背诵 + 第 7 步收尾")
    check(FEATURES["uiDesignSystem"] is False,
          "真机验收未完整通过，uiDesignSystem 必须保持 false（不虚报）")
    for sty in ["mn-ui-tokens.css", "mn-ui-home.css", UI_NAV_CSS,
                "mn-ui-data.css", "mn-ui-docs.css", "mn-ui-quiz.css",
                "mn-ui-vocab.css", "mn-ui-shell.css", "mn-quiz-ui.css"]:
        check((COMMON / sty).exists(), f"视觉样式主源码存在 {sty}")
    check((COMMON / UI_VIEW_JS).exists() and (COMMON / UI_NAV_JS).exists()
          and (COMMON / UI_THEME_JS).exists(),
          "三段只读脚本主源码存在（作用域 / 导航右栏 / 背诵主题桥接）")
    for sty in ["mn-ui-data.css", "mn-ui-docs.css", "mn-ui-quiz.css",
                "mn-ui-vocab.css", "mn-ui-shell.css"]:
        plain = strip_comments((COMMON / sty).read_text(encoding="utf-8"))
        check(not re.findall(r"#[0-9a-fA-F]{3,8}\b|rgba?\(", plain),
              f"第 3–7 步样式 {sty} 无硬编码颜色")
        check(not any(re.search(r"(?m)^\s*" + p + r"\s*:", plain) for p in
                      ["display", "position", "overflow", "pointer-events", "visibility",
                       "z-index", "content", "width", "height", "grid-template-columns"]),
              f"第 3–7 步样式 {sty} 不改任何功能性属性")
    check("MutationObserver" not in (COMMON / UI_NAV_JS).read_text(encoding="utf-8"),
          "第二步脚本遵循 A 零侵入，不引入 DOM 观察器")
    outputs = [OUT_TPL, *OUT_ADDONS.values()]
    out_names = {Path(n).name for n in outputs}
    old_hashes = {p.name: sha(p) for p in RELEASE.iterdir()
                  if p.is_file() and p.suffix in (".mnaddon", ".mntemplate")
                  and p.name not in out_names}
    prior = {n: sha(ROOT / n) for n in outputs if (ROOT / n).exists()}
    old_eng = old_engineering(OUT_TPL_PATH)

    print("3/8 读取 0.7.12 基线（唯一基准）")
    base = unzip(BASE_TPL)
    check(len(base) >= 30, f"基线模板含 {len(base)} 个文件")

    print("4/8 由 common/ 主源码生成三个插件")
    patched: dict[str, dict[str, bytes]] = {}
    for pid in PEERS:
        patched[pid] = build_plugin(pid, base)
        for mod in PLUGINS["plugins"][pid]["modules"]:
            check(mod in patched[pid], f"{pid}/{mod} 已由主源码生成")
        bus_src = patched[pid]["mn-mesh-bus.js"].decode("utf-8")
        check("function writeAck" in bus_src and "function backoff" in bus_src and
              "function scanGroups" in bus_src,
              f"{pid} 产物内 ACK / 退避 / 分组扫描实现已注入")
        merged_mods = b"".join(patched[pid][m] for m in PLUGINS["plugins"][pid]["modules"])
        check(re.search(rb"__SELF_|__ROLE__|__PEERS__|__MERGED_DOCS__|__ZONE_THEME_CSS__|__STUDY_SETS__",
                        merged_mods) is None, f"{pid} 所有产物模块无未替换占位符")
    for mod in PLUGINS["sharedIdenticalModules"]:
        present = [pid for pid in PEERS if mod in PLUGINS["plugins"][pid]["modules"]]
        if len(present) > 1:
            ref = patched[present[0]][mod]
            for pid in present[1:]:
                check(patched[pid][mod] == ref, f"共享模块 {mod} 在 {present[0]} / {pid} 字节一致")

    print("5/8 生成三个独立插件包")
    for pid in PEERS:
        zipout(OUT_ADDON_PATHS[pid], patched[pid])

    print("6/8 生成一体化模板（含工程文件）")
    tpl_files = build_meta(base, patched)
    for pid in PEERS:
        for n, b in patched[pid].items():
            tpl_files["plugins/" + pid + "/" + n] = b
    eng = engineering_files()
    tpl_files.update(eng)
    tpl_path = OUT_TPL_PATH
    zipout(tpl_path, tpl_files)

    print("7/8 交叉校验 + 自动化检查器")
    with zipfile.ZipFile(tpl_path) as z:
        for pid in PEERS:
            for n, b in patched[pid].items():
                check(z.read("plugins/" + pid + "/" + n) == b,
                      f"模板内 {pid}/{n} 与独立包字节一致")
        tt = jload(z.read("template.json"))
        mm = jload(z.read("manifest.json"))
        check(tt["id"] == "u-study-hub-core" and mm["template"]["id"] == tt["id"],
              "沿用同一场景模板身份（升级而非新建）")
        check(tt["hub"]["protocol"] in (1, 2) and
              all(tt["pluginConfigs"][p]["mesh"]["protocol"] == VERSIONS["meshProtocolVersion"]
                  for p in PEERS),
              "hub.protocol 与 mesh.protocol 各自显式声明、未混用")
        check(len(eng) >= 20, f"engineering/ 随包交付 {len(eng)} 份工程文件")
        check(any(n.endswith("build.py") for n in eng) and
              any(n.endswith("check.py") for n in eng), "工程文件含构建器与检查器")
        check(all(z.read(n) == eng[n] for n in eng),
              "模板内 engineering/ 与本次工程输入逐字节一致")
        hh = z.read("plugins/" + HUB + "/index.html").decode("utf-8")
        check(f"var HUB_VER = '{PV[HUB]}';" in hh, f"中枢内嵌版本串同步 {PV[HUB]}")
        view_src = (COMMON / UI_VIEW_JS).read_text(encoding="utf-8")
        nav_src = (COMMON / UI_NAV_JS).read_text(encoding="utf-8")
        for pid in PEERS:
            h = z.read("plugins/" + pid + "/index.html").decode("utf-8")
            styles = PLUGINS["plugins"][pid]["styles"]
            check(h.count('<link rel="stylesheet" href="assets/') == len(styles),
                  f"{pid} 注入 {len(styles)} 张公共样式表（config/plugins.json 驱动）")
            for sty in styles:
                src = (COMMON / sty).read_bytes()
                check(z.read("plugins/" + pid + "/assets/" + sty) == src,
                      f"{pid} 产物 {sty} 与 common/ 主源码逐字节一致")
                check(z.read("engineering/common/" + sty) == src,
                      f"随包工程 {sty} 与 common/ 主源码逐字节一致")
            check(view_src in h and nav_src in h,
                  f"{pid} 两段只读脚本与 common/ 主源码逐字节一致")
            check(h.count("id=\"mn-ctx\"") == 1 and "data-mn-toggle" in h,
                  f"{pid} 右栏与恢复入口为新增节点，只出现一次")
            check("data-act" not in CTX_HTML and CTX_HTML in h,
                  f"{pid} 右栏新增节点不带 data-act，不进业务事件委托链")
        check(MAIN_ANCHOR + "\n    " + CTX_HTML in hh,
              "中枢右栏作为第三列追加在 .body-grid 内（不移动任何既有按钮）")
        check("setAttribute('data-mn-view'" in hh and "setAttribute('data-mn-layout'" in hh,
              "只读脚本只维护视觉作用域 / 布局标记，不改业务内容")
        for pid in (QUIZ, VOCAB):
            oh = z.read("plugins/" + pid + "/index.html").decode("utf-8")
            check(BODY_GRID_TAG not in oh and "data-mn-layout" in oh,
                  f"{pid} 无三栏 DOM，由脚本标记抽屉模式（不改既有布局）")
            check("'data-mn-ctx', 'off'" in nav_src,
                  "抽屉模式默认关闭，右栏不自动出现在两个子插件上")
        qh = z.read("plugins/" + QUIZ + "/index.html").decode("utf-8")
        check(f"var ADDON_VER = '{PV[QUIZ]}';" in qh, f"刷题内嵌版本串同步 {PV[QUIZ]}")
        # 真机反馈修复：产物侧复核六项改动确实落进最终包
        check("0.9.36 · 图谱参考脑图" not in qh and KPG_HINT_PLACEHOLDER in qh,
              "刷题产物已移除图谱提示词（保留唯一可逆占位）")
        check("当前无可显示的上下文信息" not in qh and
              "只读镜像当前 DOM；未读取 localStorage" not in qh and
              "var EMPTY = '暂无内容'" in qh,
              "刷题产物右栏与只读脚本都不再输出开发期说明")
        check('<style data-mn-skin="graph">' in qh and "kpg-cap-lab" in qh and
              '<rect class="kpg-cap"' in qh and "kpg-dot\"" not in qh,
              "刷题图谱已换成原生关系网络胶囊节点皮肤")
        check(qh.count('<script src="/pkg/mn-card-color.js"></script>') == 1 and
              "MNCardColor.read" in qh and "cardColor" in qh and
              "mind-card-dot" in qh,
              "刷题图谱三条数据链路 + 脑图行接入 MN 原生卡片颜色")
        # 0.8.8：知识点分区已迁到刷题产物，以下校验读 QUIZ 路径
        vz = z.read("plugins/" + QUIZ + "/mn-study-zone.js").decode("utf-8")
        check("items.length > 600" not in vz and "items.length < 700" not in vz and
              "storeCatalog(" in vz and "ctx.saveCatalog(cat)" in vz,
              "刷题产物不再硬截断知识点，全量目录走分片落盘")
        check("z-recite-title" in vz and "卡片原文 · 《" in vz and
              "mn-card-dot" in vz and "cardColor" in vz,
              "刷题背诵全文产物带标题，知识点列表 / 卡片带原生卡片颜色")
        check("QUIZ_ID = 'com.allen.quiz'" in vz and
              "function quizHost()" in vz and "var S = {" in vz and "open: false" in vz,
              "知识点分区带刷题宿主分支，默认收起不抢占刷题界面")
        qzh = z.read("plugins/" + QUIZ + "/index.html").decode("utf-8")
        vh = z.read("plugins/" + VOCAB + "/index.html").decode("utf-8")
        check(ZONE_TAG in qzh and ZONE_TAG not in vh,
              "分区脚本只在刷题 HTML，背诵助手 HTML 已移除")
        check(qzh.index(ZONE_TAG) < qzh.index(ENH_TAG),
              "刷题分区脚本排在增强层之前（boot 时可见 window.MNZone）")
        # 0.9.0 阶段 0：安全探针三插件各注入一次；旧 90MB 探针彻底停止注入
        hh = z.read("plugins/" + HUB + "/index.html").decode("utf-8")
        safe_tag = '<script src="/pkg/mn-idb-safe-probe.js"></script>'
        check(qzh.count(safe_tag) == 1 and vh.count(safe_tag) == 1 and
              hh.count(safe_tag) == 1,
              "阶段 0 安全探针在三插件 HTML 各注入一次")
        check("mn-idb-probe.js" not in qzh and "mn-idb-probe.js" not in vh and
              "mn-idb-probe.js" not in hh,
              "旧 90MB 探针已从三插件 HTML 全部摘除")
        # 0.9.0 阶段 1：MNStore API 层三插件统一注入，产物与唯一主源码逐字节一致。
        # 只提供能力、不接业务：本阶段任何业务脚本都不得调用 MNStore。
        store_tag = '<script src="/pkg/mn-store.js"></script>'
        bus_tag = '<script src="/pkg/mn-mesh-bus.js"></script>'
        store_src = (COMMON / "mn-store.js").read_bytes()
        store_code = store_src.decode("utf-8")
        check("mnhub.study.v1" in store_code and "VERSION_BLOCKED" in store_code and
              "mn-store-migrate.js" in store_code,
              "MNStore 主源码含独立数据库名、阻塞错误码与迁移边界声明")
        for _pid, _html in ((HUB, hh), (QUIZ, qzh), (VOCAB, vh)):
            check(_html.count(store_tag) == 1,
                  _pid + " HTML 只注入一次 MNStore 脚本")
            check(bus_tag in _html and _html.index(store_tag) < _html.index(bus_tag),
                  _pid + " MNStore 在总线之前加载（基础设施层顺序）")
            check(z.read("plugins/" + _pid + "/mn-store.js") == store_src,
                  _pid + " 产物内 MNStore 与 common/ 主源码逐字节一致")
            if L2_CANDIDATE:
                check(z.read("plugins/" + _pid + "/" + BRIDGE_MODULE) == (COMMON / BRIDGE_MODULE).read_bytes(),
                      _pid + " L2 候选 Bridge 与主源码逐字节一致")
        for _pid in PEERS:
            _biz = z.read("plugins/" + _pid + "/mn-study-enhance.js").decode("utf-8")
            check("MNStore." not in _biz,
                  _pid + " 阶段 1 业务增强层未调用 MNStore（只交付 API，不接业务）")
        names = z.namelist()
        for _p in PEERS:
            check("plugins/" + _p + "/mn-idb-safe-probe.js" in names,
                  _p + " 产物含安全探针模块")
            check("plugins/" + _p + "/mn-idb-probe.js" not in names,
                  _p + " 产物不含旧探针模块")
        check("plugins/" + QUIZ + "/mn-study-zone.js" in names and
              "plugins/" + VOCAB + "/mn-study-zone.js" not in names,
              "分区模块文件只在刷题插件包，背诵助手包内无残留")
        # 0.8.9：顶部第 8 个原生页签 + main 内嵌视图 + 四处着色的产物级复核
        check('data-view="recite"' in qzh and '>背诵</div>' in qzh and
              'id="view-recite"' in qzh and 'id="mnz-slot"' in qzh,
              "刷题产物含顶部「背诵」原生页签与 main 内嵌容器")
        check("'recite'].forEach" in qzh and "MNZone.inst.onView(name)" in qzh,
              "showView 视图清单含 recite，并回调分区 onView 同步显隐")
        check('data-mn-skin="recite-tab"' in qzh and "az-card-dot" in qzh and
              "MNCardColor.swatch" in qzh,
              "背诵页签样式与分析页知识卡片原生色标一并注入")
        check("EMBED_CSS" in vz and "mnz-slot" in vz and
              "function onView(" in vz and "MNZone.inst = api" in vz,
              "刷题分区产物支持内嵌视图与 showView 回调")
        qej = z.read("plugins/" + QUIZ + "/mn-study-enhance.js").decode("utf-8")
        check('data-act="recite"' not in qej and "📖 背诵知识点" not in qej and
              '顶部「背诵」页签' in qej,
              "刷题左下角不再叠悬浮 chip，入口已上移到顶部原生页签")
        check("'colorIndex'" in z.read("plugins/" + QUIZ + "/mn-study-enhance.js").decode("utf-8"),
              "索引化落盘保留 colorIndex，读回的目录仍可渲染原生色标")
        vj = z.read("plugins/" + VOCAB + "/assets/index.js").decode("utf-8")
        check(f'" · {PV[VOCAB]}"' in vj, f"背诵助手页脚版本串同步 {PV[VOCAB]}")
        for pid in PEERS:
            h = z.read("plugins/" + pid + "/index.html").decode("utf-8")
            check(h.count('<script src="/pkg/mn-api.js"></script>') == 1 and
                  h.count('<script src="/pkg/mn-schema.js"></script>') == 1 and
                  h.count('<script src="/pkg/mn-object-schema.js"></script>') == 1 and
                  h.count('<script src="/pkg/mn-card-color.js"></script>') == 1,
                  f"{pid} 已加载统一 API 层、数据内核、对象安全层与原生卡片颜色层")
            check(z.read("plugins/" + pid + "/mn-card-color.js") ==
                  (COMMON / "mn-card-color.js").read_bytes(),
                  f"{pid} 原生卡片颜色模块与 common/ 主源码逐字节一致")
            check(z.read("plugins/" + pid + "/" + OBJ_MOD) ==
                  (COMMON / OBJ_MOD).read_bytes(),
                  f"{pid} 产物内业务对象引擎与主源码逐字节一致")
    r = subprocess.run([sys.executable, str(TOOLS / "check.py"), "--project", str(tpl_path)],
                       capture_output=True, text=True)
    print(r.stdout[-2600:])
    if r.returncode != 0:
        print(r.stderr[-600:])
    check(r.returncode == 0, "tools/check.py 工程树 + 产物全项通过")

    print("8/8 产物级 VM 冒烟 / 幂等")
    artifact_smoke(tpl_path)
    for name, before in old_hashes.items():
        check(sha(RELEASE / name) == before, f"历史产物 {name} 字节未改动")

    # 真正的幂等性：同一份输入在本次构建内连续打包两次，字节必须完全一致。
    # 这只验证 ZIP 固定时间戳 / exportedAt / 条目排序，与上一版产物长什么样无关。
    with tempfile.TemporaryDirectory(prefix="mn080-idem-") as td:
        d = Path(td)
        again = d / "again.mntemplate"
        zipout(again, tpl_files)
        check(sha(again) == sha(tpl_path), "同输入二次生成一体化模板字节一致（可复现构建）")
        for pid in PEERS:
            again_a = d / (pid + ".mnaddon")
            zipout(again_a, patched[pid])
            check(sha(again_a) == sha(OUT_ADDON_PATHS[pid]),
                  f"同输入二次生成 {pid} 插件包字节一致（可复现构建）")

    # 与「上一版产物」的比对只有在工程输入未变化时才构成幂等断言。
    # common/ 或工程文档一旦变化，输出本就应该变化；此时只重建基线，不误报失败。
    if not old_eng:
        print(f"  INFO 首次生成 {VERSIONS['templateVersion']} 产物，尚无上一版工程基线")
    elif old_eng == eng:
        for name, before in prior.items():
            check(sha(ROOT / name) == before,
                  f"输入未变时重跑幂等 {Path(name).name} 字节一致")
    else:
        changed = sorted((set(old_eng) ^ set(eng)) |
                         {k for k in set(old_eng) & set(eng) if old_eng[k] != eng[k]})
        print(f"  INFO 工程输入较上一版变化 {len(changed)} 项，重新建立基线（不判为幂等失败）：")
        for c in changed[:12]:
            print("       - " + c)
        if len(changed) > 12:
            print(f"       ... 另有 {len(changed) - 12} 项")

    print("\n===== 校验汇总 =====")
    print(f"断言 {len(notes) + len(errors)} 项，失败 {len(errors)} 项")
    if errors:
        for e in errors:
            print("  - " + e)
        return 1
    print("\n===== 产出 =====")
    for n in [OUT_TPL] + [OUT_ADDONS[p] for p in PEERS]:
        print(f"  {Path(n).name}  {(ROOT / n).stat().st_size:,} bytes  {sha(ROOT / n)[:16]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
