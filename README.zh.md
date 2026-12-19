<div align="center">

<img src="https://raw.githubusercontent.com/isdou/article-studio/main/assets/logo.svg" width="72" height="72" alt="Article Studio Logo" />

# Article Studio

**左侧 AI 旁边的一张「共享活页纸」。**

专为 **Google Antigravity** 打造的极简写作、划线微调与多平台发布 MCP App 插件 · 零配置 · 零外部依赖

<p>
  <a href="https://www.npmjs.com/package/article-studio">
    <img src="https://img.shields.io/npm/v/article-studio?color=2f8bff&style=flat-square&labelColor=eff4fa&label=npm" alt="npm version" />
  </a>
  <img src="https://img.shields.io/badge/host-Antigravity_MCP_App-171717?style=flat-square&labelColor=f4f4f5" alt="Antigravity MCP App" />
  <img src="https://img.shields.io/badge/deps-Zero_Dependencies-10b981?style=flat-square&labelColor=ecfdf5" alt="Zero Dependencies" />
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-52525b?style=flat-square&labelColor=f4f4f5" alt="MIT License" />
  </a>
</p>

<p>
  <a href="./README.md"><b>English README</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://article.isdou.dev/"><b>中文官网</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://article.isdou.dev/en/"><b>English Site</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#10-秒快速安装"><b>快速安装</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://github.com/isdou/article-studio/releases/latest">下载最新版</a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#核心设计共享活页纸">核心设计</a>
</p>

</div>

---

## 核心设计：共享活页纸

在 450px 宽的侧栏里，把一切重型后台与多层顶栏砍干净——只保留 **1 层 44px 顶栏** 与 **2 个状态（写与改 · 导出发布）**，把 90% 的视野还给文字：

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>开纸即写 · 双击原地改</h3>
      <p>打开就是一张可打字的活页纸，可直接敲字、拖入 <code>.md</code> 或图片，也可一键让左侧 AI 读当前项目代码起稿。阅读态下<b>双击任意段落原地微调</b>，滚动条纹丝不动。</p>
    </td>
    <td width="33%" valign="top">
      <h3>划线不劫持复制 · 单条微 Diff</h3>
      <p>拖选文字仅浮出不抢焦点的迷你条（<b>批注 / 改字 / 复制</b>，原生 <code>Cmd+C</code> 100% 畅通）；点「改字」0 秒原地改错字。AI 局部修改后，点击任意绿底可对比原句并<b>单条保留或撤回</b>。</p>
    </td>
    <td width="33%" valign="top">
      <h3>不偷袭左聊 · 可微调发布</h3>
      <p>所有调用 AI 的动作均支持<b>静默暂存到左侧输入框</b>，绝不打断你正在跑的代码/发版任务。右上角「导出」收拢<b>公众号 / 小红书无水印套卡 / Twitter（中文 140 字加权） / 抖音 / 写入项目</b>，每张卡每条推文均可原地微调。</p>
    </td>
  </tr>
</table>

---

## 10 秒快速安装

### 方式一：直接发给你的 AI 助手（推荐）

```text
帮我安装 Article Studio 插件：https://github.com/isdou/article-studio
```

> **AI 助手执行指令**：运行 `npx -y article-studio`（或 `curl -fsSL https://raw.githubusercontent.com/isdou/article-studio/main/install.sh | bash`）完成安装并激活，提示用户在右侧边栏 `+` 打开 **Article Studio**。

### 方式二：终端一行命令安装 / 更新

```bash
npx -y article-studio
```

或使用 Shell 脚本：

```bash
curl -fsSL https://raw.githubusercontent.com/isdou/article-studio/main/install.sh | bash
```

### 方式三：使用 `agy` 原生命令或手动安装

```bash
agy plugin install https://github.com/isdou/article-studio
```

或从 [Releases](https://github.com/isdou/article-studio/releases/latest) 下载 `article-studio.zip` 解压至 `~/.gemini/config/plugins/article-studio/`。

### 卸载

```bash
npx -y article-studio uninstall
```

---

## 说明与常见问题

- **推荐打开方式**：在 Antigravity **右侧边栏点 `+` → 选择「Article Studio」**，自动跟随宿主深浅主题并与左侧主对话联动。
- **数据存储**：文章元数据、历史版本、平台微调与 SHA-256 去重图片分层保存在 `~/.gemini/config/plugin-data/article-studio/`，升级插件不丢稿。
- **环境要求**：Google Antigravity + Node.js `20+`（零外部 npm 依赖；Windows 需安装 Git Bash）。
- **与 `antigravity-isdou-theme` 的关系**：完全独立，无需任何主题即可单独安装；`antigravity-isdou-theme v0.6.16+` 会自动拉取本仓库同一份正式包。

<div align="center">
  <br />
  <sub>Made by <a href="https://isdou.com">isdou</a> · MIT License</sub>
</div>
