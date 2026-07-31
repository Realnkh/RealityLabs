# Layer 10: Evidence Fusion and Explainable Verdict

Combines evidence into a separate assessment for each claim.

Responsibilities:

- Weight reliability, freshness, independence, assurance, and scope
- Preserve unknown and not-applicable states
- Detect contradictions
- Apply calibrated use-case thresholds
- Explain material evidence and limitations
- Produce supported, disputed, suspicious, or unresolved assessments

Do not expose an unexplained universal "percent real" score.

## Admission rules

Evidence is admitted to fusion only when it is bound to the observation being
assessed (`observationId` must match) and is still fresh
(`timestamp + freshnessMs`). A record failing either check is **withheld and
recorded** in `excludedEvidence` with a reason — never downweighted, and never
silently dropped. Each provider validates its own binding; Layer 10 re-checks at
the fusion boundary so no unbound record can reach a verdict.

## Status versus basis

`status` uses the spec's verdict vocabulary, which has no term for "tested and
not found". A negative test result is not support, so it resolves to
`unresolved` — but absent evidence and a negative result are different states
and must stay distinguishable. `basis` records which one occurred:

| basis | meaning |
|---|---|
| `no_evidence` | no provider returned a result |
| `all_evidence_excluded` | evidence existed but was unbound or expired |
| `insufficient_evidence` | providers returned results too weak to test the claim |
| `tested_not_detected` | a method ran and did not find the tested signal |
| `positive_evidence` | at least one positive or determinate result |
| `conflicting_evidence` | credible evidence supports incompatible conclusions |
| `out_of_scope` | the claim does not apply |

## Independence

`independentSourceCount` counts distinct `independenceGroup` values among
contributing evidence. Records sharing a group derive from the same method,
model, or training data and are not independent confirmations.

This currently *reports* independence rather than weighting by it: status
determination is existence-based, so collapsing correlated records would not
change any outcome. Weighting by independence requires count-based fusion,
which changes verdicts, and is a deliberate follow-up rather than a silent
change.

