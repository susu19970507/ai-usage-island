# AI Usage Island (AI 用量灵动岛)

Windows 桌面顶部**灵动岛**形态的 AI Agent 客户端用量监控工具集合（基于 Electron），支持自动隐藏、悬停展开、定时自动更新、**游戏 / 全屏自动免打扰**、系统托盘控制、开机自启以及插件化扩展。

## 核心特性
- **灵动岛自动隐藏**：空闲时收起为屏幕顶部中央 6px 状态条并开启鼠标点击穿透，不遮挡浏览器标签与窗口标题栏；鼠标移至顶部正中央边缘自动弹开，移开后自动收起；也可切换为「常驻胶囊」或「固定展开」。
- **游戏 / 全屏自动免打扰（默认开启）**：通过进程内 Win32 API（`SHQueryUserNotificationState` + 前台窗口几何检测，几乎零 CPU 占用）自动识别独占全屏与无边框全屏游戏（如 League of Legends / Valorant 等），游戏期间完全隐藏灵动岛并屏蔽悬停与高占用提醒；切回桌面后自动无焦点恢复。托盘也提供「立即开启免打扰」手动开关（适合窗口化游戏）。
- **定时刷新与容错缓存**：各客户端独立定时轮询（1/3/5/10 分钟可选），网络异常自动指数退避并保留上次成功快照（标为「缓存」），额度首次突破 85% 自动提醒。
- **自动继承 Windows 系统代理**：底层网络请求经由 Electron 无状态网络会话发送，自动遵循系统代理 / PAC 配置。
- **插件化扩展**：可将任意自定义 AI 客户端插件 `.js` 放入 `%USERPROFILE%\.ai-usage-island\plugins\`，一键热重载。

## 已内置客户端
| 客户端 | 监控窗口 | 认证 / 采集方式 |
|---|---|---|
| **OpenAI Codex** | 5 小时 / 每周 / 余额 | 只读解析 `~/.codex/auth.json`（或 `$CODEX_HOME/auth.json`），不修改凭据文件 |
| **Google Gemini**（桌面 / 网页客户端） | 5 小时 / 每周 / 订阅层级 | 在内置配置弹窗中从默认浏览器 `gemini.google.com/usage` 复制一次 cURL / PowerShell / 请求标头即可（仅保存于本机 `~/.ai-usage-island/gemini-cookie.txt`，不解密其他浏览器 Cookie 数据库） |
| **Google Antigravity** | Gemini 5 小时 & 每周 / Claude·GPT 每周 | 优先调用官方 `agy usage --json`（`agy` CLI v1.5.22+）；支持回退读取官方 `agy` `statusLine` 本地快照 |

## 快速开始

### 环境要求
- Windows 10 / 11
- Node.js 20+

### 安装与运行
```powershell
git clone https://github.com/susu19970507/ai-usage-island.git
cd ai-usage-island
npm install
npm start
```

> **静默启动（无命令行黑窗）**：直接双击根目录的 `launch.vbs`。  
> **开机自启**：在灵动岛「设置 → 开机自启」或系统托盘右键菜单开启即可。

### Antigravity CLI 可选安装
如果本机尚未安装官方 `agy` CLI（v1.5.22+），在 PowerShell 中运行：
```powershell
irm https://antigravity.google/cli/install.ps1 | iex
agy
```
如需使用官方 `statusLine` 被动接收快照，可在灵动岛「设置 → statusLine 配置」一键复制配置片段并合并到 `~/.gemini/antigravity-cli/settings.json`。

## 快捷键与托盘
- `Alt + Shift + U`：随时展开 / 收起灵动岛
- **系统托盘图标**：内核颜色随所有客户端中的最高占用率自动切换（绿 `<60%` / 琥珀 `60–84%` / 红 `≥85%`），右键可切换自动隐藏、游戏免打扰、刷新频率与开机自启。

## 编写自定义客户端插件
将 `.js` 文件放入 `%USERPROFILE%\.ai-usage-island\plugins\`（完整模板见 [plugins/example.plugin.js.template](./plugins/example.plugin.js.template)）：

```js
module.exports = {
  id: 'my-agent',
  name: 'My Agent',
  shortName: 'AGT',
  accent: '#a855f7',
  enabledByDefault: true,
  async fetch({ fetch, config }) {
    return {
      ok: true,
      plan: 'Pro',
      windows: [
        { id: '5h', title: '5 小时', usedPercent: 32, resetsAt: new Date(Date.now() + 3600_000).toISOString() },
      ],
    };
  },
};
```
保存后在灵动岛「设置 → 重载」即可生效。

## 运行测试
```powershell
npm test
```

## 隐私与安全说明
- 所有配置、缓存与凭据仅存储在你本机的 `%USERPROFILE%\.ai-usage-island\` 目录中，无任何遥测或第三方服务器中转。
- 不解密或读取其他浏览器/桌面应用的加密 Cookie 数据库，不探测未公开的本地内部服务端口。

## License
[MIT](./LICENSE)
