# Layer 6A dataset: people under varied lighting

Ground-truth corpus for developing and evaluating the Layer 6A
lighting-and-shadow-consistency model. This directory holds the **ingestion
tooling and manifest schema only**. No images are stored in this repository.

## Why the images are not vendored

Every usable corpus of real people photographed under controlled illumination is
distributed under a research-use agreement that binds a named licensee. The
agreement has to be accepted by the person or institution that will hold the
data, and the images are photographs of identifiable people. So acquisition is
an operator step, not an automated one:

1. You choose a dataset and read its terms.
2. You accept the agreement under your own name or institution.
3. You download and extract it locally.
4. You run `build-manifest.js` to produce the manifest this repo consumes.

Keep extracted images outside version control. `datasets/*/images/` and
`datasets/**/manifest.json` are gitignored.

## Candidate sources

Availability was probed on 2026-07-27. Link rot is severe in this corner of
research data; re-check before relying on the table.

| Dataset | Real people | Lighting variation | Official hosting | Notes |
| --- | --- | --- | --- | --- |
| Extended Yale Face Database B | **28 real subjects** (obtained) | 64 directional sources + ambient, 9 poses | Official hosting **dead** — every `vision.ucsd.edu/extyaleb/*` path 404s, including the one [UCSD's dataset page](https://vision.ucsd.edu/datasets/extended-yale-face-database-b-b) links to. Obtained instead via [Academic Torrents](https://academictorrents.com/details/06e479f338b56fa5948c40287b66f68236a14612) (16 seeders, all pieces SHA-1 verified against infohash `06e479f3…`) | **In use.** Azimuth and elevation are encoded per filename. See "Obtained corpus" below. Note the torrent's own HTTP webseed points at the dead UCSD URL, so a client that relies on webseeds alone will stall at 0%. |
| [MIT Multi-Illumination in the Wild](https://projects.csail.mit.edu/illumination) | **No.** Verified: 1015 unoccupied rooms | 25 light directions per scene, HDR | **Live** (HTTP 200), [MIT-licensed SDK](https://github.com/lmurmann/multi_illumination) | Freest terms and verified working, but contains no human subjects at all — the SDK's `scenes.json` lists only room types (lab, kitchen, living, basement, bedroom, bathroom, office, dining, lobby). Useful for scene-lighting priors and for exercising this pipeline; it cannot serve a people corpus. |
| CMU Multi-PIE | 337 subjects | 19 illuminations × 15 poses | Royalty-bearing license, institutional agreement | Largest and best-suited; not freely obtainable. |
| [DPR (Deep Portrait Relighting)](https://github.com/zhhoper/DPR) | 27,627 subjects, 5 lightings each | Real portraits, synthetically relit | **No prebuilt download** — project page 404s | Only path left is running the [renderer pipeline](https://github.com/zhhoper/RI_render_DPR) over your own source portraits. Relit images are partly synthetic. Code is research-use-only with no license file. |

## Obtained corpus

Extended Yale B is present locally under `images/yale-b/` (gitignored; 4.69 GB
uncompressed) and fully indexed. Measured, not assumed:

| Property | Value |
| --- | --- |
| Images parsed | 16380, **0 skipped** |
| Directional / ambient | 16128 / 252 (= 28 subjects × 9 poses × 64 + one ambient per subject-pose) |
| Subjects | 28 — `yaleB11`…`yaleB39`, with `yaleB14` absent from the distribution |
| Conditions per subject | exactly 65, for all 28 |
| Azimuth | −130° … +130°, 29 distinct values |
| Elevation | −40° … +90°, 12 distinct values |
| Malformed / NaN angles | 0 |
| sha256 uniqueness | 16380 distinct hashes, no duplicate images |

### Two traps in this corpus

**`yaleB16` has no `P00`.** Its poses run `P01`…`P09`. Selecting frontal images
with `pose === 'P00'` therefore drops that subject silently — 1 of 28. Filter on
the parsed `lighting` angles, or treat both `P00` and `yaleB16`'s `P09` as
frontal. A test pins this.

**`.info` sidecars.** Each subject-pose ships a `yaleBNN_PNN.info` file. The
adapter returns `null` for them so they never enter the corpus.

### Reproducing the index

```bash
node datasets/lighting-people/build-manifest.js \
  --root ./datasets/lighting-people/images/yale-b \
  --license "Extended Yale Face Database B - research use" \
  --source-url "https://academictorrents.com/details/06e479f338b56fa5948c40287b66f68236a14612"
```

Hashing 4.69 GB takes a few minutes; add `--no-hash` for a fast structural check.

**Still missing for a people corpus:** nothing, for lighting-direction ground
truth. Yale B is greyscale, lab-controlled, and 2001-era, so it teaches
illumination geometry rather than in-the-wild appearance. Multi-Illumination
remains the option for realistic scene context, and it contains no people.

## Supported layouts

`build-manifest.js` auto-detects the layout, or you can force one with
`--dataset`.

- `extended-yale-b` — `yaleB01/yaleB01_P00A+035E+40.pgm`, and
  `yaleB01_P00_Ambient.pgm`. Azimuth and elevation are parsed into
  `lighting.azimuthDeg` / `lighting.elevationDeg`.
- `mit-multi-illumination` — `<scene>/dir_<0-24>_mip<N>.jpg`, verified against
  the SDK's own fixtures (`mip6` and `mip7` both occur). The light index is
  recorded; absolute angles are not published per index. Probes under
  `<scene>/probes/`, `thumb.jpg`, and `materials_mip*.png` are skipped.
- `subject-condition-folders` — generic
  `<subject>/<lighting-condition>/<image>`. Condition names `front`, `left`,
  `right`, `above`, `below`, and `back` are mapped to approximate angles;
  anything else is recorded as `unspecified`.

Reshape any other dataset into the generic layout rather than adding an adapter
for a one-off.

## Build a manifest

```bash
node datasets/lighting-people/build-manifest.js --root ./datasets/lighting-people/images/yale-b --license "Extended Yale B research use" --source-url "https://libguides.princeton.edu/facedatabases"
```

`--license` is required and is written verbatim into the manifest, so the terms
the images were obtained under travel with the data.

## Manifest shape

```json
{
  "manifestVersion": 1,
  "source": { "datasetId": "...", "license": "...", "sourceUrl": "...", "builtAt": "..." },
  "adapter": { "id": "...", "subjectKind": "human_face" },
  "counts": { "images": 0, "subjects": 0, "conditions": 0, "multiConditionSubjects": 0 },
  "images": [
    {
      "relativePath": "yaleB01/yaleB01_P00A+035E+40.pgm",
      "subjectId": "yaleB01",
      "conditionId": "A+035E+40",
      "pose": "P00",
      "lighting": { "kind": "single_directional_source", "azimuthDeg": 35, "elevationDeg": 40 },
      "sha256": "..."
    }
  ],
  "lightingGroups": [
    { "subjectId": "yaleB01", "conditionCount": 65, "maxAzimuthSeparationDeg": 260, "conditions": [] }
  ]
}
```

`lightingGroups` is the part Layer 6A development actually needs: each group is
one subject captured under two or more known lighting conditions. Compositing a
subject lit from one direction into a scene lit from another produces a
**labelled positive** for illumination inconsistency, and a subject composited
into its own matching condition produces a **labelled negative**. Without those
labels there is nothing to calibrate the model's confidence against.

## Relationship to the running pipeline

This dataset feeds model development only. It is not read at runtime. Layer 6A
([`../../src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/`](../../src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/))
never receives pixels — it consumes a structured `LightingModelResult` from a
local renderer worker. That worker does not exist yet; this corpus is what would
be used to train and calibrate it.

## Handling images of real people

- Do not redistribute the images or commit them to this repository.
- Do not publish derived crops or composites of identifiable subjects outside
  the terms you accepted.
- Record the license in the manifest for every corpus you build.
- Prefer reporting aggregate metrics over per-subject examples in any writeup.
