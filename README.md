# MN StudyHub · 学习中枢

[在线体验](https://alleng0818.github.io/mn-studyhub/) · [English demo](https://alleng0818.github.io/mn-studyhub/?lang=en) · [更新日志 / Changelog](CHANGELOG.md) · [MIT](LICENSE)

## V1.0 · 功能介绍 / Features

[中文功能详解](FEATURES.md#中文介绍) · [English feature guide](FEATURES.md#english-guide)

从 PDF 摘录到分章学习稿、医学查词、错题复盘与主动回忆。

Follow a PDF excerpt into chapter notes, medical lookup, error analysis and active recall.

## 中文

学习中枢将 MarginNote 中的资料与学习记录、刷题和背诵联系起来。公开仓库包含三个插件的共享 JavaScript 模块、测试及交互示例。你可以在浏览器中添加专注记录、核对一道选择题或翻看背诵卡。示例使用合成数据，刷新即可重置。

### 版本与数据

[浏览版本历史](https://alleng0818.github.io/mn-studyhub/history.html) 可以按版本号或功能查找配套插件。历史范围从 0.7.12 到 0.8.60，包含实验分支和验收包。仓库配置保留 0.8.11 构建基线，另含后续同步、备份等模块。重建安装包仍需匹配的原始模板和资源。

MarginNote 管理原生文稿、脑图和笔记正文。插件负责进度、关联及工作区记录。不同版本和模块会使用 IndexedDB 或 localStorage。切换设备前先在两端分别导出备份并验证读回。本机副本和同步卡都不能替代独立备份。

## English

MN StudyHub connects MarginNote materials with study sessions, quizzes and recall practice. This repository includes shared JavaScript modules for StudyHub, Quiz and Recite, plus tests and a small browser demo. Add a focus session, check an answer or reveal a flashcard. The demo uses synthetic data and resets on reload.

### Versions and data

[Search the version history](https://alleng0818.github.io/mn-studyhub/history.html?lang=en) by feature or plugin version. It covers 0.7.12 through 0.8.60, including experimental branches and test builds. The public build configuration retains its 0.8.11 baseline alongside selected later modules for sync and backup. Building installable packages still requires matching original templates and assets.

MarginNote manages documents, mind maps and note bodies. Plugins store progress, links and workspace records using IndexedDB or localStorage depending on the module and version. Before switching devices, export and verify a separate backup on each device. Keep an independent copy outside the app.

## 本地运行 · Run locally

使用 Node.js 22 或更新版本及 Python 3。测试使用模拟接口，无需账号或 MarginNote。打开本地服务后访问 [示例首页](http://localhost:8000/)。

Use Node.js 22 or later and Python 3. Tests use mocks and require neither an account nor MarginNote. Start the server and open the [local demo](http://localhost:8000/).

```sh
node --test tests/*.test.js
python3 tools/render_history.py
python3 -m http.server 8000 --bind 127.0.0.1 --directory docs
```

| 路径 / Path | 中文 | English |
|---|---|---|
| `common/` | 共享模块、样式、同步及备份 | Shared modules, styles, sync and backup |
| `src/` | 兼容旧版的模块入口 | Legacy module entry points |
| `config/`, `tools/` | 版本配置、构建工具与日志生成器 | Version configuration, build tools and history renderer |
| `docs/` | 双语在线示例与版本历史 | Bilingual demo and version history |
| `tests/` | 自动化测试和模拟数据 | Automated tests and synthetic fixtures |

## 贡献 · Contributing

欢迎[提交问题](https://github.com/AllenG0818/mn-studyhub/issues)。请附上三个插件的版本、平台、复现步骤、预期与实际结果。请用示例数据替代真实笔记和备份，并移除密钥。

[Open an issue](https://github.com/AllenG0818/mn-studyhub/issues) with all three plugin versions, platform, reproduction steps, expected behavior and actual result. Replace personal notes and backups with synthetic examples and remove credentials.
