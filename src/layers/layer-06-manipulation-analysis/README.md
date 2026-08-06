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
- **Layer 6D: Hair Boundary Consistency** — tests whether the hair/background
  boundary behaves like one physical capture or like two images composited,
  without classifying hair type or retaining texture, mattes, or contours
- Image and video forensics
- Audio and speaker forensics
- Document and web-structure analysis
- Lip/audio, caption/media, and account/participant consistency
- Model routing, calibration, and versioning

Outputs probabilistic evidence with tested scope and limitations. "No signal
detected" never proves natural origin.

Each submodule returns its own evidence record. Layer 6 does not average or
silently combine provider scores; Layer 10 performs claim-level fusion.

Layer 6C includes a dataset specification and manifest validator. It requires
documented ML-training permission and prevents source media, derivation groups,
people, scenes, prompts, and exact generator versions from crossing data
splits.

Submodules must be independent in *mechanism*, not merely separate in code. 6D
measures continuity across a boundary rather than hair appearance specifically
so that it does not share a failure mode with 6C, which may well learn hair
appearance as a feature. Two providers that fail together are one voice at
Layer 10 regardless of how they are packaged.
