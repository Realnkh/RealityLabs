# Layer 6A: Lighting and Shadow Consistency

Layer 6A is a specialized probabilistic evidence provider inside Layer 6. It
tests whether illumination, shadows, color temperature, and reflections are
internally consistent within a frame or Layer 1 point of interest.

It does not determine whether an image is universally real or fake. A detected
anomaly can have benign explanations, and a negative result means only that the
configured model did not detect the tested signal.

## Runtime boundary

Raw pixels should remain in a local measurement worker: the Chrome offscreen
worker in the product target or trusted Electron renderer worker in the
development harness. The worker returns a structured `LightingModelResult`
bound to the frame fingerprint. Layer 2 adds
the authoritative observation ID created by Layer 1, and this provider validates
both bindings before creating an `EvidenceRecord`.

```text
Layer 1 observation or POI
→ Layer 2 normalized image and context margin
→ local lighting model worker
→ structured LightingModelResult
→ Layer 6A scoped manipulation evidence
→ Layer 10 evidence fusion
```

## Model-result states

- `anomaly_detected` → `probabilistic_positive`
- `no_anomaly_detected` → `probabilistic_negative`
- `insufficient` → `insufficient`
- `out_of_scope` → `out_of_scope`

The worker result must include:

- `frameFingerprint`
- `sampledAt`
- `status`
- `confidence` when applicable
- `testedScope`
- model name and version
- optional normalized finding boxes and lighting metrics
- limitations

Layer 2 adds `observationId`; model workers must not invent or independently
trust that identifier.

## Rejection paths

Each check returns `insufficient` with `confidence: null` — never a verdict.

| Condition | `result` |
| --- | --- |
| No model result supplied | `lighting_model_not_connected` |
| `observationId` or `frameFingerprint` mismatch | `lighting_analysis_binding_failed` |
| Older than 10s, **or carrying no `sampledAt`** | `lighting_analysis_stale` |
| Applicable status without a finite confidence | `lighting_analysis_invalid` |

A result with no sample time is treated as infinitely old rather than
inheriting the observation's timestamp. Layer 10 admits evidence on
`timestamp + freshnessMs`, so borrowing the observation time would manufacture
freshness the model never claimed. Admitted evidence therefore carries the
model's own `sampledAt`.

The provider deliberately returns `insufficient` until a model is connected.

## Training data

Tooling for building a labelled lighting corpus lives in
[`datasets/lighting-people/`](../../../../datasets/lighting-people/). It indexes
subjects photographed under known illumination directions and generates
splice-based composites labelled by the angular separation between the two
light sources. No images are stored in this repository.

## Model-development framework

The self-supervised training and deployment scaffold lives inside this folder:

```text
layer-06a-lighting-consistency/
├── training/              Dataset, transformations, model, training and export
├── runtime/               Model-output post-processing
├── MODEL_DEVELOPMENT.md   Exact data, training, evaluation and integration steps
├── model-result.js        Runtime result validation
└── index.js               Layer 6A evidence provider
```

Start with [`MODEL_DEVELOPMENT.md`](MODEL_DEVELOPMENT.md). The framework learns
from authentic images while generating global-consistent, local-inconsistent,
and insufficient views automatically. A separately reviewed real-world test set
is still required before the output can drive user warnings.

The training directory includes a complete, reproducible development gate:
rights-checked manifests, deterministic validation/test transformations,
dataset-bound checkpoints, calibrated runtime evaluation, verified and
manifested ONNX export, static UINT8 quantization, per-artifact recalibration,
and FP32/INT8 comparison. Run `training/smoke_pipeline.py` to exercise that chain
on procedural data; its artifacts are deliberately non-releaseable.

## Reproduce the lighting pilot

The [recorded comparison](pilot-comparison.json) comes from one training run
on an RTX 5060 Laptop GPU with PyTorch 2.10.0+cu128, torchvision 0.25.0+cu128,
ONNX 1.24.0 and ONNX Runtime 1.32.0. Epoch 12 had the lowest validation loss.

| Held-out procedural test | FP32 | Static INT8 weights |
| --- | ---: | ---: |
| ONNX file size in bytes | 4,288,023 | 1,266,139 |
| Local relighting detected | 27/32 | 3/32 |
| False alarms on original and globally relit views | 0/64 | 0/64 |
| Degraded views incorrectly admitted | 0/32 | 4/32 |
| Mask intersection over union | 0.806 | 0.398 |

The 70.5% size reduction cost 75 percentage points of sensitivity on this
fixture set. The compressed candidate failed the comparison. Keep FP32 as
the development baseline. Future compression experiments should use validation
data to choose settings and fresh held-out scenes to measure the result.

Run from the repository root with Python 3.11 on Windows. The commands below
use the project virtual environment and a CUDA 12.8 build for the RTX 5060.
The first pilot run downloads the pretrained MobileNetV3-Small backbone.

```powershell
if (!(Test-Path .venv\Scripts\python.exe)) { python -m venv .venv }
$training = 'src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/training'
$env:TORCH_HOME = Join-Path $PWD '.model-cache'
.\.venv\Scripts\python.exe -m pip install -r "$training/requirements.txt" torch==2.10.0+cu128 torchvision==0.25.0+cu128 --extra-index-url https://download.pytorch.org/whl/cu128
.\.venv\Scripts\python.exe "$training/smoke_pipeline.py" --pilot
```

For subsequent runs, supply a fresh directory with `--output runs/6a-pilot-02`.
The default output is `runs/6a-pilot/model`. The runner refuses to overwrite
existing results. Omit `--pilot` for the original six-scene smoke test.

The pilot fine-tunes the backbone and three heads for 12 epochs at 192×192.
It generates 128 training scenes, 32 validation scenes and 32 test scenes
using gradients and elliptical masks. Each produces four views covering
original lighting, global relighting, local relighting and degraded input.
The four views of a scene always stay in the same split.

The lowest validation loss selects the checkpoint. The export checks PyTorch
and FP32 ONNX outputs for numerical agreement. Static quantization uses 32
training scenes, signed INT8 weights and unsigned 8-bit activations. The
runner calibrates each artifact separately on validation data and checks
both on the same 128 test views. Inspect `comparison.json` for file sizes,
hashes and metric changes. Read sensitivity alongside the fraction of usable
views retained. A model can miss anomalies by abstaining too often.

The release check must fail because generated scenes cannot validate
real-world thresholds. These weights are for development only. The overlay
needs a separately evaluated model and a renderer inference worker.
