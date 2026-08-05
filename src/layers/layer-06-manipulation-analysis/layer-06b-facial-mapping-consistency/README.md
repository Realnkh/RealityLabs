# Layer 6B: Facial Mapping Consistency

Layer 6B is a probabilistic evidence provider inside Layer 6. It evaluates
whether facial landmarks, contours, and normalized geometry remain plausible
and continuous across a short sequence.

It can surface signals such as:

- Landmark-topology breaks
- Sudden facial-proportion changes after pose compensation
- Contour warping around the jaw, eyes, nose, or mouth
- Landmark jitter inconsistent with surrounding motion
- A face track changing geometry without a corresponding pose or occlusion

This is not facial recognition and must not be used to establish identity.
Consistent facial mapping is also not proof that media is authentic: modern
generation systems can preserve stable geometry.

## Runtime boundary

```text
Local face detector and tracker
→ short-lived landmark sequence in renderer worker
→ aggregate metrics and bounded findings
→ raw landmarks discarded
→ fingerprint-bound FacialMappingModelResult
→ Layer 6B manipulation evidence
→ Layer 10 evidence fusion
```

The provider accepts only privacy-minimized summaries:

- Frame and optional sequence fingerprints
- Model name and version
- Tested scope
- Aggregate consistency metrics
- Bounded anomaly regions
- Face-track summaries without landmark coordinates
- Temporal window and evidence sufficiency

Raw landmark coordinates and biometric templates are deliberately excluded from
the evidence contract.

## Model-result states

- `anomaly_detected` → `probabilistic_positive`
- `no_anomaly_detected` → `probabilistic_negative`
- `insufficient` → `insufficient`
- `out_of_scope` → `out_of_scope`

## Rejection paths

Each check returns `insufficient` with `confidence: null` — never a verdict.

| Condition | `result` |
| --- | --- |
| No model result supplied | `facial_mapping_model_not_connected` |
| `observationId` or `frameFingerprint` mismatch | `facial_mapping_analysis_binding_failed` |
| Older than 10s, or carrying no `sampledAt` | `facial_mapping_analysis_stale` |
| Applicable status without a finite confidence | `facial_mapping_analysis_invalid` |

An applicable status is `anomaly_detected` or `no_anomaly_detected`; both assert
a tested outcome, so both must say how confident the model was. Layer 10 re-checks
this at the fusion boundary and withholds any probabilistic record without a
confidence.

Until a local face-landmark model is connected, the provider returns
`insufficient`.

