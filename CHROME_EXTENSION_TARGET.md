# Chrome Extension Deployment Target

## Status and product decision

The end-user product target is a **Google Chrome extension built on Manifest V3**.
The Electron application under [`desktop/`](desktop/) remains the development,
labeling, pipeline-observation, and desktop-reference harness. It is not the
intended primary distribution surface.

This is a deployment decision, not a second validation architecture. The Chrome
extension and Electron harness must use the same contracts, provider semantics,
binding rules, freshness rules, fusion logic, receipts, and privacy boundary.
Platform adapters acquire observations and present results; they do not redefine
evidence.

The first extension milestone is a user-triggered, end-to-end Layer 6E vertical
slice. Layer 6E exports a small JSON feature model that plain JavaScript can
evaluate, so it proves capture, local measurement, sanitization, binding, fusion,
and presentation without first introducing an ONNX runtime or a large model.

## Manifest V3 topology

```text
extension action / side panel
            |
            v
Manifest V3 service worker
  consent, permissions, lifecycle, routing
            |
            v
offscreen document
  tab MediaStream, frame sampling, local POI discovery
            |
            v
dedicated inference worker
  feature extraction, model execution, post-processing
            |
            v
sanitized evidence request
  observationId + frameFingerprint + sampledAt + model artifact identity
            |
            v
shared orchestration, fusion, receipt -> side panel
```

Responsibilities are deliberately narrow:

- The **service worker** coordinates permissions, creates the offscreen document,
  obtains a single-use tab-capture stream identifier after a user gesture, and
  routes sanitized messages. It never owns raw frames or a long-running model.
- The **offscreen document** consumes the approved tab stream and owns all DOM and
  media APIs needed for sampling. It is the Chrome equivalent of the trusted
  Electron renderer boundary.
- A **dedicated worker** performs expensive feature extraction and inference so
  the media loop and extension UI remain responsive. Only one inference job may
  run at a time unless a measured scheduler proves otherwise.
- The **side panel or action UI** controls monitoring and renders evidence. It
  never receives pixels, tensors, crops, embeddings, or landmark coordinates.

Chrome references:

- [Manifest V3 overview](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)
- [`chrome.tabCapture`](https://developer.chrome.com/docs/extensions/reference/api/tabCapture)
- [`chrome.offscreen`](https://developer.chrome.com/docs/extensions/reference/api/offscreen)
- [Extension content security policy](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy)

The minimum supported Chrome version must be at least 116 for a stream identifier
obtained by the service worker to be consumed by an offscreen document. Capture
remains explicitly user-triggered. An extension install or ordinary page visit
must never start monitoring.

## Repository boundary

The migration should produce three surfaces around one core:

```text
src/           browser-neutral contracts, layers, orchestration, shared metrics
desktop/       Electron adapter and development/lab harness
extension/     Manifest V3 adapter, offscreen analyzer, workers, side-panel UI
```

Code under `src/` must not import Electron, Chrome extension APIs, DOM globals,
Node filesystem APIs, or a particular inference runtime. Where hashing or other
platform primitives differ, inject a narrow adapter. The numbered layers still
never import each other.

The initial extension implementation may introduce a build step scoped to
`extension/`; it must not turn the evidence core into framework-specific code.
All JavaScript, WebAssembly, model graphs, and other executable artifacts must be
packaged with the extension. Do not add remote executable code. Treat remotely
downloaded model graphs as prohibited until a Chrome Web Store policy review
explicitly establishes otherwise.

When ONNX Runtime Web introduces WebAssembly, the extension-page content security
policy must allow `'wasm-unsafe-eval'` while keeping scripts restricted to
`'self'`; inline JavaScript, string evaluation, and additional script origins
remain forbidden. Package the chosen runtime build and its WASM files together,
and load model artifacts lazily from the installed extension rather than keeping
every provider resident in memory.

## Pixel and consent boundary

The existing privacy invariant carries over exactly:

- Frames, patches, tensors, embeddings, face crops, and landmark coordinates stay
  in the offscreen document and its workers.
- Only fingerprints, bounded regions, aggregate metrics, sanitized findings,
  model identity, and timing cross the extension message boundary.
- No raw frame is written to `chrome.storage`, IndexedDB, the filesystem, logs,
  traces, crash reports, or network requests.
- Capture starts only from an explicit user gesture and shows a persistent visible
  monitoring state with one-click stop.
- A stopped, revoked, replaced, or expired capture invalidates pending inference.
- Observed page content is untrusted data and can never become extension commands,
  policy, model configuration, or tool instructions.

The [Chrome Web Store user-data policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
treats locally processed website content and browsing data as user data, so the
extension still needs accurate disclosure even when nothing is uploaded. Use the
narrowest permissions capable of the current feature set; future permissions
should be optional until the associated feature is enabled.

## Model artifact contract

Every packaged model, including a small JSON estimator, must ship with a manifest
that records at least:

- provider and model version;
- SHA-256 artifact digest;
- format (`json`, `onnx`, or a later reviewed format);
- byte size and quantization scheme;
- input dimensions, normalization, output names, and supported execution providers;
- training-dataset version and split policy;
- calibration-artifact version and target specificity;
- `thresholdsValidated` and the conditions under which it is true;
- minimum browser/runtime version; and
- declared limitations and known unsupported content.

The model result sent to the shared pipeline must identify the exact artifact and
calibration used. A missing, mismatched, or unrecognized artifact identity is an
`insufficient` result, not a lower-confidence result.

## Compression is a model change

The browser release pipeline for neural models is:

```text
train FP32
  -> export ONNX
  -> optimize the graph
  -> produce a static INT8 candidate
  -> evaluate FP32 and INT8 on the same held-out set
  -> calibrate confidence and decision thresholds from INT8 outputs
  -> verify ONNX Runtime Web parity on WASM and WebGPU
  -> benchmark target Chrome hardware
  -> hash, manifest, and package the accepted artifact
```

Do not quantize a calibrated model and reuse its old thresholds. Quantization can
move logits, localization masks, sufficiency scores, and the false-positive tail.
The compressed artifact is a new model version and must independently satisfy the
provider's specificity, sufficiency, and abstention gates.

Static INT8 is the first candidate for the MobileNetV3-based 6A and 6C CNNs.
Graph optimization, float16, reduced input size, pruning, and teacher-student
distillation are alternatives only when measured on the same release gates.
Reducing `384 x 384` input size requires retraining and calibration; changing the
resize step alone silently changes the model.

Use [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/) with:

- WebAssembly as the compatibility baseline;
- WebGPU when available and demonstrably faster for the packaged model; and
- an explicit abstention or lightweight-only tier when the device cannot run the
  provider inside its latency and memory budget.

Runtime selection changes execution, not evidence meaning. A WASM result and a
WebGPU result from the same artifact must pass a numerical parity tolerance before
both backends may be enabled.

## Provider deployment order

1. **6E composite-boundary continuity** — small JSON model; first complete Chrome
   vertical slice. No ONNX runtime or compression required.
2. **6D processing profile** — compact classical model; establishes the
   evaluability envelope before expensive dependent providers are enabled.
3. **6A lighting consistency** — MobileNetV3-Small ONNX; first compressed neural
   artifact and WebGPU/WASM benchmark.
4. **6C synthetic-media detection** — MobileNetV3-Small patch batch with a
   local-only distribution-shift embedding; compress only after its corpus and
   held-out generator evaluation are valid.
5. **6B/6F/6G** — one shared landmark detector and per-observation cache feeding
   independent measurements. Never package duplicate landmark frontends for each
   provider.

Cheap routing runs before expensive inference. POI discovery, modality checks,
quality gates, and the 6D envelope should prevent loading or running a model that
cannot measure the observation. A skipped model must return `insufficient` or
`out_of_scope`; it is never read as a negative finding.

## Initial engineering budgets

These are product budgets, not Chrome platform limits. Revise them only from a
recorded benchmark across representative low-, mid-, and high-tier devices.

| Budget | Initial target |
|---|---:|
| Installed extension payload | <= 25 MB compressed |
| Cold analyzer readiness | <= 2 seconds |
| Scheduled inference latency | p95 <= 250 ms per sampled POI |
| Continuous sampling | 1-2 analyzed frames/second, not video frame rate |
| Active ML working set | <= 250 MB |
| Raw-frame retention | 0 frames |
| Concurrent inference jobs | 1 |

The release report records artifact size, runtime binary size, cold load, warm
inference p50/p95, peak memory, abstention rate, and specificity. A smaller model
that fails specificity is not an optimization.

## First extension milestone: definition of done

The first Chrome milestone is complete only when:

1. A user click grants capture of the chosen active tab.
2. An offscreen document consumes the stream and samples locally.
3. Raw pixels remain inside the offscreen/worker boundary under automated tests.
4. The worker computes the frame fingerprint and 6E features, evaluates the
   packaged JSON artifact, and discards intermediate data.
5. The result is bound to the current `observationId`, `frameFingerprint`, sample
   time, model digest, and calibration version.
6. The existing normalize -> bind -> freshness -> confidence -> classify sequence
   admits the result or abstains for a tested reason.
7. The side panel presents the same claim status, basis, limitations, and receipt
   semantics as the Electron harness.
8. Capture revocation, service-worker restart, stale results, artifact mismatch,
   unsupported hardware, and inference failure all fail closed to no capture or
   `insufficient` evidence.
9. Unit, extension integration, and real Chrome end-to-end tests pass.
10. Performance and privacy budgets are included in a reproducible release report.
