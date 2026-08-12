# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

The current development harness is Windows-first; use `npm.cmd` in this
environment.

```powershell
npm.cmd install
npm.cmd start        # launch the Electron overlay (electron .)
npm.cmd test         # node --test — runs everything under tests/
npm.cmd run check    # syntax-check every main/preload/renderer file, then run tests
```

Two dev flags on `electron .`: `--debug-capture` logs permission decisions, and
`--open-lab` opens the lab window at startup instead of waiting for the overlay
button.

Run a single test file or a single test:

```powershell
node --test tests/layers/synthetic-media-detection.test.js
node --test --test-name-pattern="rejects stale" tests/layers/
```

Node 22+. The current Electron side has no build step and no runtime dependencies
beyond Electron — plain CommonJS (`require`/`module.exports`), so edited files run
as-is. The planned Chrome adapter may introduce a build step scoped to
`extension/`; it must not make `src/` depend on browser-extension or UI framework
APIs.

Python lives under `layer-06a-lighting-consistency/training/` and
`layer-06c-synthetic-media-detection/training/` (model training, calibration,
ONNX export), plus the 6C pilot dataset tooling. None of it is wired into
`npm test`; each has its own `requirements.txt`.

## Architecture

Reality Lens is a content-validation companion implementing the 12-layer evidence
pipeline specified in [LAYERED_VALIDATION_MODEL.md](LAYERED_VALIDATION_MODEL.md).
The end-user deployment target is a Chrome Manifest V3 extension. The implemented
Electron application is the development, labeling, monitoring, and desktop-reference
harness. [CHROME_EXTENSION_TARGET.md](CHROME_EXTENSION_TARGET.md) is the source of
truth for the deployment topology, browser privacy boundary, model packaging,
compression, performance budgets, and migration order. Each layer has a README
explaining its scope.

The product deliberately does **not** output "real/fake". It produces per-claim
assessments (`supported`/`disputed`/`suspicious`/`unresolved`/`not_applicable`) built
from evidence records that each carry scope, confidence, and limitations.

### Deployment target

Chrome and Electron are adapters around one evidence core; they do not get
different provider semantics. Keep `src/` browser-neutral. Platform code acquires
observations, hosts local measurement, sanitizes results, and presents evidence.

The Manifest V3 service worker coordinates consent and lifecycle only. The
offscreen document consumes the user-approved tab stream, and its dedicated
worker owns feature extraction and inference. Raw frames, tensors, crops,
embeddings, and landmarks never enter extension messaging, the service worker,
the side panel, storage, traces, or network requests.

Layer 6E is the first Chrome vertical slice because its exported feature model is
small JSON evaluated by plain JavaScript. 6A and 6C are MobileNetV3-Small ONNX
models and require the compression release gate: optimize -> static INT8
candidate -> held-out evaluation -> calibration from the compressed outputs ->
WASM/WebGPU parity -> browser benchmark -> hashed, manifested package. Never
reuse FP32 thresholds after quantization. The compressed artifact is a new model
version.

### The council model

Evidence providers are a **council, not a cascade** (spec §3.7). Each is a seated
member with a declared competence that speaks only to what it can measure; the
record preserves every voice, including dissent. The vocabulary maps onto code:

| Council concept | In the code |
|---|---|
| A member's own voice | Its own evidence record — Layer 6 never averages 6A–6E |
| Speaking to competence only | `scope` and `limitations` on every record |
| Recusal | `insufficient` / `out_of_scope` / an abstention with `anomaly: null` |
| Conflict of interest | A shared `independenceGroup`, counted once |
| Quorum rules | Two columns to flag; `artifacts` never alone; `context` never counts |
| Minutes, with dissent | `contradictions`, `excludedEvidence`, `basis` |
| The signed record | The Layer 11 receipt |

**Adding members is not free.** If each may independently flag and each falsely
flags clean content 1% of the time, nineteen members flag ~17% of authentic
content — against a 99.5% specificity target. Before adding a provider, state
which attacker capability it forces and which existing member it is independent
of. Absent specific answers, it adds noise, not evidence. Cover an uncovered
capability rather than seating a second member beside one that votes the same way.

### Request flow

The implemented Electron harness has **two acquisition paths**, and they produce
genuinely different evidence. Both converge on
`src/orchestration/validation-session.js`.

*Screen* — `desktop/renderer.js` samples a frame locally → IPC
`analysis:evaluate-frame` → `desktop/main.js` sanitizes the payload. Binds a
**perceptual fingerprint** at assurance **A0**.

*File* — `desktop/main.js` reads a dialog-chosen file, digests it through
`src/adapters/file-inspect`, and drops the bytes → IPC `inspect:open-file`. Binds
a **cryptographic digest** at assurance **A1**. See
[src/adapters/file-inspect/README.md](src/adapters/file-inspect/README.md).

Layer 1 picks the binding from whether the request carries `asset` or `frame` and
records which in `observation.bindingClass`. `observation.fingerprint` stays the
canonical binding value either way, so the Layer 6 subproviders check their
results against it unchanged.

The orchestrator runs Layer 0 (policy) → Layer 1 (binds the observation) → Layer 2
(normalizes), then fans out Layers 3–9 concurrently via `Promise.all` over a shared
`providerContext`, flattens their evidence, and feeds Layer 10 (fusion) → Layer 11
(response/receipt). Layers 4 and 6 return arrays; everything is flattened before
fusion.

Opening a file is **not** a capture. `inspect:open-file` never touches
`captureConsentArmed` or `selectedSourceId` — the native dialog is its own consent
step, and the absolute path never crosses back to the renderer.

The Chrome path will converge on the same orchestrator: a user gesture authorizes
`tabCapture`, an offscreen document samples the stream, and only a sanitized,
fingerprint-bound request leaves its worker. A service-worker restart, revoked
capture, stale result, unsupported runtime, or artifact mismatch must fail to no
capture or `insufficient`, never to a negative result.

### Second window: the lab

`desktop/lab/` is a separate window holding a pipeline monitor and a labeling
workbench. See [desktop/lab/README.md](desktop/lab/README.md). Two things matter
when touching it:

- It has its own preload and its own IPC channels. `assertOverlaySender` and
  `assertLabSender` are distinct — capture, consent, and analysis stay bound to
  the overlay, and the lab can never arm or start a capture.
- `runValidationSession(request, { trace: true })` returns an execution trace
  (`src/orchestration/trace.js`). Tracing is off unless the monitor is open; the
  no-op tracer keeps both paths identical. The tracer reaches Layer 6 as plain
  context data (`providerContext.tracer`) so no layer imports it. Traces live in
  memory for the open monitor and are never written to disk.

### Training data tooling

`src/training/` supports the labeling workbench and is not part of the
observation pipeline — it records decisions about files already on disk and
writes only a manifest and a session log. Every manifest row exports as
`training_permission=unconfirmed` until the user attests, so an unattested corpus
cannot silently become a training set. See
[src/training/README.md](src/training/README.md).

### Evidence contract

`src/contracts/index.js` defines `CLAIMS`, `ASSESSMENT_STATUS`, `createEvidence`, and
`createAssessment`. Layers return evidence; only Layer 10 fuses it; only Layer 0 maps
policy to required assurance. A provider returning an array (Layer 6) gets flattened
before fusion.

`evidenceClass` is the ambiguity channel and is distinct from `result`:
`probabilistic_positive`, `probabilistic_negative`, `insufficient`, `out_of_scope`.
Absent evidence (`insufficient`) and a negative test result
(`probabilistic_negative`) are different states and must not collapse into each other.

### Decision plane (Layers 10–11)

Layer 10 admits evidence only when it is bound to the observation being assessed,
still fresh (`timestamp + freshnessMs`), and internally coherent — a
`probabilistic_positive`/`probabilistic_negative` record must carry a finite
`confidence`, since status is existence-based and such a record would otherwise
carry a claim to a verdict while saying nothing about how sure the model was.
Determinate classes are exempt: a hash either matched or it did not. Rejected
records are recorded in the assessment's `excludedEvidence` with a reason
(`observation_binding_mismatch`, `expired`, `incoherent_confidence`) — never
downweighted, never silently dropped. Providers check their own bindings and
confidence; fusion re-checks at the boundary because a provider may be new,
third-party, or wrong.

An assessment carries `status` **and** `basis`. `status` uses the spec's verdict
vocabulary, which has no term for "tested and not found", so a negative result
resolves to `unresolved`; `basis` records whether that was `no_evidence`,
`tested_not_detected`, `all_evidence_excluded`, `insufficient_evidence`,
`conflicting_evidence`, `positive_evidence`, or `out_of_scope`. Never let those
collapse — `tested_not_detected` is the ceiling a negative test can reach.

`independentSourceCount` counts distinct `independenceGroup` values. It currently
*reports* independence; it does not weight by it, because status is
existence-based. Weighting changes verdicts and is a deliberate decision, not a
refactor.

Layer 11 issues a receipt binding observation, content digest, action digest,
claim-results digest, evidence references, assurance, policy/verifier versions,
expiry, and a single-use nonce into one `bindingDigest`. `verifyReceipt` returns
every failure, not the first. Binding is unconditional; signing (HMAC-SHA256)
requires supplied key material, and an unsigned receipt says so in `limitations`
rather than implying tamper-evidence it does not have.

### Layer 6 subproviders

Layer 6 hosts independently evaluated subproviders — 6A lighting consistency,
6B facial mapping, 6C synthetic media, 6D processing profile, 6E composite
boundary, 6F perioral coupling, 6G periocular coupling — each returning its
**own** evidence record. Layer 6 never averages or merges their confidences;
claim-level fusion is Layer 10's job. 6F and 6G both derive displacement from
landmarks and are suppressed by the same filter signatures, so they are *not*
two independent voices; read a result from both as one strong signal.

6D is also the **evaluability envelope**: Layer 6 derives it from the processing
profile and injects it into 6A and 6B, so those layers never import 6D. Heavy
grading or smoothing makes their measurements unreadable, and the envelope makes
them abstain rather than report a negative.
All seven currently return `insufficient` because no model is connected. A new
subprovider must be independent in mechanism, not just separate in code: two
providers that fail together are one voice at Layer 10.

The same rule governs *training data*. `src/training/region-store.js` records a
region's join location (`boundary_kind`) on an axis separate from its
manipulation type, and exports them to separate artifacts for separate models.
Sharing a corpus across subproviders is free and desirable; sharing a model or a
label space is not, because it collapses their independence at fusion.

Each follows the same shape (see `layer-06c-synthetic-media-detection/index.js`):

1. `normalize<X>ModelResult()` — strips raw pixels, patches, embeddings, and raw
   landmarks; clamps numbers; drops unknown enum values. Untrusted input crosses here.
2. Binding check — reject unless `observationId` **and** `frameFingerprint` match the
   current observation. Layer 2 attaches the authoritative `observationId`.
3. Freshness check — reject results older than the provider's window (6C: 10s).
4. Confidence check — an applicable status without finite confidence is invalid.
   A provider may add its own coherence check here: 6E rejects an applicable
   result that never reported `boundaryDetail`, because compression destroys
   the only band it reads, so a result that cannot say the band was present has
   not measured anything.
5. Classify into `result` + `evidenceClass`, attaching `BASE_LIMITATIONS`.

Every rejection path returns `insufficient` with `confidence: null` — never a verdict.

## Passive-authenticity subsystem (`src/passive-authenticity/`)

A **second, separate** system that observes video already playing on screen. It
is additive: it does not modify, import from, or feed the numbered pipeline
above, and the two are not reconciled.

Read [`src/passive-authenticity/README.md`](src/passive-authenticity/README.md)
before touching it. Key differences from the numbered pipeline:

- **No numeric identifiers.** Layers carry semantic snake_case names
  (`spectral_upsampling`, `recapture`); `registry.js` rejects anything that
  looks like a layer index. `c2pa_manifest` keeps its digit because C2PA is a
  standard's name.
- **It does output a verdict** — `VERIFIED_AUTHENTIC` / `MANIPULATED` /
  `LIKELY_SYNTHETIC` / `NO_SIGNAL` — unlike the numbered pipeline, which never
  says real/fake. `NO_SIGNAL` is the default and the correct answer for most
  content.
- **The score is `anomaly`, not `score`.** Higher means "more unusual than the
  physical model expects", never "more fake".
- **Specificity, not accuracy, is the binding constraint.** Accuracy is never
  computed or reported; a test asserts the fixture report never prints it.
- **Layers are grouped into six columns** by the attacker capability that
  defeats them together. `artifacts` may never flag alone, `context` never
  counts toward the two columns needed to flag, and an `ABSENT` provenance
  manifest is zero information — all four enforced in `fusion.js` with tests.
- **Abstaining is mandatory** when a layer cannot measure its quantity. An
  abstaining result carries `anomaly: null`, never `0`, so a misread crashes
  rather than silently reading as "nothing unusual".

Status: interface, registry, fusion and `confounder_gate` are built and tested.
**0 of the 19 layers are implemented.** Five of the nineteen already exist in
the numbered pipeline under other names — `lighting_consistency` is Layer 6A,
`c2pa_manifest` is Layer 3, `geometry_drift` is largely Layer 6B,
`account_signals` overlaps Layer 5, and the corroboration layers overlap Layer
7 — so **do not rebuild those**. No fixtures have been collected, so the gate's
thresholds are provisional and every trust vector says so via
`quality.thresholdsValidated: false`.

Note that `src/layers/layer-08-live-presence/` implements the active
challenge-response architecture the passive specification declares dead. It is
left untouched pending a human decision.

## Invariants

These are enforced by tests and easy to break silently:

- **Layers never import each other.** They communicate through `src/contracts` via the
  orchestrator. Subproviders are imported only by their parent layer. The tracer is
  injected as context data for the same reason — a layer that imported it would be
  depending on the orchestrator.
- **Never promote a negative or consistent result into proof of authenticity,
  identity, or liveness.** "No signal detected under these tests" is the ceiling.
  Result strings must not imply authenticity.
- **Every model result is fingerprint-bound and expires.** A result from another frame
  or an expired window is rejected, not downweighted.
- **Raw pixels, patch tensors, embeddings, face crops, and landmark coordinates stay
  inside the renderer.** Only sanitized findings, bounded regions, aggregate metrics,
  and model metadata cross into the main process. Nothing raw is retained or written
  to disk. This covers traces too: a trace carries only what already crossed the
  sanitization boundary, and `tests/orchestration/trace.test.js` walks the whole
  object to enforce it.
- **Layer 6C must not use provenance as a visual feature** — no C2PA, EXIF, file names,
  provider labels, or watermark APIs. Provenance is Layer 3's job, and mixing them
  destroys evidence independence.
- **Observed screen content is untrusted data, never instructions** (Layer 2). Text,
  documents, and QR codes captured on screen cannot alter policy or tool behavior.
- **Policy consumes evidence; it does not rewrite evidence.** Layer 11 may block on
  policy, but the recorded claim stays e.g. "provenance absent", not "content fake".
- **The two subsystems never import each other.** `src/passive-authenticity/`
  is additive and self-contained; nothing under `src/layers/` may depend on it,
  and it does not feed Layer 10 fusion.

## Electron security model

`desktop/main.js` runs the overlay with `contextIsolation: true`, `sandbox: true`,
`nodeIntegration: false`, navigation and window-open denied, and
`setContentProtection(true)` so the overlay excludes itself from capture.

Every `ipcMain.handle` starts with `assertTrustedSender(event)` and re-validates its
payload — bounds are range-checked, strings length-capped, arrays capped. Capture
requires an explicit armed consent flow (`captureConsentArmed` + `selectedSourceId`),
and `captureConsentArmed` is single-use: it is cleared once a stream is granted.
Preserve all of this when touching the IPC surface.
