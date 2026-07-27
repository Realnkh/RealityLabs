# Shared Contracts

This module owns the versioned structures exchanged by every layer.

Initial contracts:

- `ValidationRequest` — user intent, selected content, policy context, and risk.
- `ContentObservation` — exact asset, region, stream, or action being evaluated.
- `EvidenceRecord` — one scoped result from one method.
- `ClaimAssessment` — fused state for a single claim.
- `PolicyDecision` — continue, caution, inspect, step up, pause, or block.
- `ValidationReceipt` — signed and time-limited summary of the completed session.
- `LayerContext` — immutable session metadata supplied to a layer.
- `LayerResult` — evidence, diagnostics, and status returned by a layer.

All implementations should conform to a common boundary:

```text
Layer.evaluate(LayerContext) -> LayerResult
```

Required `EvidenceRecord` fields:

```text
evidence_id
observation_id
claim_type
method
result
confidence
assurance_level
scope
source
timestamp
freshness
independence_group
limitations
verifier_version
```

Contracts must be backward-compatible or explicitly versioned. Do not place
vendor SDK types or model-specific tensors in public contracts.

