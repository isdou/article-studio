<div align="center">

<img src="https://raw.githubusercontent.com/isdou/article-studio/main/assets/logo.svg" width="72" height="72" alt="Article Studio Logo" />

# Article Studio

**A shared loose-leaf writing canvas next to your AI chat.**

Zero-dependency writing, highlight annotation, granular micro-diff review, explicit version snapshots, and multi-platform publishing MCP App built for **Google Antigravity**.

<p>
  <a href="https://article.isdou.dev/en/"><b>Official Site (EN)</b></a>
  &nbsp;·&nbsp;
  <a href="https://article.isdou.dev/"><b>中文官网</b></a>
  &nbsp;·&nbsp;
  <a href="./README.md"><b>中文 README</b></a>
  &nbsp;·&nbsp;
  <a href="https://article.isdou.dev/llms.txt"><b>llms.txt</b></a>
</p>

<p>
  <a href="https://www.npmjs.com/package/article-studio"><img src="https://img.shields.io/npm/v/article-studio?color=2f8bff&style=flat-square&labelColor=eff4fa&label=npm" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/host-Antigravity_MCP_App-171717?style=flat-square&labelColor=f4f4f5" alt="Antigravity MCP App" />
  <img src="https://img.shields.io/badge/deps-Zero_Dependencies-10b981?style=flat-square&labelColor=ecfdf5" alt="Zero Dependencies" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-52525b?style=flat-square&labelColor=f4f4f5" alt="MIT License" /></a>
</p>

</div>

---

## Core Design: Shared Loose-Leaf Canvas

- **Open & Write / Double-Click Inline Edit**: Opens straight into a distraction-free document sheet. Drop in `.md` files or images, draft directly from workspace code, and double-click any paragraph in reading mode to edit in place without losing scroll position.
- **Highlight Annotations & Granular Micro-Diffs**: Selecting text reveals a non-intrusive floating bar (Annotate / Quick Fix / Copy) while keeping native `Cmd+C` intact. AI revisions apply via `patch_article` with green inline micro-diffs you can accept or revert per change.
- **Explicit Version Snapshots & Multi-Platform Export**: Session-isolated local folders with code-like version comparison, bilingual mode, image placement, and ready-to-paste formatting for Markdown, WeChat, X/Twitter, and Xiaohongshu.

## MCP Tools

- `open_article_studio` — Push or create a draft in the side-pane canvas.
- `get_current_article` — Read the latest human-edited text before applying revisions.
- `patch_article` — Surgical `find/replace` edits that automatically create a new version snapshot and highlight diffs.
- `article_studio_rpc` — Canvas operations with zero LLM chat token consumption.

## 10-Second Install

```bash
npx -y article-studio
```

Or via the GitHub shell installer:

```bash
curl -fsSL https://raw.githubusercontent.com/isdou/article-studio/main/install.sh | bash
```

Requires **Node.js 20+** and **Google Antigravity** (macOS / Linux / Windows). Uninstall with `npx -y article-studio uninstall`.

## License

Released under the [MIT License](./LICENSE).
