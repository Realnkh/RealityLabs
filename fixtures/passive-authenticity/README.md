# Passive-authenticity fixtures

This directory is the ground truth that makes the passive-authenticity system
real. The code's mechanisms are tested against constructed frames; **only
labelled real footage can validate the thresholds.** Until these directories
are populated, every gate decision is mechanically sound but uncalibrated.

## What to collect (minimum 20 clips each, more is better)

| Directory | Contents | Why it matters |
|---|---|---|
| `authentic/` | Ordinary real video: varied platforms, phones, lighting, subjects, bitrates | Primary specificity test |
| `authentic_filtered/` | Real video **with beauty/AR filters on** (TikTok smooth, Instagram touch-up, Snapchat lenses...) | **The headline false-positive test — collect this first** |
| `authentic_recaptured/` | Real video **filmed off a screen** with a phone | Negative control: recaptured but authentic |
| `synthetic_full/` | Fully generated clips | |
| `synthetic_faceswap/` | Face swaps onto real footage | |
| `synthetic_lipsync/` | Mouth-region-only manipulation | |
| `synthetic_recaptured/` | Synthetic content filmed off a screen | Laundering test |

Record the first three yourself — a phone, a mirror-mode social app with a
filter maxed out, and a laptop screen to film are enough. Vary lighting, rooms,
distance, and people (with their consent).

## Layout: one directory per clip

```
fixtures/passive-authenticity/authentic_filtered/kitchen-tiktok-smooth/
├── metadata.json
└── frames/
    ├── 0001.pgm
    ├── 0002.pgm
    └── ...
```

Keep the original video file wherever you like — **do not commit it**, and do
not commit the frames either; git ignores both. Only `metadata.json` files are
committed. Colour checks arrive with later layers, so keep originals around;
the extracted frames are grayscale.

## Extracting frames and metadata (ffmpeg one-liners)

Read the real bitrate/size/duration:

```bash
ffprobe -v error -select_streams v:0 -show_entries stream=bit_rate,width,height,duration -of json input.mp4
```

Extract 12 grayscale frames at native resolution (**do not scale — scaling
destroys the 8x8 block statistics the gate measures**):

```bash
ffmpeg -i input.mp4 -vf fps=2 -frames:v 12 -pix_fmt gray path/to/fixture/frames/%04d.pgm
```

## metadata.json

```json
{
  "platform": "tiktok",
  "source": "own recording, consented subject",
  "durationS": 14.2,
  "bitrateKbps": 1450,
  "width": 1080,
  "height": 1920,
  "hasAudio": true,
  "filterApplied": "tiktok_smooth_max",
  "generationTool": null,
  "groundTruth": "authentic",
  "notes": "kitchen, daylight, front camera"
}
```

Rules enforced by the loader (an invalid fixture is refused, not guessed
about): every field above except `filterApplied`/`generationTool`/`notes` is
required; `authentic_filtered` clips must name their `filterApplied`;
`synthetic_*` clips must name their `generationTool`; `groundTruth` must match
the directory.

## Running the gate against the fixtures

```bash
npm run fixtures:measure-gate
```

Reports, in order: filter-detection rate on `authentic_filtered` (should be
high), false-filter rate on `authentic` (should be low), then per-category
measurement medians. Accuracy is deliberately never reported.
