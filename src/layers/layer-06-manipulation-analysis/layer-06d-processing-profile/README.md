# Layer 6D: Image Processing and Filter Characterization

Characterizes the image-processing chain visible in a fingerprint-bound
observation: tone mapping, colour grading, vignetting, skin smoothing,
sharpening, geometric warping, recompression, and composited overlays.

It serves two distinct purposes.

## 1. Evidence in its own right

6D returns its own evidence record, like every other Layer 6 subprovider. The
tested signal is **processing that is not uniform across the observation**.

| Status | Result | Evidence class |
|---|---|---|
| `localized_processing_detected` | `localized_processing_inconsistency_detected` | `probabilistic_positive` |
| `uniform_processing_detected` | `uniform_global_processing_detected` | `probabilistic_negative` |
| `no_processing_signature_detected` | `no_processing_signature_detected` | `probabilistic_negative` |
| `insufficient` | `insufficient_processing_profile_evidence` | `insufficient` |
| `out_of_scope` | `processing_profile_out_of_scope` | `out_of_scope` |

A filter applied uniformly across the frame is ordinary and expected. A region
whose processing signature differs from the surrounding scene is a compositing
indicator — so this provider narrows other tests **and** finds things.

Neither negative result is evidence of authenticity. Uniform processing does not
resolve whether the underlying content was generated or edited, and the
limitations say so on every record.

## 2. The evaluability envelope

`processingEnvelopeFor({ profile, observation, consumer })` decides whether a
consumer's test is evaluable on this observation.

| Consumer | Blocking signatures | Threshold |
|---|---|---|
| `lighting_consistency` (6A) | `tone_mapping`, `color_grading`, `vignetting` | 0.40 |
| `facial_mapping` (6B) | `geometric_warp`, `local_smoothing` | 0.35 |

**Thresholds are uncalibrated placeholders.** They have not been fitted against a
labelled filter corpus, and every gated record records that limitation.

6C is deliberately not gated: it already owns `distributionShiftScore` and
`evidenceSufficiency` and performs its own abstention.

### Why the gate is safe

The obvious failure mode is an evasion channel — apply a filter over manipulated
media, and let the filter detector excuse the finding. Four properties prevent
that:

1. **The gate never reads the consumer's verdict.** It is derived from the
   profile alone, so a `status` or `confidence` value cannot influence whether
   the gate opens.
2. **It applies symmetrically.** Positive and negative results are both
   downgraded. It cannot be used to suppress only inconvenient findings.
3. **It downgrades to `insufficient`, never to `probabilistic_negative`.**
   "Not evaluated" and "tested, nothing found" stay distinct.
4. **It fails open.** An absent, unbound, or stale profile leaves the consumer
   evaluable, so the profile channel cannot be used to mute a provider.

Residual risk: an attacker who controls the renderer-side analyzer could emit a
bound profile with inflated magnitudes and close the envelope. That attacker
already controls the consumer models' inputs, so the gate adds no new surface.

## Invariants

- **Visual features only.** No EXIF, no editor or app labels, no C2PA, no
  watermark APIs. Platform-declared filter metadata is Layer 3's, and letting the
  two agree at fusion is stronger than reading provenance here.
- **6A and 6B never import 6D.** Layer 6 computes each envelope and injects it
  through the shared provider context.
- **The display path is part of every observation.** This product samples
  rendered screen pixels, so scaling, colour management, and night-shift
  processing are always present. `metrics.displayPathBaselineSeparable` defaults
  to `false`, and a limitation is attached whenever content-path processing
  cannot be separated from display-path processing.
- Raw pixels, histograms, and embeddings stay in the renderer. Only bounded
  regions, aggregate magnitudes, and model metadata cross into the evidence
  pipeline.
- Fingerprint-bound and expiring: 10 s window, same as 6B and 6C.

## Not yet connected

No renderer-side analyzer exists, so the provider returns
`processing_profile_analyzer_not_connected` today. The IPC path, the Layer 2
passthrough, and the sanitizer are wired, so connecting an analyzer requires no
changes to this module.

Cross-provider correlation — 6A, 6B, 6C, and 6D all derive from the same
pixels — is not handled here. That belongs to a dedicated evidence-independence
stage before Layer 10 fusion.
