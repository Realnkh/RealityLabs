# Transpaency

Transpaency is an Electron overlay for inspecting screen content and files.
It reports what each check established and which questions remain open.
For example, the app can flag a PNG saved with a JPEG extension while leaving
the image's origin unresolved.

## Try it in a minute

On Windows with Node.js 22+ and npm, run the following from the repository root.

```powershell
npm.cmd ci
npm.cmd start
```

Expand the floating control and choose **Inspect a file**. Try a copy of a
PNG renamed with a `.jpg` extension. Compare the detected container with
the declared extension. This demo works offline after installation and
requires neither screen capture nor a model.

For live monitoring, select a window and start capture. The renderer samples
brightness, edges, perceptual hashes and candidate regions. The main process
validates the summaries and runs the [12-layer pipeline](src/orchestration/validation-session.js).
Raw screen pixels stay in the renderer. The optional local Qwen feature below
works on submitted text. Trained visual detectors are still in development.

## Measured performance

Run `npm.cmd run benchmark` to exercise the [Electron benchmark](scripts/benchmark-overlay.js)
with screen source enumeration disabled. Run `npm.cmd run check` for syntax
checks and the automated test suite.

| Windows · AMD Ryzen AI 7 350 · Electron 43.2.0 | p50 | p95 | p99 |
| --- | ---: | ---: | ---: |
| 1,000 generated frames after 100 warmups | 1.1 ms | 1.4 ms | 1.8 ms |

One local run measured elapsed time from downsampling a 1920×1080 canvas
to 160×90 through receipt of the assessment in the renderer. This includes
frame statistics, SHA-256 and perceptual hashing, region discovery, IPC and
validation. All 1,000 samples had a changed fingerprint and a detected region.
The benchmark checks that manipulation stays unresolved with no visual model.

The moving stripe pattern gives a repeatable workload. Timings exclude fixture
drawing, live video acquisition, UI painting and model inference. They describe
this Electron workload only. Actual screen content and hardware will vary.

## Lighting model experiment

The [MobileNetV3-Small pilot](src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/README.md#reproduce-the-lighting-pilot)
compares two ONNX exports on generated scenes. Static INT8 quantization
reduced file size by 70.5% but detection fell from 27 to 3 of 32 local
lighting changes. The release checks rejected the compressed model.

## Chrome roadmap

The extension target, runtime boundary, model packaging rules, compression
pipeline, performance budgets, and first vertical slice are specified in
[`CHROME_EXTENSION_TARGET.md`](CHROME_EXTENSION_TARGET.md). Electron and Chrome
are adapters around one evidence core; they must not develop different evidence
semantics.

## Local AI claim review

With Ollama running and `qwen2.5vl:3b` installed (`ollama list`), launch
`npm.cmd start`, expand the overlay and scroll to **Plan a fact check**.
Paste a claim such as “The city doubled bus ridership between 2022 and 2024”
and select **Suggest verification steps**. No capture or file is required.

The main process sends the submitted text and a fixed prompt to Ollama at
`127.0.0.1:11434`. No frames, observation metadata or file contents are
automatically attached. The app displays a suggested question, primary source
and comparison as plain text. The model does not look up sources or evaluate
pixels. Its suggestions never enter evidence, receipts or policy.
Editing or clearing the text discards the displayed plan and ignores any
pending reply. Clear does not cancel a request already sent to Ollama.
The rest of the overlay works without Ollama.

For a live integration check run `npx.cmd electron scripts/smoke-claim-review.js`.
It disables source enumeration, submits a fictional transit claim through
the overlay, checks for three suggestions and clears the form.

## Current MVP

The implemented MVP is the Electron harness. The Chrome extension shell has not
yet been built.

- Frameless, draggable, always-on-top overlay
- Expanded panel and collapsed floating orb
- Explicit screen/window selection
- Static source thumbnail before capture starts
- User-triggered start and stop
- Visible monitoring state and local preview
- Overlay capture protection on supported Windows versions
- Local frame fingerprint and visual telemetry
- Periodic local discovery of visible points of interest with scoped preview boxes
- Layer 6A lighting-and-shadow consistency provider contract and evidence pipeline
- Layer 6B facial-mapping consistency provider contract and evidence pipeline
- Layer 5 claimed-source parsing of capture labels with a confusable-brand
  lookalike heuristic
- Layer 6C synthetic-media detection contract, dataset gate, and evidence pipeline
- Layer 7 context-corroboration contract and source-chain evidence pipeline
- Layer 10 evidence fusion that binds, expires, and explains admitted evidence
- Layer 11 bound, expiring, optionally signed validation receipts
- One implementation module per validation layer
- Claim-based results that preserve unresolved and not-applicable states
- No raw-frame retention
- Sandboxed renderer, context isolation, restrictive CSP, and narrow IPC bridge

The MVP does **not** yet claim to detect deepfakes. Provenance, OCR, contextual
corroboration, verified source identity, and trained forensic vision models are
deliberately reported as unresolved until those systems are connected. Layer 5
parses claimed source labels locally, but identity remains claimed-only until
platform adapters are connected. Layers 6A, 6B, 6C, and 7 define and validate
provider results, but trained vision models and external corroboration adapters
are not bundled yet.

## How the layers relate: a council, not a cascade

The validation layers are not stages that refine a single running score. Each is
a seated member of a council with a declared competence, speaking only to what it
can measure. A member that cannot measure its quantity recuses rather than voting
zero, members drawing on the same model or training data count as one voice, and
disagreement is recorded rather than averaged away. The result is a set of
per-claim assessments with the reasoning attached — not a verdict handed down.

That shapes what "more coverage" means here. A council's quality is bounded by
the independence of its members and the discipline of its voting rule, never by
its size: nineteen members that each falsely flag 1% of clean content would flag
roughly 17% of authentic video between them. New providers are therefore added to
cover a capability no existing member covers, not to add another voice beside one
that already votes the same way. See §3.7 of
[`LAYERED_VALIDATION_MODEL.md`](LAYERED_VALIDATION_MODEL.md).

## Layer 6A: Lighting and Shadow Consistency

Layer 6A is an independently testable provider inside Layer 6. It is designed
for a local ML model that compares illumination direction, shadows, color
temperature, highlights, and reflections within a Layer 1 point of interest and
its surrounding context.

The model produces scoped findings rather than a real/fake verdict:

- `anomaly_detected` becomes probabilistic manipulation evidence.
- `no_anomaly_detected` means the tested signal was not found; it does not prove
  natural origin.
- `insufficient` is used when there is not enough usable lighting information.
- `out_of_scope` is used for unsupported content.

Every result must bind to the current frame fingerprint. Layer 2 attaches the
authoritative observation ID, Layer 6A validates both bindings, and Layer 10
combines the resulting evidence with other providers. Raw pixels are intended
to remain inside a local measurement worker — the Chrome offscreen worker in the
product target or trusted Electron renderer worker in the development harness.
Only sanitized findings, metrics, and model metadata enter the validation
pipeline.

The provider contract and evidence routing are implemented. Connecting and
evaluating a trained lighting model remains future work.

Dataset tooling for that future model lives in
[`datasets/lighting-people/`](datasets/lighting-people/). It builds a labelled
manifest of subjects photographed under known illumination directions from a
research dataset you obtain and license yourself; no images are stored in this
repository.

## Layer 6B: Facial Mapping Consistency

Layer 6B is a separate provider inside Layer 6 for checking the temporal
consistency of facial landmarks, contours, proportions, pose-compensated
geometry, and face tracks. Its result is bound to the current observation and
frame fingerprint and expires after a short observation window.

This signal is inherently ambiguous. Normal expression, pose, occlusion, blur,
compression, and tracker failure can look anomalous, while sophisticated
synthetic media can remain geometrically consistent. An anomaly is therefore
probabilistic evidence, not a deepfake verdict; a clean result does not prove
authenticity, identity, or liveness.

The pipeline accepts only sanitized face summaries and aggregate metrics. Raw
landmark coordinates are removed during normalization, and the layer does not
perform facial recognition or retain reusable biometric templates. The provider
contract, binding checks, evidence routing, and tests are implemented.
Connecting a local detector and temporal landmark model remains future work.

## Layer 6C: Synthetic Media Detection

Layer 6C is a separate supervised forensic provider for learned signals
associated with fully generated images, face swaps, reenactment, inpainting,
and other generative edits. It does not inspect provenance metadata or
watermarks; those belong to Layer 3.

The provider accepts only a sanitized, fingerprint-bound local model result.
Raw pixels, model embeddings, and patch tensors stay inside the renderer
worker. Applicable results require confidence, and stale or incorrectly bound
results are rejected. A negative result means only that the tested model found
no learned synthetic-media signal; it never proves authenticity.

The provider contract, Layer 2 and Layer 6 routing, runtime post-processing,
tests, dataset specification, training/evaluation/calibration scaffold, ONNX
export, manifest example, and split-leakage validator are implemented. Start with
[`DATASET_SPECIFICATION.md`](src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/DATASET_SPECIFICATION.md)
before collecting data. A trained checkpoint and local inference worker remain
future work.

## Layer 7: Context and Independent Corroboration

Layer 7 evaluates whether visible captions and factual claims agree with
independent evidence. It creates a separate evidence record for each tested
claim and distinguishes authoritative records, independent reporting,
single-source checks, and heuristics.

The contract retains only bounded claim summaries, SHA-256 claim digests, and
sanitized citation metadata. Captured page content, excerpts, DOM, provider
responses, credentials, and OCR buffers are excluded. Repeated publications
with one upstream `sourceChainId` count as one independent source.

The contract, desktop sanitization, observation/frame binding, freshness
checks, source-chain deduplication, evidence routing, provider specification,
and tests are implemented. OCR, reverse search, fact-check, archive,
time/location, and primary-record adapters remain future work. See
[`PROVIDER_INTEGRATION.md`](src/layers/layer-07-context-corroboration/PROVIDER_INTEGRATION.md).

## Run the Electron harness locally

Requirements:

- Windows 10 version 2004 or later is recommended
- Node.js 22 or later

Install and launch:

```powershell
npm.cmd install
npm.cmd start
```

On Windows, you can also double-click `start-transpaency.cmd` from the project
folder. The launcher automatically changes to the correct directory.

Then:

1. Select a screen or application window.
2. Press **Start monitoring**.
3. Grant operating-system capture permission if prompted.
4. Collapse the panel into the floating orb when desired.
5. Reopen the orb or press **Stop monitoring** to end capture.

## Test

```powershell
npm.cmd test
```

## Privacy model

- Capture does not begin automatically.
- The selected source is always shown in the panel.
- The monitoring state is visible in both expanded and collapsed modes.
- Frame pixels remain inside the sandboxed renderer in this MVP.
- Only a downsampled fingerprint, aggregate visual measurements, scoped POI
  metadata, sanitized model findings, and bounded context citations cross into
  the main process.
- Raw frames are not written to disk or retained by the validation pipeline.
- The window asks Windows to exclude the overlay itself from screen capture.
- In the Chrome target, the offscreen document and its workers replace the
  trusted renderer as the raw-pixel boundary; the service worker and side panel
  receive only sanitized findings and aggregate measurements.

## Project map

- [`desktop/`](desktop/) — Electron overlay and local capture interface
- [`CHROME_EXTENSION_TARGET.md`](CHROME_EXTENSION_TARGET.md) — canonical Chrome
  deployment, local-inference, model-compression, and migration requirements
- [`src/contracts/`](src/contracts/) — versioned evidence contracts
- [`src/layers/`](src/layers/) — one module per numbered validation layer
- [`src/orchestration/`](src/orchestration/) — validation-session coordinator
- [`src/passive-authenticity/`](src/passive-authenticity/) — separate subsystem
  for observing video already on screen; see below
- [`datasets/lighting-people/`](datasets/lighting-people/) — Layer 6A lighting
  dataset ingestion tooling and manifest schema
- [`fixtures/passive-authenticity/`](fixtures/passive-authenticity/) — labelled
  clips the passive subsystem is calibrated against
- [`tests/`](tests/) — contract and orchestration tests
- [`LAYERED_VALIDATION_MODEL.md`](LAYERED_VALIDATION_MODEL.md) — full architecture

## Two subsystems, deliberately separate

**The numbered pipeline** (`src/layers/`, Layers 0–11) produces per-claim
assessments and deliberately never says "real" or "fake".

**The passive-authenticity subsystem** (`src/passive-authenticity/`) observes
video that is already playing and outputs one of four verdicts —
`VERIFIED_AUTHENTIC`, `MANIPULATED`, `LIKELY_SYNTHETIC`, `NO_SIGNAL`, with
`NO_SIGNAL` the correct answer for most content. It is organised by
*semantically named* layers grouped into six columns, with no numeric
identifiers, and it is additive: it does not modify or feed the numbered
pipeline.

The two use different vocabularies on purpose and are not reconciled. Read
[`src/passive-authenticity/README.md`](src/passive-authenticity/README.md)
before working on it — it carries the full layer roster, what is built versus
what is only scaffolded, and which thresholds are still uncalibrated.

Current state there: interface, registry, fusion and `confounder_gate` are
built and tested; **0 of the 19 layers are implemented**, 5 of them already
exist under other names in the numbered pipeline, and no fixtures have been
collected yet, so the gate's thresholds remain provisional.

## Next integrations

The intended order is:

1. Build the Manifest V3 shell: explicit `tabCapture` consent, service-worker
   coordination, offscreen frame analysis, dedicated inference worker, and side
   panel.
2. Extract a browser-neutral evidence core with thin Electron and Chrome
   adapters; keep raw pixels inside each platform's trusted local boundary.
3. Connect Layer 6E as the first end-to-end provider. Its small JSON runtime
   proves the extension architecture without an ONNX dependency.
4. Connect 6D and calibrate its evaluability envelope on varied authentic data.
5. Add the model artifact manifest and compression release gate, then package
   statically quantized 6A and 6C candidates only after browser parity,
   specificity, abstention, latency, and memory evaluation.
6. Add OCR/DOM inspection, C2PA provenance, URL/source identity, and Layer 7
   corroboration adapters.
7. Add meeting and enterprise policy integrations.
