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

## Tracing

`runValidationSession(request, { trace: true })` wraps every stage in a tracer
(`trace.js`) and returns an extra `trace` on the result. Tracing is off by
default; the no-op tracer forwards the call and records nothing, so the monitored
and unmonitored paths behave identically.

The tracer is passed to layers as plain context data (`providerContext.tracer`),
never imported by them. Layer 6 uses it to time 6A–6D separately, guarded so the
subproviders still run when no tracer is present.

A trace holds stage timings, the policy snapshot, frame telemetry, and the
evidence records — all of which already crossed the sanitization boundary. It
carries no pixels, tensors, embeddings, or landmarks, and it is held in memory
for the open monitor only. Stages that never ran are reported as `not_reached`
rather than omitted.

## Probes

`probe.js` builds synthetic requests that never touch the screen, so the monitor
can show behaviour that is hard to trigger on demand: a stale model result, a
result bound to another frame, a negative result that must not become proof of
authenticity, and a processing profile that narrows a downstream test. Probe
requests are labelled as probes in their source id and name.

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

