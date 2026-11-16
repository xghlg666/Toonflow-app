import { createToolConfig } from "@toonflow/tools-scaffold";

await createToolConfig({
  name: "postProduction",
  displayName: "后期合成",
  description: "把视频片段、配音和字幕合成为成片，并提供首尾帧截取与字幕文件生成。",
  author: "Toonflow",
  github: "https://github.com/HBAI-Ltd/Toonflow-app",
  prompt: `片段和配音都生成完成后，用 assembleEpisode 按顺序合成成片：每个片段可带一条配音和一句字幕，字幕时间按配音的实际时长自动对齐，不需要自己估算。
合成前确认每个片段和配音文件都已真实生成；返回结果里的 warnings 说明哪些配音比片段长、被截断，需要时重新生成更长的片段或缩短台词。
extractFrames 用于截取上一镜的尾帧作为下一镜的首帧；buildSubtitles 仅在需要手动指定时间轴时使用。
所有路径位于当前工作区内，输出目录需已存在；除非用户要求覆盖，否则使用新文件名。FFmpeg 未就绪时提示用户在插件市场配置。`,
  configRules: [],
}, import.meta.url);
