# Layer 6E: Composite Boundary Consistency

Layer 6E is a probabilistic evidence provider inside Layer 6. It looks for the
**join** — the place where generated content was composited back onto an
original — and asks whether the two sides behave like one physical capture.

## Why the join

Most manipulation does not replace a whole image. It replaces a region and
blends it back:

| Technique | What is replaced | Where the join lands |
|---|---|---|
| Face swap | Inner face | `face_perimeter`, `hairline`, `jawline` |
| Lip-sync / dubbing | Mouth region | `mouth_region` |
| Reenactment | Expression-bearing regions | `mouth_region`, `eye_region` |
| Inpainting | An arbitrary patch | `arbitrary_region` |
| Background replacement | Everything but the subject | `subject_background` |

The join is a **structural consequence of the technique**, not a stylistic
artifact. That is what makes it durable. Appearance tells — hair that looks
wrong, skin that looks waxy — are optimized away as soon as they are published,
because a published tell becomes a training objective. A face swap that keeps
the subject's real hair, ears, and background has to composite, and compositing
leaves statistics behind.

Defeating this layer requires generating the entire scene with no real
component, which is the `composite` column's whole point.

## Check known sites; do not search

The design thesis is that **the locations are predictable**. Face-swap pipelines
derive their blend mask from face landmarks — typically a feathered convex hull
— so the join lands where the landmarks say it will. This layer computes those
sites and tests them; it does not hunt the frame for anomalies.

That distinction is the difference between a usable layer and an unusable one:

| | Searching the frame | Checking known sites |
|---|---|---|
| Question | "Is anything unusual anywhere?" | "Is there a discontinuity *here*?" |
| Tests run | Every candidate edge | The handful of predicted joins |
| Genuine object edges | Fire constantly | Never examined |
| Nature of the result | Anomaly detection | Hypothesis test |

Every real object boundary, depth edge, and occlusion produces a noise and
frequency change. A frame-wide search flags all of them. With specificity as the
binding constraint, cutting the number of tests by orders of magnitude is the
whole benefit — and because each test is a hypothesis about a specific predicted
location rather than a judgment that something looks unusual, the layer does not
inherit the "unusual reads as suspicious" failure that makes anomaly detectors
unfair on underrepresented subjects.

It follows that **a clean result is only as strong as its coverage of those
sites**. `boundaryCoverage` and `testedBoundaryTypes` are therefore mandatory on
any applicable result, and a clean result naming no tested join is rejected as
incoherent: "nothing found" is meaningful only when it says where it looked.

## What it measures

Across a boundary, within one genuine capture, these should be continuous:

- `noiseDiscontinuity` — sensor noise scales with brightness and carries the
  capture's own structure; a pasted region rarely matches
- `frequencyDiscontinuity` — spectral character either side of the join
- `quantizationDiscontinuity` — compression lattices should align across a
  single encode
- `matteConsistency` — soft edges need plausible alpha; halos and unnaturally
  hard transitions do not occur naturally
- `temporalBoundaryStability` — video only; a real edge does not shimmer
  independently of the subject. `null` on stills, never `0`
- `boundaryDetail` — how much of the readable band survived at all
- `boundaryCoverage` — how much of the join was actually sampled

**Illumination continuity is deliberately excluded.** That is Layer 6A's
measurement, and duplicating it here would give two providers one shared failure
mode — a single voice at Layer 10 wearing two badges.

## Result states

- `boundary_inconsistency_detected` → `probabilistic_positive`
- `no_boundary_inconsistency_detected` → `probabilistic_negative`
- `insufficient` → `insufficient`
- `out_of_scope` → `out_of_scope`

The provider rejects results that are unbound, stale, or applicable without a
finite confidence, and additionally rejects an applicable result that never
reported `boundaryDetail`. Compression destroys the only band this layer reads,
so a result that cannot say whether the band was present has not measured
anything. Every rejection returns `insufficient` with `confidence: null`.

## Limits worth stating plainly

**Ordinary editing joins content too.** Cropping, stickers, virtual meeting
backgrounds, green screens, and selective beauty filters all create genuine
boundaries in unmanipulated media. A seam is evidence of compositing, never
evidence of deception.

**A clean boundary is weakest exactly where nothing was composited.** Fully
synthetic imagery has no join. 6E is strong against face swaps and lip-sync
edits and near-useless against whole-cloth generation — which is precisely why
it sits beside 6C rather than replacing it. The two fail in opposite directions,
which is what makes them worth having together.

**Compression is the primary adversary, not the attacker.** The boundary band is
high-frequency and is the first thing a codec discards. Under screen recapture —
this product's default path — it may be gone regardless of origin. Low detail is
a reason to abstain and never a reason to flag.

## Fairness constraint

The joins this layer samples sit on faces, hairlines, and jawlines, and both
facial morphology and hair texture vary across populations while reference data
skews. An appearance-based reading of those regions would map a false-positive
rate onto race.

Two things follow, and both are structural rather than advisory:

1. **This layer measures continuity across a boundary, not the subject.**
   Continuity is a property of the capture, not of the person captured.
2. **No contour, alpha matte, landmark set, texture descriptor, or embedding
   crosses the contract.** `model-result.js` admits only bounded regions and
   aggregate scalars, so nothing leaves that could function as a demographic
   classifier. Evidence carries `subjectAttributesClassified: false`.

Cross-demographic measurement is a release requirement for this layer. See §12
of [`LAYERED_VALIDATION_MODEL.md`](../../../../LAYERED_VALIDATION_MODEL.md).

## Relationship to the passive-authenticity subsystem

This is the numbered-pipeline equivalent of `region_inconsistency` in
[`src/passive-authenticity/`](../../../passive-authenticity/README.md), which
specifies "per-region noise, frequency and quantisation mismatch ... plus
blend-seam detection" in the `composite` column. The two subsystems are not
reconciled, and per that README's own rule a mechanism that already exists under
another name should not be rebuilt.

## Status

Contract, binding, freshness, confidence, and coherence checks, evidence
routing, and tests are implemented. No detector is connected, so the provider
returns `insufficient`. The runtime worker — boundary proposal, paired sampling
either side of the join, and the noise, frequency, and quantization statistics —
is future work and needs the same renderer-side pixel access 6A and 6C are
waiting on.
