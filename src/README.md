# Code Architecture

This directory maps the logical validation layers in
[`LAYERED_VALIDATION_MODEL.md`](../LAYERED_VALIDATION_MODEL.md) to independently
testable code modules.

The end-user deployment target is a Chrome Manifest V3 extension; Electron is the
development and desktop-reference harness. The deployment boundary is specified
in [`CHROME_EXTENSION_TARGET.md`](../CHROME_EXTENSION_TARGET.md). Code under
`src/` is the shared evidence core and must not import Electron, Chrome extension
APIs, DOM globals, or a particular inference runtime.

```text
src/
├── contracts/       Shared, versioned data contracts
├── layers/          One module per validation layer
├── orchestration/   Runs layers and assembles a validation session
├── adapters/        Platform and third-party integrations
└── shared/          Small infrastructure utilities
```

## Dependency rule

```text
adapters ───────┐
               v
orchestration -> contracts
       |         ^
       v         |
     layers -----┘
       |
       v
     shared
```

- Layers communicate through contracts, not direct cross-layer imports.
- The orchestrator decides which layers run and in what order.
- A layer may be skipped when it does not apply or evidence is unavailable.
- A layer may contain independently evaluated subproviders, such as Layer 6A
  lighting consistency, Layer 6B facial mapping consistency, and Layer 6C
  synthetic-media detection; the orchestrator flattens their evidence records
  before Layer 10 fusion.
- Platform-specific capture and external providers remain behind adapters.
- Policy decisions consume evidence; they do not rewrite evidence.
- Every result preserves scope, uncertainty, provenance, and limitations.

This structure allows a layer to be replaced, deployed remotely, or evaluated
independently without changing the rest of the pipeline.
