# Layer 6C: Synthetic Media Detection

Layer 6C is a probabilistic evidence provider inside Layer 6. It accepts the
output of a supervised local model trained to distinguish authentic media from
known forms of generated or generatively manipulated media.

It is intentionally separate from:

- Layer 3 provenance, signatures, Content Credentials, and watermarks
- Layer 6A lighting and shadow consistency
- Layer 6B facial mapping consistency

Those providers test different signals. Layer 10 receives their evidence as
separate records and must not treat correlated model scores as independent
proof.

## Runtime boundary

```text
Layer 1 observation or POI
-> Layer 2 normalized image and context margin
-> local synthetic-media model worker
-> fingerprint-bound SyntheticMediaModelResult
-> Layer 6C probabilistic manipulation evidence
-> Layer 10 evidence fusion
```

Raw pixels and patch tensors stay inside the Chrome offscreen inference worker or
trusted Electron renderer worker. The worker may return only bounded findings,
aggregate probabilities, sufficiency and distribution-shift metrics, and model
metadata.

The tensor-to-contract boundary is defined in `runtime/postprocess.js`; its
required quality metrics and future worker responsibilities are documented in
`runtime/README.md`.

Layer 6C does not inspect C2PA, EXIF, visible watermarks, invisible watermarks,
file names, or generator labels at inference time. Those are dataset-audit or
Layer 3 provenance signals. This separation prevents the visual detector from
claiming forensic generalization when it has only learned a provenance marker.

## Model-result states

- `synthetic_signal_detected` -> `probabilistic_positive`
- `no_synthetic_signal_detected` -> `probabilistic_negative`
- `insufficient` -> `insufficient`
- `out_of_scope` -> `out_of_scope`

An applicable positive or negative result requires a finite confidence value.
The provider rejects stale results and results bound to another observation or
frame fingerprint. Until a trained local model is connected, it returns
`insufficient`.

A negative result means only that this model did not detect a learned synthetic
signal in the tested scope. It does not establish authenticity, natural origin,
identity, provenance, or liveness.

## Development status

The provider contract, normalization, privacy boundary, Layer 6 routing,
runtime tensor post-processing, image-baseline training/evaluation/calibration
scaffold, ONNX export, dataset specification, manifest validator, and tests are
implemented. A dataset, trained checkpoint, ONNX artifact, and renderer
inference worker are not bundled.

Read [`DATASET_SPECIFICATION.md`](DATASET_SPECIFICATION.md) before collecting or
generating any training media.
