# 后期合成

为 Agent 提供三个后期工具，底层复用宿主的 FFmpeg 调用桥接（`context.executeFfmpeg`）。

| 工具 | 作用 |
| --- | --- |
| `extractFrames` | 截取视频的首帧、尾帧或指定时间点的一帧 |
| `buildSubtitles` | 把带起止时间的台词写成 `.srt` |
| `assembleEpisode` | 把片段、配音和字幕合成为一集成片 |

## assembleEpisode

```json
{
  "clips": [
    { "video": "assets/shot01.mp4", "voice": "assets/line01.mp3", "subtitle": "下雨了。" },
    { "video": "assets/shot02.mp4", "keepOriginalAudio": false }
  ],
  "output": "assets/episode01.mp4"
}
```

- 分辨率与帧率缺省沿用第一个片段，其余片段等比缩放并补黑边。
- 每段音频补齐或截断到片段时长；配音比片段长时截断，并在返回的 `warnings` 中说明。
- 提供 `subtitle` 时自动生成同名 `.srt`：有配音的片段按配音实际时长对齐，没有配音的覆盖整个片段。
- 字幕默认写成可开关的字幕轨；`burnSubtitles: true` 时烧录进画面，需要 FFmpeg 带 libass。
