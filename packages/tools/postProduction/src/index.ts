import { z } from "zod";
import type { ToolPlugin } from "@toonflow/tools-scaffold/runtime";

const configSchema = z.strictObject({});
const mediaPath = z.string().min(1).describe("工作区内的媒体文件，相对路径或工作区内的绝对路径");
const framesSchema = z.strictObject({
  path: mediaPath,
  at: z.union([z.enum(["first", "last"]), z.number().nonnegative()]).default("last").describe("first 取首帧，last 取尾帧，数字为秒数"),
  output: z.string().min(1).describe("输出图片路径（png 或 jpg），所在目录需已存在"),
});
const cueSchema = z.strictObject({
  start: z.number().nonnegative().describe("起始秒数"),
  end: z.number().positive().describe("结束秒数"),
  text: z.string().trim().min(1),
});
const subtitlesSchema = z.strictObject({
  cues: z.array(cueSchema).min(1).max(2000),
  output: z.string().min(1).regex(/\.srt$/i, "输出文件必须以 .srt 结尾"),
});
const assembleSchema = z.strictObject({
  clips: z.array(z.strictObject({
    video: mediaPath,
    voice: mediaPath.optional().describe("本片段的配音文件"),
    voiceOffset: z.number().nonnegative().default(0).describe("配音在本片段内的起始秒数"),
    keepOriginalAudio: z.boolean().default(true).describe("是否保留片段原有声音并与配音混合"),
    subtitle: z.string().trim().min(1).optional().describe("本片段的字幕文本；有配音时按配音实际时长对齐，否则覆盖整个片段"),
  })).min(1).max(200),
  output: z.string().min(1).regex(/\.mp4$/i, "输出文件必须以 .mp4 结尾"),
  width: z.number().int().positive().optional().describe("输出宽度，缺省沿用第一个片段"),
  height: z.number().int().positive().optional().describe("输出高度，缺省沿用第一个片段"),
  fps: z.number().positive().max(120).optional().describe("输出帧率，缺省沿用第一个片段"),
  burnSubtitles: z.boolean().default(false).describe("把字幕烧录进画面；默认只写入可开关的字幕轨和同名 .srt"),
});

type Probe = { streams?: { codec_type?: string; width?: number; height?: number; r_frame_rate?: string; duration?: number | string }[]; format?: { duration?: number | string } };
type Call = { method: string; args: unknown[] };

function timestamp(seconds: number) {
  const ms = Math.round(seconds * 1000);
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

function srt(cues: z.infer<typeof cueSchema>[]) {
  return cues.map((cue, index) => `${index + 1}\n${timestamp(cue.start)} --> ${timestamp(cue.end)}\n${cue.text}\n`).join("\n");
}

const plugin: ToolPlugin = {
  validateConfig: config => configSchema.parse(config),
  createTools(context) {
    async function run(calls: Call[], operation: Call, signal?: AbortSignal) {
      let details: unknown;
      let error: Error | undefined;
      await context.executeFfmpeg({ directory: context.cwd, requestId: crypto.randomUUID(), options: {}, calls, operation }, event => {
        if (event.event === "error") {
          const failure = event.args[0] as { message?: string };
          error = Object.assign(new Error(failure.message ?? "FFmpeg 执行失败"), failure);
        } else if (event.event === "result") details = event.args[0];
      }, signal ?? new AbortController().signal);
      signal?.throwIfAborted();
      if (error) throw error;
      return details;
    }
    async function probe(path: string, signal?: AbortSignal) {
      const data = await run([{ method: "input", args: [path] }], { method: "ffprobe", args: [{ options: [], json: true }] }, signal) as Probe;
      const stream = data.streams?.find(item => item.codec_type === "video");
      // 片段长度以画面流为准：部分模型输出的音轨比画面略长，按容器时长拼接会在段尾多出静止画面。
      const duration = Number(stream?.duration) > 0 ? Number(stream!.duration) : Number(data?.format?.duration);
      if (!Number.isFinite(duration) || duration <= 0) throw new Error(`无法读取媒体时长：${path}`);
      const [rate, base] = (stream?.r_frame_rate ?? "").split("/").map(Number);
      return { duration, stream, fps: rate > 0 ? rate / (base || 1) : undefined, hasAudio: data.streams?.some(item => item.codec_type === "audio") ?? false };
    }
    const reply = (details: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(details) }], details });

    return [{
      name: "extractFrames",
      label: "截取视频帧",
      description: "从工作区视频截取首帧、尾帧或指定时间点的一帧，保存为图片。常用于把上一镜的尾帧作为下一镜的首帧。",
      parameters: z.toJSONSchema(framesSchema, { io: "input", target: "draft-07" }),
      async execute(_id, params, signal) {
        const { path, at, output } = framesSchema.parse(params);
        // ACT: 尾帧从结尾前 0.2 秒开始解码并不断覆盖同一张图，最后留下的就是最后一帧。
        const calls: Call[] = at === "last"
          ? [{ method: "input", args: [path] }, { method: "inputOptions", args: [["-sseof", "-0.2"]] }, { method: "outputOptions", args: [["-update", "1"]] }]
          : [{ method: "input", args: [path] }, { method: "seekInput", args: [at === "first" ? 0 : at] }, { method: "frames", args: [1] }];
        await run([...calls, { method: "output", args: [output] }], { method: "run", args: [] }, signal);
        return reply({ output, at });
      },
    }, {
      name: "buildSubtitles",
      label: "生成字幕文件",
      description: "把带起止时间的台词写成 .srt 字幕文件。成片合成时若按片段提供字幕文本，assembleEpisode 会自动生成字幕，无需先调用本工具。",
      parameters: z.toJSONSchema(subtitlesSchema, { io: "input", target: "draft-07" }),
      async execute(_id, params) {
        const { cues, output } = subtitlesSchema.parse(params);
        const invalid = cues.find(cue => cue.end <= cue.start);
        if (invalid) throw new Error(`字幕结束时间必须晚于起始时间：${invalid.text}`);
        await context.writeFile(output, srt(cues));
        return reply({ output, cues: cues.length });
      },
    }, {
      name: "assembleEpisode",
      label: "合成成片",
      description: "按顺序把多个视频片段拼成一集成片：统一分辨率与帧率，混入每段配音，可选保留原声，并按配音实际时长生成字幕。输出 H.264/AAC 的 mp4，同名 .srt 一并保存。输出目录需已存在；除非用户要求覆盖，否则使用新文件名。",
      promptSnippet: "用 assembleEpisode 把片段、配音和字幕合成成片；extractFrames 截取首尾帧；buildSubtitles 手动生成字幕。",
      parameters: z.toJSONSchema(assembleSchema, { io: "input", target: "draft-07" }),
      executionMode: "sequential",
      async execute(_id, params, signal) {
        const request = assembleSchema.parse(params);
        const clips = [];
        for (const clip of request.clips) {
          const info = await probe(clip.video, signal);
          if (!info.stream) throw new Error(`片段没有视频画面：${clip.video}`);
          clips.push({ ...clip, ...info, voiceDuration: clip.voice ? (await probe(clip.voice, signal)).duration : 0 });
        }
        const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
        const width = even(request.width ?? clips[0].stream!.width ?? 1280);
        const height = even(request.height ?? clips[0].stream!.height ?? 720);
        const fps = request.fps ?? clips[0].fps ?? 30;

        const calls: Call[] = clips.map(clip => ({ method: "input", args: [clip.video] }));
        const filters: string[] = [];
        const cues: z.infer<typeof cueSchema>[] = [];
        const timeline: { video: string; start: number; duration: number }[] = [];
        const warnings: string[] = [];
        let inputCount = clips.length;
        let start = 0;
        clips.forEach((clip, index) => {
          const duration = clip.duration.toFixed(3);
          filters.push(`[${index}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p,trim=duration=${duration},setpts=PTS-STARTPTS[v${index}]`);
          const sources: string[] = [];
          if (clip.keepOriginalAudio && clip.hasAudio) sources.push(`[${index}:a]`);
          if (clip.voice) {
            calls.push({ method: "input", args: [clip.voice] });
            filters.push(`[${inputCount}:a]adelay=${Math.round(clip.voiceOffset * 1000)}:all=1[d${index}]`);
            sources.push(`[d${index}]`);
            inputCount += 1;
            if (clip.voiceOffset + clip.voiceDuration > clip.duration + 0.05) warnings.push(`${clip.video} 的配音（${(clip.voiceOffset + clip.voiceDuration).toFixed(2)} 秒）长于片段（${duration} 秒），超出部分已截断`);
          }
          // 每段音频补齐或截断到片段时长并重置时间戳，保证拼接后音画对齐。
          const fit = `apad=whole_dur=${duration},atrim=duration=${duration},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a${index}]`;
          if (!sources.length) filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${duration}[a${index}]`);
          else filters.push(`${sources.join("")}${sources.length > 1 ? `amix=inputs=${sources.length}:duration=longest:normalize=0,` : ""}${fit}`);
          if (clip.subtitle) {
            const cueStart = start + (clip.voice ? clip.voiceOffset : 0);
            cues.push({ start: cueStart, end: Math.min(start + clip.duration, clip.voice ? cueStart + clip.voiceDuration : start + clip.duration), text: clip.subtitle });
          }
          timeline.push({ video: clip.video, start, duration: clip.duration });
          start += clip.duration;
        });
        filters.push(`${clips.map((_clip, index) => `[v${index}][a${index}]`).join("")}concat=n=${clips.length}:v=1:a=1[vcat][aout]`);

        const subtitlePath = cues.length ? request.output.replace(/\.mp4$/i, ".srt") : undefined;
        if (subtitlePath) await context.writeFile(subtitlePath, srt(cues));
        const outputOptions = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"];
        if (subtitlePath && request.burnSubtitles) {
          // ACT: 烧录依赖 FFmpeg 的 libass；路径只做滤镜语法所需的转义，缺少 libass 时原样抛出 FFmpeg 的错误。
          const escaped = subtitlePath.replaceAll("\\", "/").replaceAll(":", "\\:").replaceAll("'", "\\'");
          filters.push(`[vcat]subtitles=filename='${escaped}'[vout]`);
        } else {
          filters.push("[vcat]null[vout]");
          if (subtitlePath) {
            calls.push({ method: "input", args: [subtitlePath] });
            outputOptions.push("-map", `${inputCount}:s`, "-c:s", "mov_text");
          }
        }
        await run([
          ...calls,
          { method: "complexFilter", args: [filters.join(";"), ["vout", "aout"]] },
          { method: "outputOptions", args: [outputOptions] },
          { method: "output", args: [request.output] },
        ], { method: "run", args: [] }, signal);
        return reply({ output: request.output, duration: start, width, height, fps, timeline, ...(subtitlePath ? { subtitles: subtitlePath, burned: request.burnSubtitles } : {}), ...(warnings.length ? { warnings } : {}) });
      },
    }];
  },
};

export default plugin;
