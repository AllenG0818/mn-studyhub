# 学习中枢更新日志 · MN StudyHub changelog

[按版本搜索 · Search the archive](https://alleng0818.github.io/mn-studyhub/history.html) · [项目说明 · README](README.md)

这里记录场景模板的演进，依据留存的模板清单、交付说明和工程报告整理。每行依次列出中枢、刷题和背诵助手版本。同号修订合并在对应版本下。验收包仍需在目标设备上验证。公开源码只包含部分模块，版本记录不代表仓库提供对应的安装包、标签或完整构建资源。

This archive follows the scene templates using package manifests, delivery notes and engineering reports. The first three columns identify StudyHub, Quiz and Recite in each bundle. Revisions sharing a version are grouped together. Test builds still require device verification. The public source covers selected modules. A history entry does not imply a downloadable release, Git tag or reproducible build.

## 资料保护与同步 · Data protection and sync

| StudyHub | Quiz | Recite | 中文 | English |
|---|---|---|---|---|
| 0.8.60 | 0.9.83 | 0.2.47 | 联测版。增加 IndexedDB 副本分项校验、加密文件、同步卡加密和缺失项补入。移除生词 400 条与刷题 120 天的固定裁剪。原插件仍写入本地存储，目录收发依赖宿主授权。 | Test build. Verify IndexedDB copies by section, encrypt exports and sync cards, and restore missing items. Removed the 400-word and 120-day truncation rules. Original stores remain active. Folder transfer requires host permission. |
| 0.8.59 | 0.9.82 | 0.2.46 | 将原生 PDF 入库并入背诵助手。可按文档 ID 核对已有 PDF，避免在回执缺失时重复上传。 | Integrated native PDF import into Recite. Check an existing document ID before retrying an import with a missing receipt. |
| 0.8.58 | 0.9.82 | 0.2.45 | 增加独立外刊入库助手，处理面板无法直接上传 PDF 的情况。 | Added a standalone article importer for hosts that block direct PDF uploads from the panel. |
| 0.8.57 | 0.9.82 | 0.2.44 | 支持外刊生成 PDF、核对学习集中的文档，以及预览、补入和撤回生词与每日统计。 | Generate article PDFs, verify study-set documents and preview, apply or undo vocabulary and daily statistics imports. |
| 0.8.56 | 0.9.81 | 0.2.43 | 扩展备份加入可读外刊、译文、生词复习数据、每日刷题统计及 AI 关联摘要，区分空数据和未读到的数据。 | Extended backups include readable articles, translations, word review state, daily quiz counts and AI match summaries. Unavailable sources are distinguished from empty ones. |
| 0.8.55 | 0.9.81 | 0.2.43 | 学习稿、Pin 和资料库可在私有中心单独开启同步，正文也会随之传输。 | Added opt-in sync for drafts, Pins and library items through a private hub. This channel includes the text of those items. |
| 0.8.54 | 0.9.81 | 0.2.43 | 恢复原有界面和导航，结束前两版的界面试验。 | Restored the earlier interface and navigation after two experimental builds. |
| 0.8.53 | 0.9.80 | 0.2.42 | 试验精简导航，将次要操作收进分层入口。 | Tested simpler navigation with secondary actions grouped in nested menus. |
| 0.8.52 | 0.9.79 | 0.2.41 | 在三个面板试验半透明导航和阅读布局。 | Tested translucent navigation and reading layouts across all three panels. |
| 0.8.51 | 0.9.78 | 0.2.40 | 把跨集授权确认移到面板内，加入设备角色纠正及队列冲突保护。 | Moved cross-set confirmation into the panel. Added device role correction with checks for existing queues. |
| 0.8.50 | 0.9.78 | 0.2.40 | 从其他学习集启动同步时，可先自检已绑定中心，再单独确认开启同步。 | When starting outside the hub, check access to the bound study set before separately confirming sync. |
| 0.8.49 | 0.9.78 | 0.2.40 | 引入全局数据中心。其他学习集可在授权自检后使用中心的同步卡。 | Introduced a global data hub. Other study sets can use its sync cards after an authorized access check. |
| 0.8.48 | 0.9.78 | 0.2.40 | 统一日志、任务、题卡关联、背诵进度及刷题置顶的前台同步。正式库另支持新增专注记录。 | Unified foreground sync for journals, tasks, question links, review progress and pinned questions. The production store also syncs new focus sessions. |
| 0.8.47 | 0.9.78 | 0.2.40 | 增加快照分块收发，收齐后再预览合并。支持分项核对进度差异和回退最近替换。 | Added chunked snapshot transfer and merge previews after reassembly. Review progress differences individually and undo the latest replacement. |
| 0.8.46 | 0.9.78 | 0.2.40 | 增加本机备份目录、历史版本读回及摘要检查。 | Added a local backup catalog with historical snapshots and digest checks on readback. |
| 0.8.45 | 0.9.78 | 0.2.40 | 恢复前保存备份，按预览补入缺失工作区记录。遇到同 ID 差异或活动计时器时停止。 | Back up before restoring missing workspace records. Stop on conflicting IDs or a running timer. |
| 0.8.44 | 0.9.78 | 0.2.40 | 将专注同步、工作区备份与隔离恢复集中到同一入口。 | Brought focus sync, workspace backup and isolated restore checks into one panel. |
| 0.8.43 | 0.9.78 | 0.2.40 | 对同一天的学习日志做冲突预览，在隔离库保留双方 Markdown 全文。 | Preview same-day journal conflicts while retaining both Markdown versions in an isolated database. |

## 专注记录 · Focus sessions

| StudyHub | Quiz | Recite | 中文 | English |
|---|---|---|---|---|
| 0.8.42 | 0.9.78 | 0.2.40 | 更换回执字段，复制队列并保留旧记录，修复回执超出本机发布范围导致的停发。 | Moved receipts to new fields and copied the queue without deleting old entries. Fixed stalled sends when receipts exceeded the published range. |
| 0.8.41 | 0.9.78 | 0.2.40 | 增加同步卡与队列诊断，显示绑定、分片范围和回执。 | Added diagnostics for sync card bindings, queued chunks, published ranges and receipts. |
| 0.8.40 | 0.9.78 | 0.2.40 | 区分空历史和读回失败，补充正式库与隔离库检查。 | Distinguished empty history from failed reads and checked which database is active. |
| 0.8.39 | 0.9.78 | 0.2.40 | 提供日常专注同步入口，默认关闭。开启后传递新完成会话的标题和计时数据。 | Added opt-in daily focus sync for titles and timing data from newly completed sessions. |
| 0.8.38 | 0.9.78 | 0.2.40 | 支持连续自动写入和中断批次恢复，可在备份后模拟暂停。 | Added continuous automatic writes and recovery of interrupted batches, with a pause after backup for testing. |
| 0.8.37 | 0.9.78 | 0.2.40 | 增加专注历史批量预览、合并前备份和按批回退。 | Preview focus history in batches, save a pre-merge backup and roll back a batch. |
| 0.8.36 | 0.9.78 | 0.2.40 | 加入连续同步队列，离线完成的会话可在恢复连接后继续发布。 | Queued completed sessions offline for publication when connectivity returns. |
| 0.8.35 | 0.9.78 | 0.2.40 | 同一会话有不同计时时保留双方版本，等待用户确认。 | Kept both versions of a session with conflicting durations for manual resolution. |
| 0.8.34 | 0.9.78 | 0.2.40 | 可选择自动将读回的会话写入专注历史。 | Added an option to write received sessions into focus history automatically. |
| 0.8.33 | 0.9.78 | 0.2.40 | 允许手动将隔离读回的会话合并到番茄钟历史并核对重复项。 | Added manual merging from isolated storage into Pomodoro history with duplicate checks. |
| 0.8.32 | 0.9.78 | 0.2.40 | 修正验收包中存储模块缺少 compareAndSwap 接口的问题，保持表结构不变。 | Fixed the missing compareAndSwap method in the bundled test store without changing the schema. |
| 0.8.31 | 0.9.78 | 0.2.40 | 试验按设备分卡发布真实会话，回读到隔离库。启动问题在下一版修复。 | Tested publishing real sessions on separate device cards with isolated readback. The next build fixes a startup issue. |
| 0.8.30 | 0.9.78 | 0.2.40 | 从 0.8.27 备份校验分支继续开发。可导出已完成专注会话，校验摘要并演练隔离恢复与回滚。 | Resumed from the 0.8.27 backup branch. Export completed focus sessions, verify the digest and rehearse restore and rollback in isolation. |

## 工作区与原生资料 · Workspace and native references

| StudyHub | Quiz | Recite | 中文 | English |
|---|---|---|---|---|
| 0.8.29 | 0.9.80 | 0.2.42 | 试卷原型支持题型、独立答案文档和核对时机选择。该方向随后暂停。 | The exam prototype added question types, separate answer documents and a choice of when to check answers. Work on this branch was paused. |
| 0.8.28 | 0.9.79 | 0.2.41 | 试卷原型可按学习集或文档选择现有题卡。 | Prototyped practice papers assembled from existing question cards by study set or document. |
| 0.8.27 | 0.9.78 | 0.2.40 | 切换前逐条核对学习稿、Pin 和资料库，支持用已保存备份切换。一次 Mac 切换有记录，真机回滚未执行。另有同号修订见下表。 | Reconciled drafts, Pins and library records before switching stores. Added a saved-backup path. One Mac cutover was recorded without a device rollback. See the revision table below. |
| 0.8.26 | 0.9.77 | 0.2.39 | 增加粘贴 JSON 备份切换与回滚入口，适配文件选择受限的面板。 | Added pasted JSON as an alternative for cutover and rollback when the panel cannot select files. |
| 0.8.25 | 0.9.76 | 0.2.38 | 核对旧记录并生成合并备份，要求重新读回核验。 | Reconciled legacy records and required verification of the merged backup by reading it back. |
| 0.8.24 | 0.9.75 | 0.2.37 | 正式包提供补入缺失旧记录的操作。检测到两边内容不同时保留双方，暂停切换。 | The production package could fill missing legacy records. Divergent records were preserved and cutover paused. |
| 0.8.23 | 0.9.74 | 0.2.36 | 提供正式库切换候选流程及带新增记录的回滚路径。 | Introduced a candidate cutover flow and a rollback path that accounts for newly added records. |
| 0.8.22 | 0.9.73 | 0.2.35 | 学习日志、任务和专注记录接入隔离工作区的异步保存。 | Connected journals, tasks and focus records to asynchronous saves in the isolated workspace. |
| 0.8.21 | 0.9.72 | 0.2.34 | 将工作区、复习进度与刷题置顶纳入统一快照，支持隔离恢复和回滚。 | Combined workspace records, review progress and pinned questions in one snapshot for isolated restore and rollback. |
| 0.8.20 | 0.9.71 | 0.2.33 | 在隔离 IndexedDB 中试验背诵评分与置顶持久化。 | Tested persistence of review ratings and pins in an isolated IndexedDB database. |
| 0.8.19 | 0.9.70 | 0.2.32 | 增加原生长摘录的读取与来源定位验收入口，完整展开及重启读回仍需设备验证。 | Added controls to test long native excerpts and source navigation. Full expansion and readback after restart still need device verification. |
| 0.8.18 | 0.9.69 | 0.2.31 | 新摘录缓存保存来源 ID、页码和短预览，需要时向 MarginNote 读取正文。 | New excerpt entries keep source IDs, a page number and a short preview. Full text is requested from MarginNote on demand. |
| 0.8.17 | 0.9.68 | 0.2.30 | 整合外刊请求返回 HTTP 403 时的回退路径与存储保护改动。 | Combined the fallback for HTTP 403 article requests with storage safeguards. |
| 0.8.16 | 0.9.67 | 0.2.29 | 在目录保护基础上增加原生关联核验。 | Added native reference checks alongside catalog safeguards. |
| 0.8.15 | 0.9.66 | 0.2.28 | 保护共享目录，避免小范围重读替换其他学习集的条目。 | Protected shared catalogs so a narrow refresh does not replace entries from other study sets. |
| 0.8.14 | 0.9.65 | 0.2.27 | 修正旧数据迁移预检的兼容性问题。 | Adjusted compatibility checks in the legacy migration preflight. |
| 0.8.13 | 0.9.64 | 0.2.26 | 加入原生摘录读回与迁移前检查，改进分页和补读。 | Added native excerpt readback and migration preflight checks, with improvements to pagination and follow-up reads. |
| 0.8.12 | 0.9.63 | 0.2.25 | 在三个插件中装配存储适配层候选版，保留现有存储路径。 | Wired a candidate storage adapter into all three plugins while retaining the existing storage path. |

## 目录与基础工程 · Catalog and foundations

| StudyHub | Quiz | Recite | 中文 | English |
|---|---|---|---|---|
| 0.8.11 | 0.9.62 | 0.2.24 | 加强目录层级和刷题界面。同号修订涵盖整卡批注、富文本、断点续背、脑图目录和外刊双栏阅读。 | Improved catalog hierarchy and quiz UI. Revisions added whole-card annotations, rich text, resume support, mind-map navigation and split reading. |
| 0.8.10 | 0.9.61 | 0.2.23 | 加入用于隔离检查 IndexedDB 能力的安全探针。 | Added an isolated probe for checking IndexedDB capabilities. |
| 0.8.9 | 0.9.60 | 0.2.22 | 将知识点背诵接入刷题页签，适配原生卡片色板。 | Added a knowledge review tab to Quiz and support for the native card palette. |
| 0.8.8 | 0.9.59 | 0.2.21 | 把知识点背诵入口迁入刷题面板。 | Moved the knowledge review entry into the Quiz panel. |
| 0.8.7 | 0.9.58 | 0.2.20 | 精简落盘目录，按需重建详情，针对文档摘录重复增加分层去重。 | Reduced stored catalog size, rebuilt details on demand and added layered deduplication for document excerpts. |
| 0.8.6 | 0.9.57 | 0.2.19 | 对单键、分片和旧快照读出的目录按 ID 保序去重。 | Deduplicated catalog IDs in their original order across single keys, chunks and old snapshots. |
| 0.8.5 | 0.9.56 | 0.2.18 | 修正存储探针被其他面板遮挡的问题，增加关闭按钮。 | Fixed probe visibility above other panels and added a close button. |
| 0.8.4 | 0.9.55 | 0.2.17 | 在背诵助手试验 IndexedDB 可用性、容量和跨会话持久性。 | Probed IndexedDB availability, capacity and persistence across Recite sessions. |
| 0.8.3 | 0.9.54 | 0.2.16 | 增加可再生缓存的限定清理入口，允许重建目录以释放配额。 | Added targeted cleanup of rebuildable caches and a catalog rebuild path to reclaim storage. |
| 0.8.2 | 0.9.53 | 0.2.15 | 缩小知识点目录条目，处理残留分片和反复重读时的条目减少问题。 | Reduced catalog entry size and addressed stale chunks and shrinking results after repeated refreshes. |
| 0.8.1 | 0.9.52 | 0.2.14 | 统一更新模板与插件版本号，加入构建一致性检查。 | Coordinated template and plugin version bumps with build consistency checks. |
| 0.8.0 | 0.9.51 | 0.2.13 | 统一三插件构建流程，区分核心、协议、数据结构和插件版本。 | Unified the three-plugin build process and separated core, protocol, schema and plugin versions. |
| 0.7.12 | 0.9.50 | 0.2.12 | 历史基线包含文档中心、AI 错题与知识点比对，以及知识点背诵。 | Historical baseline with a document center, AI-assisted matching of mistakes to knowledge points and knowledge review. |

## 同号修订 · Revisions sharing a version

以下按主题分组。同号包的内容可能不同，安装前请核对包名和校验值。

Grouped by area. Builds with the same number can differ. Check the package name and checksum before installing.

| StudyHub | 中文 | English |
|---|---|---|
| 0.8.27 | 数据保存修复、干净重装包、存储指针恢复及第二次按钮修复。 | Save fixes, a clean-install variant, storage pointer recovery and a follow-up fix for unresponsive controls. |
| 0.8.27 | 独立 IndexedDB 大件仓试验、迁移入口修复、索引重复告警和侧栏消失修复。 | An experimental IndexedDB store for large items, a clearer migration entry and fixes for repeated index warnings and disappearing sidebars. |
| 0.8.27 | 自动备份与同步、iCloud 完整备份、导出兜底及备份覆盖校验。 | Automatic backups and sync, full iCloud backup export, export fallback and coverage checks. |
| 0.8.27 | 精简界面、外刊联动、原生文档绑定及摘录互通。 | Simplified controls, article links, native document binding and excerpt exchange. |
| 0.8.27 | Import Everything 导出接力与排版修正、纸质书版心、A4 适配及词条修正。 | Import Everything export handoff and layout fixes, book-style margins, A4 sizing and vocabulary corrections. |
| 0.8.27 | STIX Two Text、中文衬线和仅中文使用衬线字体的排版变体。 | Typography variants using STIX Two Text, Chinese serif fonts and serif styling limited to Chinese text. |
| 0.8.11 | 刷题界面升级与修复、目录合并、限定读取范围和层级强化。 | Quiz interface updates and fixes, merged catalogs, scoped reads and deeper hierarchy support. |
| 0.8.11 | 修正插件图标，移除诊断探针，增加透明图标和 96 像素变体。 | Corrected plugin icons, removed the diagnostic probe and added transparent and 96-pixel icon variants. |
| 0.8.11 | 整卡批注、侧栏展开、题目识别、学习进度及布局修复。 | Whole-card annotation, sidebar expansion and fixes for question detection, progress tracking and layout. |
| 0.8.11 | Markdown 与 HTML 渲染、内置 AI 修复、断点续背、上下文面板和脑图层级目录。 | Markdown and HTML rendering, built-in AI fixes, resumable review, context panel fixes and a mind-map hierarchy. |
| 0.8.11 | 词形归类、文库与侧栏拖拽改进、窗口缩放、外刊沉浸阅读、左右分栏、Markdown 支持与 HTTP 403 回退。 | Word-form grouping, library and sidebar refinements, window resizing and immersive side-by-side article reading, Markdown support and an HTTP 403 fallback. |
