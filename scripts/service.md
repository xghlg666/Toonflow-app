# 本地服务维护脚本

电脑重启后 Toonflow 桌面宿主退出，MCP 监听（默认 10588）随之停止，安装目录 `data/mcpRuntime*.json` 变成残留文件，OpenCode 等 harness 的 stdio 桥接因此连不上。本脚本负责把桌面宿主拉起来并验证 MCP 链路，平台工具、节点、扩展插件随宿主启动自动初始化，无需单独维护。默认托管已安装的桌面端（`%LOCALAPPDATA%/local.toonflow.desktop/stable`），桌面页面端口随机，健康检查以运行信息文件为准。

## 用法

在仓库根目录执行：

```sh
bun run service            # ensure（默认）：幂等维护，可在任何时候重复运行
bun run service:restart    # 终止匹配的服务旧进程后重新拉起
bun run service:status     # 只读检查，不启动、不写入
```

等价直接调用：`bun scripts/service.ts [ensure|restart|status|help]`。

- `ensure` 从不终止进程：服务健康则跳过，不健康才后台拉起（启动输出追加到 `build/desktopService.log`，桌面自身日志在安装目录 `app/bin/app.log`），随后用真实 MCP `initialize` 请求验证监听与凭证。
- MCP 实际端口发生漂移（首选端口被占用时宿主会顺延）时，自动把 harness 配置中 stdio 入口与 `--runtime` 指向修正为当前有效路径；条目缺失时按 stdio 方式补建，其余配置不动。
- `restart` 只终止命令行匹配 `processMatch` 的进程；Windows 桌面按 startupLauncher → launcher → 应用自顶向下终止整条进程链，避免启动助手弹出失败对话框，无关进程不会被误杀。
- 服务已在运行但 MCP 验证失败时，先检查设置 → MCP 开关，再尝试 `restart`。
- OpenCode 若在维护完成前已打开且 MCP 处于失败状态，用 `/mcp` 重新连接 toonflow 即可；宿主重启后已建立的 MCP 会话同样需要重连。

## 配置扩展（service.json）

- `services[]`：每项一个本地服务。`command` 中的 `bun` 会替换为当前解释器真实路径；`processMatch` 是 `restart` 的进程识别片段；相对路径均相对仓库根目录。健康检查三选一或组合：`runtimeFile`（宿主运行信息，pid 存活即健康）、`dataDirectory`（扫描其中 MCP 运行信息并握手）、`healthUrl`（HTTP 探测，适合固定端口的服务）。桌面默认配置指向安装目录的 startupLauncher、`data/` 与 `app/Resources/desktopRuntime.json`；重装或更换安装位置后同步修改这些绝对路径。
- `mcp`：`runtimeDirectory` 为宿主数据目录（扫描 `mcpRuntime*.json`、读取 MCP 开关）；`stdioEntry` 为 harness 桥接入口（桌面为安装目录 `app/Resources/app/mcp/stdio.js`）。
- 改回源码服务：`command` 用 `["bun", "run", "dev:server"]`、`healthUrl` 用 `http://127.0.0.1:3000/`、`processMatch` 用 `--watch src/index.ts`，`mcp` 指回仓库 `data/` 与 `build/mcp/stdio.js`；不要与桌面宿主同时运行（共用 MCP 首选端口）。
- `harnesses[]`：每项一个外部工具。`type: "opencode"` 读写 `mcp.servers`；`type: "mcpServers"` 读写通用 `mcpServers` 结构（Claude Desktop、Cursor 等）。配置文件不存在时跳过，不影响其他项。示例：

```json
{ "name": "claudeDesktop", "type": "mcpServers", "configPath": "~/AppData/Roaming/Claude/claude_desktop_config.json" },
{ "name": "cursor", "type": "mcpServers", "configPath": "~/.cursor/mcp.json" }
```

## 单次启动（无需注册）

不加入开机自启时不需要注册任何计划任务：电脑重启后手动运行一次即可，脚本验证完成后退出，服务在后台持续运行；服务意外退出时再运行一次恢复。

```sh
bun run service
```

也可以注册一个**无触发器**的计划任务，仅手动触发，不会自启：

```powershell
$bunExe = bun -e "console.log(process.execPath)"
$repo = "D:\GitProject\Toonflow-app"
$action = New-ScheduledTaskAction -Execute $bunExe -Argument "`"$repo\scripts\service.ts`" ensure" -WorkingDirectory $repo
Register-ScheduledTask -TaskName "toonflowService" -Action $action -Description "Toonflow 本地服务与 MCP 维护（仅手动触发）"
```

手动触发：`schtasks /Run /TN "toonflowService"`，或在任务计划程序中找到该任务右键运行。

## 开机自启与周期巡检（Windows 计划任务，可选）

脚本本身不修改系统设置；确认需要后自行执行以下注册命令（当前用户权限即可，无需管理员）。

仅登录时运行一次：

```powershell
$bunExe = bun -e "console.log(process.execPath)"
$repo = "D:\GitProject\Toonflow-app"
$action = New-ScheduledTaskAction -Execute $bunExe -Argument "`"$repo\scripts\service.ts`" ensure" -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName "toonflowService" -Action $action -Trigger $trigger -Settings $settings -Description "Toonflow 本地服务与 MCP 维护"
```

登录时运行并每 5 分钟巡检一次（服务白天挂掉也会自动拉起），把上面的 `$trigger` 换成：

```powershell
$trigger = @(
  (New-ScheduledTaskTrigger -AtLogOn),
  (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5))
)
```

移除计划任务：

```powershell
Unregister-ScheduledTask -TaskName "toonflowService" -Confirm:$false
```

## 已知上限

- 日志只追加不轮转，`build/desktopService.log` 与安装目录 `app/bin/app.log` 过大时自行清理。
- POSIX 上 `restart` 依赖 `lsof`/`ps` 定位端口进程；缺失时 `ensure`/`status` 仍可用。
- 巡检与手动启动可能短暂竞争端口：`ensure` 不终止进程，后启动的一方会因端口占用自行退出，不影响已在运行的服务。
- 桌面自动更新已在安装数据目录关闭（`desktopAutoUpdate: false`），保护含 `createProject` 的本地构建；官方更新会覆盖定制功能，重新打包安装后需再次确认该设置。