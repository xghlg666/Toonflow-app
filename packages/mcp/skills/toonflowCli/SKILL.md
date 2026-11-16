---
name: toonflowCli
description: 用 toonflow 命令行操作正在运行的 Toonflow：查询模型、估价、不经画布生成图片、视频和配音，查询与续跑任务，截帧、生成字幕、合成成片，以及按五阶段流程制作短剧。当用户希望在终端里用 Toonflow 生成媒体、做短剧或合成成片时使用。
---

# Toonflow CLI

`toonflow` 是 Toonflow MCP 的命令行封装，所有命令输出 JSON。它连接的是正在运行的 Toonflow，自己不启动应用。

## 开始前

1. 执行 `toonflow status`。报“尚未登录”时，请用户在 Toonflow 的「设置 → MCP」打开开关，然后执行其一：
   - `toonflow login --runtime <运行信息文件> --directory <工作区绝对路径>`（本机，文件路径在设置页的 stdio 配置里）
   - `toonflow login --url <MCP 地址> --token-env TOONFLOW_MCP_TOKEN --directory <工作区绝对路径>`
2. 访问凭证只从运行信息文件或环境变量读取。不要让用户把凭证贴进对话，也不要写进任何文件。
3. 工作区是 Toonflow 的项目目录，所有素材路径都相对它。服务器部署时工作区必须在 `data/workspaces` 下。
4. 用 `toonflow model list` 读取真实的 `providerId`、`modelId` 和能力（模式、时长、分辨率、尺寸、音色），不猜模型名和参数。

## 三条规则

- **先估价再执行。** 生成前用 `toonflow estimate` 估价，把方案（数量、模型、规格、时长、提示词）和估价一起给用户确认。估价返回 `null` 表示供应商无法估价，如实说“消耗未知”，不自己编数字。
- **已开始不等于已完成。** 生成命令返回 `state: "running"` 只代表已提交。用 `toonflow task wait <ID>` 或 `task get` 拿到 `succeeded` 和输出路径后才算完成。
- **超时先查任务。** 命令超时或中断时，先 `toonflow task get <ID>`；状态是 `interrupted` 再 `toonflow task resume <ID>` 续查原任务。不要直接重新提交，否则会重复消耗额度。

## 生成

```bash
toonflow image --provider <id> --model <id> --prompt "…" --size 2K --ratio 16:9 --wait
toonflow video --provider <id> --model <id> --prompt "…" --mode text --duration 5 --resolution 720P --ratio 16:9 --no-sound --wait
toonflow video --provider <id> --model <id> --prompt "…" --mode endFrameOptional --first-frame assets/a.png --duration 5 --resolution 720P --wait
toonflow audio --provider <id> --model <id> --prompt "要朗读的台词" --voice <音色> --format mp3 --wait
```

- `--mode` 取模型声明的值：`text`、`singleImage`、`endFrameOptional`、`startEndRequired`，参考图模式写成 JSON，如 `'["imageReference:10"]'`。
- 参考图用 `--image` 重复传入；提示词里用“图1”“图2”或模型要求的写法指代，顺序与传入顺序一致。
- 模型的专属参数用 `--other '{"instruction":"…"}'`；复杂请求写成 JSON 文件用 `--request` 传入。
- 批量生成时去掉 `--wait` 逐个提交，记下每个 `taskId`，再分别 `task wait`。
- 输出保存在工作区的 `assets/generated/` 下，路径在任务结果里。

估价结果里 `subtotal` 只合计能估价的项，`unpriced` 是无法估价的项数；`unpriced` 大于 0 时要告诉用户这部分消耗未知。

估价文件的格式与生成请求相同，多一个 `mediaType`：

```json
[
  { "mediaType": "video", "providerId": "…", "modelId": "…", "prompt": "…", "duration": 5, "resolution": "720P" },
  { "mediaType": "image", "providerId": "…", "modelId": "…", "prompt": "…", "size": "2K" }
]
```

## 后期

需要 Toonflow 已启用“后期合成”工具；`toonflow schema get assembleEpisode` 查不到时，请用户在插件管理里启用。

```bash
toonflow post frames --args '{"path":"assets/shot01.mp4","at":"last","output":"assets/shot01Last.png"}'
toonflow post assemble --args @episode01.json
```

`assemble` 的参数：

```json
{
  "clips": [
    { "video": "assets/shot01.mp4", "voice": "assets/line01.mp3", "subtitle": "下雨了。", "keepOriginalAudio": false },
    { "video": "assets/shot02.mp4" }
  ],
  "output": "output/episode01.mp4"
}
```

- 每个片段可带一条配音和一句字幕；字幕时间按配音实际时长自动对齐，并保存同名 `.srt`。
- 输出目录要先存在。返回的 `warnings` 列出被截断的配音，处理后重新合成。
- 只有命令成功返回并且输出文件存在，才能说成片已完成。

## 短剧

两种做法，按用户的意愿选：

- **交给 Toonflow 内置 Agent**：`toonflow drama run --provider <文本模型供应商> --model <文本模型> --prompt "…"`。它会按 `dramaPipeline` 技能走剧本、资产、分镜、制作、后期五个阶段，每个阶段停下来等确认。把它返回的内容转述给用户，用户答复后用 `--session <返回的 sessionFile>` 继续同一对话。
- **自己逐步执行**：按“剧本 → 资产图 → 分镜 → 视频片段 → 配音 → 合成”的顺序，用上面的生成和后期命令完成。每个阶段先给用户看成果再往下；先做一两个样片，认可后再批量。

## 其他

- `toonflow schema get` 列出全部工具；`toonflow schema get <工具名>` 看参数；`toonflow schema get op:<操作名>` 看应用操作的参数。
- `toonflow call <工具名> --args '{…}'` 直通任意 MCP 工具，包括画布操作。画布操作需要 Toonflow 的窗口或网页开着。
- 完成后汇报实际生成的文件、路径和未解决的问题，区分“已提交”“已生成”“已合成”。
