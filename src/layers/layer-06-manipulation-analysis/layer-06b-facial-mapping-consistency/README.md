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

The provider rejects results that are stale or bound to another observation or
frame fingerprint. Until a local face-landmark model is connected, it returns
`insufficient`.

