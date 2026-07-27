# Orchestration

The orchestrator owns validation-session execution.

Responsibilities:

1. Accept and validate a `ValidationRequest`.
2. Ask Layer 0 for the applicable policy and required assurance.
3. Build the initial `ContentObservation`.
4. Select applicable layers according to modality, risk, integration, and policy.
5. Run independent checks concurrently when safe.
6. Pass only immutable shared context to each layer.
7. Send collected evidence to Layer 10 for claim-level fusion.
8. Send assessments to Layer 11 for response and receipt generation.
9. Enforce deadlines, cancellation, retries, and evidence freshness.

The orchestrator must not contain forensic, identity, or provenance logic.

Example execution:

```text
00 policy
   ↓
01 scope → 02 acquisition
              ↓
       ┌──────┼──────┬──────┐
       03     04     05     06
       └──────┼──────┴──────┘
              07
          [08 and 09 when required]
              ↓
             10
              ↓
             11
```

