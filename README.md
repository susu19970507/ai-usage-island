# AI Usage Island · AI 用量灵动岛

AI Usage Island 是一款基于 Electron 的 Windows 桌面工具。你可以在屏幕顶部查看 AI 订阅额度、API 余额和下一次重置时间。内置 17 个服务，支持为同一服务添加多个账号。开启游戏免打扰后，进入全屏游戏时悬浮窗会自动隐藏。

[快速开始](#快速开始) · [Token 用量](#token-用量) · [账号与排版中心](#账号与排版中心) · [支持的服务](#支持的服务) · [数据与隐私](#数据与隐私)

## 灵动岛预览

<p align="center">
  <img src="./docs/screenshots/capsule.png" width="439" alt="常驻胶囊显示 Codex 和 Claude 的已用比例、DeepSeek 余额及重置倒计时">
  <br>
  <img src="./docs/screenshots/island.png" width="700" alt="极光磨砂主题的双列面板，展示六个模拟账号的周期额度、倒计时和余额明细">
</p>

> 本页截图使用模拟数据，Token 视图由无界面浏览器渲染，其余截图由 Electron 离屏渲染。

**怎样读懂胶囊里的数字？** 以图中的 Codex 为例，5 小时额度已用 42%，每周额度已用 68%。胶囊显示用量最高的那一项，即 `CDX 68%`。`+3` 表示还有三个账号未在胶囊中显示。把鼠标移到胶囊上，就能展开查看两个周期各自的重置时间。

- **收起与展开**　开启自动隐藏后，空闲时只保留顶部 6 px 细条，鼠标点击可以穿透。关闭自动隐藏后，胶囊常驻。按 `Alt + Shift + U` 也能展开或收起面板。
- **查看与刷新**　点击顶部的「已用」切换到「剩余」。胶囊显示最近一次重置的倒计时。倒计时每秒更新，归零时自动刷新对应账号。也可以单独刷新一张卡片，或刷新全部账号。
- **游戏免打扰**　默认开启。检测到独占全屏或无边框全屏游戏时，灵动岛会隐藏。退出全屏后自动恢复，不抢焦点。

## 快速开始

在 Windows 上安装 Git 和带有 npm 的 Node.js，然后在 PowerShell 中运行以下命令。

```powershell
git clone https://github.com/susu19970507/ai-usage-island.git
cd ai-usage-island
npm ci
npm start
```

首次启动后，点击灵动岛右上角的 **＋**，选择服务并按提示配置连接。可以先点「测试连接」查看结果，再添加账号。

安装依赖后也可以双击 `launch.vbs` 启动，避免打开命令行窗口。运行 `npm test` 可执行单元测试。

如需构建独立 Windows 可执行文件（同时生成免解压高速启动目录 `dist/win-unpacked/AI Usage Island.exe` 与单文件便携版 `dist/AI-Usage-Island-<version>-portable.exe`）：

```powershell
npm run dist
```

如需进一步跳过 Windows 资源管理器对 `HKCU\Run` 约 10 秒的开机序列化延迟，可运行以下脚本（会弹出标准 Windows UAC 确认框）改用计划任务零延迟登录自启：

```powershell
npm run autostart:fast      # 启用零延迟登录计划任务并清理重复 HKCU\Run 项
npm run autostart:fast:off  # 取消计划任务
```

## Token 用量

展开灵动岛，点击左上角的 **Token**。顶部支持在 **全部汇总**、**Magpie 网关**、**Codex 本机**（`~/.codex/sessions`）、**Antigravity 本机**（`~/.gemini/antigravity/conversations/*.db`）以及自动检测的 CLI / **Gemini 趋势** 间切换；同时支持按「今天」「7 天」「30 天」「全部」（本机全量历史累计）切换趋势指标（用量 / 缓存 / 次数）、悬停查看分时段明细、按服务商或「有额度」筛选、搜索排序，以及联动展示各模型对应的实时额度与重置倒计时。点击「概览」返回。

<p align="center">
  <img src="./docs/screenshots/tokens.png" width="434" alt="模拟的 Token 用量页，支持多来源切换、实时活跃模型与速率、按小时趋势、缓存命中率与实时倒计时额度">
</p>

- **多来源汇总总账与隔离统计**　Token 页默认展示 **全部汇总** 总账，跨渠道合并 Magpie 网关、Codex 本机、Antigravity 与已检测到的 CLI（Claude Code / Gemini CLI / OpenCode）总 Token、总官方 API 预估费用和缓存总节省；每个来源的推理计费口径各自精确计算，并支持点击渠道卡片勾选或排除任意来源以防代理重复计数，也可随时切到单个来源独立查看。
- **Gemini 百分比消耗趋势**　针对不提供网页端 Token 明细的 **Gemini Pro**，启用后会在 Token 页自动显示 **Gemini 趋势** 标签，纯被动记录概览页本来已拉取的 5 小时 / 每周百分比（存于本机 `~/.ai-usage-island/quota-history.json`，零额外网络请求），支持跨重置累计消耗、按小时/按天趋势图与近期变动记录。
- **用量与性能**　按本地自然日统计，包含今天。总量为输入加输出，缓存读写和推理 Token 单列展示，同时计算缓存命中率、均耗、平均首字延迟（TTFT）和输出速率（t/s）。模型旁的百分比表示该模型在所选时段的 Token 占比。
- **官方 API 价格预估与自定义费率/导出**　内置各主流模型（OpenAI / Codex、Google Gemini 4、Anthropic Claude 5.5、DeepSeek、GLM、Kimi、MiniMax、Qwen 等）的官方标准 API 单价表，自动按输入、输出（Antigravity / Gemini CLI / OpenCode 自动合并单独计数的推理 Token）、缓存读取/写入分别估算等效 API 费用及缓存节省金额；支持点击一键切换 **USD / CNY**、按「费用」排序、自定义汇率与模型单价，以及一键**复制 Markdown 日报** / **导出 CSV 账单**。结果仅作 API 标准价参考，不代表订阅实际扣费；未公开定价的模型不会伪造价格。
- **额度耗尽预测（ETA）与提醒**　基于本机被动历史斜率预测当前窗口是否会早于重置时间耗尽，并支持在快捷设置中自定义预警阈值（`70% / 80% / 85% / 90%`）及开启窗口重置恢复提醒。
- **实时活跃模型与速率**　通过只读方式监听本机 `usage.jsonl` 尾部增量（仅读取末尾 64 KiB），每轮调用落盘后秒级刷新 Token 页顶部的活跃模型、本轮/近 1 分钟输出速率（自动过滤单包极短突发）与首字延迟；活跃期间也会在常驻胶囊左侧显示脉冲速率，空闲 45 秒后自动回退。
- **额度**　来自最近的额度快照，切换统计时段不会改变额度。按服务商和账号匹配，共享额度可能出现在多个模型下，不能相加。一个模型使用多个账号时，点开可分别查看。超过 1 小时的记录标为旧快照，未匹配时显示「未报告额度」。
- **本机目录**　默认读取 `~/.config/magpie`（支持 `XDG_CONFIG_HOME`）内的 `usage.jsonl` 和可选的 `quotas.json`。自定义安装可设置环境变量 `MAGPIE_DIR`，或在 `%USERPROFILE%\.ai-usage-island\magpie.local.json` / 项目根目录新建 `magpie.local.json`，内容如 `{"directory":"D:/Magpie/config/magpie"}`。环境变量优先，本机配置文件已加入 Git 忽略列表。
- **隐私与刷新**　打开 Token 页时才读取文件，展开期间每分钟检查一次。刷新按钮只重新检查本机数据。账号以编号显示，原始日志、账号标识和请求详情不会传递给界面。该页无需网页登录，也不会调用模型或查询外部接口。

## 账号与排版中心

### 添加账号

按 `Ctrl + K` 搜索服务，或按分类浏览。右侧会显示所选服务支持的接入方式。添加同一服务的多个账号时，用「显示名称」区分它们。

![添加账号页面，左侧为导航，中间列出 17 个内置服务，右侧展示 Claude 的接入方式和空白路径输入框](./docs/screenshots/catalog.png)

<details>
<summary><strong>账号管理</strong> · 查看拖拽排序、星标和启停开关</summary>

在灵动岛或账号列表里拖动卡片即可调整顺序。点击星标，让常用账号优先出现在胶囊中。

![账号管理页面，六个模拟账号中有三个标为星标，可调整顺序、停用或编辑](./docs/screenshots/accounts.png)

</details>

<details>
<summary><strong>外观与排版</strong> · 查看四套主题、列数、密度和免打扰设置</summary>

| 设置 | 可选项 |
| --- | --- |
| 主题 | 暗夜黑曜、极光磨砂、钛金石墨、极简亮瓷 |
| 展开面板 | 单列 404 px 或双列 664 px，支持标准、紧凑、极简三档密度 |
| 排序 | 手动排序或按分类分组，手动调整顺序会退出分组 |
| 位置与不透明度 | 顶部靠左、居中或靠右，背景不透明度 85%–100% |
| 常驻胶囊 | 显示上限 1–5 项，可单独开关余额和重置倒计时 |
| 自动刷新 | 每 1、3、5 或 10 分钟刷新一次 |

![外观与排版页面，已选择极光磨砂、双列和标准密度，游戏免打扰处于开启状态](./docs/screenshots/layout.png)

</details>

## 支持的服务

| 分类 | 已内置服务 | 展示指标 | 接入方式 |
|---|---|---|---|
| **国外 AI Agent / 订阅** | **Codex** / **Gemini** / **Antigravity** | 5 小时 / 每周 / Credits | 本地 OAuth / 浏览器伴侣扩展（`extensions/gemini-bridge`）或 cURL / 官方 `agy` CLI |
| | **Claude / Claude Code** | 5 小时 / 每周 / Opus & Sonnet | 本地 `~/.claude/.credentials.json` 或浏览器 cURL |
| | **Cursor** | 套餐额度 / 按量扩展 | 浏览器 cURL / Cookie |
| | **GitHub Copilot** | Premium 请求 / Chat / 补全 | GitHub Token |
| | **OpenRouter** | 剩余 USD 余额 / Key 限额 | API Key |
| | **Manus** | 可用积分 / 每日刷新积分 | 浏览器 cURL / Cookie |
| **国内 Coding Plan / 积分** | **Kimi Code / Moonshot** | Coding Plan 5h & 每周 / API 余额 | API Key（支持 Coding Plan / 国内 / 国际） |
| | **MiniMax（海螺）** | Coding Plan 5h & 每周配额 | API Token 或浏览器 cURL（支持 `.cn` / `.io`） |
| | **智谱 GLM / Z.ai** | Coding Plan 5h / MCP 次数 | API Key（支持 `bigmodel.cn` / `api.z.ai`） |
| | **DeepSeek（深度求索）** | 总余额 / 充值 / 赠送余额 | API Key |
| | **硅基流动 SiliconFlow** | 总余额 / 充值 / 赠送（CNY/USD） | API Key（支持 `.cn` / `.com`） |
| | **腾讯 WorkBuddy** | 月度积分额度与订阅套餐 | 浏览器 cURL（自动提取 Chrome UA） |
| | **字节 Trae CN** | 套餐积分用量与剩余积分 | 浏览器 cURL / Cookie |
| | **小米 MiMo** | Token Plan 积分套餐 | Token Plan Key（支持 `cn` / `sgp`） |
| **通用网关与自定义扩展** | **One-API / New-API 中转站** | 剩余额度 / 已用比例 | 自定义 Base URL + API Key |
| | **本地自定义插件** | 任意自定义指标 | 放入 `%USERPROFILE%\.ai-usage-island\plugins\*.js` |

## 数据与隐私

- 本机配置、账号信息和用量缓存保存在 `%USERPROFILE%\.ai-usage-island\`。测试连接和刷新用量时，应用会向对应服务或你配置的网关发送请求。
- Windows 版使用 Electron `safeStorage`（DPAPI）加密保存密钥与 Cookie。系统加密不可用时暂停读写凭据。旧版 Base64 记录会在加密可用后升级。
- 迁移旧版 Gemini Cookie 时，应用会回读加密副本，确认一致后才删除 `gemini-cookie.txt`。若两份内容不同，会保留原件并提示核对。请勿分享凭据文件、完整配置目录或带登录信息的 cURL。
- 若托盘提示文件格式异常，请先备份数据目录，修复提示中的文件或从备份恢复，再重新启动应用。应用会保留无法读取的原文件。
- 连接测试仅返回验证结果和用量摘要。用量缓存会清理旧版 Codex 邮箱字段。Antigravity 本地快照按采集时间显示，超过一个刷新周期或额度已重置时标记为缓存。
- 自定义插件会在本机执行。只安装可信来源的插件，可参考[插件示例](./plugins/example.plugin.js.template)，或将内置示例插件 [reset-radar.plugin.js](./plugins/reset-radar.plugin.js) 复制到 `%USERPROFILE%\.ai-usage-island\plugins\reset-radar.js` 启用「AI 重置雷达」（基于公开新闻 RSS 与官方故障页预测下一次全局/福利重置窗口）。

## 许可证

[MIT](./LICENSE)
