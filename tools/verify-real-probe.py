#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""阶段 0 真机探针回传结果的验收校验器（只读，不改动任何数据）。

用法：
    python3 tools/verify-real-probe.py
    python3 tools/verify-real-probe.py --evidence <路径.json>
    python3 tools/verify-real-probe.py --json

判定口径：
    - 阻断项（契约 / 三插件共享）任一失败 -> exit 1，阶段 0 门禁不放行。
    - PARTIAL / PENDING 不是失败，但必须在报告中如实列出，不得写成「通过」。
    - 本机自动化结果永远不能顶替本文件校验的真机回传证据。
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve()
PACKAGE = HERE.parents[2]
PROJECT = HERE.parents[1]
DEFAULT_EVIDENCE = PACKAGE / "报告" / "证据" / "2026-11-15-阶段0-真机探针结果.json"
VERSIONS_FILE = PROJECT / "config" / "versions.json"

PLUGIN_IDS = ("com.allen.studyhub", "com.allen.quiz", "vocab.recite")
EXPECTED_SIZES = [1024, 4096, 16384, 65536, 262144, 1048576]
EXPECTED_STORES = ["heartbeat", "meta", "payload"]
CAP_BYTES = 2 * 1024 * 1024
TOTAL_BYTES = 1397760
DAY_MS = 24 * 60 * 60 * 1000


class Report:
    def __init__(self) -> None:
        self.rows: list[dict] = []

    def check(self, group: str, name: str, ok: bool, detail: str = "", blocking: bool = True) -> bool:
        self.rows.append({
            "group": group, "name": name, "ok": bool(ok),
            "blocking": bool(blocking), "detail": detail,
        })
        return bool(ok)

    @property
    def failures(self) -> list[dict]:
        return [r for r in self.rows if not r["ok"] and r["blocking"]]

    @property
    def nonblocking(self) -> list[dict]:
        return [r for r in self.rows if not r["ok"] and not r["blocking"]]


def parse_ts(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def ms(value: str) -> float:
    return parse_ts(value).timestamp() * 1000


def verdict(ok: bool) -> str:
    return "PASS" if ok else "FAIL"


def main() -> int:
    ap = argparse.ArgumentParser(description="校验阶段 0 真机探针回传 JSON")
    ap.add_argument("--evidence", type=Path, default=DEFAULT_EVIDENCE, help="回传结果 JSON 路径")
    ap.add_argument("--json", action="store_true", help="以 JSON 输出机器可读结果")
    args = ap.parse_args()

    r = Report()
    try:
        data = json.loads(args.evidence.read_text(encoding="utf-8"))
    except Exception as exc:
        r.check("A", "证据文件可读且为合法 JSON", False, str(exc))
        data = {}
    try:
        versions = json.loads(VERSIONS_FILE.read_text(encoding="utf-8"))["pluginVersion"]
    except Exception as exc:
        r.check("A", "config/versions.json 可读", False, str(exc))
        versions = {}

    plugins = data.get("plugins", {}) if isinstance(data, dict) else {}
    top_env = data.get("environment", {}) if isinstance(data, dict) else {}
    collected = data.get("collectedAt", "")

    # ---------- A 顶层与环境 ----------
    r.check("A", "三插件结果齐全", set(plugins.keys()) == set(PLUGIN_IDS),
            "实际=" + ",".join(sorted(plugins.keys())))
    r.check("A", "IndexedDB 可用", top_env.get("indexedDB") is True)
    r.check("A", "origin 为 mnpanel://panel", top_env.get("origin") == "mnpanel://panel",
            str(top_env.get("origin")))
    r.check("A", "WebView 地址已回传", bool(top_env.get("href")), str(top_env.get("href")))
    r.check("A", "汇总面板版本属于三插件之一",
            top_env.get("appVersion") in list(versions.values()), str(top_env.get("appVersion")))
    r.check("A", "collectedAt 存在", bool(collected), str(collected))

    # ---------- B 每插件字段契约 ----------
    for pid in PLUGIN_IDS:
        p = plugins.get(pid, {})
        c = p.get("checks", {})
        env = p.get("environment", {})
        g = "B:" + pid
        r.check(g, "schema / probeVersion", p.get("schema") == 1 and p.get("probeVersion") == "1.0.0")
        r.check(g, "self 与键一致", p.get("self") == pid)
        r.check(g, "peers 含三插件", set(p.get("peers", [])) == set(PLUGIN_IDS))
        r.check(g, "appVersion 与 versions.json 一致",
                env.get("appVersion") == versions.get(pid),
                "%s vs %s" % (env.get("appVersion"), versions.get(pid)))
        r.check(g, "环境 origin / href 一致",
                env.get("origin") == top_env.get("origin") and env.get("href") == top_env.get("href"))
        r.check(g, "UA 已记录", bool(env.get("ua")))
        r.check(g, "结论 PASS / errors 空 / failed 空",
                p.get("conclusion") == "PASS" and p.get("errors") == []
                and p.get("summary", {}).get("failed") == [])
        # finish() 的计数口径：open/persistence/transaction/rollback/concurrency/upgrade
        # + tieredWrites = 7；shared 与 estimate 不计入 passed。
        r.check(g, "summary.passed=7 / lsProbePeers=3",
                p.get("summary", {}).get("passed") == 7
                and p.get("summary", {}).get("lsProbePeers") == 3,
                "passed=%s（探针内部 7 项计数，不含 shared/estimate）" % p.get("summary", {}).get("passed"))

        op = c.get("open", {})
        r.check(g, "open.ok / version=1 / stores 三件套",
                op.get("ok") is True and op.get("version") == 1
                and sorted(op.get("stores", [])) == sorted(EXPECTED_STORES))

        sh = c.get("shared", {})
        r.check(g, "shared.status=confirmed", sh.get("status") == "confirmed", str(sh.get("status")))
        r.check(g, "shared.seen 含三插件心跳", set(sh.get("seen", [])) == set(PLUGIN_IDS))
        r.check(g, "shared.expected / lsProbePeers 一致",
                set(sh.get("expected", [])) == set(PLUGIN_IDS)
                and set(sh.get("lsProbePeers", [])) == set(PLUGIN_IDS))
        r.check(g, "无 isolated / SHARING_FAILED",
                sh.get("status") not in ("isolated", "pending")
                and p.get("conclusion") != "SHARING_FAILED")

        ps = c.get("persistence", {})
        r.check(g, "persistence.ok 且 ageMs>0",
                ps.get("ok") is True and isinstance(ps.get("ageMs"), (int, float)) and ps["ageMs"] > 0)
        # 时间自洽：ageMs 应约等于 at - firstSeenAt（容差 1 s）
        try:
            delta = abs(ps.get("ageMs", 0) - (ms(p["at"]) - ms(ps["firstSeenAt"])))
            r.check(g, "ageMs 与时间戳自洽（±1 s）", delta <= 1000, "偏差 %.0f ms" % delta)
            r.check(g, "collectedAt 不早于该插件结果", ms(collected) >= ms(p["at"]), blocking=True)
        except Exception as exc:
            r.check(g, "时间戳可解析", False, str(exc))

        tw = c.get("tieredWrites", {})
        items = tw.get("items", [])
        sizes = [it.get("bytes") for it in items]
        r.check(g, "分级写入 6 级全 ok 且梯度正确",
                len(items) == 6 and all(it.get("ok") is True for it in items)
                and sizes == EXPECTED_SIZES, str(sizes))
        r.check(g, "累计字节 = sum(items) = 1,397,760 且 <= 2 MiB 上限",
                tw.get("totalBytes") == TOTAL_BYTES == sum(sizes)
                and tw.get("capBytes") == CAP_BYTES and tw.get("capped") is False
                and tw.get("totalBytes") <= CAP_BYTES)

        tr = c.get("transaction", {})
        r.check(g, "事务 3 次 put 成功", tr.get("ok") is True and tr.get("count") == 3)
        rb = c.get("rollback", {})
        r.check(g, "ConstraintError 触发且整体回滚",
                rb.get("ok") is True and rb.get("errorName") == "ConstraintError"
                and rb.get("readBack") == "original")
        cc = c.get("concurrency", {})
        r.check(g, "单插件内 3 并发写事务成功", cc.get("ok") is True and cc.get("count") == 3)
        up = c.get("upgrade", {})
        r.check(g, "v1->v2 升级保留数据且 blocked 已处理",
                up.get("ok") is True and up.get("from") == 1 and up.get("to") == 2
                and up.get("preserved") is True and up.get("blockedHandled") is True)
        es = c.get("estimate", {})
        r.check(g, "storage.estimate 可用且字段完整",
                es.get("ok") is True and es.get("available") is True
                and isinstance(es.get("quota"), (int, float)) and es["quota"] > 0
                and isinstance(es.get("usage"), (int, float)) and "persisted" in es)

    # ---------- C 跨插件交叉一致性 ----------
    origins = {plugins.get(p, {}).get("environment", {}).get("origin") for p in PLUGIN_IDS}
    uas = {plugins.get(p, {}).get("environment", {}).get("ua") for p in PLUGIN_IDS}
    quotas = {plugins.get(p, {}).get("checks", {}).get("estimate", {}).get("quota") for p in PLUGIN_IDS}
    r.check("C", "三插件 origin 完全相同", len(origins) == 1, str(origins))
    r.check("C", "三插件 UA 完全相同", len(uas) == 1)
    r.check("C", "三插件读到同一 quota", len(quotas) == 1, str(quotas))
    r.check("C", "三插件 open.version / stores 一致",
            len({tuple(plugins.get(p, {}).get("checks", {}).get("open", {}).get("stores", [])) for p in PLUGIN_IDS}) == 1
            and len({plugins.get(p, {}).get("checks", {}).get("open", {}).get("version") for p in PLUGIN_IDS}) == 1)
    r.check("C", "三插件 seen 集合两两相同",
            len({tuple(sorted(plugins.get(p, {}).get("checks", {}).get("shared", {}).get("seen", []))) for p in PLUGIN_IDS}) == 1)

    # ---------- D 十项任务书映射 ----------
    def all_of(path, pred):
        vals = []
        for p in PLUGIN_IDS:
            obj = plugins.get(p, {}).get("checks", {})
            for key in path:
                obj = obj.get(key, {}) if isinstance(obj, dict) else {}
            vals.append(obj)
        return all(pred(v) for v in vals)

    ten: list[dict] = []

    def add(no: str, title: str, state: str, evidence: str) -> None:
        ten.append({"no": no, "title": title, "state": state, "evidence": evidence})

    add("T1", "三插件打开同一数据库",
        verdict(all_of(["open"], lambda v: v.get("ok") is True and v.get("version") == 1)),
        "三份 open.ok=true / version=1 / stores=[heartbeat,meta,payload]")
    add("T2", "三插件写读同一库记录",
        verdict(all_of(["shared"], lambda v: v.get("ok") is True and set(v.get("seen", [])) == set(PLUGIN_IDS))),
        "三份 shared.seen 均含 3 个插件心跳")
    add("T3", "A 写的数据 B/C 能读",
        verdict(all_of(["shared"], lambda v: v.get("status") == "confirmed")),
        "三份 shared.status=confirmed；决定性门槛")
    ages = [plugins.get(p, {}).get("checks", {}).get("persistence", {}).get("ageMs", 0) for p in PLUGIN_IDS]
    add("T4", "关闭面板重开后数据保留",
        verdict(all_of(["persistence"], lambda v: v.get("ok") is True and v.get("ageMs", 0) > 0)),
        "ageMs = %s（最长 %.1f 分钟，属短时重开）" % (ages, max(ages) / 60000))
    add("T5", "事务正常",
        verdict(all_of(["transaction"], lambda v: v.get("ok") is True and v.get("count") == 3)),
        "单事务 3 次 put 后独立回读")
    add("T6", "写入失败能回滚",
        verdict(all_of(["rollback"], lambda v: v.get("ok") is True and v.get("errorName") == "ConstraintError" and v.get("readBack") == "original")),
        "ConstraintError + readBack=original")
    add("T7", "并发访问不冲突", "PARTIAL",
        "concurrency 为单插件内 3 个并发写事务，均 ok；跨插件同时重跑未做，无字段可证")
    add("T8", "升级能处理旧连接",
        verdict(all_of(["upgrade"], lambda v: v.get("ok") is True and v.get("preserved") is True and v.get("blockedHandled") is True)),
        "独立升级库 v1->v2 + 保持旧连接触发 onblocked 后续跑成功；跨插件升级未测")
    add("T9", "navigator.storage.estimate 可用",
        verdict(all_of(["estimate"], lambda v: v.get("ok") is True and v.get("available") is True)),
        "quota=%s / usage=%s / persisted=false" % (quotas, [plugins.get(p, {}).get("checks", {}).get("estimate", {}).get("usage") for p in PLUGIN_IDS]))
    add("T10", "WKWebView 长期保存",
        "PASS" if max(ages) >= DAY_MS else "PENDING",
        "最长 ageMs=%.0f（%.1f 分钟）<%d；需隔天重开复验" % (max(ages), max(ages) / 60000, DAY_MS))

    # ---------- 环境字段 ----------
    ua = top_env.get("ua", "")
    ios_known = any(tok in ua for tok in ("iPhone", "iPad", "CPU OS", "iOS"))
    env_rows = [
        {"field": "MarginNote 版本", "value": "5.1.0（Bridge /status，报告 25 §6.4）", "state": "已取得"},
        {"field": "Bridge / 路由", "value": "0.93 / 157 路由 / instanceNonce oX2gXn3…", "state": "已取得"},
        {"field": "设备", "value": "iPad（192.168.3.203）", "state": "已取得"},
        {"field": "WebView href / origin", "value": "%s / %s" % (top_env.get("href"), top_env.get("origin")), "state": "已取得"},
        {"field": "UA", "value": ua, "state": "已取得（桌面 Mac UA）"},
        {"field": "iOS / iPadOS 版本", "value": "UA 无 iOS/iPad 标识，无法推断", "state": "未取得"},
        {"field": "三插件 appVersion", "value": ", ".join("%s=%s" % (p, plugins.get(p, {}).get("environment", {}).get("appVersion")) for p in PLUGIN_IDS), "state": "已取得"},
        {"field": "持久化保护", "value": "persisted=false（三插件一致）", "state": "已取得（风险项）"},
    ]

    gate = (not r.failures) and all(t["state"] == "PASS" for t in ten if t["no"] in ("T1", "T2", "T3"))
    summary = {
        "evidence": str(args.evidence),
        "contractChecks": len(r.rows),
        "contractPassed": sum(1 for x in r.rows if x["ok"]),
        "blockingFailures": len(r.failures),
        "tenItems": ten,
        "passedItems": sum(1 for t in ten if t["state"] == "PASS"),
        "partialItems": [t["no"] for t in ten if t["state"] == "PARTIAL"],
        "pendingItems": [t["no"] for t in ten if t["state"] == "PENDING"],
        "environment": env_rows,
        "gate": "PASS" if gate else "FAIL",
        "gateNote": "阶段 0 硬停条件解除，可进入阶段 1 设计评审" if gate else "阶段 0 门禁不放行，禁止业务迁移",
    }

    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0 if gate else 1

    print("=" * 72)
    print("阶段 0 真机探针回传结果 · 契约校验")
    print("=" * 72)
    print("证据文件：%s" % args.evidence)
    print("契约断言：%d 项，通过 %d 项，阻断失败 %d 项" %
          (len(r.rows), sum(1 for x in r.rows if x["ok"]), len(r.failures)))
    for x in r.failures:
        print("  [FAIL] %s / %s %s" % (x["group"], x["name"], x["detail"]))
    print("-" * 72)
    print("任务书十项逐项判定")
    for t in ten:
        print("  %-4s %-8s %-22s %s" % (t["no"], t["state"], t["title"], t["evidence"]))
    print("-" * 72)
    print("环境字段")
    for e in env_rows:
        print("  %-22s %-14s %s" % (e["field"], e["state"], e["value"]))
    print("=" * 72)
    print("阶段 0 门禁：%s —— %s" % (summary["gate"], summary["gateNote"]))
    print("十项统计：PASS %d / PARTIAL %s / PENDING %s" %
          (summary["passedItems"], summary["partialItems"] or "无", summary["pendingItems"] or "无"))
    return 0 if gate else 1


if __name__ == "__main__":
    sys.exit(main())
