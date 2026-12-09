# Antigravity Telemetry Panel（反重力实时用量监控面板）

一个面向 **Google Antigravity 2.0** 桌面端的轻量级实时用量监控插件（MCP App），在右侧辅助栏或左侧边栏实时展示当前会话与历史会话的关键指标，**零第三方 Python 依赖、复制即用、不占用任何模型上下文**。

## 核心功能

- **本次任务焦点卡**：一目了然查看单次任务的**实时估算费用（人民币）**、**纯模型输出速率（tok/s，已排除工具执行时间）**、**0.1 秒级动态实时计时**与**本次缓存命中率**。
- **通用悬停详卡**：主界面保持简洁克制，鼠标悬停在任意核心指标（费用、速率、缓存、上下文、会话累计、今日总计、最近调用行及顶部控件）上即可弹出结构化详情卡（命中规则、两档单价对照、纯模型耗时、Token 精确拆分、剩余上下文等）。
- **长上下文分段阶梯计费**：支持 `>200k` 等分段阶梯价（自动随 LiteLLM 公开库同步或通过 `pricing.json` 配置），按每一步实际上下文长度自动切档并在界面轻标记。
- **上下文窗口占用**：同时展示已用 token、窗口上限与百分比进度条，按占用比例自动切换绿 / 橙 / 红预警色。
- **当前会话累计 + 今日跨会话总计**：汇总单个会话的轮数、步数、会话费用、总 token、整体缓存命中率、平均速率及输入 / 缓存 / 输出分项；同时展示今日全部会话的跨会话总计费用与 token。
- **最近调用明细**：展示最近 12 步的调用时间、输入 / 缓存 / 输出、单步缓存命中与估算费用，并用左侧蓝条标记当前这一次任务对应的步骤。
- **多会话切换与可调刷新间隔**：默认跟随最新活跃会话，自动刷新间隔支持在面板顶部自定义（**0.5s ～ 60s**，默认 3s，自动持久化），支持手动切换历史会话或暂停刷新，自适应深浅主题。

## 安装方式

**前置条件**：本机已安装 Python 3（无需安装任何第三方依赖，无需 Node.js）。

1. 克隆或下载本仓库到 Antigravity 全局插件目录：
   - **Windows**：
     ```powershell
     git clone https://github.com/hekuanga/antigravity-telemetry-panel.git "$env:USERPROFILE\.gemini\config\plugins\telemetry-panel"
     ```
   - **macOS / Linux**：
     ```bash
     git clone https://github.com/hekuanga/antigravity-telemetry-panel.git ~/.gemini/config/plugins/telemetry-panel
     ```
2. **macOS / Linux 用户注意**：如果系统只有 `python3` 而没有 `python` 命令，请将 `mcp_config.json` 和 `hooks.json` 中的 `"python"` 改为 `"python3"`。
3. 打开 Antigravity，点击右侧辅助栏顶部的 **`+`** 菜单选择 **「用量监控」**（或在左侧边栏直接打开）。如果未立即出现，在设置 → **MCP Servers** 中刷新即可。

## 自定义模型单价、实时汇率与在线同步

费用按**每一步实际使用的模型**逐条匹配计算，优先级为：**本地配置（`pricing.json`） > 在线公开价缓存（`online_prices.json`） > 默认兜底价**；汇率默认每 24 小时自动同步实时 `USD → CNY` 汇率，也支持自定义覆盖。

- **面板内直改（推荐）**：点击面板顶部的 **「单价」** 按钮，可直接修改当前模型的输入 / 缓存 / 输出单价与汇率；点击 **「同步在线」** 会把查到的在线公开价和实时汇率预填到输入框，点击 **「保存并重算」** 才正式覆盖生效，点击 **「撤销」** 或收起则自动还原。
- **手动编辑**：也可以直接编辑插件根目录下的 `pricing.json`（修改 `usd_to_cny` 和 `models` 前缀规则，无需重启客户端）。

> 说明：费用基于本地 `transcript.jsonl` 中的实际调用模型与 token 记录按单价估算，不等同于云端订阅配额或 AI Credits 的实际扣费明细。

## 二次开发（修改前端 UI）

插件已内置打包好的单文件前端 `panel.html`，普通用户无需构建。如需修改界面：

```bash
cd ui
npm install
node build.mjs
```

重新生成根目录的 `panel.html` 后，关闭并重新打开 Antigravity 中的「用量监控」标签页即可看到最新界面。

## 目录结构

```text
telemetry-panel/
├── plugin.json              # 插件清单
├── mcp_config.json          # MCP Server 配置
├── hooks.json               # PreInvocation / PostInvocation 后台计时 Hook
├── pricing.json             # 模型单价、汇率与上下文窗口配置
├── server.py                # 零依赖 Python MCP stdio 服务端
├── panel.html               # 预打包的单文件前端（自适应深浅主题）
├── hooks/
│   └── telemetry_hook.py    # 后台高精度计时脚本
└── ui/                      # 前端源码（TypeScript + esbuild 打包脚本）
    ├── app.ts
    ├── build.mjs
    └── package.json
```

## License

本项目采用 [CC BY-NC 4.0（署名-非商业性使用）](./LICENSE) 协议开源：**允许个人免费使用、修改和署名分享，未经作者书面许可禁止用于任何商业用途。**
