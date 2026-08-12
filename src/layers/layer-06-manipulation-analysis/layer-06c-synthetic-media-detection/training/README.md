# Layer 6C Training Input

This directory contains the first image-only development baseline. It is a
training scaffold, not a bundled checkpoint or release detector.

1. Copy `manifest.example.csv` outside the repository.
2. Add only media with confirmed ML-training permission.
3. Assign source groups and splits before generating derivatives.
4. Run `validate_manifest.py`.
5. Freeze and version the validated manifest before training.

The baseline uses a MobileNetV3-Small encoder with:

- a binary synthetic-signal head;
- a seven-class manipulation head;
- a local-only embedding used by the future worker for distribution-shift
  estimation.

All labels receive the same crop, color, blur, and JPEG laundering pipeline.
This reduces—but cannot eliminate—format and compression shortcuts.

Create the environment:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

After a small pilot manifest passes validation:

```powershell
python train.py `
  --manifest C:\path\to\manifest.csv `
  --dataset-version pilot-001 `
  --output runs\pilot `
  --epochs 1 `
  --batch-size 2 `
  --workers 0 `
  --no-pretrained
```

The one-epoch command is only a pipeline smoke test. A real experiment can
remove `--no-pretrained` and use the configured defaults.

Calibrate on the generator-family-held-out validation split:

```powershell
python calibrate.py `
  --manifest C:\path\to\manifest.csv `
  --checkpoint runs\pilot\best.pt `
  --output runs\pilot\calibration.json `
  --version pilot-calibration-001
```

Evaluate once on the held-out test split:

```powershell
python evaluate.py `
  --manifest C:\path\to\manifest.csv `
  --checkpoint runs\pilot\best.pt `
  --calibration runs\pilot\calibration.json `
  --output runs\pilot\test-metrics.json
```

Export the frozen model:

```powershell
python export_onnx.py `
  --checkpoint runs\pilot\best.pt `
  --output artifacts\synthetic-media-detection.onnx
```

The ONNX interface accepts a dynamic batch of normalized
`N x 3 x 384 x 384` patches and returns:

- `synthetic_logits` (`N x 1`);
- `class_logits` (`N x 7`);
- `embeddings` (`N x 256` by default).

Embeddings must remain inside the local worker. Pass only aggregate quality
metrics and `runtime/postprocess.js` output through the application boundary.

## Browser release

The Chrome extension is the deployment target; Electron is the development
harness. The FP32 ONNX export above is therefore followed by the artifact release
gate in [`CHROME_EXTENSION_TARGET.md`](../../../../../CHROME_EXTENSION_TARGET.md):
graph optimization, a static INT8 candidate, held-out comparison, calibration
from the compressed outputs, ONNX Runtime Web parity on WASM and WebGPU, Chrome
latency/memory measurement, and a hashed model manifest.

Compression creates a new model version. It may not reuse the FP32 thresholds or
embedding reference. If INT8 cannot preserve the required specificity and
distribution-shift behavior, use a measured alternative such as a distilled
student rather than shipping a smaller but semantically different detector.
