// Toonflow 本地服务维护：健康检查、后台拉起、MCP 连接验证、harness 配置同步。
// 用法：根目录 bun run service / service:restart / service:status，
// 或 bun scripts/service.ts [ensure|restart|status|help]
//   ensure  （默认）幂等维护：服务不在则后台拉起，验证 MCP，端口漂移时修正 harness 运行信息路径；不终止任何进程。
//   restart 先终止服务旧进程（仅匹配 processMatch 的端口占用进程），再执行 ensure。
//   status  只读检查，不启动进程、不写任何文件。
// 配置见同目录 service.json；开机自启与周期巡检的注册命令见 service.md，本脚本不修改系统设置。
import { existsSync, open, readFileSync, readdirSync, writeAtomic } from "@toonflow/file";
import { homedir } from "node:os";
import { delimiter, dirname, resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "..");

type ServiceConfig = {
  name: string;
  command: string[];
  healthUrl?: string;
  dataDirectory?: string;
  runtimeFile?: string;
  processMatch: string;
  logFile: string;
  startupTimeoutMs?: number;
};
type HarnessConfig = { name: string; type: "opencode" | "mcpServers"; configPath: string; command?: string };
type Config = {
  services: ServiceConfig[];
  mcp: { runtimeDirectory: string; serverName: string; stdioEntry: string };
  harnesses: HarnessConfig[];
};
type McpRuntime = { pid: number; url: string; token: string; file: string };

function log(text: string) {
  console.log(`[${new Date().toLocaleTimeString()}] ${text}`);
}

const sleep = (ms: number) => new Promise<void>(resolvePromise => setTimeout(resolvePromise, ms));

function expandPath(path: string) {
  const expanded = path === "~" ? homedir() : path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : path;
  return resolve(repoRoot, expanded);
}

const slash = (path: string) => path.replaceAll("\\", "/");

function pidAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function isHealthy(url: string) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "manual" });
    return response.status < 500;
  } catch {
    return false;
  }
}

function portOf(url: string) {
  const parsed = new URL(url);
  return Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80);
}

// 查询进程命令行；restart 只终止命令行匹配 processMatch 的进程。
// ACT: Windows 走系统自带 PowerShell；POSIX 依赖 ps，缺失时 restart 报错而不是误杀。
function processCommand(pid: number): string {
  if (process.platform === "win32") {
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`;
    return Bun.spawnSync(["powershell", "-NoProfile", "-Command", script]).stdout.toString().trim();
  }
  return Bun.spawnSync(["ps", "-p", String(pid), "-o", "command="]).stdout.toString().trim();
}

function portOwner(port: number): { pid: number; command: string } | null {
  if (process.platform === "win32") {
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $c = Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { @{ pid = $c.OwningProcess } | ConvertTo-Json -Compress }`;
    const result = Bun.spawnSync(["powershell", "-NoProfile", "-Command", script]);
    const text = result.stdout.toString().trim();
    if (!text) return null;
    const { pid } = JSON.parse(text);
    return { pid, command: processCommand(pid) };
  }
  const pidText = Bun.spawnSync(["lsof", "-nP", `-tiTCP:${port}`, "-sTCP:LISTEN"]).stdout.toString().trim().split("\n")[0];
  if (!pidText || !Number.isInteger(Number(pidText))) return null;
  return { pid: Number(pidText), command: processCommand(Number(pidText)) };
}

async function startService(service: ServiceConfig) {
  // Windows PATH 上的 bun 可能是 .ps1/.cmd 包装，直接用当前解释器真实路径；
  // 包脚本内部再次调用 bun 时也能从注入的 PATH 找到真实可执行文件。
  const command = service.command.map(part => (part === "bun" ? process.execPath : part));
  // ACT: Windows 环境变量键不区分大小写，必须沿用已有 PATH 键名合并；
  // 另加 PATH 会与 Path 冲突，.NET 启动助手等子进程会直接报错。
  const env = { ...process.env };
  const pathKey = process.platform === "win32" ? Object.keys(env).find(key => key.toUpperCase() === "PATH") ?? "Path" : "PATH";
  env[pathKey] = `${dirname(process.execPath)}${delimiter}${env[pathKey] ?? ""}`;
  const handle = await open(expandPath(service.logFile), "a");
  const child = Bun.spawn(command, {
    cwd: repoRoot,
    detached: true,
    stdin: "ignore",
    stdout: handle.fd,
    stderr: handle.fd,
    env,
  });
  child.unref();
  await handle.close();
  log(`${service.name} 已后台启动（pid ${child.pid}），日志：${service.logFile}`);
}

// 桌面宿主页面端口随机，健康以运行信息为准：宿主运行文件 pid 存活，或 MCP 运行信息可握手。
async function serviceHealthy(service: ServiceConfig) {
  if (service.runtimeFile && existsSync(expandPath(service.runtimeFile))) {
    try {
      const { pid } = JSON.parse(readFileSync(expandPath(service.runtimeFile), "utf8"));
      if (Number.isInteger(pid) && pidAlive(pid)) return true;
    } catch {
      // 损坏的运行文件交给宿主重建。
    }
  }
  if (service.dataDirectory && await findActiveRuntime(listRuntimes(expandPath(service.dataDirectory)))) return true;
  return service.healthUrl ? isHealthy(service.healthUrl) : false;
}

async function ensureService(service: ServiceConfig, dryRun: boolean) {
  if (await serviceHealthy(service)) {
    log(`${service.name} 运行正常`);
    return true;
  }
  if (dryRun) {
    log(`${service.name} 未运行`);
    return false;
  }
  await startService(service);
  const deadline = Date.now() + (service.startupTimeoutMs ?? 60000);
  while (Date.now() < deadline) {
    await sleep(1000);
    if (await serviceHealthy(service)) {
      log(`${service.name} 健康检查通过`);
      return true;
    }
  }
  log(`${service.name} 超时未通过健康检查，请查看 ${service.logFile}`);
  return false;
}

// 桌面进程链为 startupLauncher → launcher → 应用；restart 自顶向下终止，
// 避免先杀应用导致启动助手弹出“启动失败”对话框并阻塞。
function processChain(pid: number, match: string): number[] {
  if (process.platform !== "win32") return [pid];
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; $chain = @(); while ($p -and $p.CommandLine -match [regex]::Escape('${match.replaceAll("'", "''")}')) { $chain += $p.ProcessId; $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)" -ErrorAction SilentlyContinue }; $chain -join ","`;
  const text = Bun.spawnSync(["powershell", "-NoProfile", "-Command", script]).stdout.toString().trim();
  const pids = text.split(",").map(Number).filter(Number.isInteger);
  return pids.length ? pids : [pid];
}

async function restartService(service: ServiceConfig) {
  let owner: { pid: number; command: string } | null = null;
  const candidates = [
    ...(service.runtimeFile && existsSync(expandPath(service.runtimeFile)) ? [JSON.parse(readFileSync(expandPath(service.runtimeFile), "utf8")).pid] : []),
    ...(service.dataDirectory ? listRuntimes(expandPath(service.dataDirectory)).map(runtime => runtime.pid) : []),
  ].filter(pid => Number.isInteger(pid) && pidAlive(pid));
  if (candidates.length) owner = { pid: candidates[0], command: processCommand(candidates[0]) };
  else if (service.healthUrl) owner = portOwner(portOf(service.healthUrl));
  if (!owner) {
    log(`${service.name} 未在运行，直接启动`);
    return;
  }
  if (!slash(owner.command).includes(slash(service.processMatch))) {
    throw new Error(`${service.name} 运行进程（pid ${owner.pid}）命令行不匹配，拒绝终止：${owner.command}`);
  }
  log(`终止 ${service.name} 旧进程 pid ${owner.pid}`);
  const chain = processChain(owner.pid, service.processMatch);
  for (const pid of [...chain].reverse()) {
    try {
      process.kill(pid);
    } catch {
      // 父进程可能已随子进程退出。
    }
  }
  for (let i = 0; i < 20 && pidAlive(owner.pid); i++) await sleep(500);
  if (pidAlive(owner.pid)) throw new Error(`${service.name} 旧进程 pid ${owner.pid} 未能终止，请手动处理`);
}

function listRuntimes(directory: string): McpRuntime[] {
  if (!existsSync(directory)) return [];
  const runtimes: McpRuntime[] = [];
  for (const name of readdirSync(directory)) {
    if (!/^mcpRuntime\d+\.json$/.test(name)) continue;
    try {
      const file = resolve(directory, name);
      const value = JSON.parse(readFileSync(file, "utf8"));
      if (Number.isInteger(value.pid) && typeof value.url === "string" && typeof value.token === "string") runtimes.push({ ...value, file });
    } catch {
      // 损坏的运行信息文件交给宿主重建，这里跳过。
    }
  }
  return runtimes;
}

// 用真实 MCP initialize 请求验证监听与凭证，等价于 harness 桥接的上游握手。
async function mcpReachable(runtime: McpRuntime) {
  try {
    const response = await fetch(runtime.url, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${runtime.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "service", version: "1.0.0" } },
      }),
    });
    await response.body?.cancel().catch(() => {});
    return response.status === 200;
  } catch {
    return false;
  }
}

async function findActiveRuntime(runtimes: McpRuntime[]) {
  const alive = runtimes.filter(runtime => pidAlive(runtime.pid)).sort((a, b) => portOf(a.url) - portOf(b.url));
  for (const runtime of alive) {
    if (await mcpReachable(runtime)) return runtime;
  }
  return null;
}

function mcpEnabled(config: Config) {
  try {
    const settings = JSON.parse(readFileSync(resolve(expandPath(config.mcp.runtimeDirectory), "settings.json"), "utf8"));
    return settings?.settings?.mcp?.enabled === true;
  } catch {
    return false;
  }
}

// 只修正 stdio 入口与 --runtime 后的运行信息路径；条目缺失时按 stdio 方式补建，不改动 harness 的其他配置。
function fixStdioArgs(args: string[], stdioEntry: string, runtimeFile: string) {
  const index = args.indexOf("--runtime");
  if (index < 1 || index + 1 >= args.length) return false;
  let changed = false;
  if (args[index - 1] !== stdioEntry) {
    args[index - 1] = stdioEntry;
    changed = true;
  }
  if (args[index + 1] !== runtimeFile) {
    args[index + 1] = runtimeFile;
    changed = true;
  }
  return changed;
}

async function syncHarness(harness: HarnessConfig, config: Config, runtime: McpRuntime, dryRun: boolean) {
  const configPath = expandPath(harness.configPath);
  if (!existsSync(configPath)) {
    log(`跳过 ${harness.name}：配置文件不存在（${harness.configPath}）`);
    return;
  }
  let data: Record<string, any>;
  try {
    data = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    log(`跳过 ${harness.name}：配置不是有效 JSON（${harness.configPath}）`);
    return;
  }
  const stdioEntry = slash(expandPath(config.mcp.stdioEntry));
  const runtimeFile = slash(runtime.file);
  const serverName = config.mcp.serverName;
  let changed = false;
  if (harness.type === "opencode") {
    data.mcp ??= {};
    data.mcp.servers ??= {};
    const entry = data.mcp.servers[serverName];
    if (!entry) {
      if (!existsSync(stdioEntry)) return log(`跳过 ${harness.name}：${config.mcp.stdioEntry} 不存在，请先构建 MCP`);
      data.mcp.servers[serverName] = { type: "local", command: [harness.command ?? "node", stdioEntry, "--runtime", runtimeFile] };
      changed = true;
    } else if (entry.type === "local" && Array.isArray(entry.command)) {
      changed = fixStdioArgs(entry.command, stdioEntry, runtimeFile);
    } else {
      log(`跳过 ${harness.name}：${serverName} 不是 local stdio 配置，不自动修改`);
      return;
    }
  } else {
    data.mcpServers ??= {};
    const entry = data.mcpServers[serverName];
    if (!entry) {
      if (!existsSync(stdioEntry)) return log(`跳过 ${harness.name}：${config.mcp.stdioEntry} 不存在，请先构建 MCP`);
      data.mcpServers[serverName] = { command: harness.command ?? "node", args: [stdioEntry, "--runtime", runtimeFile] };
      changed = true;
    } else if (Array.isArray(entry.args)) {
      changed = fixStdioArgs(entry.args, stdioEntry, runtimeFile);
    }
  }
  if (!changed) {
    log(`${harness.name} 配置已指向当前 MCP 运行信息`);
    return;
  }
  if (dryRun) {
    log(`${harness.name} 配置需要更新运行信息路径（status 模式不写入）`);
    return;
  }
  await writeAtomic(configPath, `${JSON.stringify(data, null, 2)}\n`);
  log(`${harness.name} 配置已同步：${serverName} → ${runtimeFile}`);
}

function printHelp() {
  console.log(`用法：根目录 bun run service / service:restart / service:status
或 bun scripts/service.ts [ensure|restart|status|help]

ensure  （默认）服务不在则后台拉起，验证 MCP，必要时同步 harness 配置；不终止进程
restart 终止匹配的服务旧进程后重新拉起并验证
status  只读检查，不启动、不写入
help    显示本帮助

配置：scripts/service.json（服务、MCP、harness 列表均可扩展）
说明：scripts/service.md（含开机自启计划任务注册命令）`);
}

const action = process.argv[2] ?? "ensure";
if (action === "help" || action === "--help" || action === "-h") {
  printHelp();
  process.exit(0);
}
if (!["ensure", "restart", "status"].includes(action)) {
  printHelp();
  process.exit(1);
}

const config: Config = JSON.parse(readFileSync(resolve(import.meta.dirname, "service.json"), "utf8"));
let failed = false;
for (const service of config.services) {
  if (action === "restart") await restartService(service);
  if (!(await ensureService(service, action === "status"))) failed = true;
}

const runtimes = listRuntimes(expandPath(config.mcp.runtimeDirectory));
const active = await findActiveRuntime(runtimes);
if (active) {
  log(`MCP 连接验证通过：${active.url}（宿主 pid ${active.pid}）`);
  for (const harness of config.harnesses) await syncHarness(harness, config, active, action === "status");
} else {
  failed = true;
  if (!mcpEnabled(config)) log("MCP 开关未开启：请在 Toonflow 设置 → MCP 中打开后重试");
  else if (runtimes.length === 0) log("未找到 MCP 运行信息：宿主可能未完成 MCP 监听，请查看服务日志");
  else log("MCP 运行信息存在但连接失败：凭证或端口可能已变化，可尝试 restart");
}
process.exit(failed ? 1 : 0);