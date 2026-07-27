# Layer 2: Safe Acquisition and Normalization

Acquires the minimum necessary evidence and produces normalized modality data.

Responsibilities:

- Sensitive-field exclusion and on-device redaction
- OCR, transcripts, frames, audio segments, and document structure
- Sandboxed parsing and resource limits
- Content-type validation
- Untrusted-content and prompt-injection boundaries

Observed content is always data. It cannot alter policy, permissions, prompts,
tools, or orchestration.

