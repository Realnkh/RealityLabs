# Layer 6C Local Runtime Boundary

`postprocess.js` converts local ONNX tensors into the sanitized
`SyntheticMediaModelResult` accepted by Layer 6C. It does not load the model or
receive raw media from the Electron main process, Chrome service worker, or
extension UI.

The future local inference worker must run inside the Chrome offscreen document
(or the trusted Electron renderer during development) and must:

1. crop a Layer 1 point of interest with enough surrounding context;
2. create a deterministic full-region view plus overlapping patches;
3. resize each patch to `384 x 384`;
4. normalize RGB with the ImageNet mean and standard deviation in
   `training/dataset.py`;
5. run the dynamic ONNX patch batch locally;
6. calculate quality, patch-coverage, and embedding distribution-shift metrics;
7. call `postprocessSyntheticMediaOutputs`;
8. discard patches, tensors, and embeddings before returning the result.

Required quality metrics are normalized to `0..1`:

- `evidenceSufficiency`: usable resolution, sharpness, contrast, and valid-pixel
  coverage;
- `distributionShiftScore`: distance from a frozen, versioned embedding
  reference population, where higher means farther out of distribution;
- `patchCoverage`: fraction of the tested region represented by valid patches.

The worker must use thresholds frozen in the calibration artifact. It must not
calculate these values from C2PA, EXIF, file names, provider labels, visible
watermark detectors, or invisible provenance-watermark APIs. If any required
quality metric is unavailable, post-processing returns `insufficient`.

The baseline does not yet include the local inference worker or a frozen embedding
reference. Those require a validated pilot dataset and measured runtime
performance.

## Chrome artifact and compression gate

The extension topology and release requirements are defined in
[`CHROME_EXTENSION_TARGET.md`](../../../../../CHROME_EXTENSION_TARGET.md). The
service worker coordinates consent and routing; it must never load this model or
receive its patches, tensors, or embeddings.

The FP32 ONNX file is not the default release artifact. MobileNetV3-Small should
first be evaluated as a statically quantized INT8 candidate. The accepted
artifact must then be evaluated and calibrated from its own outputs, checked for
WASM/WebGPU parity in ONNX Runtime Web, benchmarked in Chrome, hashed, manifested,
and packaged locally with the extension.

Quantization can shift synthetic logits, class logits, embeddings, and the
distribution-shift score. Never attach the FP32 calibration to a compressed
artifact. If the quantized embedding no longer preserves the frozen reference
population's distances, either rebuild that reference for the new artifact or
make the provider abstain; do not silently disable the distribution-shift gate.
