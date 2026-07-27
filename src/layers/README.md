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
- Subproviders return separate evidence records. Their confidence values are
  not averaged inside the parent layer; Layer 10 performs claim-level fusion.
- Layer 6A is currently a validated provider contract and pipeline scaffold.
  Until a trained model is connected, it returns `insufficient`.
