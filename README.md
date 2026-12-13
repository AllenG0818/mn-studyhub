# 学习中枢 · MN StudyHub

面向 MarginNote 的学习工作区，包含学习中枢、刷题和背诵助手的公共逻辑。主要模块包括 IndexedDB 工作区、跨插件通信、专注记录同步、学习日志和任务的差异预览，以及备份校验和隔离恢复。

MarginNote 管理原生文稿、脑图和笔记正文。工作区主要保存插件产生的记录和关联信息。

## 交互预览

在浏览器中打开 `docs/index.html`，可体验学习记录、刷题和背诵示例。预览使用合成数据。

## 本地测试

需要 Node.js 22 或更新。仓库中的测试使用合成数据和模拟接口，无需安装 MarginNote 或配置账号。

```sh
node --test tests/*.test.js
```

## 源码结构

- `common/` 包含公共模块与样式，也是学习中枢同步和备份候选版的主要源码。
- `src/` 包含旧版模块入口，供向后兼容和既有测试使用。
- `config/` 和 `tools/` 包含插件配置和构建工具。

MarginNote 安装包的构建目前还需要本地原始模板和资源。此仓库的源码测试可独立运行。发布可重建安装包前，仍需准备公开示例资源并核对基础模板的再发布权限。

---

MN StudyHub contains shared JavaScript modules for a MarginNote study workspace, quiz and recitation tools. The source includes IndexedDB persistence, plugin messaging, device sync, and backup verification. It can run its included tests without MarginNote. Building installable bundles still needs matching template and resource inputs.
