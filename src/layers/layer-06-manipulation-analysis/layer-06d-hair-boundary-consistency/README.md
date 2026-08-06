# Layer 6D: Hair Boundary Consistency

Layer 6D is a probabilistic evidence provider inside Layer 6. It tests whether
the boundary between hair and everything behind it behaves like one physical
capture, or like two images composited together.

It is deliberately **not** a "does this hair look plausible" detector. That
distinction decides what the layer is worth.

## Why the boundary and not the hair

Framed as appearance, hair is a weak signal. Hair was a famous generative
failure mode, which is exactly why it was optimized away — a published tell
becomes a training objective. Defeating an appearance-based hair check costs an
attacker one retraining run, amortized across every future output.

Framed as a boundary, it is a much stronger signal. A face swap replaces the
inner face and must blend outward into hair it did not generate, so the seam is
a structural consequence of compositing rather than a stylistic artifact.
Defeating it requires generating the whole scene with no real component.

| Framing | Forces the attacker to | Strength |
|---|---|---|
| "Does the hair look right?" | Retrain the generator once | Weak, decays |
| "Does the boundary show a seam?" | Generate fully synthetic, no real component | Strong |
| "Does hair move with the head?" | Model long-horizon physics | Strongest, future work |

This also keeps 6D **mechanically independent of 6C**. A supervised
synthetic-media classifier may well learn hair appearance as a feature, so an
appearance-based 6D would share a failure mode with it and inflate the apparent
independent-source count at Layer 10. Noise, frequency, and matte discontinuity
across a boundary is a different measurement, not a second opinion on the same
one.

## What it measures

- `boundarySeamScore` — aggregate blend-seam evidence along the boundary
- `noiseDiscontinuity` — sensor-noise statistics should be continuous across a
  boundary within one capture; composited regions rarely match
- `frequencyDiscontinuity` — spectral mismatch across the boundary
- `matteConsistency` — hair edges are semi-transparent, so plausible alpha
  behaviour is expected; halos and unnaturally hard edges are not
- `hairRegionDetail` — how much of the high-frequency band survived at all
- `temporalHairCoherence` — video only; `null` on stills, never `0`
- `boundaryCoverage` — how much of the boundary was actually sampled

## Result states

- `boundary_inconsistency_detected` → `probabilistic_positive`
- `no_boundary_inconsistency_detected` → `probabilistic_negative`
- `insufficient` → `insufficient`
- `out_of_scope` → `out_of_scope`

The provider rejects results that are unbound, stale, or applicable without a
finite confidence. It additionally rejects an applicable result that does not
report `hairRegionDetail`: compression routinely destroys the only band this
layer reads, so a result that never measured whether the band was present has
not measured anything. Every rejection returns `insufficient` with
`confidence: null`.

## Limits worth stating plainly

**Compression is the primary adversary, not the attacker.** Hair is the highest
frequency content in a portrait and the first thing a codec discards. Under
screen recapture — this product's default path — the band may be gone regardless
of origin. Low detail is a reason to abstain and never a reason to flag.

**A clean boundary is especially weak evidence against fully synthetic media.**
There is no seam when nothing was composited. 6D is strong against face swaps
and weak against whole-cloth generation, which is precisely why it belongs
beside 6C rather than in place of it.

**Ordinary things resemble seams.** Motion blur, low light, beauty filters that
smooth selectively, hair products, and wet hair all disturb the same statistics.

## Fairness constraint

Hair texture varies enormously across ethnicities, and reference populations
skew. An appearance-based hair model calibrated on straight and wavy hair will
read coily and kinky textures as unusual — and "unusual" becomes "suspicious",
mapping a false-positive rate directly onto race.

Two things follow, and both are structural rather than advisory:

1. **This layer measures continuity across a boundary, not hair texture.**
   Continuity is a property of the capture, not of the subject.
2. **No texture descriptor, alpha matte, traced contour, or embedding crosses
   the contract.** `model-result.js` admits only bounded regions and aggregate
   scalars, so nothing leaves that could function as a hair-type classifier.
   Evidence carries `hairTypeClassified: false`.

Cross-demographic measurement is a release requirement for this layer, not a
nice-to-have. See §12 of
[`LAYERED_VALIDATION_MODEL.md`](../../../../LAYERED_VALIDATION_MODEL.md).

## Status

Contract, binding and freshness checks, coherence check, evidence routing, and
tests are implemented. No detector is connected, so the provider returns
`insufficient`. A runtime worker producing these measurements — hair/background
segmentation, boundary sampling, and the noise and frequency statistics — is
future work, and needs the same renderer-side pixel access 6A and 6C are waiting
on.
