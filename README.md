# AI Usage Island (AI 用量灵动岛)

Windows 桌面顶部**灵动岛**形态的国内外主流 AI Agent 套餐与积分用量监控中心（基于 Electron），支持**多账号自由添加**、**自定义排版与拖拽排序**、自动隐藏、定时刷新、**游戏 / 全屏自动免打扰**、Windows DPAPI 本地加密存储以及插件化扩展。

## 核心特性
- **统一「+ 添加账号」与账号中心**：灵动岛右上角一键点 `+` 打开账号中心，按分类搜索国内外 17 个主流 AI Agent / Coding Plan / API 积分与通用中转站；支持**同一平台绑定多个账号**（如个人号 + 公司号、国内站 + 国际站），添加前可一键测试连接。
- **完全自由的自定义排版**：
  - **单列（396px）/ 双列网格（656px）**实时切换；
  - **三档卡片密度**（标准 / 紧凑 / 极简单行）；
  - **拖拽排序**：直接在灵动岛卡片上或账号中心里拖拽调整顺序；也支持按「国外 Agent / 国内 Coding Plan / 通用网关」自动分组；
  - **顶部位置与视觉微调**：左上 / 正中 / 右上停靠、背景不透明度滑块（85%–100%）、紧凑胶囊最多显示项数与星标置顶控制。
- **灵动岛自动隐藏**：空闲收起为 6px 顶部状态条并开启鼠标点击穿透，不遮挡浏览器标签与标题栏；鼠标停留在顶部边缘自动滑出，移开自动收起。
- **游戏 / 全屏自动免打扰（默认开启）**：通过进程内 Win32 API（`SHQueryUserNotificationState` + 前台窗口全屏几何检测，几乎零 CPU 占用）自动识别独占全屏与无边框全屏游戏（如 League of Legends / Valorant 等），游戏期间完全隐藏灵动岛，切回桌面后无焦点恢复。
- **本地加密凭据与系统代理**：用户填写的 API Key 与 Cookie 通过 Electron `safeStorage`（Windows DPAPI 绑定当前用户）加密存在 `~/.ai-usage-island/secrets.json`；所有网络请求自动遵循 Windows 系统代理。

## 已内置的 17 个国内外服务
| 分类 | 已内置服务 | 展示指标 | 接入方式 |
|---|---|---|---|
| **国外 AI Agent / 订阅** | **Codex** / **Gemini** / **Antigravity** | 5 小时 / 每周 / Credits | 本地 OAuth / 浏览器 cURL / 官方 `agy` CLI |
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

## 快速开始
```powershell
git clone https://github.com/susu19970507/ai-usage-island.git
cd ai-usage-island
npm install
npm start
```
- **静默启动（无黑窗）**：双击 `launch.vbs`。
- **全局快捷键**：`Alt + Shift + U` 随时唤出 / 收起灵动岛。
- **运行单元测试**：`npm test`。

## License
[MIT](./LICENSE)
