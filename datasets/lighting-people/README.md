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
| Extended Yale Face Database B | 28–38 real subjects | 64 directional sources + ambient | **Dead.** Every `vision.ucsd.edu/extyaleb/*` path returns 404, and the [UCSD dataset page](https://vision.ucsd.edu/datasets/extended-yale-face-database-b-b) links to a `datarepo.eng.ucsd.edu` path that also 404s | Still the best ground truth if obtained: azimuth and elevation are encoded per filename. Survives only via third-party mirrors ([Academic Torrents](https://academictorrents.com/details/06e479f338b56fa5948c40287b66f68236a14612), Kaggle, and a 32×32 downsampled [ZJU mirror](http://www.cad.zju.edu.cn/home/dengcai/Data/FaceData.html)). |
| [MIT Multi-Illumination in the Wild](https://projects.csail.mit.edu/illumination) | Real scenes; people incidental, not the subject | 25 light directions per scene, HDR | **Live** (HTTP 200), [MIT-licensed SDK](https://github.com/lmurmann/multi_illumination) | Only source verified working today, and the freest terms. But scene-level, so it does not satisfy a people-centric corpus on its own. |
| CMU Multi-PIE | 337 subjects | 19 illuminations × 15 poses | Royalty-bearing license, institutional agreement | Largest and best-suited; not freely obtainable. |
| [DPR (Deep Portrait Relighting)](https://github.com/zhhoper/DPR) | 27,627 subjects, 5 lightings each | Real portraits, synthetically relit | **No prebuilt download** — project page 404s | Only path left is running the [renderer pipeline](https://github.com/zhhoper/RI_render_DPR) over your own source portraits. Relit images are partly synthetic. Code is research-use-only with no license file. |

**State of things:** no canonical source for real photographs of people under
controlled, labelled illumination is currently downloadable. Yale B is the right
dataset and its official hosting has rotted; mirrors exist but each carries its
own terms and integrity risk, so verify checksums and read the mirror's terms
before use. Multi-Illumination is the fallback when scene-level lighting is
acceptable.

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
