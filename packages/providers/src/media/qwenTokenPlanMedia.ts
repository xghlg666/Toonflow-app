/**
 * 阿里云百炼 Token Plan 的图片与视频模型。
 * 依据：
 * - 视频接入 https://platform.qianwenai.com/docs/token-plan/best-practices/video-generation
 * - 图片接入 https://platform.qianwenai.com/docs/token-plan/best-practices/image-generation
 * - 万相3.0 视频 https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference
 * - HappyHorse 图生/参考生视频 https://help.aliyun.com/zh/model-studio/happyhorse-image-to-video-api-reference
 * - 万相2.7 图像 https://help.aliyun.com/zh/model-studio/wan-image-generation-and-editing-api-reference
 * - 语音合成接入 https://platform.qianwenai.com/docs/token-plan/best-practices/speech-synthesis
 * - 语音合成 HTTP API https://platform.qianwenai.com/docs/api-reference/speech-synthesis/qwen-audio-tts/http-api
 */
const rules = [
  {
    type: "input",
    field: "apiKey" as const,
    title: "API Key",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off", placeholder: "sk-sp-..." },
  },
  {
    type: "input",
    field: "baseUrl" as const,
    title: "请求地址",
    value: "https://token-plan.maas.qianwenaiapi.com",
    props: { placeholder: "https://token-plan.maas.qianwenaiapi.com" },
  },
] as const;

const version = "1.1.0";

// 节点格式名 → 接口 format 与结果 MIME。
const audioFormats: Record<string, { format: string; mimeType: string }> = {
  mp3: { format: "mp3", mimeType: "audio/mpeg" },
  wav: { format: "wav", mimeType: "audio/wav" },
  pcm: { format: "pcm", mimeType: "audio/pcm" },
  opus: { format: "opus", mimeType: "audio/ogg" },
  ogg_opus: { format: "opus", mimeType: "audio/ogg" },
};

// ACT: Token Plan 没有查价接口，官方也未公布媒体模型的 Credits 单价。此表只收录能找到的数字，来源为第三方文章、未经校准；
// 未收录的模型不估价（getPrice 返回 null）。用控制台的用量统计核对后直接修改这里。
const creditRates: { image: Record<string, number>; videoPerSecond: Record<string, number>; audioPer10kChars: Record<string, number> } = {
  image: { "wan2.7-image": 50 },
  videoPerSecond: { "happyhorse-1.1-t2v": 20, "happyhorse-1.1-i2v": 20, "happyhorse-1.1-r2v": 20 },
  audioPer10kChars: {},
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

type ReferencedVideoRequest = VideoRequest & {
  referenceOrder?: ({ type: "image" | "video" | "audio"; index: number } | { type: "firstFrame" | "lastFrame" | "text" })[];
};

function videoPrompt(request: ReferencedVideoRequest, mode: VideoMode) {
  const isFrames = mode === "startEndRequired" || mode === "endFrameOptional" || mode === "startFrameOptional";
  const isHappyHorse = request.model.toLowerCase().startsWith("happyhorse");
  return request.prompt.replace(/\{\{ref (\d+)\}\}/g, (marker, number: string) => {
    const reference = request.referenceOrder?.[Number(number) - 1];
    if (!reference) throw new Error(`引用标记 ${marker} 缺少素材映射，请更新视频节点或提供 referenceOrder`);
    if (reference.type === "text") return `参考 ${Number(number)}`;
    if (reference.type === "firstFrame" || reference.type === "lastFrame") {
      if (!isFrames || !request[reference.type]) throw new Error(`引用标记 ${marker} 对应的首尾帧未提交`);
      return reference.type === "firstFrame" ? "首帧" : "尾帧";
    }
    if (reference.type !== "image" || !Number.isSafeInteger(reference.index) || reference.index < 0 || !request.images?.[reference.index]) {
      throw new Error(`引用标记 ${marker} 对应的素材未提交，请重新选择引用`);
    }
    if (mode === "singleImage") return "首帧";
    if (!Array.isArray(mode)) throw new Error(`当前生成模式不支持引用标记 ${marker}`);
    // 按 media 数组顺序引用：HappyHorse 文档用 [Image N]，万相用 图N。
    return isHappyHorse ? `[Image ${reference.index + 1}]` : `图${reference.index + 1}`;
  });
}

function mediaUrl(input: MediaInput) {
  if (input.type === "url") return input.url;
  const data = input.type === "binary" ? Buffer.from(input.data).toString("base64") : input.data;
  return data.startsWith("data:") ? data : `data:${input.mimeType};base64,${data}`;
}

function wait(signal: AbortSignal, ms: number) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function pollVideo(context: ProviderContext, baseUrl: string, apiKey: string, taskId: string, signal: AbortSignal): Promise<string> {
  while (true) {
    const response = await context.tool.fetch(`${baseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
    });
    if (!response.ok) throw new Error(`查询任务失败：HTTP ${response.status}`);
    const data = await response.json() as { output?: { task_status?: string; video_url?: string; message?: string } };
    const status = data?.output?.task_status;
    if (status === "SUCCEEDED") {
      const url = data.output?.video_url;
      if (!url) throw new Error("视频生成成功但未返回视频地址");
      return url;
    }
    // UNKNOWN 表示任务不存在或已过期（task_id 有效期 24 小时）。
    if (status === "FAILED" || status === "CANCELED" || status === "UNKNOWN") {
      throw Object.assign(new Error(data.output?.message || context.tool.errorMessage?.(data) || `视频生成失败：${status}`), { code: "MEDIA_TASK_FAILED" });
    }
    await wait(signal, 10_000);
  }
}

function imageSize(request: ImageRequest, isWan: boolean) {
  const tier = (request.size ?? "2K").toUpperCase();
  const edge = { "1K": 1024, "2K": 2048, "4K": 4096 }[tier];
  if (!edge) throw new Error(`不支持的图片尺寸：${request.size}`);
  if (tier === "4K" && (request.model !== "wan2.7-image-pro" || request.images?.length)) {
    throw new Error("4K 仅 wan2.7-image-pro 文生图支持，带参考图时最高 2K");
  }
  const ratio = /^(\d+):(\d+)$/.exec(request.ratio ?? "");
  // 万相的档位关键字在无比例时输出方图、有参考图时跟随参考图比例。
  if (!ratio) return isWan ? tier : `${edge}*${edge}`;
  // ACT: 按档位总像素换算宽高并向下取 16 的倍数，保证不超过官方的总像素上限。
  const scale = Math.sqrt(Number(ratio[1]) / Number(ratio[2]));
  return `${Math.floor(edge * scale / 16) * 16}*${Math.floor(edge / scale / 16) * 16}`;
}

export default {
  id: "qwenTokenPlanMedia",
  label: "阿里 Token Plan（图片/视频/语音）",
  icon: "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkJhaUxpYW48L3RpdGxlPjxwYXRoIGQ9Ik02LjMzNiA4LjkxOXY2LjE2Mmw1LjMzNS0zLjA4M0w2LjMzNyA4LjkyeiIgZmlsbD0iIzFDNTRFMyI+PC9wYXRoPjxwYXRoIGQ9Ik0yMS4zOTQgNS4yODhzLS4wMDYtLjAwNi0uMDEtLjAwNkwxNy4wMSAyLjc1NCA2LjMzNiA4LjkybDUuMzM1IDMuMDgyIDkuNzAxLTUuNi4wMTYtLjAxYS42MzUuNjM1IDAgMDAuMDA2LTEuMXYtLjAwM3oiIGZpbGw9IiNBQTlBRkYiPjwvcGF0aD48cGF0aCBkPSJNMjEuNzEgMTIuNDY1YS42Mi42MiAwIDAwLS4zMTYuMDg1cy0uMDA2IDAtLjAwOS4wMDNsLTQuMzc1IDIuNTI4IDUuMDUgMi45MTVoLjAwNmEyLjA2IDIuMDYgMCAwMC4yOC0xLjA0di0zLjg1NWEuNjM3LjYzNyAwIDAwLS42MzYtLjYzNnoiIGZpbGw9IiMwMEVBRDEiPjwvcGF0aD48cGF0aCBkPSJNMjIuMDYgMTcuOTk2bC01LjA1LTIuOTE1TDYuMzQgMjEuMjQybDQuMjcgMi40NjVzLjAxNi4wMDYuMDIyLjAxMmEyLjEwMiAyLjEwMiAwIDAwMi4wOTMgMGMuMDA2LS4wMDMuMDE2LS4wMDYuMDIyLS4wMTJsOC41MzgtNC45M2MuMDAzIDAgLjAwNi0uMDAzLjAxLS4wMDYuMzIxLS4xODMuNTg5LS40NS43NzUtLjc3MmgtLjAwNmwtLjAwNC0uMDAzeiIgZmlsbD0iIzAwQ0VDOSI+PC9wYXRoPjxwYXRoIGQ9Ik0xMS42NzIgMTEuOTk4bC01LjMzNiAzLjA4My0xLjQ0NC44MzItMy42MDUgMi4wODNIMS4yOGMuMTczLjMwMy40MTYuNTU1LjcwOS43MzhsLjA3OC4wNDQuMDE2LjAxLjAyLjAxMiA0LjIzMiAyLjQ0MiAxMC42NzEtNi4xNjEtNS4zMzUtMy4wODJ6IiBmaWxsPSIjMDBFQUQxIj48L3BhdGg+PHBhdGggZD0iTTEyLjc0LjI5Yy0uMS0uMDYtLjIwOC0uMTA3LS4zMTUtLjE0OC0uMDItLjAwNi0uMDM4LS4wMTYtLjA1Ny0uMDIyYTIuMTIxIDIuMTIxIDAgMDAtLjctLjEyYy0uMjMzIDAtLjQ1Ny4wMzgtLjY2OC4xMWwtLjAzMS4wMWEyLjE5NiAyLjE5NiAwIDAwLS4zNzIuMTdMMi4wNjggNS4yMjJzLS4wMDMgMC0uMDA2LjAwM2MtLjMyNC4xODMtLjU5Mi40NTEtLjc4MS43NzNoLjAwNmw1LjA0OSAyLjkxOEwxNy4wMSAyLjc1OCAxMi43NC4yOXoiIGZpbGw9IiM3MzQ3RkYiPjwvcGF0aD48cGF0aCBkPSJNMS4yODcgNi4wMDFIMS4yOEEyLjA2IDIuMDYgMCAwMDEgNy4wNDF2OS45MTVjMCAuMzc4LjEuNzM1LjI4IDEuMDQzaC4wMDdsNS4wNDktMi45MThWOC45MTlsLTUuMDUtMi45MTh6IiBmaWxsPSIjMDQyM0RBIj48L3BhdGg+PC9zdmc+",
  version,
  readme: `阿里云百炼 Token Plan 套餐内的图片、视频与语音合成模型，使用套餐专属 API Key（sk-sp- 开头），与文本模型共用同一把 Key。

- 视频：万相 3.0、HappyHorse 1.1（文生、图生、参考生）；图片：千问 Image 3.0 Pro、万相 2.7；语音：Qwen Audio 3.0 TTS Plus。
- 语音合成在模型参数里选择音色，也可以直接输入复刻音色的 ID；「朗读指令」用于指定方言、情绪或角色。
- 视频生成消耗的套餐额度明显高于图片，结果地址 24 小时内有效，生成后会自动下载到工作区。
- 官方条款限定 Token Plan 仅供订阅者本人在交互式工具中使用，请自行评估使用范围。`,
  rules,
  models: [
    {
      id: "wan3.0-video",
      label: "万相 3.0",
      type: "video",
      // ACT: 官方的参考视频、参考音频只接受公网 URL，宿主提供的是本地素材，暂只开放参考图；需要时接入上传后再放开。
      mode: ["text", "endFrameOptional", ["imageReference:10"]],
      audio: "optional",
      durationResolutionMap: [
        { duration: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30], resolution: ["480P", "720P", "1080P"] },
      ],
    },
    {
      id: "happyhorse-1.1-t2v",
      label: "HappyHorse 1.1 文生视频",
      type: "video",
      mode: ["text"],
      audio: true,
      durationResolutionMap: [{ duration: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], resolution: ["480P", "720P", "1080P"] }],
    },
    {
      id: "happyhorse-1.1-i2v",
      label: "HappyHorse 1.1 图生视频",
      type: "video",
      mode: ["singleImage"],
      audio: true,
      durationResolutionMap: [{ duration: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], resolution: ["480P", "720P", "1080P"] }],
    },
    {
      id: "happyhorse-1.1-r2v",
      label: "HappyHorse 1.1 参考生视频",
      type: "video",
      mode: [["imageReference:9"]],
      audio: true,
      durationResolutionMap: [{ duration: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], resolution: ["480P", "720P", "1080P"] }],
    },
    {
      id: "qwen-image-3.0-pro",
      label: "Qwen Image 3.0 Pro",
      type: "image",
      mode: ["text", "singleImage", "multiReference"],
      imageSizes: ["1K", "2K"],
      imageRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"],
    },
    {
      id: "wan2.7-image",
      label: "万相 2.7 Image",
      type: "image",
      mode: ["text", "singleImage", "multiReference"],
      imageSizes: ["1K", "2K"],
      imageRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"],
    },
    {
      id: "wan2.7-image-pro",
      label: "万相 2.7 Image Pro",
      type: "image",
      mode: ["text", "singleImage", "multiReference"],
      imageSizes: ["1K", "2K", "4K"],
      imageRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"],
    },
    {
      id: "qwen-audio-3.0-tts-plus",
      label: "Qwen Audio 3.0 TTS Plus",
      type: "audio",
      voices: [
        { title: "龙安灵心（女声·温暖）", voice: "longanlingxin" },
        { title: "龙安鲁风（男声·开朗）", voice: "longanlufeng" },
      ],
      // ACT: 音频节点暂无音色选择，用模型参数提供；宿主直接传入 voice 时以 voice 为准。
      rules: [
        {
          type: "select",
          field: "voice",
          title: "音色",
          value: "longanlingxin",
          options: [
            { label: "龙安灵心（女声·温暖）", value: "longanlingxin" },
            { label: "龙安鲁风（男声·开朗）", value: "longanlufeng" },
          ],
          props: { filterable: true, allowCreate: true, defaultFirstOption: true, placeholder: "选择音色或输入复刻音色 ID" },
        },
        {
          type: "input",
          field: "instruction",
          title: "朗读指令",
          value: "",
          props: { placeholder: "可选，例如：用温柔缓慢的语气；请讲上海话" },
        },
      ],
    },
  ] satisfies ProviderModel[],
  async getPrice(request: ProviderPriceRequest): Promise<ProviderPrice | null> {
    const credits = request.type === "image" ? (creditRates.image[request.model] ?? NaN) * (request.n ?? 1)
      : request.type === "video" ? (creditRates.videoPerSecond[request.model] ?? NaN) * (request.duration ?? NaN)
      : (creditRates.audioPer10kChars[request.model] ?? NaN) * (request.text ?? "").length / 10000;
    if (!Number.isFinite(credits)) return null;
    return { price: `约 ${Math.ceil(credits)} Credits`, tips: "按第三方公开的数字估算，未经官方确认，也未区分分辨率；实际扣减以 Token Plan 用量统计为准。" };
  },
  async generateAudio(request: AudioRequest): Promise<MediaAsset[]> {
    const apiKey = this.config.apiKey?.trim();
    if (!apiKey) throw new Error("请填写 API Key");
    const baseUrl = (this.config.baseUrl?.trim() || "https://token-plan.maas.qianwenaiapi.com").replace(/\/$/, "");
    const text = request.text?.trim();
    if (!text) throw new Error("请填写待朗读文本");
    const other = request.other ?? {};
    const voice = request.voice?.trim() || (typeof other.voice === "string" && other.voice.trim()) || "longanlingxin";
    const instruction = typeof other.instruction === "string" ? other.instruction.trim() : "";
    const output = audioFormats[(request.format ?? "mp3").toLowerCase()];
    if (!output) throw new Error(`不支持的音频格式：${request.format}`);
    const language = request.language?.split("-")[0].toLowerCase();

    // ACT: 同步接口，单次合成最多等待 5 分钟。
    const signal = AbortSignal.any([AbortSignal.timeout(5 * 60_000), ...(this.signal ? [this.signal] : [])]);
    const response = await this.tool.fetch(`${baseUrl}/api/v1/services/audio/tts/SpeechSynthesizer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: request.model,
        input: {
          text,
          voice,
          format: output.format,
          ...(request.sampleRate ? { sample_rate: request.sampleRate } : {}),
          // 抽象层：speed 为倍率、pitch 为半音、volume 为 dB；接口：rate 与 pitch 为 0.5-2 的倍率，volume 为 0-100（默认 50）。
          ...(request.speed !== undefined ? { rate: clamp(request.speed, 0.5, 2) } : {}),
          ...(request.pitch !== undefined ? { pitch: clamp(2 ** (request.pitch / 12), 0.5, 2) } : {}),
          ...(request.volume !== undefined ? { volume: clamp(Math.round(50 * 10 ** (request.volume / 20)), 0, 100) } : {}),
          ...(instruction ? { instruction } : {}),
          ...(language ? { language_hints: [language] } : {}),
        },
      }),
      signal,
    });
    if (!response.ok) throw new Error(`请求失败：HTTP ${response.status}`);
    const data = await response.json() as { output?: { audio?: { url?: string } } };
    const url = data?.output?.audio?.url;
    if (!url) throw new Error(this.tool.errorMessage?.(data) || "语音合成成功但未返回音频地址");
    return [{ mediaType: "audio", type: "url", url, mimeType: output.mimeType }];
  },
  async generateImage(request: ImageRequest): Promise<MediaAsset[]> {
    const apiKey = this.config.apiKey?.trim();
    if (!apiKey) throw new Error("请填写 API Key");
    const baseUrl = (this.config.baseUrl?.trim() || "https://token-plan.maas.qianwenaiapi.com").replace(/\/$/, "");
    const isWan = request.model.toLowerCase().startsWith("wan");
    const images = request.images ?? [];
    // 万相 2.7 官方上限 9 张；千问 Image 3.0 按 1-3 张参考图处理。
    const maxImages = isWan ? 9 : 3;
    if (images.length > maxImages) throw new Error(`该模型最多支持 ${maxImages} 张参考图`);

    // ACT: 同步接口，单次生成最多等待 10 分钟。
    const signal = AbortSignal.any([AbortSignal.timeout(10 * 60_000), ...(this.signal ? [this.signal] : [])]);
    const response = await this.tool.fetch(`${baseUrl}/api/v1/services/aigc/multimodal-generation/generation`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: request.model,
        // 参考图在前、文本在后，提示词按顺序以「图1」「图2」指代。
        input: { messages: [{ role: "user", content: [...images.map((image) => ({ image: mediaUrl(image) })), { text: request.prompt }] }] },
        parameters: { size: imageSize(request, isWan), n: 1, watermark: false },
      }),
      signal,
    });
    if (!response.ok) throw new Error(`请求失败：HTTP ${response.status}`);
    const data = await response.json() as { output?: { choices?: { message?: { content?: { image?: string }[] } }[] } };
    const urls = (data?.output?.choices ?? []).flatMap((choice) => choice.message?.content ?? []).flatMap((item) => item.image ? [item.image] : []);
    if (!urls.length) throw new Error(this.tool.errorMessage?.(data) || "图片生成成功但未返回图片地址");
    return urls.map((url) => ({ mediaType: "image", type: "url", url }));
  },
  async generateVideo(request: ReferencedVideoRequest): Promise<MediaAsset[]> {
    const apiKey = this.config.apiKey?.trim();
    if (!apiKey) throw new Error("请填写 API Key");
    const baseUrl = (this.config.baseUrl?.trim() || "https://token-plan.maas.qianwenaiapi.com").replace(/\/$/, "");
    if (request.videos?.length || request.audios?.length) throw new Error("暂不支持参考视频与参考音频，请只使用参考图");

    const isWan = request.model.toLowerCase().startsWith("wan");
    const images = request.images ?? [];
    const mode = request.mode ?? (request.firstFrame || request.lastFrame ? "endFrameOptional" : images.length ? "singleImage" : "text");
    const isFrames = mode === "startEndRequired" || mode === "endFrameOptional" || mode === "startFrameOptional";
    const media = isFrames
      ? [
          ...(request.firstFrame ? [{ type: "first_frame", url: mediaUrl(request.firstFrame) }] : []),
          ...(request.lastFrame ? [{ type: "last_frame", url: mediaUrl(request.lastFrame) }] : []),
        ]
      : mode === "singleImage"
        ? images.slice(0, 1).map((image) => ({ type: "first_frame", url: mediaUrl(image) }))
        : Array.isArray(mode)
          ? images.map((image) => ({ type: "reference_image", url: mediaUrl(image) }))
          : [];
    // 有首尾帧时画面比例跟随输入图：HappyHorse 图生视频不接受 ratio，万相缺省为 adaptive。
    const hasFrame = isFrames || mode === "singleImage";

    // ACT: 单次等待最多 30 分钟（官方示例一次生成约 12 分钟）；超时后由 resumeTask 继续查询原任务。
    const deadline = Date.now() + 30 * 60_000;
    const signal = AbortSignal.any([AbortSignal.timeout(30 * 60_000), ...(this.signal ? [this.signal] : [])]);
    const submitResponse = await this.tool.fetch(`${baseUrl}/api/v1/services/aigc/video-generation/video-synthesis`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-DashScope-Async": "enable" },
      body: JSON.stringify({
        model: request.model,
        input: { prompt: videoPrompt(request, mode), ...(media.length ? { media } : {}) },
        parameters: {
          resolution: request.resolution?.toUpperCase(),
          duration: request.duration,
          ...(hasFrame ? {} : { ratio: request.ratio }),
          // audio 仅万相文档有此开关；HappyHorse 1.1 固定输出有声视频。
          ...(isWan && request.generateAudio !== undefined ? { audio: request.generateAudio } : {}),
          watermark: false,
        },
      }),
      signal,
    });
    if (!submitResponse.ok) throw new Error(`提交任务失败：HTTP ${submitResponse.status}`);
    const submitData = await submitResponse.json() as { output?: { task_id?: string } };
    const taskId = submitData?.output?.task_id;
    if (typeof taskId !== "string" || !taskId) throw new Error(this.tool.errorMessage?.(submitData) || "提交任务未返回任务 ID");
    await this.saveTaskData?.({ kind: "video", taskId, model: request.model, baseUrlHash: String(this.tool.hash(baseUrl)), deadline });

    const videoUrl = await pollVideo(this, baseUrl, apiKey, taskId, signal);
    return [{ mediaType: "video", type: "url", url: videoUrl }];
  },
  async resumeTask(data: ProviderTaskData): Promise<MediaAsset[]> {
    const baseUrl = (this.config.baseUrl?.trim() || "https://token-plan.maas.qianwenaiapi.com").replace(/\/$/, "");
    if (data.kind !== "video" || typeof data.taskId !== "string" || !data.taskId || typeof data.model !== "string"
      || data.baseUrlHash !== String(this.tool.hash(baseUrl)) || typeof data.deadline !== "number" || !Number.isFinite(data.deadline)) {
      throw new Error("视频任务恢复数据无效或请求地址已变更");
    }
    const apiKey = this.config.apiKey?.trim();
    if (!apiKey) throw new Error("请填写 API Key");
    // ACT: 重启后仍查询原任务；每次恢复重新限定等待时长，不把本地超时当成远端失败。
    const signal = AbortSignal.any([AbortSignal.timeout(30 * 60_000), ...(this.signal ? [this.signal] : [])]);
    const url = await pollVideo(this, baseUrl, apiKey, data.taskId, signal);
    return [{ mediaType: "video", type: "url", url }];
  },
} satisfies ProviderDefinition<typeof rules>;
