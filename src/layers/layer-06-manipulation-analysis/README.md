# Layer 6: Multimodal Manipulation Analysis

Runs modality-specific and cross-modal checks for generation, editing, splicing,
replay, impersonation, and presentation attacks.

Submodules may include:

- **Layer 6A: Lighting and Shadow Consistency** — compares illumination,
  shadows, color temperature, and reflections within a scoped image or POI
- **Layer 6B: Facial Mapping Consistency** — evaluates fingerprint-bound facial
  landmark topology, contour continuity, and temporal geometry without retaining
  raw landmarks or performing identity recognition
- **Layer 6C: Synthetic Media Detection** — evaluates learned signals associated
  with generated and generatively manipulated media without inspecting
  provenance markers or retaining raw pixels and embeddings
- **Layer 6D: Image Processing and Filter Characterization** — characterizes the
  visible processing chain (tone mapping, colour grading, smoothing, warping,
  recompression, overlays), reports region-local processing as its own
  probabilistic evidence, and supplies the evaluability envelope that 6A and 6B
  consume
- **Layer 6E: Composite Boundary Consistency** — finds the join where generated
  content was blended onto an original (face perimeter, hairline, mouth region,
  subject/background) and tests whether both sides behave like one capture,
  without classifying the subject or retaining contours, mattes, or landmarks
- Image and video forensics
- Audio and speaker forensics
- Document and web-structure analysis
- Lip/audio, caption/media, and account/participant consistency
- Model routing, calibration, and versioning

Outputs probabilistic evidence with tested scope and limitations. "No signal
detected" never proves natural origin.

Each submodule returns its own evidence record. Layer 6 does not average or
silently combine provider scores; Layer 10 performs claim-level fusion.

Layer 6 owns the processing envelope so that submodules never import one
another. It calls `processingEnvelopeFor` once per consumer and injects the
result through the shared provider context. A closed envelope downgrades an
applicable 6A or 6B result to `insufficient` — never to a negative — and applies
to positive and negative results alike, so it narrows scope rather than
explaining a finding away.

Layer 6C includes a dataset specification and manifest validator. It requires
documented ML-training permission and prevents source media, derivation groups,
people, scenes, prompts, and exact generator versions from crossing data
splits.

Submodules must be independent in *mechanism*, not merely separate in code. 6D
measures statistical continuity across a join rather than how the content looks,
so it does not share a failure mode with 6C, a learned classifier that may pick
up the same appearance cues. It also excludes illumination continuity, which is
6A's measurement. Two providers that fail together are one voice at Layer 10
regardless of how they are packaged.
