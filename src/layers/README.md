# Validation Layers

Each child folder is an independently testable module that implements the shared
layer interface.

Layers return evidence; they do not secretly mutate a global trust score.
Layer 10 is the only component that fuses evidence, and Layer 0 is the only
component that maps organizational policy to required assurance.

Conditional layers:

- Layer 8 runs only when live presence or trusted capture is material.
- Layer 9 runs only when a person must authenticate or approve an exact action.

Layer subproviders:

- Layer 6A lives under `layer-06-manipulation-analysis/` and produces
  lighting-and-shadow consistency evidence.
- Layer 6B produces privacy-minimized facial-mapping consistency evidence.
- Layer 6C produces learned synthetic-media evidence and defines a rights-aware
  dataset manifest with held-out-generator split validation.
- Layer 6D characterizes the image-processing chain, and doubles as the
  evaluability envelope: Layer 6 injects it into 6A and 6B so heavy grading or
  smoothing makes them abstain instead of reporting a negative.
- Layer 6E produces composite-boundary evidence. Most manipulation replaces a
  region and blends it back, so it looks for the join — face perimeter, mouth
  region, subject/background — and tests continuity across it. It measures the
  capture rather than the subject, which keeps it mechanically independent of
  6A and 6C and carries no demographic signal.
- Subproviders return separate evidence records. Their confidence values are
  not averaged inside the parent layer; Layer 10 performs claim-level fusion.
- Layers 6A through 6E are currently validated provider contracts and
  pipeline scaffolds. Until models are connected, they return `insufficient`.
- Layer 7 creates one evidence record per tested contextual claim and
  deduplicates repeated publications by upstream source chain. Until a
  corroboration adapter is connected, it returns `insufficient`.
