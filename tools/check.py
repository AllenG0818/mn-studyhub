#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""MN Mesh 0.8.0 自动化工程检查器（独立可运行）。

用法：
    python3 tools/check.py                       # 检查 config/build.json 指定的模板
    python3 tools/check.py <path.mntemplate>     # 检查指定模板
    python3 tools/check.py --project             # 检查工程源码树（common/config/tools/tests）

检查项（对应任务书 §26）：
  文件结构 / 代码 / 公共模块一致性 / 插件 ID / 五类版本 / 引用路径 / 数据结构版本 /
  通信协议版本 / 关键错误处理 / 调试代码 / 数据能力（导入导出迁移冲突删除校验容量）。

发现问题即返回非零退出码并逐条打印，不自动忽略。
"""
from __future__ import annotations

import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NODE = "node"
DEFAULT_TPL = ROOT / json.loads((ROOT / "config" / "build.json").read_bytes())["output"]["template"]
# 升号后默认检查目标自动跟随 config/build.json，不再写死文件名。

passed: list[str] = []
failed: list[str] = []


def ok(cond: bool, msg: str) -> None:
    (passed if cond else failed).append(msg)
    if not cond:
        print("  FAIL  " + msg)


def jload(b) -> dict:
    return json.loads(b.decode("utf-8") if isinstance(b, bytes) else b)


def unzip(path: Path) -> dict[str, bytes]:
    with zipfile.ZipFile(path) as z:
        return {n: z.read(n) for n in z.namelist() if not n.endswith("/")}


def load_config() -> tuple[dict, dict]:
    versions = jload((ROOT / "config" / "versions.json").read_bytes())
    plugins = jload((ROOT / "config" / "plugins.json").read_bytes())
    return versions, plugins


# --------------------------------------------------------------------------
# 1. 文件结构
# --------------------------------------------------------------------------
def check_structure(files: dict[str, bytes], versions: dict, plugins: dict) -> None:
    for n in ["template.json", "manifest.json", "localizations.json"]:
        ok(n in files, f"模板根包含 {n}")
    pids = list(plugins["plugins"].keys())
    for pid in pids:
        base = "plugins/" + pid + "/"
        for n in ["index.html", "mnaddon.json", "icon.png"]:
            ok(base + n in files, f"{pid} 包含 {n}")
        for mod in plugins["plugins"][pid]["modules"]:
            ok(base + mod in files, f"{pid} 模块 {mod} 已生成")
        for excl in plugins["plugins"][pid]["exclusive"]:
            ok(base + excl in files, f"{pid} 独占模块 {excl} 存在")
    # 独占模块不得出现在其他插件
    all_excl = set()
    for p in plugins["plugins"].values():
        all_excl.update(p["exclusive"])
    for pid in pids:
        mine = set(plugins["plugins"][pid]["exclusive"])
        for e in all_excl - mine:
            ok("plugins/" + pid + "/" + e not in files, f"{pid} 不含他插件独占模块 {e}")

    for n in ["template.json", "manifest.json", "localizations.json"]:
        if n in files:
            try:
                jload(files[n]); ok(True, f"{n} 是合法 JSON")
            except Exception as e:
                ok(False, f"{n} 是合法 JSON :: {e}")

    # 构建脚本作为正式工程文件随包交付
    eng = [n for n in files if n.startswith("engineering/")]
    ok(len(eng) >= 4, "模板内含 engineering/ 工程文件（构建脚本/配置/主源码/检查器）")
    ok(any(n.endswith("build.py") for n in eng), "engineering/ 内含正式构建脚本 build.py")
    ok(any(n.endswith("check.py") for n in eng), "engineering/ 内含自动化检查脚本 check.py")
    ok(any(n.endswith("versions.json") for n in eng), "engineering/ 内含统一版本配置")


# --------------------------------------------------------------------------
# 2. 插件 ID / 五类版本 / 配置一致性
# --------------------------------------------------------------------------
def check_identity(files: dict[str, bytes], versions: dict, plugins: dict) -> None:
    man = jload(files["manifest.json"])
    tpl = jload(files["template.json"])
    pids = list(plugins["plugins"].keys())

    ok(man["template"]["id"] == tpl["id"], "manifest.template.id 与 template.json.id 一致")
    ok(tpl["id"] == "u-study-hub-core", "沿用同一场景模板身份（升级而非新建）")
    ok(man["appVersion"] >= versions["minAppVersion"], "manifest.appVersion 满足最低 App 版本")

    listed = {p["pluginID"]: p for p in man["plugins"]}
    ok(set(listed) == set(pids), "manifest 插件清单与 config/plugins.json 完全一致")
    for pid in pids:
        want = versions["pluginVersion"][pid]
        ok(listed.get(pid, {}).get("version") == want, f"manifest {pid} 版本 = {want}")
        addon = jload(files["plugins/" + pid + "/mnaddon.json"])
        ok(addon["addonid"] == pid, f"mnaddon.json {pid} addonid 匹配")
        ok(addon["version"] == want, f"mnaddon.json {pid} 版本 = {want}")
        ok(addon["panel"] == "index.html", f"mnaddon.json {pid} panel 指向 index.html")
        cfg = tpl["pluginConfigs"].get(pid, {})
        ok(bool(cfg), f"template.pluginConfigs 含 {pid}")

    # 五类版本必须齐全且互不混用
    need = ["pluginVersion", "coreVersion", "meshProtocolVersion", "schemaVersion", "templateVersion"]
    for k in need:
        ok(k in versions, f"config/versions.json 含独立字段 {k}")
    vseg = tpl.get("versions", {})
    for k in ["coreVersion", "meshProtocolVersion", "meshProtocolRevision", "schemaVersion", "templateVersion"]:
        ok(vseg.get(k) == versions[k], f"template.versions.{k} 与统一配置一致")
    ok(vseg.get("pluginVersion") == versions["pluginVersion"], "template.versions.pluginVersion 与统一配置一致")
    ok(isinstance(versions["pluginVersion"], dict) and len(versions["pluginVersion"]) == 3,
       "pluginVersion 为三插件独立字典，未被压成单一版本")
    ok(vseg.get("compatibility", {}).get("coreMustMatchAcrossPlugins") is True,
       "模板声明公共内核版本三插件必须一致")
    ok(vseg.get("compatibility", {}).get("protocolMustMatchAcrossPlugins") is True,
       "模板声明通信协议版本三插件必须一致")
    # 能力声明必须与工程配置逐项一致：计划中的能力不得在产物里被写成已实现
    declared = jload((ROOT / "config" / "build.json").read_bytes()).get("features", {})
    actual = vseg.get("features", {})
    ok(actual == declared, "模板能力声明与 config/build.json 逐项一致")
    ok(bool(actual) and all(isinstance(v, bool) for v in actual.values()),
       "能力声明为非空布尔字典（false = 本阶段未落地）")

    # 协议 / 内核 / schema 一致性
    for pid in pids:
        mesh = tpl["pluginConfigs"][pid]["mesh"]
        ok(mesh["protocol"] == versions["meshProtocolVersion"], f"{pid} mesh.protocol 与协议版本一致")
        ok(tpl["hub"]["protocol"] in (1, 2), "hub.protocol 仍显式声明（不与 mesh.protocol 混用）")


# --------------------------------------------------------------------------
# 3. 引用路径 / 脚本标签 / 加载顺序
# --------------------------------------------------------------------------
def check_references(files: dict[str, bytes], versions: dict, plugins: dict) -> None:
    for pid, cfg in plugins["plugins"].items():
        base = "plugins/" + pid + "/"
        html = files[base + "index.html"].decode("utf-8")
        srcs = re.findall(r'<script[^>]*src="([^"]+)"', html)
        links = cfg["links"]
        ok(srcs == links, f"{pid} 脚本加载顺序与 config/plugins.json 完全一致")
        for s in srcs:
            if s.startswith("/pkg/"):
                target = base + s[len("/pkg/"):]
                ok(target in files, f"{pid} 引用 {s} 存在对应文件")
        for href in re.findall(r'<link[^>]*href="([^"]+)"', html):
            if href.startswith("/pkg/"):
                ok(base + href[len("/pkg/"):] in files, f"{pid} 样式引用 {href} 存在")
        ok(len(set(srcs)) == len(srcs), f"{pid} 无重复脚本引用")
        # 新 P0 模块必须在依赖它们之前加载（统一 API 层 / 数据内核 早于总线）
        if "/pkg/mn-store.js" in srcs and "/pkg/mn-mesh-bus.js" in srcs:
            ok(srcs.index("/pkg/mn-store.js") < srcs.index("/pkg/mn-mesh-bus.js"),
               f"{pid} 阶段 1 MNStore API 层在总线之前加载")
        api_tags = [s for s in srcs if s.endswith("/mn-api.js")]
        if api_tags and "/pkg/mn-mesh-bus.js" in srcs:
            ok(srcs.index(api_tags[0]) < srcs.index("/pkg/mn-mesh-bus.js"),
               f"{pid} 统一 API 层在总线之前加载")
        schema_tags = [s for s in srcs if s.endswith("/mn-schema.js")]
        if schema_tags and "/pkg/mn-cloud-sync.js" in srcs:
            ok(srcs.index(schema_tags[0]) < srcs.index("/pkg/mn-cloud-sync.js"),
               f"{pid} 数据内核在云同步之前加载")


# --------------------------------------------------------------------------
# 4. 公共模块一致性：剥离注入的身份常量后，三插件必须字节一致
# --------------------------------------------------------------------------
IDENTITY_LINE = re.compile(
    r"(\bvar\s+(?:SELF|SELF_ID|ROLE|VERSION|NAME|HUB_ID|ADDON|ZONE_VER)\s*=\s*)[^;]+;")


def strip_js_comments(s: str) -> str:
    """外链检查只看可执行代码：注释里引用官方文档地址不算网络请求。"""
    s = re.sub(r"/\*[\s\S]*?\*/", "", s)
    s = re.sub(r"(?m)^\s*//.*$", "", s)
    return s


def strip_identity(s: str) -> str:
    s = IDENTITY_LINE.sub(lambda m: m.group(1) + "<INJECTED>;", s)
    s = re.sub(r"var PREFIXES\s*=\s*\[[^\]]*\];", "var PREFIXES = <INJECTED>;", s)
    s = re.sub(r"var PEERS\s*=\s*\[[^\]]*\];", "var PEERS = <INJECTED>;", s)
    # 头部注释中的构建说明允许不同；统一抹去含版本数字的行
    s = re.sub(r"^ \*.*?\d+\.\d+\.\d+.*$", " * <HEADER>", s, flags=re.M)
    return s


def check_common_consistency(files: dict[str, bytes], versions: dict, plugins: dict) -> None:
    pids = list(plugins["plugins"].keys())
    identical = set(plugins["sharedIdenticalModules"])
    for pid, cfg in plugins["plugins"].items():
        for mod in cfg["modules"]:
            a = files.get("plugins/" + pid + "/" + mod)
            ok(a is not None, f"{pid}/{mod} 产物存在")
            if a is None:
                continue
            txt = a.decode("utf-8")
            ok("__SELF_" not in txt and "__ROLE__" not in txt and "__PEERS__" not in txt
               and "__MERGED_DOCS__" not in txt and "__ZONE_THEME_CSS__" not in txt
               and "__STUDY_SETS__" not in txt, f"{pid}/{mod} 无未替换占位符")
            code = strip_js_comments(txt)
            ok(not re.search(r"https?://(?!127\.0\.0\.1|localhost)", code),
               f"{pid}/{mod} 可执行代码无外部网络地址（本机 Bridge 除外）")
            ok(not re.search(r"\b(debugger|console\.log\()", code), f"{pid}/{mod} 无遗留调试代码")
            for other in pids:
                b = files.get("plugins/" + other + "/" + mod)
                if b is None:
                    continue
                if mod in identical:
                    ok(a == b, f"共享模块 {mod} 在 {pid} / {other} 字节完全一致")
                else:
                    ok(strip_identity(txt) == strip_identity(b.decode("utf-8")),
                       f"身份注入模块 {mod} 在 {pid} / {other} 除注入常量外完全一致")


# --------------------------------------------------------------------------
# 5. 关键错误处理 / 数据结构版本 / 协议实现标记
# --------------------------------------------------------------------------
def check_code_guards(files: dict[str, bytes], versions: dict, plugins: dict) -> None:
    """只校验 template.versions.features 中声明为 true 的能力。
    build.py 从 config/build.json 写入该声明；未声明的能力不会被冒充为已实现。"""
    feats = jload(files["template.json"]).get("versions", {}).get("features", {})
    hub_api = files.get("plugins/com.allen.studyhub/mn-api.js", b"").decode("utf-8")
    schema = files.get("plugins/com.allen.studyhub/mn-schema.js", b"").decode("utf-8")
    cloud = files.get("plugins/com.allen.studyhub/mn-cloud-sync.js", b"").decode("utf-8")
    bus = files.get("plugins/com.allen.quiz/mn-mesh-bus.js", b"").decode("utf-8")

    if feats.get("unifiedApiLayer"):
        ok("persisted" in hub_api and "NOT_PERSISTED" in hub_api,
           "统一 API 层以 persisted 作为写入成功唯一依据")
        ok("errOf" in hub_api and "IN_PROCESS_NOT_ALLOWED" in hub_api,
           "统一 API 层显式检查 error 响应（不依赖 Promise reject）")
        ok("/capabilities" in hub_api, "启动期能力检测已实现")
    if feats.get("nativeWriteVerification"):
        ok("READBACK_MISMATCH" in hub_api and "verify" in hub_api,
           "统一 API 层支持写入后独立回读验证")
    if feats.get("nativeAddonContract"):
        ok("opts.addon" in hub_api and "body.addon = addon" in hub_api,
           "原生写入显式携带插件公开 ID（Bridge 0.93 真机契约）")
        ok("addon: ADDON" in cloud,
           "云同步主通道与降级通道均传入 addon，不再依赖未验证的自动改写")
        ok("items[0].addonValues" in cloud or "it.addonValues" in cloud,
           "写后回读按真机响应 items[].addonValues 取值")
    if feats.get("deleteTombstone"):
        ok("deletedAt" in schema and "tombstone" in schema, "记录级删除墓碑已实现")
    if feats.get("conflictPreview"):
        ok("classify" in schema and "concurrent" in schema, "六态冲突识别已实现")
        ok("previewMerge" in schema, "冲突合并预览已实现")
    if feats.get("packageValidation"):
        ok("validatePackage" in schema and "ALLOW_NS" in schema, "同步包校验与命名空间白名单已实现")
    if feats.get("importBackupRestore"):
        ok("backup" in schema and "restore" in schema and "verifyBackup" in schema,
           "导入前备份 / 失败回滚 / 导入后验证已实现")
    if feats.get("schemaEnvelope"):
        ok("migrate" in schema and "schemaVersion" in schema, "数据结构版本与迁移已实现")
    if feats.get("deleteTombstone") or feats.get("conflictPreview"):
        ok("MNSchema" in cloud, "云同步已接入统一数据安全内核")
    if feats.get("relayAck"):
        ok("function writeAck" in bus and "function allAcked" in bus,
           "总线实现 ACK 回执写入与齐全判定")
        ok("allAcked(m, targets)" in bus and "rawDel(k)" in bus,
           "仅全部目标回执齐全才清除 outbox")
        ok("function pollInbox" in bus and "writeAck(msg, 'ok')" in bus,
           "收件端处理成功后写回执，且先于删除 inbox")
    if feats.get("relayRetry"):
        ok("function backoff" in bus and "MAX_RELAY_ATTEMPTS" in bus,
           "总线实现指数退避与有限重试上限")
        ok("INBOX_WRITE_FAILED" in bus and "RETRY_EXHAUSTED" in bus,
           "投递失败与重试耗尽均记录失败原因并保留消息")
    if feats.get("relayIdempotency"):
        ok("seenKey(SELF, msg.id)" in bus and "procKey" in bus,
           "收件端以 msg.id 幂等去重并记录处理状态")
        ok("补确认（业务未重跑）" in bus,
           "确认写入失败时补回执而不重跑业务副作用")
    if feats.get("relayOfflineRecovery"):
        ok("opts.ttl || DEFAULT_TTL" in bus and "timeout: ms" in bus,
           "RPC 超时与消息 TTL 分离，离线消息留 30 分钟")
        ok("lateReplies" in bus and "mesh.lateReply" in bus,
           "迟到应答保留台账并可订阅，不静默丢弃")
    if feats.get("relayScanOptimization"):
        ok("function scanGroups" in bus and "function scheduleTick" in bus,
           "单次分组扫描与唤醒防抖已实现")
        ok("lastRegistryAt" in bus and "lastRenderAt" in bus,
           "注册表与 UI 渲染按时间节流，不再每 tick 重算")
    if feats.get("aiWriteVerification") or feats.get("aiStatsSeparation"):
        aim = files.get("plugins/com.allen.quiz/mn-ai-match.js", b"").decode("utf-8")
        enh = files.get("plugins/com.allen.quiz/mn-study-enhance.js", b"").decode("utf-8")
        ok(aim, "AI 比对主模块随包交付（刷题执行侧）")
        if feats.get("aiWriteVerification"):
            ok("function verifyWrite" in aim and "KP_MAP_KEY" in aim,
               "AI 命中写回后独立回读刷题原生存储键验证（setKpCard 无返回值不再盲信）")
            ok("READBACK_MISMATCH" in aim and "NOT_WRITTEN" in aim,
               "回读不一致 / 未落盘显式记录失败原因")
            ok("source: 'write_failed'" in aim and "writeError" in aim,
               "写入失败单列 write_failed 并保留命中线索，不冒充 matched")
            ok("function cancel" in aim and "CANCELLED" in aim,
               "比对可人工取消，已完成部分保留")
            ok("SAVE_EVERY" in aim and "partial: true" in aim,
               "比对进度周期性落盘，中断不丢已完成部分")
            ok("pending: true" in aim and "confirmAll" in aim,
               "人工确认模式：命中先挂 pending，确认后才写入")
        if feats.get("aiStatsSeparation"):
            ok("w.stats.aiMatched = stats.aiMatched" in aim,
               "w.stats.aiMatched 不再抄 matched（本地兜底不算 AI 命中）")
            ok("written: num(stats.written)" in aim and "writeFailed: num(stats.writeFailed)" in aim,
               "错题索引摘要带 written / writeFailed 真实口径")
            ok("prevWrong.aiMatch" in enh and "wrongIdx.aiMatch = prevWrong.aiMatch" in enh,
               "目录重建不再整键覆盖 AI 摘要（E30）")
    # 第五阶段：容量管理 / 大数据量性能 / 外部服务边界 / API Key 保护
    # 只校验「随产物交付的静态事实」，真机配额与帧率不在静态检查范围内。
    if feats.get("storageQuota") or feats.get("privacyBoundary"):
        q5 = "plugins/com.allen.quiz/"
        h5 = "plugins/com.allen.studyhub/"
        bnd = files.get(q5 + "mn-data-boundary.js", b"").decode("utf-8")
        enh5 = files.get(q5 + "mn-study-enhance.js", b"").decode("utf-8")
        aim5 = files.get(q5 + "mn-ai-match.js", b"").decode("utf-8")
        sch5 = files.get(h5 + "mn-schema.js", b"").decode("utf-8")
        core5 = files.get(h5 + "mn-hub-core.js", b"").decode("utf-8")
        cs5 = files.get(h5 + "mn-cloud-sync.js", b"").decode("utf-8")
        con5 = files.get(h5 + "mn-hub-console.js", b"").decode("utf-8")
        hh5 = files.get(h5 + "index.html", b"").decode("utf-8")
        docs5 = files.get(h5 + "mn-hub-docs.js", b"").decode("utf-8")
        ok(bnd, "容量与隐私边界共享模块随产物交付")
        ok("mn-data-boundary.js" in plugins["sharedIdenticalModules"],
           "容量与隐私边界模块登记为三插件字节一致的共享主源码")
        for pid5, cfg5 in plugins["plugins"].items():
            ok("mn-data-boundary.js" in cfg5["modules"] and
               "/pkg/mn-data-boundary.js" in cfg5["links"],
               f"{pid5} 模块清单与脚本引用均登记容量与隐私边界模块")
        if feats.get("storageQuota"):
            ok(all(x in bnd for x in ["function usage", "function predict",
                                      "function guardedPut", "function health"]),
               "单次扫描用量 / 写前预测 / 受保护写入 / 健康台账已实现")
            ok("onWriteFailed" in bnd and "memLedger" in bnd,
               "R1：写入失败留痕，配额满时台账有内存兜底不失忆")
            ok("noteTruncated" in bnd and "checkCatalog" in bnd,
               "R12/F32：静默裁尾与分片缺片有显式标记与校验")
            ok("STORAGE_WRITE_FAILED" in enh5 and "noteIncomplete" in enh5 and
               "noteDegraded" in enh5,
               "C22/R12：写入失败显式报错，缺片与降级不再静默")
            ok("markTrunc" in enh5 and "truncatedCount" in enh5,
               "F32：大目录裁尾保留 truncated / truncatedCount 可查口径")
            ok("catalogRebuild" in aim5,
               "C23：AI 比对提交时回读目录重建结果并留痕")
            ok("function contentId" in sch5 and "stableStringify" in sch5,
               "B11：无 id 业务对象用稳定内容哈希去重，不再用随机 id")
        if feats.get("privacyBoundary"):
            ok("EXTERNAL" in bnd and "privacyText" in bnd,
               "F33：外部服务边界表逐项列明发送内容 / 触发条件 / 关闭方式")
            ok(all(x in bnd for x in ["function redactBundle", "function scanSecrets",
                                      "function clearSecrets"]),
               "F34/R9：整包脱敏、密钥扫描与清除入口齐备")
            ok("redactedKeys" in core5 and "return -1" in core5,
               "导出按存储键名精确脱敏，含占位符的包整包拒绝导入")
            ok("isRedacted(pack)" in cs5,
               "云同步合并前拒绝含脱敏占位符的包，不回灌占位符")
            ok("collectItems(scope, forExport)" in hh5 and
               "redactValue" in hh5 and "redactBundle(s)" in hh5,
               "R9：仅归档导出 / 快照下载脱敏，本机快照保持原值")
            ok("privacy-clear" in con5,
               "背诵助手缺失的清除密钥入口由中枢数据中心补齐")
            ok("隐私与数据边界" in docs5 and "s5-privacy" in docs5,
               "F35：文档中心新增独立隐私与数据边界章节")
            ok("但三个插件的部分功能会由用户主动触发外部请求" in docs5 and
               "页面加载时不自动联网" in docs5,
               "F35：protocol 段不再声称整体不发外部请求，改为诚实说明外联边界")
    # 0.8.2：知识点目录容量二次修复（真机 435 / 4932 复发）。
    # 这是 bug 修复，不新增能力位，因此独立于 features 校验。
    # 0.8.8：知识点分区已由背诵助手迁到刷题，静态检查改读刷题产物
    v8 = "plugins/com.allen.quiz/"
    enh8 = files.get("plugins/com.allen.quiz/mn-study-enhance.js", b"").decode("utf-8")
    zone8 = files.get(v8 + "mn-study-zone.js", b"").decode("utf-8")
    ok("var SLIM = {" in enh8 and "raw: 120" in enh8 and "clozeHtml: 0" in enh8,
       "0.8.2：目录项按 SLIM 规格瘦身，4932 条可完整落盘")
    ok("raw.slice(0, 120)" in zone8 and ".slice(0, 320)" not in zone8,
       "0.8.2：刷题知识点分区自建目录与增强层同口径瘦身")
    ok("rawLen: Number.isFinite(o.rawLen)" in enh8 and "rawLen: raw.length" in zone8,
       "0.8.2：保留 rawLen，揭示时按 noteid 从 MN 原生补全全文")
    if "plugins/com.allen.quiz/mn-store-bridge.js" in files:
        save_code = enh8.split("function saveCatalog(cat)", 1)[-1].split("function clearShards(gen, n)", 1)[0]
        ok("del(CATALOG_KEY);" not in save_code and "clearShards(gen, written)" in save_code and
           "storage.getItem(CATALOG_KEY) !== previousRaw" in save_code,
           "L2：旧目录保留到新目录头提交，失败仅撤回本次写入的分片")
    else:
        ok("del(CATALOG_KEY);" in enh8 and "clearShards(gen, written)" in enh8,
           "0.8.2：分片前释放主共享键、失败时清残片，不再越读越少 / 写不进清单头")
    ok("mode: 'trimmed'" in enh8 and "originalCount: origCount" in enh8,
       "0.8.2：配额不足时退回可完整读回的精简目录并如实标记截断")
    ok("设备存储余量不足" in zone8 and "已按优先级保留" in zone8,
       "0.8.2：界面给出容量原因与真实保留数，不再显示错乱的 435 / 4932")
    ok("clozeText" in zone8 and "【____】" in zone8,
       "0.8.2：瘦身保留挖空契约，zone.test.js 多空填空断言不回归")

    # 0.8.3：缓存清理与配额释放（真机新包仍显示 435 / 4932 的对症修复）。
    # 同为 bug 修复，不新增能力位，独立于 features 校验。
    bnd9 = files.get("plugins/com.allen.quiz/mn-data-boundary.js", b"").decode("utf-8")
    zone9 = files.get(v8 + "mn-study-zone.js", b"").decode("utf-8")
    build9 = files.get("engineering/build.py", b"").decode("utf-8")
    ok("var CACHE_EXACT = [" in bnd9 and "var CACHE_PREFIXES = [" in bnd9 and
       "var CACHE_PROTECTED = [" in bnd9,
       "0.8.3：缓存清理按精确白名单执行，并显式列出受保护业务数据")
    ok("'mnhub.mesh.v2.recite.catalog.shard.'" in bnd9 and
       "'mnhub.core.v1.snapshot.recite.catalog'" in bnd9 and
       "'mnhub.core.v1.hub.mirror.recite.catalog'" in bnd9,
       "0.8.3：白名单覆盖分片残片与中枢快照 / 镜像四处目录缓存")
    ok("'mnhub.mesh.v2.recite.mastery'" in bnd9 and
       "'mnhub.core.v3.backup.'" in bnd9 and "'vocab.recite.ai.custom'" in bnd9,
       "0.8.3：进度 / 备份 / 密钥等不可重建数据明确列入受保护名单")
    ok("function scanCaches(opts)" in bnd9 and "function clearCaches(opts)" in bnd9 and
       "cache: cache" in bnd9 and "b.action('data.cache.clear'" in bnd9,
       "0.8.3：只扫描 / 执行清理 / 总线动作三组接口齐备并对外导出")
    ok("note('cache_cleared'" in bnd9 and "mesh.cacheCleared" in bnd9,
       "0.8.3：清理留台账并发布可查总线事件，不静默")
    ok(zone9.count('data-act="clearcache"') == 2 and "S.cacheArmed" in zone9,
       "0.8.3：侧栏与总览两处放清理按钮，两段式确认避免误删")
    ok("refresh: !!opts.force" in zone9 and
       "if (!opts.force && r && r.data && r.data.items && r.data.items.length)" in zone9,
       "0.8.3：强制 MN 原生 rebuild，且不再把旧快照同步写回占满配额")
    ok("点顶部「清理缓存」释放空间后会自动重读" in zone9 and
       "清理其它学习集缓存后点" not in zone9,
       "0.8.3：脚注指向真实按钮，不再让用户去找不存在的入口")
    ok("engineering/tests/stage7-cache-cleanup.test.js" in files and
       '"stage7-cache-cleanup"' in build9,
       "0.8.3：专项测试与构建清单同步进产物 engineering/")

    ok(True, "能力声明检查完成（未声明能力不冒充已实现）")


# --------------------------------------------------------------------------
def check_ui_step1(files: dict[str, bytes], plugins: dict) -> None:
    """第六阶段第一、二步：视觉层落地 + 功能性零影响（独立检查器口径）。

    只检查「有没有偷偷改到业务」：业务 HTML 除注入外不变、样式/脚本与工程
    主源码逐字节一致、第一步首页样式不含会隐藏或阻断交互的声明、两段只读
    脚本都不碰业务能力；第二步四项决策（A 零侵入 / 60px 图标化 / 只读镜像）
    在产物里逐项留痕，但绝不拦截事件、不改数据、不碰 Star-Relay。
    """
    pids = ["com.allen.studyhub", "com.allen.quiz", "vocab.recite"]
    hub = "plugins/com.allen.studyhub/"
    want = {
        "com.allen.studyhub": ["mn-ui-tokens.css", "mn-ui-home.css", "mn-ui-nav.css",
                               "mn-ui-data.css", "mn-ui-docs.css", "mn-ui-shell.css"],
        "com.allen.quiz": ["mn-ui-tokens.css", "mn-ui-nav.css",
                           "mn-ui-quiz.css", "mn-ui-shell.css", "mn-quiz-ui.css"],
        "vocab.recite": ["mn-ui-tokens.css", "mn-ui-nav.css",
                         "mn-ui-vocab.css", "mn-ui-shell.css"],
    }
    for pid in pids:
        styles = plugins["plugins"][pid].get("styles", [])
        ok(styles == want[pid], f"{pid} 公共样式清单 = 第六阶段第 1–7 步确认口径")
        prefix = "plugins/" + pid + "/"
        for sty in styles:
            prod, eng = files.get(prefix + "assets/" + sty), files.get("engineering/common/" + sty)
            ok(prod is not None and eng is not None and prod == eng,
               f"{pid}/{sty} 产物与随包工程主源码字节一致")

    home = files.get("engineering/common/mn-ui-home.css", b"").decode("utf-8")
    view = files.get("engineering/common/mn-ui-view.js", b"").decode("utf-8")
    nav_css = files.get("engineering/common/mn-ui-nav.css", b"").decode("utf-8")
    nav_js = files.get("engineering/common/mn-ui-nav.js", b"").decode("utf-8")
    ok(all([home, view, nav_css, nav_js]),
       "首页样式 / 作用域脚本 / 第二步样式与只读脚本均作为主源码随包交付")

    # ---- 第一步遗留的强约束：首页样式不改任何功能性属性 ----
    css_code = re.sub(r"/\*[\s\S]*?\*/", "", home)
    dangerous = ["display", "position", "overflow", "pointer-events", "visibility",
                 "z-index", "content", "width", "height", "grid-template-columns"]
    for prop in dangerous:
        ok(not re.search(r"(?m)^\s*" + re.escape(prop) + r"\s*:", css_code),
           f"首页样式未改功能性属性 {prop}")
    ok("@supports not" in home and "prefers-reduced-motion" in home,
       "首页样式保留玻璃降级与减少动效")
    ok('html[data-mn-view="dashboard"]' in home and "#main" in home,
       "首页样式严格限定在 dashboard 作用域")

    # ---- 两段只读脚本：只写视觉属性，绝不碰业务 ----
    js_code = strip_js_comments(view)
    for banned in ["preventDefault", "stopPropagation", "innerHTML", "textContent",
                   "localStorage", "fetch(", "XMLHttpRequest"]:
        ok(banned not in js_code, f"作用域脚本不触碰业务能力 {banned}")
    ok("setAttribute('data-mn-view'" in js_code, "作用域脚本只写 data-mn-view")
    nav_code = strip_js_comments(nav_js)
    for banned in ["MutationObserver", "preventDefault", "stopPropagation", "innerHTML",
                   "localStorage", "fetch(", "XMLHttpRequest", "setAttribute('data-act'"]:
        ok(banned not in nav_code, f"第二步只读脚本不触碰业务能力 {banned}")
    ok("'data-mn-layout', 'drawer'" in nav_code and "'data-mn-ctx', 'off'" in nav_code,
       "无三栏 DOM 的插件走抽屉模式且默认关闭")
    ok("setAttribute('data-mn-tip'" in nav_code and "setAttribute('aria-label'" in nav_code,
       "图标按钮补无障碍说明，文字仍留在 DOM")
    ok("textContent" in nav_code and "getElementById('mn-ctx')" in nav_code,
       "右栏只向新增节点写镜像文本，不写业务 DOM")

    # ---- 第二步样式：四项决策的产物级留痕 ----
    nav_plain = re.sub(r"/\*[\s\S]*?\*/", "", nav_css)
    ok("grid-template-columns: 60px minmax(0, 1fr)" in nav_plain,
       "860 断点为 60px 图标列（不保留 188px 文字按钮布局）")
    ok("188px" not in nav_plain, "第二步产物不含旧的 188px 文字按钮布局")
    ok("attr(data-mn-tip)" in nav_plain, "图标按钮提供悬停提示")
    ok(".mn-ctx,\n.mn-ctx-restore { display: none; }" in nav_css,
       "新增节点默认不出现，作用域之外零影响")
    ok("data-mn-layout=\"drawer\"" in nav_plain, "抽屉模式作用域存在")
    ok("@supports not" in nav_css and "prefers-reduced-motion" in nav_css,
       "第二步样式保留玻璃降级与减少动效")

    # ---- 三插件产物：注入齐全、新增节点不进业务委托链 ----
    for pid in pids:
        h = files.get("plugins/" + pid + "/index.html", b"").decode("utf-8")
        ok(h.count('<link rel="stylesheet" href="assets/') == len(want[pid]),
           f"{pid} 注入的样式表数量与配置一致")
        ok(view in h and nav_js in h, f"{pid} 两段只读脚本为内联且逐字节一致")
        ok(h.count('id="mn-ctx"') == 1 and 'data-mn-toggle="ctx-on"' in h,
           f"{pid} 右栏与恢复入口各一份、结构未重复")
        ok('data-act="mn-' not in h, f"{pid} 新增节点不带 data-act")
    hh = files.get(hub + "index.html", b"").decode("utf-8")
    ok('<main class="main" id="main"></main>\n    <aside class="mn-ctx"' in hh,
       "中枢右栏作为第三列追加在 .body-grid 内，既有按钮未移动")
    for pid in ("com.allen.quiz", "vocab.recite"):
        oh = files.get("plugins/" + pid + "/index.html", b"").decode("utf-8")
        ok('<div class="body-grid">' not in oh, f"{pid} 未被强行套三栏布局")
    # ---- 第六阶段第 3–7 步：五份新样式的产物级留痕 + 功能性零影响 ----
    step_css = {
        "mn-ui-data.css": ['html[data-mn-view="dashboard"]', ".kpi", ".chan-card"],
        "mn-ui-docs.css": ['html[data-mn-view="docs"]', ".doc-tab", ".vault-box", ".tut-panel"],
        "mn-ui-quiz.css": [".choice-opt", ".az-card", ".fl-card", ".doc-card"],
        "mn-ui-vocab.css": ["#root .app", "--fg: var(--mn-text)", ':root[data-theme="dark"]'],
        "mn-ui-shell.css": ['html[data-mn-view="settings"]', ".modal", "#toast", ".tb-ico"],
    }
    dangerous = ["display", "position", "overflow", "pointer-events", "visibility",
                 "z-index", "content", "width", "height", "grid-template-columns"]
    for name, marks in step_css.items():
        raw = files.get("engineering/common/" + name, b"").decode("utf-8")
        plain = re.sub(r"/\*[\s\S]*?\*/", "", raw)
        ok(len(raw) > 3000, f"第 3–7 步样式主源码随包交付 {name}")
        for mk in marks:
            ok(mk in plain, f"{name} 含作用域 / 组件留痕 {mk}")
        ok(not re.findall(r"#[0-9a-fA-F]{3,8}\b|rgba?\(", plain),
           f"{name} 无硬编码颜色（全部消费 --mn-*）")
        for prop in dangerous:
            ok(not re.search(r"(?m)^\s*" + re.escape(prop) + r"\s*:", plain),
               f"{name} 未改功能性属性 {prop}")
        ok("@supports not" in plain and "prefers-reduced-motion" in plain,
           f"{name} 含玻璃降级与减少动效")

    theme = files.get("engineering/common/mn-ui-theme.js", b"").decode("utf-8")
    theme_code = strip_js_comments(theme)
    ok(len(theme) > 800, "第 6 步主题桥接脚本作为主源码随包交付")
    for banned in ["MutationObserver", "preventDefault", "stopPropagation", "innerHTML",
                   "localStorage", "sessionStorage", "fetch(", "XMLHttpRequest"]:
        ok(banned not in theme_code, f"主题桥接脚本不触碰业务能力 {banned}")
    ok("window.mn" in theme_code and "setAttribute('data-theme'" in theme_code,
       "主题桥接只把宿主 mn.theme 同步到 data-theme")
    for pid in pids:
        h = files.get("plugins/" + pid + "/index.html", b"").decode("utf-8")
        # 基线业务 JS 本身就大量引用 window.mn，不能拿它判断；用桥接脚本的唯一语句识别
        bridge_mark = "setAttribute('data-theme', v)"
        if pid == "vocab.recite":
            ok(theme in h, "vocab 产物内联主题桥接脚本且逐字节一致")
        else:
            ok(bridge_mark not in h, f"{pid} 未被误注入背诵专用主题脚本")
    # 五份新样式必须按配置只出现在对应插件里
    for pid, extra in (("com.allen.studyhub", ["mn-ui-data.css", "mn-ui-docs.css"]),
                       ("com.allen.quiz", ["mn-ui-quiz.css"]),
                       ("vocab.recite", ["mn-ui-vocab.css"])):
        h = files.get("plugins/" + pid + "/index.html", b"").decode("utf-8")
        for css in extra:
            ok('href="assets/%s"' % css in h, f"{pid} 注入本步样式 {css}")
        ok('href="assets/mn-ui-shell.css"' in h, f"{pid} 注入第 7 步收尾样式")
    ok(True, "第 1–7 步功能性保护检查完成")


# --------------------------------------------------------------------------
# 第二阶段：业务对象数据安全（读取端校验 / 迁移 / 恢复 / 导入覆盖评估）
# --------------------------------------------------------------------------
OBJ_MOD = "mn-object-schema.js"
COLOR_MOD = "mn-card-color.js"


def check_stage2(files: dict[str, bytes], plugins: dict) -> None:
    """只检查「已随产物交付」的静态事实，不把静态检查冒充真机验证。"""
    pids = list(plugins["plugins"].keys())
    ok(OBJ_MOD in plugins["sharedIdenticalModules"],
       "第二阶段业务对象引擎登记为三插件字节一致的共享模块")
    blobs = []
    for pid in pids:
        cfg = plugins["plugins"][pid]
        ok(OBJ_MOD in cfg["modules"] and "/pkg/" + OBJ_MOD in cfg["links"],
           f"{pid} 模块清单与脚本引用均登记业务对象引擎")
        b = files.get("plugins/" + pid + "/" + OBJ_MOD)
        ok(b is not None, f"{pid} 产物内含业务对象引擎")
        if b is not None:
            blobs.append(b)
        h = files.get("plugins/" + pid + "/index.html", b"").decode("utf-8")
        ok(h.count('<script src="/pkg/%s"></script>' % OBJ_MOD) == 1,
           f"{pid} HTML 只加载一次业务对象引擎")
        ok(h.find('/pkg/mn-schema.js') < h.find('/pkg/' + OBJ_MOD),
           f"{pid} 业务对象引擎加载顺序在数据内核之后")
    if len(blobs) == len(pids):
        ok(all(b == blobs[0] for b in blobs[1:]),
           "业务对象引擎在三个插件中逐字节完全一致")
        code = strip_js_comments(blobs[0].decode("utf-8"))
        ok(not re.search(r"https?://|fetch\(|XMLHttpRequest|document\.|MutationObserver", code),
           "业务对象引擎不触碰网络 / DOM")
        ok(not re.search(r"\b(debugger|console\.log\()", code),
           "业务对象引擎无遗留调试代码")
        for fn in ["function readSafe", "function validate", "function normalize",
                   "function scan", "function plan", "function apply",
                   "function backup", "function restore", "function recover",
                   "function assessImport", "function verifyBackup", "function verify"]:
            ok(fn in code, "业务对象引擎实现 " + fn.split()[-1].strip("()"))
        ok(len(re.findall(r"key: '", code)) >= 15,
           "业务对象注册表覆盖 15 类对象（含插件自有键 / 文档中心 / 墓碑）")
    cloud = files.get("plugins/com.allen.studyhub/mn-cloud-sync.js", b"").decode("utf-8")
    enhance = files.get("plugins/com.allen.quiz/mn-study-enhance.js", b"").decode("utf-8")
    ok("global.MNObjectSchema" in enhance and "OS.readSafe(key, value, fb)" in enhance,
       "增强层读取端接入只读校验（默认原样返回，模块缺席时等价旧实现）")
    ok("assessImport" in cloud and "lastImportRisk" in cloud,
       "云同步导入端接入覆盖风险评估并留痕")
    ok("migrateObjects: function" in cloud and "recoverObjects: function" in cloud,
       "数据中心暴露显式迁移与恢复入口（默认不自动落盘）")
    ok(True, "第二阶段静态检查完成（真机数据安全仍待人工验证）")


def check_ux_fixes(files: dict[str, bytes], plugins: dict) -> None:
    """只检查「已随产物交付」的静态事实，不把静态检查冒充真机验证。"""
    pids = list(plugins["plugins"].keys())
    ok(COLOR_MOD in plugins["sharedIdenticalModules"],
       "原生卡片颜色模块登记为三插件字节一致的共享模块")
    for pid in pids:
        cfg = plugins["plugins"][pid]
        ok(COLOR_MOD in cfg["modules"] and "/pkg/" + COLOR_MOD in cfg["links"],
           f"{pid} 模块清单与脚本引用均登记原生卡片颜色模块")
        h = files.get("plugins/" + pid + "/index.html", b"").decode("utf-8")
        ok(h.count('<script src="/pkg/%s"></script>' % COLOR_MOD) == 1,
           f"{pid} HTML 只加载一次原生卡片颜色模块")
    qh = files.get("plugins/com.allen.quiz/index.html", b"").decode("utf-8")
    ok("0.9.36 · 图谱参考脑图" not in qh and "mn-graph-hint-removed" in qh,
       "刷题产物已移除图谱页长篇操作提示词")
    ok("当前无可显示的上下文信息" not in qh and
       "只读镜像当前 DOM；未读取 localStorage" not in qh and
       "var EMPTY = '暂无内容'" in qh,
       "刷题产物右栏与只读脚本不再输出开发期说明")
    ok('<style data-mn-skin="graph">' in qh and "kpg-cap-lab" in qh and
       '<rect class="kpg-cap"' in qh,
       "刷题图谱已换成原生关系网络胶囊节点皮肤")
    ok("MNCardColor.read" in qh and "cardColor" in qh,
       "刷题图谱节点 / 列表色点接入 MN 原生卡片颜色")
    vz = files.get("plugins/com.allen.quiz/mn-study-zone.js", b"").decode("utf-8")
    ok("items.length > 600" not in vz and "items.length < 700" not in vz and
       "storeCatalog(" in vz and "ctx.saveCatalog(cat)" in vz,
       "刷题知识点分区不再硬截断知识点，全量目录走分片落盘")
    ok("z-recite-title" in vz and "卡片原文 · 《" in vz and
       "mn-card-dot" in vz and "cardColor" in vz,
       "背诵全文带标题，知识点列表 / 卡片带原生卡片颜色")
    en = files.get("plugins/com.allen.quiz/mn-study-enhance.js", b"").decode("utf-8")
    ok("cardColor: o.cardColor" in en and "cardColor: cc," in en,
       "增强层目录项同样携带原生卡片颜色")
    bp = files.get("engineering/build.py", b"").decode("utf-8")
    ok("len(feature_undo) == 6" in bp and "reversed(feature_undo)" in bp and
       "restored == original" in bp,
       "刷题 6 处功能补丁全部可逆向还原基线")
    ok(True, "真机反馈修复静态检查完成（真机效果仍待人工验证）")


def check_project_tree() -> None:
    for p in ["common", "config", "tools", "tests", "docs/0.8.0", "assets", "design"]:
        ok((ROOT / p).is_dir(), f"工程目录 {p}/ 存在")
    common = list((ROOT / "common").glob("*.js"))
    ok(len(common) >= 13, f"公共主源码目录含 {len(common)} 份唯一主源码")
    ok((ROOT / "common" / OBJ_MOD).exists(), "第二阶段业务对象引擎主源码存在")
    ok((ROOT / "common" / COLOR_MOD).exists(), "真机反馈原生卡片颜色模块主源码存在")
    ok((ROOT / "common" / "mn-store.js").exists(), "阶段 1 MNStore 统一存储 API 主源码存在")
    ok((ROOT / "src" / "mn-store.js").is_file() and
       (ROOT / "common" / "mn-store.js").read_bytes() ==
       (ROOT / "src" / "mn-store.js").read_bytes(),
       "阶段 1 MNStore 的 common/ 与 src/ 镜像逐字节一致")
    ok((ROOT / "tests" / "stage2-recovery.test.js").exists(),
       "第二阶段恢复策略演练脚本存在")
    ok((ROOT / "tests" / "ux-fixes.test.js").exists(),
       "真机反馈修复演练脚本存在")
    for f in common:
        t = f.read_text(encoding="utf-8")
        ok("build-v" not in t, f"{f.name} 不含历史构建器名")
    vs, ps = load_config()
    ok(len(vs["pluginVersion"]) == 3, "版本配置覆盖三个插件")
    ok((ROOT / "build.py").exists(), "统一构建脚本 build.py 存在")
    ok((ROOT / "tools" / "check.py").exists(), "自动化检查脚本 tools/check.py 存在")


def run(tpl_path: Path, project: bool = False) -> int:
    print(f"=== 自动化工程检查 ===  {tpl_path.name}")
    versions, plugins = load_config()
    if project:
        check_project_tree()
    if tpl_path.exists():
        files = unzip(tpl_path)
        check_structure(files, versions, plugins)
        check_identity(files, versions, plugins)
        check_references(files, versions, plugins)
        check_common_consistency(files, versions, plugins)
        check_code_guards(files, versions, plugins)
        check_stage2(files, plugins)
        check_ux_fixes(files, plugins)
        check_ui_step1(files, plugins)
    else:
        ok(False, f"模板文件存在：{tpl_path}")
    print(f"\n通过 {len(passed)} 项，失败 {len(failed)} 项")
    for f in failed:
        print("  - " + f)
    return 1 if failed else 0


if __name__ == "__main__":
    args = sys.argv[1:]
    project = "--project" in args
    paths = [a for a in args if not a.startswith("--")]
    target = Path(paths[0]) if paths else DEFAULT_TPL
    sys.exit(run(target, project=project))
