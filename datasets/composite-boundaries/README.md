# Composite boundary dataset

Generates joins with **exact ground truth** for Layer 6E, from any folder of
authentic images. No annotation required: the seam is made here, so its location
is known to the pixel and every row is `basis=known` by construction.

This exists because hand-annotation is the bottleneck, and for boundary
continuity it is also avoidable.

## What it is not

**These are not deepfakes.** A feathered splice is not a face swap, and a model
trained only on this learns to detect *this script*.

Use it to bootstrap the pipeline, to calibrate against, and to supply the
authentic joins 6E cannot train without. Real manipulated media still has to come
from real manipulation tools.

## Use

```bash
python build.py --authentic ./corpus/authentic --out ./corpus/boundaries --per-image 4
```

Needs numpy and Pillow — already required by the 6E trainer.

## One image, three boxes, two layers

This is the spread. Each generated image yields three annotations answering two
different questions, so one generation run feeds two pipelines without either
inheriting the other's label space.

| Box | Where | Goes to | Question |
|---|---|---|---|
| seam | straddling the join | `boundaries.csv` → **6E** | do the two sides disagree? |
| interior | fully inside the processed region | `regions.csv` → **6D** | what was done here? |
| control | untouched pixels | both | the negative each layer needs |

The boxes are deliberately different. Handing 6D and 6E the same box would have
them answer the same question from the same pixels, and two providers that fail
together are one voice at Layer 10.

```bash
# 6E — boundary continuity
python train.py --boundaries ./corpus/boundaries/boundaries.csv --images ./corpus/boundaries/images --out ./runs/v1

# 6D — processing profile
python train.py --regions ./corpus/boundaries/regions.csv --images ./corpus/boundaries/images --out ./runs/v1
```

`rescale` and `noise` appear only in `boundaries.csv`. Neither resampling nor
sensor-noise mismatch is in 6D's `PROCESSING_SIGNATURES`, and mapping them to
`unknown_processing_signature` would file "I do not know" as ground truth.

## Nine manipulations, several different discontinuities

A model cannot pass by learning one of them.

| Manipulation | Physical discontinuity | 6E signal | 6D signature |
|---|---|---|---|
| `recompress` | different quantization history | `quantization_discontinuity` | `recompression` |
| `rescale` | downscaled then upsampled | `frequency_discontinuity` | — |
| `denoise` | noise floor removed | `noise_discontinuity` | `local_smoothing` |
| `noise` | noise not matching the sensor | `noise_discontinuity` | — |
| `splice` | region from another image | `blend_seam` | `overlay_composite` |
| `tone_curve` | S-curve applied | `blend_seam` | `tone_mapping` |
| `color_grade` | channel gains shifted | `blend_seam` | `color_grading` |
| `sharpen` | unsharp mask, halos | `frequency_discontinuity` | `sharpening_halos` |
| `warp` | local geometric displacement | `boundary_instability` | `geometric_warp` |

`warp` matters out of proportion to its size: local reshaping is what a beauty
filter does, and it blinds 6F and 6G long before it is visible, which is why
their envelope thresholds are the tightest in `CONSUMER_ENVELOPES`.

## Three choices that keep the task honest

**Seams are never rectangles.** Ellipses and polygons, feathered 1–9px. An
unfeathered rectangular paste is detectable by anything and yields a model that
validates beautifully and transfers nowhere.

**The final encode is varied** (JPEG 72–96). If every composite ended at one
quality, "composite" and "that quality" would be the same feature.

**Every image yields both classes.** A seam box centred on the join — so both
capture histories are inside it — and a control box on untouched pixels of the
same image. A box containing only the pasted region has no join in it.

## Labels are `arbitrary_region`, deliberately

This script has no face detection. Emitting `hairline` or `jawline` would put
false ground truth into the corpus.

That costs nothing: the 6E trainer excludes `boundary_kind` from its features
precisely to avoid annotation bias, so an arbitrary-region join teaches the
mechanism exactly as well. The kind matters only for per-kind evaluation, which
needs real anatomical annotation.

## real/ and fake/

```
out/
  real/            unmodified images, encoded once at the same quality
  fake/            composites
  boundaries.csv   6E rows, both folders
  regions.csv      6D rows, both folders
  report.json
```

Both CSVs carry `provenance` (`unmodified` | `generated_composite`), so a mixed
corpus stays separable after the folders are merged.

**`real/` means this script did not modify the image — nothing more.** Point it
at a folder of AI-generated pictures and every "unmodified" output is still
synthetic. What the *sources* are is the caller's claim, asserted with
`--source-provenance` and recorded verbatim in `source_attested`. It defaults to
`unattested`, matching how `training_permission` and region `basis` default to
the unverified value elsewhere in this repo.

The unmodified copy is encoded once at the same quality distribution the
composites end at, so "was this re-encoded" cannot separate the two folders.

### Why this mattered more than expected

Before the split, every image the generator produced was a composite, and the
"authentic" joins were untouched *regions of manipulated pictures*. Those are
valid 6E negatives, but they share the composite's exact encode history, so they
are a matched control rather than a representative one.

Re-measuring 6E with genuinely unmodified images in the corpus moved the result:

| | all-composite corpus | real/fake split |
|---|---:|---:|
| authentic joins held out | 30 | 124 |
| **specificity** | 1.000 | **0.9919 — target NOT met** |
| sensitivity | 0.833 | 0.682 |

The earlier 1.000 was optimistic on both counts: too few authentic joins to
resolve the target, and negatives that were not real clean images. The split did
not degrade the model — it corrected the measurement.

## Built for the real-corpus comparison

`boundaries.csv` and `regions.csv` use the same schema the labeling workbench
exports, so a hand-annotated corpus of real photographs and real deepfakes drops
into the same pipelines with no changes. That is what makes the parallel run
possible: train and evaluate on generated data, repeat on real data, and compare.

Real-corpus provenance does not need new columns here — the label-store manifest
already records `generator_family`, `generator_provider`,
`generator_model_version` and `source_id` per sample, and joins to these files on
`sample_id`.

The comparison to watch is **not** whether the two corpora give the same
accuracy. It is whether they rank the same features as important and fail on the
same kinds of input. Matching headline numbers on different mechanisms would mean
the generated corpus is a coincidence, not a proxy.

## Measured

**6E**, 60 real + 360 fake images, 839 boundary rows, grouped split:

| Metric | Held-out |
|---|---|
| Specificity | 0.9919 — 1 false flag on 124 authentic joins. **Target not met** |
| Sensitivity | 0.682 (58 of 85 composites) |

`thresholdsValidated` stayed false: 89 authentic joins in calibration still
cannot resolve a 99.5% target, which needs ~200.

The miss rate is the useful part — feathering to 9px and varied final encode make
this a real task rather than a trivially separable one.

**6D**, 1096 region rows from 240 generated images: `none` 0.978,
`recompression` 1.000, `sharpening_halos` 0.895, `local_smoothing` 0.842,
`geometric_warp` 0.667, `tone_mapping` 0.625, `overlay_composite` 0.400,
`color_grading` 0.300. At a third of the corpus size the last three scored
0.000, so those are a volume problem before they are a feature problem. Full
notes in [6D's training README](../../src/layers/layer-06-manipulation-analysis/layer-06d-processing-profile/training/README.md).

Both sets of numbers come from **generated noise source images**. Colour and tone
signatures especially should be re-measured on real photographs before anyone
reads them as performance.
