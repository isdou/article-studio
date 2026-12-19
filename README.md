<div align="center">

<img src="https://raw.githubusercontent.com/isdou/article-studio/main/assets/logo.svg" width="72" height="72" alt="Article Studio Logo" />

# Article Studio

**A shared loose-leaf writing canvas next to your AI chat.**

Zero-dependency Model Context Protocol (MCP) server & MCP App for **Google Antigravity** — side-pane drafting, highlight annotations, surgical micro-diff review, explicit version snapshots, and multi-platform export.

<p>
  <a href="https://www.npmjs.com/package/article-studio">
    <img src="https://img.shields.io/npm/v/article-studio?color=2f8bff&style=flat-square&labelColor=eff4fa&label=npm" alt="npm version" />
  </a>
  <img src="https://img.shields.io/badge/MCP-Server_%26_App-171717?style=flat-square&labelColor=f4f4f5" alt="MCP Server & App" />
  <img src="https://img.shields.io/badge/deps-Zero_Dependencies-10b981?style=flat-square&labelColor=ecfdf5" alt="Zero Dependencies" />
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-52525b?style=flat-square&labelColor=f4f4f5" alt="MIT License" />
  </a>
</p>

<p>
  <a href="./README.zh.md"><b>简体中文 README</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://article.isdou.dev/en/"><b>Official Site (EN)</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://article.isdou.dev/"><b>中文官网</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://article.isdou.dev/llms.txt"><b>llms.txt</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#mcp-tools"><b>MCP Tools</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#quick-install"><b>Quick Install</b></a>
</p>

</div>

---

## Core Design: Shared Loose-Leaf Canvas

Built for a narrow 450px side pane beside your AI conversation — one clean 44px top bar, two focused modes (**Write & Revise** and **Export & Publish**), giving 90% of the viewport back to your writing:

- **Open & Write / Double-Click Inline Edit**: Opens straight into an editable loose-leaf sheet. Drag in `.md` files or images, draft directly from workspace source code, and double-click any paragraph in reading mode to edit in place without losing scroll position.
- **Highlight Annotations & Granular Micro-Diffs**: Selecting text surfaces a non-intrusive floating bar (**Annotate / Quick Fix / Copy**) while leaving native `Cmd+C` untouched. AI revisions apply via `patch_article` with per-change inline green micro-diffs you can accept or revert individually.
- **Session-Isolated Versioning & Multi-Platform Export**: Drafts are isolated per conversation folder with code-like version snapshots, bilingual `ZH / EN` switching, SHA-256 deduplicated image storage, and ready-to-paste formatting for **WeChat Official Account**, **Xiaohongshu cards**, **X / Twitter threads**, **Douyin scripts**, and local Markdown files.

---

## MCP Tools

Article Studio exposes a standard `stdio` MCP server (`src/server.mjs`) with zero external npm dependencies:

| Tool | Purpose |
| --- | --- |
| `open_article_studio` | Open or create a draft in the side-pane canvas, attach local images, save `zh`/`en` translations, and record a version snapshot. |
| `get_current_article` | Read the latest title and Markdown content of the active canvas article (including human inline edits) before making revisions. |
| `patch_article` | Apply surgical sequential `{ find, replace }` edits with automatic version snapshots and inline micro-diff highlights in the canvas. |
| `article_studio_rpc` | Internal UI RPC bridge used by the `ui://article-studio/app.html` MCP App resource (zero chat token cost). |

### MCP Resource

- `ui://article-studio/app.html` (`text/html;profile=mcp-app`) — Interactive Article Studio side-pane & global canvas UI.

---

## Quick Install

### Option 1: Install as a Google Antigravity Plugin (Recommended)

```bash
npx -y article-studio
```

Or via the shell installer:

```bash
curl -fsSL https://raw.githubusercontent.com/isdou/article-studio/main/install.sh | bash
```

Or via `agy` CLI:

```bash
agy plugin install https://github.com/isdou/article-studio
```

### Option 2: Run as a Standalone MCP Server (`stdio`)

Any MCP-compatible host can launch the stdio server directly with Node.js 20+:

```json
{
  "mcpServers": {
    "article-studio": {
      "command": "node",
      "args": ["src/server.mjs"],
      "env": {
        "ARTICLE_STUDIO_DATA_DIR": "/path/to/article-studio-data"
      }
    }
  }
}
```

### Uninstall

```bash
npx -y article-studio uninstall
```

---

## Requirements & Storage

- **Runtime**: Node.js `20+` (zero external runtime npm dependencies; macOS, Linux, and Windows with Git Bash).
- **Host**: Google Antigravity (full interactive MCP App canvas) or any standard MCP stdio client.
- **Local Data**: Articles, version history, platform drafts, and SHA-256 deduplicated images are stored locally in `~/.gemini/config/plugin-data/article-studio/` (override with `ARTICLE_STUDIO_DATA_DIR`).

## License

Released under the [MIT License](./LICENSE).

<div align="center">
  <br />
  <sub>Made by <a href="https://isdou.com">isdou</a> · <a href="./README.zh.md">简体中文文档</a></sub>
</div>
