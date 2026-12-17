# Plan: smaller final videos

Status: investigated, not implemented (2026-12-16). Goal: tour videos that are much smaller to store and share,
with on-screen text (forms, grids, help text, slide footers) still easy to read. H.264 MP4 stays the format.

## Why the videos are big today

Measured on two real runs: `RMS-6790` (a browser tour of a records app, 5:20, 27.8 MB) and
`mesh-2027-show-dont-tell` (mostly slides, 8:53, 27.1 MB).

| cause | where | detail |
|---|---|---|
| upscaled picture | `muxScene` in `src/render.mjs` (`size = [1920, 1080]`) | the browser is recorded at the viewport, 1440×810 (`src/recorder.mjs`), then scaled up to 1920×1080: more bytes, no extra detail |
| audio is 20–37% of the file | `muxScene`: `-c:a aac -b:a 160k`, `aformat=channel_layouts=stereo` | the narration is mono TTS (scene WAVs are 48 kHz mono). On the slide deck, audio was 155 kbps against 252 kbps of video |
| still frames are paid for | `fps=30` in `muxScene`, x264's default keyint 250 | a records app and slides hold still for whole sentences: a full keyframe every ~8 s, and 30 frames a second of nothing changing |
| near-archive quality | `x264(20)` in `muxScene` and `burnCaptions` | CRF 20 is more than screen text needs; 24–26 keeps it sharp |

The run folder is also ~3× the video (83 MB for a 28 MB video): scene WAVs (~30 MB), scene-NN.mp4 segments
(~19 MB) and clips/ (~12 MB). See "Disk" below.

## Measurements

Re-encodes of each run's existing final `tour_*.mp4` (ffmpeg 9, libx264, 22 cores). Encoding from the original
footage, as the pipeline would, should come out slightly smaller still.

| setting | RMS-6790 | mesh-2027 | encode time (rms / mesh) |
|---|---|---|---|
| current (1080p, CRF 20, medium, 160k stereo) | 27.8 MB | 27.1 MB | 33 s / 47 s |
| audio → AAC 64k mono, video copied | 24.8 | 21.1 | – |
| audio → AAC 48k mono | 24.3 | 20.1 | – |
| 1080p CRF 26 | 18.3 | 20.9 | 33 s / 49 s |
| 1080p CRF 28, preset slow, tune stillimage | 17.0 | 20.5 | 39 s / 55 s |
| 1080p 15 fps CRF 24 | 18.8 | 20.2 | 24 s / 32 s |
| 1440×810 CRF 24 | 16.1 | 19.0 | 29 s / 36 s |
| 1280×720 CRF 24 | 14.5 | 17.8 | 24 s / 35 s |
| 1080p + mpdecimate (VFR) CRF 24, keyint 300, 64k mono | 16.8 | 13.2 | 28 s / 35 s |
| **1440×810 + mpdecimate CRF 26, keyint 300, 64k mono** | **10.3** | **9.5** | **23 s / 31 s** |
| the same with AAC 32k mono 24 kHz | ~9.1 | ~7.4 | |

The audio-only numbers (mesh, 8:53): 64k = 4.2 MB, 48k = 3.2 MB, 32k = 2.1 MB, 24k = 1.6 MB.

Findings:

- **Size and speed go together.** Fewer pixels and fewer frames make encoding faster too (the recommended setting
  is ~30% faster than today's). The one setting that trades them is the preset: `slow` was ~7% smaller and
  20–70% slower, so not worth it. Keep `medium` (and `AFT_X264_PRESET` for tests).
- **mpdecimate keeps sync.** With `-fps_mode vfr` and *no* `setpts` after it, timestamps are kept: the output was
  exactly 320.447 s, the same as the input. (`setpts=N/FRAME_RATE/TB` after mpdecimate squeezes the timeline: don't.)
- **Legibility.** Crops of the smallest text, scaled back to 1920 as a player shows them: the ~13 px help text in a
  records panel and a slide's footer note. 1440/CRF 26 is indistinguishable from today's at normal viewing; 720p is
  a little soft but readable. 1440 (= the recording's own size) is the sweet spot.
- **Not tested:** HEVC / AV1 (likely another 30–50%), not proposed: they don't play everywhere people will open
  these (some Outlook, Teams and older browsers). H.264 + AAC plays everywhere.

## Proposed change

A `video.quality` setting, `"small"` (new default) or `"standard"` (today's output), on the platform or tour like the
other `video` keys, with `--quality small|standard` for one run.

`small`:

1. **Output size = the recording's size.** The viewport (`platform.json` `viewport`, default 1440×810), not a fixed
   1920×1080; capped at 1920 wide. A slides-only tour uses 1440×810. Slides keep being drawn at 1920×1080
   (`SLIDE_SIZE` in `src/slides.mjs`) and are scaled down in `muxScene` (lanczos, as now): downscaling text is fine.
   Captions and the timeline bar need no change: their .ass files declare `PlayResX/Y` 1920×1080 and libass scales
   them to the video. Check that `"position": "bottom"` and caption margins still land where expected.
2. **Audio:** AAC 48k mono (`-ac 1`, no stereo `aformat`), at 48 kHz or resampled to 24 kHz. 32k sounded acceptable
   for TTS; start at 48k to be safe and keep it configurable (`video.audioBitrate`).
3. **Final encode:** CRF 26 (`video.crf` to override), `-x264-params keyint=300` (a keyframe at least every 10 s of
   frames, for seeking), `mpdecimate` + `-fps_mode vfr`.
4. **One compressing pass at the end.** Today: clips (CRF 18) → scene segments (CRF 20) → concat (copy) → optional
   burn pass (CRF 20). Change to: clips and segments as fast, high-quality intermediates (e.g. CRF 16, preset
   `veryfast`, constant 30 fps so concat with `-c copy` stays safe), then always one final encode that does the
   burn (when there is one), mpdecimate, scaling and the final CRF. Runs that burn captions or the bar already pay
   for that pass, so for them it's free. For the rest it's one extra encode, offset by the faster intermediates.
   `embedCaptions` (soft) still copies after it.

`standard` keeps today's arguments exactly (1920×1080, CRF 20, 160k stereo, 30 fps, no final pass unless burning).

### Where

- `src/render.mjs`: `x264()` (add keyint), `muxScene` (size and audio from settings; intermediate quality),
  `burnCaptions` becomes / joins a general `finalEncode(input, { ass, size, crf, decimate, audio }, output, cwd)`,
  `concat` unchanged.
- `src/cli.mjs` around the `muxScene` / `concat` / `burnCaptions` calls (~line 880–915): pick the size from the
  viewport, always run the final pass for `small`, clean up `joined.mp4`.
- `src/schema-defs.mjs`: `video.quality`, `video.crf`, `video.audioBitrate`; then `npm run schemas`.
- `--quality` in the usage block at the top of `src/cli.mjs`; AGENTS.md "Video trimming" / run-folder paragraph.
- UI: a quality picker beside speech/voice on the Tours page (optional).
- `reuse.json`: quality is presentation, like captions: it must **not** be in a scene's fingerprint (reused clips
  are re-muxed anyway).
- `report.json` / timeline: nothing depends on fps, but check `timeline.mjs`'s "final encode" timing still covers
  the new last pass.

### Tests

- `test/run.mjs` sets ultrafast and low threads; keep that. Add a test that a `small` render is 1440×810, mono AAC,
  and its duration matches the narration (ffprobe), and that `standard` is unchanged.
- A test that a tour with long static stretches (a slide held for several seconds) keeps A/V sync after mpdecimate:
  final duration within ~0.1 s of the sum of scene lengths.
- `test/timeline.test.mjs` asserts `PlayResX: 1920` in the .ass: still right (PlayRes stays 1920; only the video shrinks).

### Disk (separate, optional)

After a successful run, `scene-NN.mp4` segments and the scene WAVs are only intermediates. `--reuse` needs `clips/`
and `reuse.json`, not the segments. Deleting the segments (and `joined.mp4`, already removed) on success, or a
`--keep-intermediates` flag, would cut a run folder roughly in half. `out/` was 8.8 GB on the investigating machine.

## How to reproduce the measurements

```
ffmpeg -i tour.mp4 -vf scale=1440:810:flags=lanczos,mpdecimate -fps_mode vfr \
  -c:v libx264 -preset medium -crf 26 -x264-params keyint=300 \
  -c:a aac -b:a 64k -ac 1 -movflags +faststart small.mp4
ffprobe -v error -show_entries format=duration,bit_rate:stream=codec_name,width,height,bit_rate -of compact small.mp4
```

Compare legibility by grabbing the same frame (`-ss 75 -frames:v 1`), scaling both to 1920×1080 and cropping the
smallest text side by side (`hstack`).
