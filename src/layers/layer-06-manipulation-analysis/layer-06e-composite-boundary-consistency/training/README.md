# Layer 6E training: composite boundary continuity

Trains the first connected model in this project, from boundary joins you
annotate by hand in the labeling workbench.

## What it learns, and what it deliberately does not

6E asks one question: **do both sides of this join behave like one capture?**
Not "is this generated" — that is 6C's measurement, and the two must fail
differently or they are one voice at Layer 10.

That constraint drives the architecture. The model reads explicit forensic
features — noise residual, high-frequency ratio, DCT high-coefficient energy,
JPEG blockiness, luma, chroma — computed over a grid of patches inside the
annotated box, and asks whether those patches form **two populations that are
spatially separated**. Texture alone produces two populations. Only a seam
produces two populations lying either side of a line, which is what
`*_coherence` measures.

A CNN on raw pixels was rejected for three reasons: hand-labelled corpora are
small enough to overfit, a pixel model is free to learn appearance and collapse
into 6C's voice, and a feature model this size exports as **JSON that plain JS
evaluates** — so the first model needs no ONNX runtime, no new dependency, and
no exception to "raw pixels stay in the renderer".

`boundary_kind` is *not* a feature. Feeding it in would let the model learn that
hairlines are usually labelled discontinuous *in your corpus*, which is
annotation bias rather than physics. It is used only to break down evaluation
per kind.

## Environment

numpy and Pillow. That is all — the estimators are in `estimators.py`.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

## The corpus

Annotate in the workbench: draw a box on a join, set **Where the join is**, and
for a composite set **What shows there**. Export writes `boundaries.csv`.

Two rules that decide whether the result means anything:

- **Annotate authentic joins.** 6E is a continuity test. Trained on seams alone
  it learns what a seam looks like and fires on every intact hairline. `train.py`
  refuses a corpus with no authentic joins rather than producing that model.
- **Mark basis `known`.** Inferred boxes never reach the export — they teach
  human intuition rather than capture statistics.

## Run

```bash
python train.py --boundaries ./export/boundaries.csv --images ./corpus --out ./runs/v1
python calibrate.py --model ./runs/v1/model.json --boundaries ./export/boundaries.csv --images ./corpus
python evaluate.py --model ./runs/v1/model.json --boundaries ./export/boundaries.csv --images ./corpus
python export_model.py --model ./runs/v1/model.json --out ../runtime/boundary-model.json
```

Images are resolved by `sample_id` against filename stems under `--images`. Pass
`--manifest` with the label-store manifest for an authoritative mapping instead.

Splits are grouped by **image**, never by row. Two joins on one image share a
camera, a compression history, and a generator; splitting them across train and
test leaks all three.

## The three refusals

Each is a place the pipeline stops rather than producing something that looks
fine and means nothing:

| Refusal | Why |
|---|---|
| `train.py` on a corpus with no authentic joins | The model would fire on every intact join |
| `export_model.py` on an uncalibrated model | A raw score satisfies Layer 10's finite-confidence check while carrying no information about certainty |
| `export_model.py` on `thresholdsValidated: false` | You cannot demonstrate 99.5% specificity from a handful of authentic joins. `--allow-unvalidated` overrides, and the flag travels with the model into every record |

## Reading the evaluation

**Accuracy is never printed.** On this problem it is the number that makes a
useless model look good — calling every join authentic scores well on it.
Specificity leads, per boundary kind, because a hairline and a subject/background
join fail differently and an aggregate hides a layer that works on only one.

The threshold is chosen as the lowest score holding `target_specificity` on
held-out authentic joins, never by maximising accuracy.

To resolve 99.5% specificity at all you need on the order of **200 authentic
joins** in the calibration split. Below that, `thresholdsValidated` stays false
and it should — the number would be an artifact of the sample size.

## Abstention

A box whose high-frequency band did not survive compression is dropped at
`detail_floor` rather than fitted on. Compression destroys the only band this
layer reads, so such a box is an unreadable measurement, not a continuous one —
the same rule 6E's runtime contract enforces when it rejects a result that never
reported `boundaryDetail`.

## Status

The pipeline runs end to end and was verified on a synthetic corpus with
physically real paste seams (40 images, 80 joins): the largest fitted
coefficients were `noise_coherence`, `noise_separation`, and
`blockiness_dispersion` — the mechanism the features were built to encode.

6E is the first Chrome-extension vertical slice. Its exported model is small
JSON evaluated by plain JavaScript, so it can prove the Manifest V3 capture,
offscreen analysis, sanitization, observation binding, fusion, and side-panel
path without adding ONNX Runtime or a model-compression dependency. See
[`CHROME_EXTENSION_TARGET.md`](../../../../../CHROME_EXTENSION_TARGET.md).

**Not yet built:** the browser-side evaluator. `runtime/postprocess.js` normalizes
a model *result*; nothing yet computes the features in the Chrome offscreen
worker or trusted Electron renderer and evaluates the exported JSON. Until that
exists, 6E still returns `insufficient` in both product surfaces.
