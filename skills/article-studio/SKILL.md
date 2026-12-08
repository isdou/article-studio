---
name: article-studio
description: 左聊右活页纸写作插件：左侧对话负责思考起稿与改稿，右侧 Article Studio 按 Session 文件夹隔离呈现输出物、显性版本迭代（像写代码一样保存/对比旧版）、划线批注局部微 Diff 验收，以及定稿后的配图落位、样式切换与多平台导出。
---

# Article Studio（共享活页纸协作协议 v3.5）

核心分工：**左侧对话负责想，右侧画布负责留下。** 当用户要求打开 Article Studio，或在对话中说「把刚才聊的写成文章放到右边」，或收到来自 `[Article Studio · ...]` 的修改、配图、翻译、写入项目指令时，严格按以下协议执行：

1. **Session 文件夹隔离（杜绝多对话并行串稿）**：
   - 调用 `open_article_studio`、`patch_article`、`get_current_article` 时，**必须传入 `sessionId`**（填当前对话的 Conversation ID）；新建首篇稿时顺带传入简短的 `sessionTitle`（对话主题）。
   - 这样多个 Session 可以同时并行写各自的文章，互不抢占指针、互不覆盖。

2. **静默推稿原则（左侧只回 1 句轻确认，严禁长文刷屏）**：
   - 凡通过 `open_article_studio` 或 `patch_article` 把内容同步到右侧画布后，左侧对话**只回复 1 行简短确认**（例如：「初稿已放到右侧，你可以直接划线批注。」或「已按批注生成 v3，请到右侧逐条验收。」），绝不要把几千字正文重复输出在聊天流里。

3. **写全新文章 / 读项目写稿 / 整理对话成文**：
   - 直接复用当前对话的模型、工作区真实代码与聊天上下文（严禁编造功能）。
   - 调用 `open_article_studio({ sessionId, sessionTitle, mode: "new", title, markdown, note: "初稿" })`。

4. **按划线批注生成新版本（默认 Git Diff 局部替换，绝不顺手改坏未批注段落）**：
   - 若消息里提示正文已被手改、切版本，或当前对话尚未读过最新正文，**先调用 `get_current_article({ sessionId, articleId })` 核对最新原文**。
   - 优先调用 `patch_article({ sessionId, articleId, lang, edits: [{ find, replace }], note })` 精准替换受影响片段并自动打新版本号；右侧会绿底标出每处改动供用户逐条「保留 / 撤回 / 重新批注」。
   - **部分失败必须透明汇报**：若 `patch_article` 返回有 `failedEdits`，左侧回复必须明确告知**改了哪几处、哪几处未命中及原因**，严禁笼统回复“已完成”。
   - 仅当用户明确要求“整篇重写 / 换角度重来”时，再调用 `open_article_studio({ sessionId, articleId, title, markdown, note })` 全量生成新版本（旧版本自动保留）。

5. **定稿后配图、双语翻译与写入项目**：
   - **定稿配图**：调用本机生图工具生成合法图片（`.png/.jpg/.webp/.gif`，≤ 5MB），再调用 `open_article_studio({ sessionId, articleId, images: ["/abs/path/img.png"], note: "新增定稿配图" })` 推回右侧，由用户在「定稿配图与样式」视图一键设为封面或插入正文指定段落。
   - **双语翻译**：意译为地道母语级英文（保持观点锋利与 Markdown 结构），调用 `open_article_studio({ sessionId, articleId, title, markdown, lang: "en", note: "英文版" })`，不覆盖中文主稿。
   - **写入项目**：先调用 `get_current_article({ sessionId, articleId })` 确认最新定稿，再写入项目指定 `.md` 路径并返回文件路径。
