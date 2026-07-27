# Layer 6: Multimodal Manipulation Analysis

Runs modality-specific and cross-modal checks for generation, editing, splicing,
replay, impersonation, and presentation attacks.

Submodules may include:

- **Layer 6A: Lighting and Shadow Consistency** — compares illumination,
  shadows, color temperature, and reflections within a scoped image or POI
- Image and video forensics
- Audio and speaker forensics
- Document and web-structure analysis
- Lip/audio, caption/media, and account/participant consistency
- Model routing, calibration, and versioning

Outputs probabilistic evidence with tested scope and limitations. "No signal
detected" never proves natural origin.

Each submodule returns its own evidence record. Layer 6 does not average or
silently combine provider scores; Layer 10 performs claim-level fusion.
