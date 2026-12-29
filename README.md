# Antigravity Telemetry Panel

> 为 **Google Antigravity 2.0** 打造的实时用量与性能监控面板 —— 一眼看清每次对话花了多少钱、跑得多快、缓存省了多少、上下文还剩多少、子代理花了多少。

**零第三方 Python 依赖 · 单文件前端 · 不占用任何模型上下文**

---

## 为什么做这个插件？

在使用 Antigravity 处理复杂任务时，原生聊天窗口默认只展示对话内容，看不到**单次任务消耗了多少费用、模型输出速率有多快、缓存命中了多少、上下文快满了吗、子代理一共烧了多少 Token**。

**Antigravity Telemetry Panel** 作为常驻右侧辅助栏（或左侧整页）的轻量级 MCP App，直接增量读取本地会话日志并结合后台高精度计时 Hook 工作：

- **三页签与宽屏双栏自适应**：窄侧栏提供 `实时 / 明细 / 配置` 三页签；左侧整页宽屏（`>= 920px`）自动切为左「看板」+ 右「明细」双栏布局，一次看全实时指标与调用流水。
- **表面极简 + 统一悬停详卡**：主界面只放核心实时结论，鼠标移到任意指标、行项或按钮上即弹出统一风格详情浮层，无截断、无弹窗打扰。
- **自动跟随 + 一键回自动**：默认自动跟随你在任意会话发出的最新消息；手动锁定时顶栏露出「回自动」按钮一键恢复。
- **不花额外 Token**：所有统计均在本地完成，不向模型上下文注入任何内容；隐藏页签自动暂停轮询，空闲时跳过无变化 DOM 重绘。

---

## 界面预览

| 实时监控（浅色模式） | 配置页与运行自检 | 深色模式 · 模型与子代理下钻 |
| :---: | :---: | :---: |
| <img src="./assets/panel-overview.png" width="260" alt="实时监控浅色模式" /> | <img src="./assets/panel-pricing-hover.png" width="260" alt="配置页与运行自检" /> | <img src="./assets/panel-dark.png" width="260" alt="深色模式模型与子代理下钻" /> |

**宽屏双栏看板（左侧整页视图 `>= 920px`）**

<p align="center">
  <img src="./assets/panel-wide.png" width="820" alt="宽屏双栏看板与7日费用趋势" />
</p>

---

## 核心功能

### 1. 「实时」页签
- **本次任务看板**：
  - **实时估算费用（人民币）**：按每一步实际模型与长上下文阶梯价逐条算价，支持合并子代理（Subagent）消耗与单轮超预算变色预警。
  - **纯模型输出速率（`tok/s`）**：自动剥离工具执行等待时间，只衡量模型真实吐字速度。
  - **0.1 秒级动态秒表**：任务运行中在顶部状态条实时跳动，任务完成、取消或 `/compact` 后立即定格。
  - **本次缓存命中率**：直观评估提示词缓存是否生效。
- **上下文窗口预警**：进度条按 60% / 80% 自动绿 / 橙 / 红变色，并为分段阶梯模型绘制加价阈值刻度线；执行 `/compact` 上下文压缩后立即同步反映压缩结果，悬停可查剩余 Token 与距阶梯加价阈值的余量。
- **当前会话累计 & 今日全部会话**：并排呈现当前会话与今日 `00:00` 起全部会话的费用与 Token（当前会话变动时今日总计同步刷新）；点击卡片可直达模型分布或跨天统计，超预算时即使在「极简」模式下也在顶部状态条挂出预警徽章。
- **子代理完整对账与快捷跳转**：开启合并子代理后，费用、Token 拆分与按模型分布均同步归并；点击顶部模型/单价标签直达单价配置。
- **近期动态**：快速浏览最新调用流水，支持「仅本次」筛选与分页。

### 2. 「明细」页签
- **调用流水**：全量倒序分页浏览（支持页码跳转、自适应高度或固定每页条数），左侧蓝条标出本次任务步骤，标注 `压缩`（`CHECKPOINT`）与 `200k+` 阶梯加价步骤。
- **按模型分布 & 子代理下钻**：按费用占比排序展示当前会话所有调用模型；若派生了子代理，下方列出各子代理卡片，点击可进入查看完整流水并通过顶部提示条一键返回主会话。
- **跨天统计（今日 / 近7日 / 本月）**：支持切换周期并展示每日费用趋势柱状图与根会话排行（自动归并子代理），点击任意会话直接切换查看。
- **一键复制导出**：支持一键复制当前会话的 **Markdown 摘要报告** 或 **调用流水 CSV**（若流水尚未拉全会自动补齐，且尊重「仅本次」筛选，反馈复制条数）。

### 3. 「配置」页签
- **视图预设与模块化布局**：内置「极简 / 平衡 / 全量」三套预设，支持逐个勾选模块显隐、调整上下顺序，以及调整信息密度（常驻单价、Token 拆解、全列展示、卡片边框、合并子代理消耗、侧栏默认锁定首屏会话开关）。
- **轮询与预算设置**：刷新间隔支持 **`0.5s ~ 60s`** 持久化；每页条数支持自适应或 `4 ~ 50` 手动设定；可选配置「今日预警」与「单轮预警」人民币阈值。
- **模型单价、供应商、分段阶梯与实时汇率**：
  - 优先级：**本地自定义覆盖（`pricing.local.json`） > 在线公开价缓存（`online_prices.json`） > 仓库内置默认价（`pricing.json`） > `default`**。
  - 一键并发同步 **OpenRouter + LiteLLM** 公开价与多供应商选项（默认优先官方直连），并每 24 小时后台静默更新实时 `USD → CNY` 汇率；只改模型单价而未动汇率框时，不会误锁死自动实时汇率。
  - 支持在配置页点击当前会话已用模型芯片快速载入编辑、增删分段阶梯价、删除单个本地覆盖、恢复每 24h 自动实时汇率。
- **运行状态自检**：底部展示计时 Hook 最近心跳状态，便于排查未触发或 Python 路径异常。

> **口径说明**：费用基于本地 `transcript.jsonl` 记录的真实模型与 Token 数按 API 单价估算，用于本地开销观测，不等同于云端订阅配额或 AI Credits 的实际扣费账单。

---

## 快速安装

**前置条件**：本机已安装 Python 3（无需任何第三方 Python 库，也无需 Node.js）。

### 1. 安装插件挂载

**方式 A（推荐）：使用自动检测 Python 的安装脚本**

在任意目录克隆仓库后运行对应脚本，脚本会自动检测 `python` / `py -3` / `python3`（需 3.9+）并在 `~/.gemini/config/plugins/telemetry-panel` 生成轻量实体挂载配置指向仓库目录：

- **Windows（PowerShell）**：
  ```powershell
  git clone https://github.com/hekuanga/antigravity-telemetry-panel.git
  cd antigravity-telemetry-panel
  .\install.ps1
  ```
- **macOS / Linux**：
  ```bash
  git clone https://github.com/hekuanga/antigravity-telemetry-panel.git
  cd antigravity-telemetry-panel
  bash ./install.sh
  ```

**方式 B：直接克隆到 Antigravity 全局插件目录**

- **Windows（PowerShell）**：
  ```powershell
  git clone https://github.com/hekuanga/antigravity-telemetry-panel.git "$env:USERPROFILE\.gemini\config\plugins\telemetry-panel"
  ```
- **macOS / Linux**：
  ```bash
  git clone https://github.com/hekuanga/antigravity-telemetry-panel.git ~/.gemini/config/plugins/telemetry-panel
  ```
  > 如系统只有 `python3` 而没有 `python` 命令，请把插件目录下 `mcp_config.json` 和 `hooks.json` 中的 `"python"` 改为 `"python3"`。

### 2. 打开监控面板

1. 打开 **Antigravity**，点击右侧辅助栏顶部的 **`+`** 菜单，选择 **「用量监控」** 即可常驻使用（默认**自动跟随**最近交互会话；手动切到某个会话时顶栏会出现「回自动」按钮一键恢复。如需多会话并排监控，可在「配置」中开启「侧栏打开时默认锁定首屏会话」；也可从左侧导航栏 `Plugins → 用量监控` 以宽屏双栏整页模式常驻使用）。
2. 如果菜单中暂未出现，在设置 → **MCP Servers** 里刷新一次 `telemetry-panel_monitor` 即可。

---

## 二次开发与测试

插件已内置打包好的单文件前端 `panel.html`，普通用户无需构建。如需修改前端界面：

```bash
cd ui
npm install
npm run build
npm test
```

后端单元测试（纯 Python 标准库）：

```bash
python -m unittest discover -s tests -v
```

重新生成 `panel.html` 后，关闭并重新打开 Antigravity 中的「用量监控」标签页即可生效；若修改了 `server.py` 或 `telemetry/`，在设置 → **MCP Servers** 刷新 `telemetry-panel_monitor` 即可。

---

## License

本项目采用 [CC BY-NC 4.0（署名-非商业性使用）](./LICENSE) 协议开源：**允许个人免费使用、修改与署名分享，未经作者书面许可禁止用于任何商业用途。**
