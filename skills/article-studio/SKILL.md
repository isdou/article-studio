---
name: article-studio
description: 左聊右活页纸写作插件：左侧主对话用当前模型与项目代码写稿/改稿，右侧 Article Studio 活页纸专注双击原地微调、划线批注、patch_article 局部微 Diff 单条验收/撤回、中/EN 无损双语切换与可微调的多平台发布导出。
---

# Article Studio（共享活页纸协作协议 v3.0）

当用户要求打开 Article Studio，或收到来自 `[Article Studio · ...]` 的写作、划线修改、翻译、配图或写入项目指令时，严格按以下闭环执行：

1. **静默回填原则（严禁长文刷屏污染左侧对话）**：
   - 凡通过 `open_article_studio` 或 `patch_article` 把内容同步到右侧画布后，左侧对话**只回复 1 行简短状态确认**（如「已推到右侧画布（初稿）」或「已按 3 处批注局部替换」），不要把几千字正文重复吐在聊天记录里。

2. **写全新文章 / 读项目写稿 / 整理对话成文**：
   - 直接复用当前对话的模型、工作区真实源码与聊天上下文（严禁编造功能）。
   - 完成后调用 `open_article_studio`，传入 `mode: "new"`、`title`、完整 `markdown` 与简短 `note`。

3. **按划线批注修改（首选 `patch_article` 局部替换）**：
   - 若提示正文已被用户手改、切版本或处于英文视图，或当前对话尚未读过最新全文，**先调用 `get_current_article` 核对最新原文**。
   - 优先调用 `patch_article({ articleId, lang, edits: [{ find, replace }], note })` 仅替换受影响片段，右侧活页纸会自动绿底标出每处改动，供用户逐条「✓ 保留」或「↩ 仅撤回这条」。
   - 仅当需要通篇重写或 `patch_article` 找不到片段时，再回退调用 `open_article_studio`。

4. **双语翻译与增量同步**：
   - 意译为地道母语级英文（保持观点锋利与 Markdown 结构），完成后调用 `open_article_studio({ articleId, title, markdown, lang: "en", note: "英文版" })`；不覆盖中文主稿。

5. **配图与写入当前项目**：
   - 配图：调用本机合适生图工具生成合法图片（`.png/.jpg/.webp/.gif`，≤ 5MB），再调用 `open_article_studio({ articleId, images: ["/abs/path/img.png"], note: "已添加配图" })` 回填。
   - 写入项目：先调用 `get_current_article` 确认最新定稿，再按项目博客/文档目录规范写入 `.md` 文件并返回文件路径。
