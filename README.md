<div align="center">

<img src="https://raw.githubusercontent.com/isdou/article-studio/main/assets/logo.svg" width="72" height="72" alt="Article Studio Logo" />

# Article Studio

**左聊写稿，右画布划线改完直接发。**

专为 **Google Antigravity** 打造的独立写作与多平台排版插件 · 零配置继承当前对话模型与项目代码 · 零外部依赖

<p>
  <a href="https://www.npmjs.com/package/article-studio">
    <img src="https://img.shields.io/badge/npm-v2.1.0-171717?style=flat-square&labelColor=f4f4f5" alt="npm v2.1.0" />
  </a>
  <img src="https://img.shields.io/badge/host-Antigravity_Plugin-171717?style=flat-square&labelColor=f4f4f5" alt="Antigravity Plugin" />
  <img src="https://img.shields.io/badge/deps-Zero_Dependencies-10b981?style=flat-square&labelColor=ecfdf5" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/license-MIT-52525b?style=flat-square&labelColor=f4f4f5" alt="MIT License" />
</p>

<p>
  <a href="#10-秒快速安装"><b>快速安装</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://github.com/isdou/article-studio/releases/latest">下载最新版</a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#核心工作流左聊右画布">核心工作流</a>
</p>

</div>

---

## 核心工作流（左聊右画布）

不需要填表单，不需要配 API Key，也不在右侧多造一个打架的对话框——**100% 复用左侧 Antigravity 主对话的模型、当前项目代码与全部本机 Skills**，右侧专注把审稿、配图和发布做到极致：

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>左边主对话写稿</h3>
      <p>零配置直连当前对话模型与工作区。4 张场景卡一键起稿：读当前项目代码写 SEO/产品文、把本段对话整理成文章、从一句想法开写，或直接拖入/导入电脑里的 <code>.md</code> 文件。</p>
    </td>
    <td width="33%" valign="top">
      <h3>右边划线批注 + 局部微 Diff</h3>
      <p>拖选任意文字写批注并淡黄高亮，攒齐后可选补充总提示词点<b>「发回左侧修改 →」</b>，或<b>「暂存到左侧输入框」</b>继续聊。模型通过 <code>patch_article</code> 仅替换被批注的句子，画布原地绿底高亮验收，并自动保存 <code>v1 / v2 / v3</code> 版本随时回退。</p>
    </td>
    <td width="33%" valign="top">
      <h3>双语、配图与四平台导出</h3>
      <p>调用本机配图 Skill 或直接拖拽图片上画布；一键<b>译 EN</b> 与无损 <code>中 / EN</code> 切换（中文改稿后自动亮起同步提醒点）；实时预览并导出<b>公众号富文本 / 小红书 3:4 PNG 卡片包 / Twitter Thread / 抖音口播</b>，或一键写入当前项目。</p>
    </td>
  </tr>
</table>

---

## 10 秒快速安装

### 方式一：直接发给你的 AI 助手（推荐）

把这句话发给 **Antigravity**：

```text
帮我安装 Article Studio 插件：https://github.com/isdou/article-studio
```

> **AI 助手执行指令**：直接运行 `npx -y article-studio`（或 `curl -fsSL https://raw.githubusercontent.com/isdou/article-studio/main/install.sh | bash`）即可完成安装并激活；完成后提醒用户在右侧边栏 `+` 菜单打开 **Article Studio**。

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

或从 [Releases](https://github.com/isdou/article-studio/releases/latest) 下载 `article-studio.zip`，解压放到 `~/.gemini/config/plugins/article-studio/`。

### 卸载

```bash
npx -y article-studio uninstall
```

---

## 使用说明与常见问题

- **推荐打开方式**：在 Antigravity **右侧边栏点 `+` → 选择「Article Studio」**，可与左侧主对话无缝联动（一键发送批注、调用项目代码与本机配图 Skill）。也可以在顶栏以全屏视图独立打开，用于专注编辑、拖拽导图与四平台导出。
- **数据存储位置**：所有文章与配图默认按「文章元数据 + 去重图片资产」分层保存在 `~/.gemini/config/plugin-data/article-studio/`，升级或重装插件不会丢失草稿。
- **环境要求**：Google Antigravity + Node.js `20+`（零外部 npm 依赖，macOS / Linux 开箱即跑；Windows 需安装 Git Bash）。
- **与 `antigravity-isdou-theme` 的关系**：Article Studio 完全独立，**无需安装任何主题**即可单独使用；如果你使用 `antigravity-isdou-theme`，主题会自动拉取本仓库同一份正式包，不产生双份冲突。

<div align="center">
  <br />
  <sub>Made by <a href="https://isdou.com">isdou</a> · MIT License</sub>
</div>
