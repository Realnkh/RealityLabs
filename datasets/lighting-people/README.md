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

| Dataset | Real people | Lighting variation | Obtainable | Notes |
| --- | --- | --- | --- | --- |
| [Extended Yale Face Database B](https://libguides.princeton.edu/facedatabases) | 28 subjects | 64 directional sources + ambient, 9 poses | Yes — research-use terms, direct download | Best ground truth: azimuth and elevation are encoded per file. Small, greyscale, lab-controlled. |
| [MIT Multi-Illumination in the Wild](https://projects.csail.mit.edu/illumination) | Real indoor scenes, people incidental | 25 light directions per scene, HDR | Yes — [MIT-licensed SDK](https://github.com/lmurmann/multi_illumination) | Freest terms of the four. Scene-level rather than person-level. |
| CMU Multi-PIE | 337 subjects | 19 illuminations × 15 poses | No — royalty-bearing license requiring an institutional agreement | Largest and best-suited, but not freely obtainable. |
| [DPR (Deep Portrait Relighting)](https://github.com/zhhoper/DPR) | 27,627 subjects, 5 lightings each | Synthetically relit real portraits | Not as a prebuilt download — the project page 404s | Only remaining path is running the [renderer pipeline](https://github.com/zhhoper/RI_render_DPR) yourself over source portraits. Code is marked research-use-only with no license file. |

**Recommendation:** start with Extended Yale B for directional ground truth, and
add Multi-Illumination for realistic scene context. That pairing gives both
precise per-image light direction and in-the-wild backgrounds.

## Supported layouts

`build-manifest.js` auto-detects the layout, or you can force one with
`--dataset`.

- `extended-yale-b` — `yaleB01/yaleB01_P00A+035E+40.pgm`, and
  `yaleB01_P00_Ambient.pgm`. Azimuth and elevation are parsed into
  `lighting.azimuthDeg` / `lighting.elevationDeg`.
- `mit-multi-illumination` — `<scene>/dir_<0-24>_mip<0-5>.jpg`. The light index
  is recorded; absolute angles are not published per index.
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
