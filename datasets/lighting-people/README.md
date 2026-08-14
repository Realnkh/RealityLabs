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
  --terms-snapshot "terms/extended-yale-b-research-use.txt" \
  --permitted-use training_and_evaluation \
  --confirm-training-permission \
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
node datasets/lighting-people/build-manifest.js --root ./datasets/lighting-people/images/yale-b --license "Extended Yale B research use" --terms-snapshot "terms/extended-yale-b-research-use.txt" --permitted-use training_and_evaluation --confirm-training-permission --source-url "https://libguides.princeton.edu/facedatabases"
```

`--license` and `--terms-snapshot` are required and written verbatim into the
manifest. The trainer rejects unconfirmed exports.

### Two axes, and both must clear

`--permitted-use` records what the terms allow: `unreviewed` (the default),
`training_and_evaluation`, `evaluation_only`, or `prohibited`. That is a fact
about the licence, answerable by reading it.

`--confirm-training-permission` records that a person checked. That is a fact
about a person, answerable only by that person.

They are separate because they fail for different reasons and only one is
fixable by doing more work. "Nobody has read the terms" is answered by reading
them; "the terms withhold training" is answered only by finding another source.
**Attesting cannot widen a licence**, so `--confirm-training-permission` on an
`evaluation_only` corpus still yields `training_permission=unconfirmed`, and
build-manifest says so on the spot rather than leaving you to find it in the
JSON. A corpus released for benchmarking but not training is a real and common
case, and `evaluation_only` is where it belongs — filing it as `unreviewed`
throws away a usable release set, and filing it as permitted breaches its terms.

The same rule and the same vocabulary govern the workbench
([label-store.js](../../src/training/label-store.js)) and the real-capture
intake ([manifest.py](../real-capture/manifest.py)). Section 3 of
[DATASET_SPECIFICATION.md](../../src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/DATASET_SPECIFICATION.md)
is the source of truth for all three.

## Manifest shape

```json
{
  "manifestVersion": 1,
  "source": { "datasetId": "...", "license": "...", "sourceUrl": "...", "permittedUse": "...", "trainingPermission": "...", "builtAt": "..." },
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

## Building labelled composites

`build-composites.js` turns the indexed corpus into labelled training samples.

```bash
node datasets/lighting-people/build-composites.js \
  --manifest ./datasets/lighting-people/images/yale-b/manifest.json \
  --out ./datasets/lighting-people/images/composites \
  --per-group 2
```

Pairs are drawn within a single subject **and** pose, so identity, expression,
head pose, camera, and framing are all held fixed and the only thing that
changes is the direction of the light.

### Both classes are spliced, deliberately

A corpus whose positives are spliced and whose negatives are untouched
originals teaches a model to find seams, not lighting. It scores near-perfectly
in evaluation and fails on real manipulated media, where the attacker blends
well.

So every sample here is a genuine splice through the same code path with the
same feathering. The classes differ only in the angular separation between the
two light sources:

- `lighting_consistent` — separation ≤ 35° (`--consistent-max`)
- `lighting_inconsistent` — separation ≥ 75° (`--inconsistent-min`)

Separation is recorded per sample in degrees, so model confidence can be
calibrated against severity rather than against a bare boolean. Counts are
balanced per class **within each subject-pose group**, so neither class is
predictable from group identity.

### Each base frame carries both labels

Sampling the two classes independently was the obvious approach and it leaked
badly. Because only certain light directions have close neighbours, the frames
eligible for a consistent pair were a distinct subset — measured on a
1008-sample corpus, the base frame's own illumination predicted the label
**88.9%** of the time and the donor's **92.8%**. A model could have scored ~90%
by recognising absolute illumination while never comparing a region against its
surroundings.

Each base is now spliced twice, once with a near donor and once with a far one,
so base identity and base illumination are uninformative by construction. That
drives base leakage to exactly 50%, and every base carries one sample per class.

### Donor leakage is bounded by the rig, not by the code

Fixing the base exposed the deeper constraint. Only **20 of Yale B's 64**
directions have a neighbour within 15°: the rig clusters tightly near the
frontal axis and thins out further away. At a narrow consistency threshold the
near-donor and far-donor sets are therefore disjoint, and the donor's own
direction alone determines the label. Measured:

| `--consistent-max` | donor leakage |
| --- | --- |
| 15° | 100.0% |
| 25° | 70.3% |
| 35° | 63.4% |
| 45° | 59.8% |

Increasing the sample count does not help — leakage was identical at every
`--per-group` from 2 to 64, because it is a property of the light geometry.
Widening the consistent band lowers leakage but narrows the semantic gap
between the classes, so the defaults sit at 35°/75°: a 40° gap at 63% rather
than 100% leakage. Raise `--consistent-max` to trade separation for
independence.

**This is a real limitation of the corpus.** A model trained here can reach
roughly 63% by reading the pasted region's absolute light direction alone, so
that figure — not 50% — is the floor a result must beat before it demonstrates
any actual reasoning about consistency. Every run records its achieved leakage
in `labels.json` under `leakage`, and prints it on completion.

Leakage is **not uniform across splits**. On the default build it measures 66.2%
on train, 73.6% on validation and **75.0% on test**, the smaller splits being
noisier. Compare a test result against the test split's own floor, not the
corpus-wide figure.

### Splits are disjoint by subject

Splitting by sample would place the same face in train and test, letting a model
memorise identity rather than reason about illumination — the same failure
Layer 6C's manifest validator refuses when a `person_id` spans two splits.

Assignment is therefore by subject, and the build **fails** rather than warns if
any subject reaches two splits. The default 60/20/20 subject share gives 17/6/5
subjects and 612/216/180 samples, each split independently balanced 50/50 by
class. Both samples from one base frame share a subject, so a base's consistent
and inconsistent pair can never straddle a boundary.

Override with `--train-ratio`, `--validation-ratio`, `--test-ratio`; every split
is guaranteed at least one subject.

Separation is measured as the true angle between light directions on the
sphere, not as a difference of azimuths. Two sources at azimuth −130° and +130°
are 260° apart in azimuth but nearly coincident when both sit near the pole;
`light-direction.js` converts to unit vectors first.

### The region is detected, not assumed

This distribution ships no face landmarks — the `.info` sidecars are
capture-order lists, not coordinates — and framing is **not** consistent across
subjects. Measuring the inter-lighting variance centroid over ten subjects gave
a mean of (0.48, 0.62) with standard deviation (0.11, 0.13), and `yaleB11` sits
at (0.18, 0.39). A single hard-coded face box would miss some subjects
entirely.

`region-detect.js` therefore derives the region per subject-pose from
inter-frame variance: the dome light sweeps the subject, so the subject varies
far more than static background. Pass `--region x,y,w,h` to override with a
fixed box.

If you need face-aligned crops rather than full scenes, the `CroppedYale`
distribution is the one to obtain; this tooling indexes the uncropped set.

### Output

`labels.json` records, per sample: the label, separation in degrees, the region
used, the feather width, the fraction of the region that actually changed, both
source paths with their lighting, and a sha256 of the emitted image. The source
manifest's license string is copied in, so the terms travel with the derived
corpus as well as the original.

## Exporting for the Layer 6A trainer

The trainer at
[`layer-06a-lighting-consistency/training/`](../../src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/training/)
does **not** consume the composites. Its `dataset.py` takes an authentic image
plus a greyscale person mask and synthesises its own four branches per sample —
original, globally relit, locally relit, insufficient — deriving the anomaly and
mask targets from the relighting it applied. Supplying pre-made composites would
mean relighting already-relit frames.

`export-training-set.js` emits what it actually reads:

```bash
node datasets/lighting-people/export-training-set.js \
  --manifest ./datasets/lighting-people/images/yale-b/manifest.json \
  --out ./datasets/lighting-people/images/trainset \
  --per-group 3
```

Output is `images/<split>/*.png`, `masks/<split>/*.png`, and
`lighting-manifest.csv` with the nine columns `validate_manifest.py` requires,
including the immutable terms snapshot and explicit training-permission state.
Images are 8-bit greyscale PNG, written by `png.js` — the repository has no
runtime dependencies, so the four chunks are assembled over node's `zlib` rather
than via an encoder.

Verify the export with the trainer's own validator:

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install "Pillow>=10,<13"
.\.venv\Scripts\python.exe src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/training/validate_manifest.py --manifest datasets/lighting-people/images/trainset/lighting-manifest.csv
```

The current export passes: `Manifest valid: test=135, train=459, validation=162`.

### Masks are silhouettes, not bounding boxes

This matters more than it looks. The trainer relights *inside* the mask and uses
the feathered mask as its localization target, so a rectangular mask teaches the
model that manipulated regions are axis-aligned boxes — a shortcut that scores
well in training and fails on real, subject-shaped edits.
`MODEL_DEVELOPMENT.md` asks for a person mask, white for the subject and black
for the environment.

`segment.js` derives one from the same inter-lighting variance that locates the
region: the dome light sweeps the subject while the room behind stays put, so
variance separates subject from background with no learned model. It thresholds,
opens to remove speckle, keeps the largest connected region, and fills interior
holes such as dark eye sockets or a shadowed collar.

A group whose silhouette is implausible is **skipped rather than falling back to
a box**, since a silent fallback would reintroduce the shortcut in exactly the
cases where segmentation was least reliable. `--mask-shape box` exists for
comparison only.

### Measured mask quality

Two metrics are computed per run and printed on completion, so a regression
here cannot pass unnoticed.

**Box fill** — the fraction of a mask's own bounding box that the mask occupies.
`1.000` means a rectangle.

**Never-lit fraction** — the share of masked pixels that never reach a
brightness of 60 in any sampled frame. The subject is lit by at least some light
directions; background and cast shadow are not, so this catches a silhouette
that has swallowed the wall. A group exceeding `--max-dark-fraction` (default
0.25) is skipped.

Measured across all 27 segmentable subjects at pose P00:

| metric | min | median | mean | max |
|---|---|---|---|---|
| coverage | 4.1% | 15.4% | 13.9% | 17.9% |
| box fill | 0.377 | 0.629 | 0.629 | 0.819 |
| never-lit inside mask | 0.0% | 0.3% | 1.7% | 9.2% |
| peak brightness inside | 104 | 159 | 164 | 239 |
| peak brightness outside | 18 | 41 | 46 | 132 |

No group produced a mask with box fill above 0.95, so none degenerated to a
rectangle. Cast shadow was a stated worry when this was written; the measurement
shows it is minor for this corpus, because Yale B places subjects against a
largely unlit background — mean peak brightness outside the mask is 46 of 255.
A corpus shot against a lit wall would not behave this way, and the never-lit
gate is what would catch it.

`person_id` is the subject and `scene_id` is subject-plus-pose, so neither a
person nor a capture geometry can span two splits; the validator checks both.

Extreme light directions leave much of the subject in shadow, and those frames
make poor authentic inputs because the trainer relights them further. Frames are
gated on `--max-azimuth`, `--max-elevation`, and a minimum mean luminance
measured *inside the mask*, then ordered most-frontal-first.

The composites stay useful as a held-out evaluation set: they carry a
ground-truth separation angle per sample, which the trainer's own augmentation
cannot provide.

## Relationship to the running pipeline

This dataset feeds model development only. It is not read at runtime. Layer 6A
([`../../src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/`](../../src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/))
never receives pixels — it consumes a structured `LightingModelResult` from a
local measurement worker: Chrome offscreen worker in the product target or
trusted Electron renderer worker in the development harness. That worker does
not exist yet; this corpus is what would be used to train and calibrate it.

## Handling images of real people

- Do not redistribute the images or commit them to this repository.
- Do not publish derived crops or composites of identifiable subjects outside
  the terms you accepted.
- Record the license in the manifest for every corpus you build.
- Prefer reporting aggregate metrics over per-subject examples in any writeup.
