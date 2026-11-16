#!/usr/bin/env node
import { cp, mkdir, readFile, stat, writeFile } from "@toonflow/file";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";

const usage = `toonflow：通过 MCP 操作正在运行的 Toonflow。所有命令输出 JSON。

连接
  toonflow login --runtime <运行信息文件> [--directory <工作区绝对路径>]
  toonflow login --url <MCP 地址> [--token-env <环境变量名>] [--directory <工作区绝对路径>]
  toonflow status

模型与估价
  toonflow model list [--type text|image|video|audio]
  toonflow estimate <请求.json>            文件内为一个请求或请求数组，每项含 mediaType

生成（不经画布）
  toonflow image|video|audio --provider <id> --model <id> --prompt <文本> [选项] [--wait]
    --image <路径>（可重复） --first-frame <路径> --last-frame <路径>
    --duration <秒> --resolution <档位> --ratio <宽:高> --size <尺寸> --mode <模式或 JSON>
    --sound | --no-sound   --voice <音色> --format <格式> --speed <倍率>
    --other <JSON>   --request <请求.json>（直接提供完整请求，其余选项覆盖其中字段）
  toonflow task get <任务ID...> | wait <任务ID> | resume <任务ID...> | cancel <任务ID...>

后期
  toonflow post frames|subtitles|assemble --args <JSON 或 @文件>

短剧
  toonflow drama run --provider <id> --model <id> --prompt <文本> [--session <对话文件>]

通用
  toonflow schema get [工具名 | op:<应用操作名>]
  toonflow call <工具名> [--args <JSON 或 @文件>]
  toonflow skill install [--dir <Skill 目录>]（可重复）

全局选项：--directory <工作区绝对路径> 覆盖登录时保存的工作区；--connection <连接ID> 指定目标页面（来自 status）。
call 与 schema 默认不带工作区，需要时显式传 --directory。
`;

const configPath = resolve(homedir(), ".toonflow", "cli.json");
const configSchema = z.object({
  runtime: z.string().optional(), url: z.string().optional(), tokenEnv: z.string().default("TOONFLOW_MCP_TOKEN"), directory: z.string().optional(),
});
const mimeTypes: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".bmp": "image/bmp",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".flac": "audio/flac",
};
const postTools: Record<string, string> = { frames: "extractFrames", subtitles: "buildSubtitles", assemble: "assembleEpisode" };

async function loadConfig() {
  const text = await readFile(configPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return text === null ? null : configSchema.parse(JSON.parse(text));
}

async function connect(config: z.infer<typeof configSchema>) {
  let endpoint = config.url;
  let token = process.env[config.tokenEnv];
  if (config.runtime) {
    const info = await stat(config.runtime);
    if (process.platform !== "win32" && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())) {
      throw new Error("运行信息文件必须属于当前用户，且仅允许当前用户访问（chmod 600）");
    }
    const runtime = z.object({ pid: z.number().int().positive(), url: z.url(), token: z.string().min(1) }).parse(JSON.parse(await readFile(config.runtime, "utf8")));
    process.kill(runtime.pid, 0);
    endpoint = runtime.url;
    token = runtime.token;
  }
  if (!endpoint) throw new Error("尚未登录，请先执行 toonflow login");
  if (!token) throw new Error(`未找到 MCP 访问凭证，请设置环境变量 ${config.tokenEnv}`);
  const url = new URL(endpoint);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!["http:", "https:"].includes(url.protocol) || (url.protocol === "http:" && !local)) throw new Error("远程 MCP 必须使用 HTTPS；本机连接允许 HTTP");
  if (url.username || url.password) throw new Error("MCP 地址不允许包含账号或密码");
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  const client = new Client({ name: "toonflow-cli", version: "0.0.0" });
  await client.connect(transport);
  return {
    client,
    async close() {
      await transport.terminateSession().catch(() => {});
      await client.close();
    },
  };
}

function reference(path: string) {
  const mimeType = mimeTypes[extname(path).toLowerCase()];
  if (!mimeType) throw new Error(`无法识别素材类型：${path}`);
  return { path: path.replaceAll("\\", "/"), mimeType };
}

async function readJson(value: string) {
  return JSON.parse(value.startsWith("@") ? await readFile(value.slice(1), "utf8") : value) as unknown;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean" }, runtime: { type: "string" }, url: { type: "string" }, "token-env": { type: "string" }, directory: { type: "string" },
      type: { type: "string" }, provider: { type: "string" }, model: { type: "string" }, prompt: { type: "string" }, wait: { type: "boolean" },
      image: { type: "string", multiple: true }, "first-frame": { type: "string" }, "last-frame": { type: "string" },
      duration: { type: "string" }, resolution: { type: "string" }, ratio: { type: "string" }, size: { type: "string" }, mode: { type: "string" },
      sound: { type: "boolean" }, "no-sound": { type: "boolean" }, voice: { type: "string" }, format: { type: "string" }, speed: { type: "string" },
      connection: { type: "string" }, other: { type: "string" }, request: { type: "string" }, args: { type: "string" }, session: { type: "string" }, dir: { type: "string", multiple: true },
    },
  });
  const [command, action, ...rest] = positionals;
  if (values.help || !command) {
    process.stdout.write(usage);
    return;
  }
  const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

  if (command === "skill" && action === "install") {
    const here = dirname(fileURLToPath(import.meta.url));
    let source = resolve(here, "skills/toonflowCli");
    if (!await stat(source).catch(() => null)) source = resolve(here, "../skills/toonflowCli");
    const home = homedir();
    const existing = async (path: string) => (await stat(path).catch(() => null)) ? [path] : [];
    // 与同类工具一致：始终装到 ~/.agents/skills；Claude Code 与 Codex 的目录已存在时一并安装。
    const targets = values.dir?.length ? values.dir.map(item => resolve(item))
      : [resolve(home, ".agents/skills"), ...await existing(resolve(home, ".claude/skills")), ...await existing(resolve(process.env.CODEX_HOME ?? resolve(home, ".codex"), "skills"))];
    for (const target of targets) {
      await mkdir(target, { recursive: true });
      await cp(source, resolve(target, "toonflowCli"), { recursive: true, force: true });
    }
    print({ installed: targets.map(target => resolve(target, "toonflowCli")) });
    return;
  }

  if (command === "login") {
    if (Boolean(values.url) === Boolean(values.runtime)) throw new Error("请指定 --url 或 --runtime，二者只能选择一个");
    // 只保存地址与凭证来源，不把访问凭证写入配置文件。
    const config = configSchema.parse({
      runtime: values.runtime ? resolve(values.runtime) : undefined, url: values.url,
      tokenEnv: values["token-env"], directory: values.directory ? resolve(values.directory) : undefined,
    });
    const session = await connect(config);
    try {
      await session.client.callTool({ name: "getAppState", arguments: {} });
    } finally {
      await session.close();
    }
    await mkdir(dirname(configPath), { recursive: true });
    await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
    print({ loggedIn: true, config: configPath, directory: config.directory ?? null });
    return;
  }

  const config = await loadConfig();
  if (!config) throw new Error("尚未登录，请先执行 toonflow login");
  const directory = values.directory ? resolve(values.directory) : config.directory;
  const session = await connect(config);
  const call = async (name: string, args: unknown, needsDirectory = true) => {
    if (needsDirectory && !directory) throw new Error("请用 --directory 指定工作区，或在 toonflow login 时保存");
    // needsDirectory 为 false 的调用（界面操作、通用直通）只在显式传入 --directory 时带工作区，避免默认工作区与目标页面不一致。
    const targetDirectory = needsDirectory || values.directory ? directory : undefined;
    const target = { ...(targetDirectory ? { directory: targetDirectory } : {}), ...(values.connection ? { connectionId: values.connection } : {}) };
    const result = await session.client.callTool({ name, arguments: name === "getAppState" ? {} : { target, args } }, { timeout: 30 * 60_000 });
    const text = (result.content as { type: string; text?: string }[] | undefined)?.filter(item => item.type === "text").map(item => item.text).join("\n") ?? "";
    if (result.isError) throw new Error(text || `${name} 调用失败`);
    try { return JSON.parse(text) as unknown; } catch { return text; }
  };
  const operation = async (name: string, parameters: Record<string, unknown>, needsDirectory = true) =>
    (await call("appOperation", { name, parameters }, needsDirectory) as { result: unknown }).result;
  type TaskState = { taskId: string; state: string; resumable?: boolean; result?: unknown };
  const waitTask = async (taskId: string) => {
    let resumed = false;
    while (true) {
      const [task] = await operation("getMediaTask", { taskIds: [taskId] }) as TaskState[];
      if (task.state === "interrupted" && task.resumable && !resumed) {
        // 中断的任务只续查一次原任务，不重新提交。
        resumed = true;
        await operation("getMediaTask", { taskIds: [taskId], resume: true });
      } else if (task.state !== "running") return task;
      await new Promise(done => setTimeout(done, 5000));
    }
  };

  try {
    if (command === "status") print(await call("getAppState", {}, false));
    else if (command === "model" && action === "list") {
      const type = values.type;
      const text = !type || type === "text" ? await operation("listTextModels", {}, false) : [];
      const media = type === "text" ? [] : (await operation("listMediaModels", {}, false) as { type?: string }[]).filter(item => !type || item.type === type);
      print({ text, media });
    } else if (command === "estimate") {
      if (!action) throw new Error("请提供请求文件");
      const input = await readJson(`@${action}`);
      const items = [];
      for (const request of Array.isArray(input) ? input : [input]) {
        items.push({ request, price: await operation("estimateMedia", request as Record<string, unknown>) as { price: string; tips: string } | null });
      }
      // ACT: 估价是供应商给出的展示文本；只合计以「数字 + 相同单位」结尾的项，无法估价的项单独计数，不当作 0。
      const parsed = items.flatMap(item => {
        const match = /([\d.]+)\s*(\S+)$/.exec(item.price?.price ?? "");
        return match ? [match] : [];
      });
      const unit = parsed[0]?.[2];
      const subtotal = parsed.length && parsed.every(match => match[2] === unit) ? `${parsed.reduce((sum, match) => sum + Number(match[1]), 0)} ${unit}` : null;
      print({ items, subtotal, priced: parsed.length, unpriced: items.length - parsed.length });
    } else if (["image", "video", "audio"].includes(command)) {
      const base = values.request ? await readJson(`@${values.request}`) as Record<string, unknown> : {};
      const mode = values.mode ? (values.mode.startsWith("[") ? JSON.parse(values.mode) as unknown : values.mode) : undefined;
      const request = Object.fromEntries(Object.entries({
        ...base, mediaType: command, taskId: randomUUID(),
        providerId: values.provider ?? base.providerId, modelId: values.model ?? base.modelId, prompt: values.prompt ?? base.prompt,
        images: values.image?.map(reference) ?? base.images,
        firstFrame: values["first-frame"] ? reference(values["first-frame"]) : base.firstFrame,
        lastFrame: values["last-frame"] ? reference(values["last-frame"]) : base.lastFrame,
        duration: values.duration ? Number(values.duration) : base.duration, resolution: values.resolution ?? base.resolution,
        ratio: values.ratio ?? base.ratio, size: values.size ?? base.size, mode: mode ?? base.mode,
        generateAudio: values.sound ? true : values["no-sound"] ? false : base.generateAudio,
        voice: values.voice ?? base.voice, format: values.format ?? base.format, speed: values.speed ? Number(values.speed) : base.speed,
        other: values.other ? await readJson(values.other) : base.other,
      }).filter(([, value]) => value !== undefined));
      if (!request.providerId || !request.modelId || !request.prompt) throw new Error("请提供 --provider、--model 和 --prompt");
      const started = await operation("startMediaTask", request) as { taskId: string };
      print(values.wait ? await waitTask(started.taskId) : { ...started, state: "running" });
    } else if (command === "task") {
      if (!rest.length) throw new Error("请提供任务 ID");
      if (action === "get") print(await operation("getMediaTask", { taskIds: rest }));
      else if (action === "resume") print(await operation("getMediaTask", { taskIds: rest, resume: true }));
      else if (action === "cancel") print(await operation("cancelMediaTask", { taskIds: rest }));
      else if (action === "wait") print(await waitTask(rest[0]));
      else throw new Error("task 支持 get、wait、resume、cancel");
    } else if (command === "post") {
      const tool = postTools[action ?? ""];
      if (!tool || !values.args) throw new Error("用法：toonflow post frames|subtitles|assemble --args <JSON 或 @文件>");
      print(await call(tool, await readJson(values.args)));
    } else if (command === "drama" && action === "run") {
      if (!values.provider || !values.model || !values.prompt) throw new Error("请提供 --provider、--model 和 --prompt");
      print(await call("runAgent", {
        providerId: values.provider, modelId: values.model, ...(values.session ? { sessionFile: values.session } : {}),
        prompt: values.session ? values.prompt : `请先读取 dramaPipeline 技能的 SKILL.md，并按它的五阶段流程推进。\n\n${values.prompt}`,
      }));
    } else if (command === "schema" && action === "get") {
      const name = rest[0];
      if (name?.startsWith("op:")) print(await call("listAppOperations", { name: name.slice(3) }, false));
      else {
        const { tools } = await session.client.listTools();
        print(name ? tools.filter(tool => tool.name === name) : tools.map(tool => ({ name: tool.name, description: tool.description })));
      }
    } else if (command === "call") {
      if (!action) throw new Error("请提供工具名");
      print(await call(action, values.args ? await readJson(values.args) : {}, false));
    } else throw new Error(`未知命令：${positionals.join(" ")}\n\n${usage}`);
  } finally {
    await session.close();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
