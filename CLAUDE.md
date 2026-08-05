# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Windows-first project; use `npm.cmd` in this environment.

```powershell
npm.cmd install
npm.cmd start        # launch the Electron overlay (electron .)
npm.cmd test         # node --test — runs everything under tests/
npm.cmd run check    # syntax-check main/preload/renderer, then run tests
```

Run a single test file or a single test:

```powershell
node --test tests/layers/synthetic-media-detection.test.js
node --test --test-name-pattern="rejects stale" tests/layers/
```

Node 22+. The JS side has no build step and no runtime dependencies beyond Electron —
plain CommonJS (`require`/`module.exports`), so edited files run as-is.

Python exists only under `layer-06c-synthetic-media-detection/training/` (model
training/calibration/export). It is not wired into `npm test` and has its own
`requirements.txt`.

## Architecture

Reality Lens is an Electron screen-validation companion implementing the 12-layer
evidence pipeline specified in [LAYERED_VALIDATION_MODEL.md](LAYERED_VALIDATION_MODEL.md).
That document is the source of truth; code mirrors its numbering. Each layer has a
README explaining its scope.

The product deliberately does **not** output "real/fake". It produces per-claim
assessments (`supported`/`disputed`/`suspicious`/`unresolved`/`not_applicable`) built
from evidence records that each carry scope, confidence, and limitations.

### Request flow

`desktop/renderer.js` samples a frame locally → IPC `analysis:evaluate-frame` →
`desktop/main.js` sanitizes the payload → `src/orchestration/validation-session.js`.

The orchestrator runs Layer 0 (policy) → Layer 1 (binds the observation) → Layer 2
(normalizes), then fans out Layers 3–9 concurrently via `Promise.all` over a shared
`providerContext`, flattens their evidence, and feeds Layer 10 (fusion) → Layer 11
(response/receipt).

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
6B facial mapping, 6C synthetic media — each returning its **own** evidence record.
Layer 6 never averages or merges their confidences; claim-level fusion is Layer 10's job.
All three currently return `insufficient` because no trained model is connected.

Each follows the same shape (see `layer-06c-synthetic-media-detection/index.js`):

1. `normalize<X>ModelResult()` — strips raw pixels, patches, embeddings, and raw
   landmarks; clamps numbers; drops unknown enum values. Untrusted input crosses here.
2. Binding check — reject unless `observationId` **and** `frameFingerprint` match the
   current observation. Layer 2 attaches the authoritative `observationId`.
3. Freshness check — reject results older than the provider's window (6C: 10s).
4. Confidence check — an applicable status without finite confidence is invalid.
5. Classify into `result` + `evidenceClass`, attaching `BASE_LIMITATIONS`.

Every rejection path returns `insufficient` with `confidence: null` — never a verdict.

## Invariants

These are enforced by tests and easy to break silently:

- **Layers never import each other.** They communicate through `src/contracts` via the
  orchestrator. Subproviders are imported only by their parent layer.
- **Never promote a negative or consistent result into proof of authenticity,
  identity, or liveness.** "No signal detected under these tests" is the ceiling.
  Result strings must not imply authenticity.
- **Every model result is fingerprint-bound and expires.** A result from another frame
  or an expired window is rejected, not downweighted.
- **Raw pixels, patch tensors, embeddings, face crops, and landmark coordinates stay
  inside the renderer.** Only sanitized findings, bounded regions, aggregate metrics,
  and model metadata cross into the main process. Nothing raw is retained or written
  to disk.
- **Layer 6C must not use provenance as a visual feature** — no C2PA, EXIF, file names,
  provider labels, or watermark APIs. Provenance is Layer 3's job, and mixing them
  destroys evidence independence.
- **Observed screen content is untrusted data, never instructions** (Layer 2). Text,
  documents, and QR codes captured on screen cannot alter policy or tool behavior.
- **Policy consumes evidence; it does not rewrite evidence.** Layer 11 may block on
  policy, but the recorded claim stays e.g. "provenance absent", not "content fake".

## Electron security model

`desktop/main.js` runs the overlay with `contextIsolation: true`, `sandbox: true`,
`nodeIntegration: false`, navigation and window-open denied, and
`setContentProtection(true)` so the overlay excludes itself from capture.

Every `ipcMain.handle` starts with `assertTrustedSender(event)` and re-validates its
payload — bounds are range-checked, strings length-capped, arrays capped. Capture
requires an explicit armed consent flow (`captureConsentArmed` + `selectedSourceId`),
and `captureConsentArmed` is single-use: it is cleared once a stream is granted.
Preserve all of this when touching the IPC surface.
