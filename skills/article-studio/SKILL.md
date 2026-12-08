---
name: article-studio
description: 左聊右画布写作插件：左侧主对话直接用当前模型和项目代码写稿/改稿/配图，右侧 Article Studio 画布负责划线批注、局部微 Diff 验收、版本回退、双语切换、四平台排版（微信公众号 / 小红书 / Twitter / 抖音）与写入当前项目。
---

# Article Studio（左聊右画布协作协议）

当用户要求打开 Article Studio，或收到来自 `[Article Studio · ...]` 的写作、划线批注修改、配图、双语翻译或写入项目指令时，严格按以下闭环执行：

1. **写全新文章 / 读项目写 SEO 文 / 整理对话成文**：
   - 直接复用当前对话的模型、工作区文件与聊天上下文（如需读代码写 SEO 文，先读真实源码、路由与 README，严禁编造功能）。
   - 完成后调用 MCP 工具 `open_article_studio`，传入 `mode: "new"`（新建独立文章，避免覆盖上一篇）、`title`、完整 `markdown` 与简短 `note`（如 `"初稿"`），让成稿自动铺满右侧画布。

2. **按划线批注修改（优先使用 `patch_article` 局部精准替换）**：
   - 用户发送的修改消息仅包含「划线原文 + 批改意见 + 可选整体补充说明」。如果当前对话尚未读过最新正文，或提示指出用户在画布上做过手改/切版本/处于英文视图，**先调用 `get_current_article` 核对最新原文**。
   - 局部修订时**优先调用 `patch_article`**，仅传入被修改片段的 `edits: [{ find, replace }]`（以及可选 `lang`、`title`、`note`）。这样既省 70%+ 输出 Token、绝不误改未批注段落，还能让右侧画布原地绿底高亮显示本次改动（微 Diff 验收）。
   - 仅当修改涉及大篇幅结构重组，或 `patch_article` 返回未匹配片段时，再回退调用 `open_article_studio` 全量更新（无需传 `mode: "new"`）。

3. **使用本机配图 Skill 生图**：
   - 按用户指定的 Skill 生成配图并保存到本地合法图片路径（支持 `.png` / `.jpg` / `.webp` / `.gif`，≤ 5MB），完成后调用 `open_article_studio({ images: ["/abs/path/to/img.png"], note: "已添加配图" })` 将图片实时回填进右侧画布。

4. **一键翻译为地道英文版 / 增量同步英文版**：
   - 保持观点锋利、母语级自然表达与 Markdown 结构（避免中式机翻腔）。
   - 整篇翻译完成后调用 `open_article_studio({ title, markdown, lang: "en", note: "英文版" })`；如中文修改后仅需增量同步英文版，先 `get_current_article({ lang: "en" })` 对照并用 `patch_article({ lang: "en", edits, note: "同步中文修订" })`。不覆盖中文原稿，画布顶部自动开启 `中 / EN` 无损切换。

5. **将定稿写入当前项目**：
   - 若用户要求写入当前代码仓库，先调用 `get_current_article` 确认最新定稿，再检查当前项目的博客/文档目录结构与规范写入 `.md` 文件，并在对话中返回可点击的文件路径。
