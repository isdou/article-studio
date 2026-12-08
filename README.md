<div align="center">

<img src="https://raw.githubusercontent.com/isdou/article-studio/main/assets/logo.svg" width="72" height="72" alt="Article Studio Logo" />

# Article Studio

**左聊写稿，右画布划线改完直接发。**

专为 **Google Antigravity** 打造的独立写作与多平台排版插件 · 零配置继承当前对话模型与项目代码 · 零外部依赖

<p>
  <a href="https://www.npmjs.com/package/article-studio">
    <img src="https://img.shields.io/badge/npm-v2.0.0-171717?style=flat-square&labelColor=f4f4f5" alt="npm v2.0.0" />
  </a>
  <img src="https://img.shields.io/badge/host-Antigravity_Plugin-171717?style=flat-square&labelColor=f4f4f5" alt="Antigravity Plugin" />
  <img src="https://img.shields.io/badge/deps-Zero_Dependencies-10b981?style=flat-square&labelColor=ecfdf5" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/license-MIT-52525b?style=flat-square&labelColor=f4f4f5" alt="MIT License" />
</p>

<p>
  <a href="#10-秒独立安装无需安装任何主题"><b>快速安装</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://github.com/isdou/article-studio/releases/latest">下载最新版</a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#核心工作流左聊右画布">核心工作流</a>
</p>

</div>

---

## 核心工作流（左聊右画布）

不需要填表单，不需要配 API Key，也不在右侧多造一个打架的对话框——**100% 复用你左侧 Antigravity 主对话的模型、当前项目代码与全部本机 Skills**，右侧专注把审稿、配图和发布做到极致：

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>左边主对话写稿</h3>
      <p>零配置直连当前对话模型与工作区。4 张场景卡一键起稿：读当前项目代码写 SEO/产品文、把本段对话整理成文章、从一句想法开写，或导入电脑已有 <code>.md</code>。</p>
    </td>
    <td width="33%" valign="top">
      <h3>右边划线批注改稿</h3>
      <p>拖选多处文字写下修改意见并淡黄高亮，攒齐后再可选补充一句总提示词一键发送，或点<b>「挂到左侧输入框」</b>变成上下文药丸继续聊；自动记录 <code>v1 / v2 / v3</code> 版本随时回退。</p>
    </td>
    <td width="33%" valign="top">
      <h3>双语、配图与多平台导出</h3>
      <p>自由选本机配图 Skill 或本地传图；一键<b>译 EN</b> 与无损 <code>中 / EN</code> 切换；实时预览并导出<b>公众号富文本 / 小红书 3:4 PNG 卡片 / Twitter Thread / 抖音口播</b>，或一键写入当前项目目录。</p>
    </td>
  </tr>
</table>

---

## 10 秒独立安装（无需安装任何主题）

> 本插件完全独立，**不依赖** `antigravity-isdou-theme`（如果你已经装了 `antigravity-isdou-theme v0.6.15+`，它已内置挂载，无需重复安装）。

### 方式一：发给你的 AI 助手（推荐）

直接把这句话发给 **Antigravity**：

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

或从 [Releases](https://github.com/isdou/article-studio/releases/latest) 下载 `article-studio-v2.0.0.zip`，解压放到 `~/.gemini/config/plugins/article-studio/`。

### 卸载

```bash
npx -y article-studio uninstall
```

---

## 环境要求

- **宿主**：Google Antigravity（支持 MCP Apps 右侧边栏 `aux_pane` 与全局视图 `global`）
- **运行时**：Node.js `20+`（零外部 npm 依赖，开箱即跑）

<div align="center">
  <br />
  <sub>Made by <a href="https://isdou.com">isdou</a> · MIT License</sub>
</div>
