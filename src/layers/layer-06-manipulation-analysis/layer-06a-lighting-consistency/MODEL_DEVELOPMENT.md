# Layer 6A Model Development Guide

This guide describes the first runnable baseline for a self-supervised
lighting-consistency and anomaly-localization model.

## What the baseline learns

Each authentic image and person mask generates four branches during training:

| Branch | Transformation | Anomaly target | Sufficiency target |
|---|---|---:|---:|
| Original | None | 0 | 1 |
| Global | Whole-image exposure, temperature, and gamma change | 0 | 1 |
| Local | Person-only exposure, temperature, and gamma change | 1 | 1 |
| Insufficient | Severe darkness or blur/low contrast | ignored | 0 |

The network produces a global anomaly logit, a sufficiency logit, and a
pixel-level anomaly map. Automatically generated local modifications provide
the mask target; manual manipulation labels are not needed for initial
training.

This is self-supervised rather than purely unsupervised. A purely one-class
model is likely to treat uncommon but genuine lighting as an anomaly.

## 1. Build the authentic dataset

Collect licensed or consented photographs of real people in diverse genuine
lighting:

- indoor, outdoor, sun, shade, overcast, and nighttime scenes;
- flash, backlight, mixed lamps, neon, stage, and colored lighting;
- different cameras, resolutions, compression, filters, and skin tones;
- visible surroundings, nearby surfaces, shadows, and reflections.

Do not use tight face crops. Layer 6A needs the person and enough environment to
compare their illumination.

For each image, create a grayscale PNG person mask:

- white (`255`) for the person or subject;
- black (`0`) for the environment;
- the same aspect ratio and dimensions as the source image.

Automatic segmentation can produce the first mask, but inspect a sample and
correct systematic errors around hair, transparent objects, and shadows.

## 2. Split before generating transformations

Assign every person and original scene to exactly one split:

- training: approximately 70%;
- validation: approximately 15%;
- test: approximately 15%.

All images of the same person must remain in one split. All crops or variants
of the same scene must also remain in one split. This prevents identity and
background leakage.

## 3. Create the manifest

Copy `training/manifest.example.csv` and add one row per authentic image:

```csv
image_path,mask_path,split,person_id,scene_id,source_id,license
data/images/train/example.jpg,data/masks/train/example.png,train,p001,s001,set-a,consented-research-use
```

Paths may be absolute or relative to the manifest. The `person_id` and
`scene_id` columns document and audit the required split boundaries.
`source_id` and `license` record the data origin and permitted use. Use
pseudonymous person identifiers; do not place names or other direct identifiers
in the manifest.

Validate the manifest before training:

```powershell
python validate_manifest.py `
  --manifest C:\path\to\lighting-manifest.csv
```

The validator checks files, mask dimensions, nonempty subject and context
regions, required provenance fields, and person/scene isolation across splits.

## 4. Create the Python environment

From the `training` directory on Windows:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

PyTorch may require a platform-specific install command when using an NVIDIA
GPU. Select the appropriate command from the official PyTorch installer before
installing the remaining requirements.

## 5. Run a smoke test

Begin with a very small manifest containing at least two people in every split:

```powershell
python train.py `
  --manifest C:\path\to\lighting-manifest.csv `
  --output runs\smoke `
  --epochs 1 `
  --batch-size 2 `
  --workers 0 `
  --no-pretrained
```

The smoke test verifies loading, transformation generation, forward/backward
passes, validation, and checkpoint writing. It does not measure model quality.

## 6. Train the baseline

For the first real experiment:

```powershell
python train.py `
  --manifest C:\path\to\lighting-manifest.csv `
  --output runs\baseline `
  --epochs 30 `
  --batch-size 8
```

The default model uses a pretrained MobileNetV3-Small encoder. The first run
may download the official torchvision weights. Use `--no-pretrained` when
working offline.

Outputs:

```text
runs/baseline/
├── config.json
├── best.pt
└── last.pt
```

## 7. Evaluate

```powershell
python evaluate.py `
  --manifest C:\path\to\lighting-manifest.csv `
  --checkpoint runs\baseline\best.pt
```

This reports classification, false-positive, sufficiency, and mask-localization
metrics on generated transformations. These metrics are useful for development
but are not a release evaluation.

Create a separate, human-reviewed real-world evaluation set containing:

- genuine mixed and unusual lighting;
- genuine filtered and recompressed social-media images;
- poorly and well-harmonized composites;
- relighted portraits, face swaps, and generated people;
- screenshots and screen recaptures.

Do not choose production thresholds until performance has been measured on this
independent set. Optimize primarily for a tolerable false-positive rate rather
than headline accuracy.

## 8. Calibrate the thresholds

```powershell
python calibrate.py `
  --manifest C:\path\to\lighting-manifest.csv `
  --checkpoint runs\baseline\best.pt `
  --output artifacts\lighting-calibration.json `
  --version lighting-calibration-1
```

This runs on the **validation** split and refuses to run on test, because
calibrating on test turns every later test number into a fitted number.

It selects all three thresholds the runtime gates on, in the order the runtime
applies them:

- `sufficiency` — chosen to retain as many usable views as possible while
  capping how often an unusable view is wrongly admitted
  (`--max-insufficient-admit-rate`). That cap is the unsafe direction: an
  admitted unusable view produces a verdict from nothing.
- `anomaly` — the highest true-positive rate whose false-positive rate stays
  under `--max-false-positive-rate`, measured only on sufficient views, since
  that is the only path the runtime lets an anomaly through.
- `mask` — the value maximizing intersection-over-union against the generated
  local-relighting masks.

It fails rather than emitting a degenerate artifact: if the only admissible
anomaly cut catches nothing, or the only admissible sufficiency cut retains
nothing, it raises instead of writing a calibration that can never fire.

Read `validation.unlocalizedFlagRate` in the output. The runtime downgrades a
high anomaly score with no localized region to `insufficient`, so a high value
there means the model rarely produces a usable finding no matter how good the
headline numbers look.

**Temperatures are fitted but not yet applied.** `runtime/postprocess.js` uses a
plain sigmoid, so the emitted thresholds are expressed in that same uncalibrated
space and drop straight in. The fitted temperatures sit under
`confidenceCalibration` for when the runtime divides by them; until it does, the
decision is correct but the reported confidence is not a calibrated probability.

## 9. Export ONNX

```powershell
python export_onnx.py `
  --checkpoint runs\baseline\best.pt `
  --output artifacts\lighting-consistency.onnx
```

The export has one static `1×3×384×384` input and three outputs:

- `anomaly_logits`
- `sufficiency_logits`
- `anomaly_mask_logits`

Compare ONNX and PyTorch results on held-out images before deployment.

## 10. Produce the Chrome release artifact

The FP32 ONNX export is a development artifact, not automatically the extension
artifact. Follow the release pipeline in
[`CHROME_EXTENSION_TARGET.md`](../../../../CHROME_EXTENSION_TARGET.md): optimize
the graph, produce a static INT8 candidate, compare FP32 and INT8 on the same
held-out set, recalibrate from the INT8 outputs, verify ONNX Runtime Web parity on
WASM and WebGPU, and benchmark representative Chrome hardware.

Do **not** reuse this guide's FP32 thresholds after quantization. Compression can
move all three outputs, including the sufficiency and localization gates that
decide whether the provider may speak. The compressed artifact needs its own
model version, SHA-256 digest, calibration version, limitations, and
`thresholdsValidated` state.

Static INT8 is the first candidate for this MobileNetV3-Small CNN. A smaller
input, pruned model, float16 model, or distilled student is acceptable only when
it is trained and evaluated as a new model. Resizing a `384 x 384` model to a
smaller input only at runtime is not compression; it is an unvalidated input
distribution change.

## 11. Connect the local worker

The platform adapter should remain thin. In Chrome, inference runs in a dedicated
worker owned by the offscreen document; in Electron, the trusted renderer worker
is the equivalent development boundary:

1. Receive the Layer 1 POI plus 10–20% surrounding context.
2. Letterbox it to `384×384`.
3. Convert RGB values to `0..1`.
4. Normalize with the ImageNet mean and standard deviation used in
   `training/dataset.py`.
5. Execute the ONNX model locally with ONNX Runtime Web.
6. Pass the tensors to `runtime/postprocess.js`, along with the `thresholds`
   block from the calibration artifact. Passing no thresholds falls back to
   built-in defaults that were never fitted to your model.
7. Send the resulting structured model result through the platform's sanitized
   message boundary: extension messaging in Chrome, IPC in Electron.
8. Let Layer 2 attach the authoritative observation ID.
9. Let Layer 6A validate the frame binding and create evidence.

Use WebAssembly as the compatibility baseline and enable WebGPU only after parity
and performance tests pass for the packaged artifact. Keep the model loaded only
inside the active analyzer lifecycle and allow one inference job at a time.

## 12. Improve the baseline

The baseline transformations alter exposure, color temperature, and gamma.
They do not yet model actual three-dimensional light transport. Improve them in
this order:

1. Add soft spatial light gradients and directional relighting.
2. Add controlled cast-shadow movement, removal, and softness changes.
3. Add highlight and reflection inconsistencies.
4. Add relighting/harmonization models to generate harder examples.
5. Add non-person objects so Layer 6A generalizes beyond portraits.
6. Add an out-of-distribution or content-type gate.
7. Recalibrate on reviewed real-world data. `calibrate.py` fits thresholds
   against generated transformations, which measures the model against its own
   augmentation distribution, not against real manipulations.

Every experiment must record dataset version, split identities, transformation
version, checkpoint hash, threshold, and evaluation results.
