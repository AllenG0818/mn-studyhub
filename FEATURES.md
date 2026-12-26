# MN StudyHub · 学习中枢一体化 V1.0

[中文介绍](#中文介绍) · [English guide](#english-guide) · [项目首页 / Repository](README.md)

## 中文介绍

**在 MarginNote 里边读边摘，让复习时的每个问题都有原文可查。** 学习中枢把教材、学习稿、医学查词、刷题和背诵放在同一个学习环境中。可以只用其中一个工具，也可以围绕同一章串起一轮学习。

本文介绍 MarginNote 5 中使用的 V1.0 场景模板。公开仓库保留早期源码和示例。[在线体验](https://alleng0818.github.io/mn-studyhub/)使用合成数据，刷新会重置。完整插件需要在 MarginNote 内运行。

### 从一段教材开始

假设今天要复习「细胞的电活动」。先打开教材，给当前文档开启学习稿同步，再摘录一段解释机制的原文。读完后，尝试合上教材，用自己的话解释这段内容。

| 你想完成的事 | 具体操作 | 下次复习时能看到什么 |
|---|---|---|
| 留下依据 | 在 PDF 中做原生摘录 | 教材名称、文档页码和原文 |
| 弄清术语 | 在学习稿选词查阅医学辞典，展开来源 | 可主动关联到本段的释义和资料 |
| 整理思路 | 对新增知识段执行 AI 增量整理，补充自己的理解 | 分开呈现的教材原文、总结和个人笔记 |
| 检验理解 | 在刷题助手选本章题目，核对答案并记录错因 | 可按章节或知识点复查的错题 |
| 安排回忆 | 从背诵队列挑选相关材料，先回忆再核对 | 复习进度和后续待复习材料 |

### 1. 学习稿跟着教材走

- **按文档开启。** 在「学习稿 → 同步范围」选择教材。开启后新增的合格摘录可以直接进入学习稿，无需为每段原文额外创建脑图卡片。已有摘录可用「补录历史」主动加入。
- **按章阅读。** 从目录切换章节，或让学习稿跟随当前原文。需要对比远处两段内容时，可以锁定当前阅读位置。大窗口双栏对照，窄窗口切换阅读。
- **按原文核对。** 目录使用文档页序，可能与书上印刷页码不同。目录缺失或跨章时，在「章节设置」核对页码范围。来源暂不可见时，可先查看已保存原文，切回教材后再核对。
- **处理误收录。** 在「同步范围」预览历史摘录。时间证据不足的记录单独列出。隔离只移出学习稿，原生摘录保留。恢复时若与现有记录冲突，先恢复无冲突项，冲突项保留在归档中。

### 2. 从摘录写成自己的学习稿

AI 增量整理会按知识段处理新增或发生变化的内容。可以查看进度、停止后续处理，或围绕某个知识点继续追问。教材原文独立保存，方便逐句检查模型的解释。

学习稿支持可视化与 Markdown 编辑、草稿自动保存和个人笔记。遇到适合按步骤理解的过程，可以生成流程图、调整节点内容、恢复先前版本或导出 SVG。复习时可用全文搜索找回术语，再对照同章其他摘录。

### 3. 在阅读位置查医学术语

在学习稿内选中术语即可调用医学辞典，独立查词窗口可以保持关闭。需要进一步整理时，可进入医学查词工作区检索词条、查看来源或使用 MedWiki。已配置 MN Toolbar 的用户也可从选区发起查词。

| 返回内容 | 如何使用 |
|---|---|
| 结构化词条 | 阅读摘要、分节说明和来源，核对词义后关联到当前段落 |
| NLM MeSH | 确认英文标准术语，区分英文定义与 AI 译文 |
| PubMed 文献结果 | 根据题名和出处继续查阅原始研究 |
| 本地参考或历史回执 | 注意来源与时效标记，必要时重新联网核对 |

符合条件的完整结果可在同一学习集内缓存 24 小时，减少重复请求。遇到多义词，先确定具体义项再保存。医学内容用于学习，涉及诊疗请咨询专业人员。

### 4. 刷题、错题分析与背诵

**刷题助手**支持检查题库配对、按章节挑题、顺序或随机练习，也可以优先做错得多的题。练习时可逐题看答案，或完成后统一核对。错题本可按知识点、错因和重要程度筛选，按章节或知识卡片查看错题数和错误率。

**背诵助手**管理回忆材料、词卡和复习队列，也提供英语精读入口。队列中可能同时有新词和到期词，当前位置不能直接当作已完成数量。制定复习计划时，分别查看新内容和到期任务。

### 5. 学习中枢、Agent 与日常安排

在学习概览查看任务、计划、日志、专注记录和一段时间内的学习活动。Agent 可以根据当前学习集、文档、页码或选区调用可用工具，检索学习稿、读取指定章节或补充笔记。可从这些问题开始：

- “找出本章提到静息电位的摘录，列出文档页码。”
- “把这两段的共同点和差异整理成表格，指出原文没有解释的部分。”
- “根据这段学习稿出三道自测题，先不要显示答案。”

刷题或背诵窗口关闭时，中枢可能显示最近保存的记录。若数据标为历史记录，打开对应助手刷新后再据此安排复习。原学习中枢工作区保留了已有资料和旧流程的访问入口。

### 6. 初次使用与备份

1. 已有安装包的用户可在 MarginNote 中导入 `.mntemplate`。升级前先备份，在测试学习集中确认同步范围。
2. 先用一条新摘录检查章节和页码。需要使用 AI 时，再配置共享模型。外部服务可能接收所选文本并产生费用，请先查看服务商的隐私及计费说明。
3. 导出独立学习稿 JSON 备份，检查能否读回。图片归档有容量限制，核对遗漏提示。另行备份原文档、脑图及其他插件数据。请勿把 API 密钥、私人摘录或备份上传到公开仓库。

---

## English guide

**Keep the source within reach as you move from reading to recall.** MN StudyHub brings textbook excerpts, study notes, medical reference tools, quizzes and review queues into MarginNote. Use one tool on its own or work through a chapter with several of them.

This guide describes the V1.0 template used in MarginNote 5. The public repository contains earlier source modules and examples. The [browser demo](https://alleng0818.github.io/mn-studyhub/?lang=en) uses synthetic data and resets on reload. The full plugins run inside MarginNote.

### Try one passage first

Suppose you are reviewing cellular electrical activity. Open your textbook, enable collection for that document and excerpt one explanation. Then put the book aside and try explaining the mechanism in your own words.

| Goal | Action | What you can revisit |
|---|---|---|
| Keep the evidence | Make a native PDF excerpt | Textbook, document page and source text |
| Clarify a term | Select it in the study notes and inspect the dictionary sources | A definition you can attach to the passage |
| Organize your thinking | Summarize new sections and add your interpretation | Separate source text, summaries and personal notes |
| Test your understanding | Select questions from the chapter and record why you missed them | Mistakes grouped by chapter or concept |
| Practice recall | Choose related material from the review queue and recall before checking | Progress and upcoming reviews |

### 1. Study notes that follow the textbook

- **Choose the scope.** Enable a textbook under 学习稿 → 同步范围. Eligible new PDF excerpts can appear directly in your notes without an extra mind-map card. Use 补录历史 to bring in earlier excerpts deliberately.
- **Read by chapter.** Navigate the outline, follow the current source page or lock your place while comparing distant passages. Use side-by-side reading on a wide panel and switch views on smaller screens.
- **Check the original.** Document page numbers can differ from printed page numbers. Check the range in 章节设置 if a heading is missing or an excerpt spans chapters. If the source becomes temporarily unavailable, consult the saved text and check again after reopening the document.
- **Correct unwanted imports.** Preview earlier entries in the scope settings. Entries with uncertain dates are listed separately. Archiving removes a passage from the study notes while leaving the native excerpt intact. During a history restore, non-conflicting entries return first and conflicting copies remain in the archive.

### 2. Turn excerpts into a working document

Incremental AI summaries cover new or changed passages. Follow progress, stop further processing or ask follow-up questions about a concept. The original text stays separate so you can check the explanation line by line.

Switch between visual editing and Markdown, keep personal notes and save drafts automatically. For a sequence of events, generate a flowchart, edit its nodes, restore an earlier version or export SVG. Full-text search helps you find a term and compare nearby passages.

### 3. Look up medical terms without leaving the page

Select a term in your study notes to query the dictionary while its standalone window stays closed. Open the medical workspace for further searches, source review or MedWiki. A configured MN Toolbar can also start a lookup from a selection.

| Result | How to use it |
|---|---|
| Structured entry | Review the summary, sections and sources before attaching it to the passage |
| NLM MeSH | Check the preferred English term and distinguish the original definition from an AI translation |
| PubMed results | Follow titles and citations to the original studies |
| Local reference or saved response | Check its source and age before relying on it |

Eligible complete entries can be cached for 24 hours within the same study set. Resolve ambiguous terms before saving. Medical content is for study. Consult a qualified professional for clinical decisions.

### 4. Practice, analyze mistakes and review

**Quiz** lets you check question–answer pairing, select chapters and practice in order, at random or with frequently missed questions first. Check each answer immediately or review the whole set at the end. Filter mistakes by concept, cause or importance, then compare error counts and rates by chapter or knowledge card.

**Recite** manages recall material, vocabulary cards and review queues, with an entry point for close reading in English. A queue may mix new and due items. Its position indicates where you are in the queue. Check new and due counts separately when planning a session.

### 5. StudyHub, the Agent and daily planning

Review tasks, plans, journal entries, focus sessions and activity across a date range. The Agent can use the current study set, document, page or selection to search notes, read a chapter and add material through available tools. Try asking:

- “Find the excerpts about resting potential in this chapter and list their document pages.”
- “Compare these two passages in a table. Flag anything the source leaves unexplained.”
- “Write three self-test questions from this passage and hold back the answers.”

When Quiz or Recite is closed, the hub may show the latest saved snapshot. Open the relevant assistant to refresh historical results before planning your day. The original StudyHub workspace remains available for earlier materials and workflows.

### 6. Setup and backups

1. If you have the `.mntemplate` package, import it into MarginNote. Back up before upgrading and check the collection scope in a test study set.
2. Verify one new excerpt and its chapter and page. Configure a shared model when you need AI. External services may receive selected text and charge for requests. Review the provider’s privacy and pricing terms first.
3. Export an independent JSON backup of your study notes and verify that it opens. Image archives have size limits, so check for omissions. Back up documents, mind maps and other plugin records separately. Keep API keys, personal excerpts and backups out of public repositories.
