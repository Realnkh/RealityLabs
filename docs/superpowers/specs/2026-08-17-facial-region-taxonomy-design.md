# Facial region taxonomy for Layer 6B

**Date:** 2026-08-17
**Status:** Approved design, not yet implemented
**Scope:** Layer 6B facial-mapping consistency only

## Problem

Layer 6B measures facial geometry consistency as a single whole-face number.
`summarizeTrack` in `runtime/postprocess.js` runs one generalized Procrustes fit
over every landmark in the track, then reports three global scalars: `topology`,
`temporal`, and `contour`. There is no anatomical decomposition anywhere in the
provider.

Two concrete costs follow from this.

**Alignment is corrupted by the thing it is meant to measure.** The Procrustes
fit includes lips, brows, and cheeks — tissue that is *supposed* to move. An
ordinary expression change therefore drags the reference frame itself, and every
region reads as slightly displaced relative to a frame that moved underneath it.
The fit is anchored to soft tissue when it should be anchored to bone.

**The contour-continuity metric measures partly meaningless quantities.**
`postprocess.js` lines 191-206 accumulate spacing between `shape[i]` and
`shape[i - 1]` walking the landmark array in raw index order. Consecutive indices
are only anatomically adjacent *within* a contour run. In the 68-point topology,
index 16 to 17 jumps from the end of the jaw to the start of the eyebrow; in
dense topologies the equivalent jumps are more numerous. Those cross-region
distances are large and unrelated to facial structure, and they enter the
variance on equal footing with real adjacent-landmark spacing. The result is that
`spacingCv` carries avoidable noise, diluting the signal it exists to detect.

The second cost is a live defect, not a design preference.

## What already exists, and why none of it is reusable here

| Artifact | Location | Why it does not serve this purpose |
| --- | --- | --- |
| `BOUNDARY_TYPES` | `layer-06e.../model-result.js:11` | Join locations — where a splice seam runs — not regions to measure. Different axis. |
| `BOUNDARY_KINDS` | `src/training/region-store.js:43` | Mirrors 6E for human annotation. Same axis as above. |
| `series.{cornerElevation, cheekElevation, nasolabialDepth, mouthOpening}` | `layer-06f.../model-result.js:124` | Anatomically precise, but private to 6F and confined to one region complex. |
| `series.{browElevation, foreheadFurrow, leftAperture, rightAperture}` | `layer-06g.../model-result.js:113` | Same, private to 6G. |
| `pointsOfInterest` | `layer-01.../index.js:17` | Generic on-screen content boxes with a free-text `kind`. Not facial. |

6F and 6G each invented a private anatomy with no shared definition; 6B has none.
There is nothing to extend.

## Scope

**In scope.** A facial region taxonomy that makes 6B's geometry measurement
region-aware, and the postprocess changes that consume it.

**Out of scope, deliberately.** 6F and 6G keep their private vocabularies —
unifying them is a separate change with its own independence analysis. No wrinkle
or texture regions: those are a different measurement modality (texture band
energy, not landmark displacement) and would be a different provider. No changes
to `src/training/region-store.js`. No Layer 10 changes.

## Design decisions

### Why rigidity is the organizing axis

Splitting by visual appearance — "nose, eyebrows, mouth" — is how a person
describes a face, but it does not tell the algorithm why a split matters. The
taxonomy is organized by **how the tissue moves**, because that is what
determines how each region should be treated by a geometry check:

- **Rigid** tissue sits on bone and barely moves with expression. It is the
  correct alignment reference and must never be a measurement target.
- **Articulated** tissue is bone that moves as a hinged unit. Its *pose* varies
  but its *shape* must not. It needs its own local alignment so jaw opening is
  removed and only shape change registers.
- **Deformable** tissue is soft tissue over muscle. It is expected to move; it is
  the measurement target.

That three-way split is not cosmetic. It produces an asymmetry a flat region list
cannot express: a jaw whose *shape* varies frame to frame is a far stronger
anomaly than a cheek that does, because bone is not supposed to deform.

Within the deformable class, regions are separated by **shared muscle drive**
rather than by appearance, so that regions which must co-contract stay distinct
and their coupling remains observable. Zygomaticus major inserts at the oral
commissure and mounds the malar fat pad, so `cheek_malar` and `oral_commissure`
are separate regions. Frontalis raises the brow and furrows the forehead in one
contraction, so `brow_ridge` and `forehead_frontalis` are separate. Merging
either pair into one blob would destroy the relationship that carries the signal.

### Why the taxonomy lives inside 6B

Not `src/shared/`. That module's README states: "This module is limited to
non-domain utilities... Do not place claim logic, policy rules, model decisions,
or vendor integrations here." A facial region taxonomy is domain content.

The `perceptual-hash.js` precedent is the pattern followed here: mechanical
structure may be shared, forensic judgement stays in the layer. The taxonomy is
anatomical structure and the thresholds are judgement, so the taxonomy could in
principle be shared — but there is no second consumer today, and CLAUDE.md keeps
subprovider internals private to their parent. It moves out of 6B when, and only
when, a real second consumer exists.

### Why the topology mapping is an adapter

No landmark topology is named anywhere in the repository. 6B accepts
`landmarkCount` up to 1000 and never commits to a tracker. Putting concrete
landmark indices in the taxonomy core would make `src/` depend on a specific
browser model, which CLAUDE.md forbids ("Keep `src/` browser-neutral").

The core therefore holds semantic region definitions with zero indices, and a
renderer-side adapter translates one tracker's indices into regions. Swapping
trackers adds a file and touches nothing else, and the core is testable without
any tracker present.

## File layout

```
src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/
  regions.js                           NEW   taxonomy; zero landmark indices
  model-result.js                      EDIT  accept and validate per-region scalars
  runtime/postprocess.js               EDIT  region-aware alignment and contour runs
  runtime/topologies/index.js          NEW   adapter lookup and coverage validation
  runtime/topologies/mediapipe-468.js  NEW   concrete index map
```

`index.js` needs no change. It already passes `details: { metrics: analysis.metrics }`,
so scalars nested under `metrics.regions` reach the evidence record unmodified.

## `regions.js`

Three frozen exports. No landmark indices, no thresholds.

### `RIGIDITY_CLASS`

`RIGID`, `ARTICULATED`, `DEFORMABLE`.

### `FACIAL_REGIONS`

Twelve entries. Each carries `{ id, rigidity, bilateral, muscleDrive, contourRuns }`.
`muscleDrive` documents the anatomical basis and is not consumed by the
algorithm. `contourRuns` is always an **array** of run ids — empty where the
region is not a contour, one entry for a midline contour, two for a bilateral
one. It is an array rather than a nullable string so that bilateral regions do
not need a special case at the call site.

| `id` | `rigidity` | `bilateral` | `muscleDrive` | `contourRuns` |
| --- | --- | --- | --- | --- |
| `nasion_bridge` | RIGID | false | none (nasal bone) | `[nose_bridge]` |
| `orbital_rim` | RIGID | true | none (orbital margin) | `[]` |
| `mandible_jawline` | ARTICULATED | true | masseter, pterygoid | `[jaw_contour]` |
| `chin_mentum` | ARTICULATED | false | mentalis | `[]` |
| `forehead_frontalis` | DEFORMABLE | false | frontalis | `[]` |
| `brow_ridge` | DEFORMABLE | true | frontalis, corrugator, procerus | `[brow_left, brow_right]` |
| `eyelid_aperture` | DEFORMABLE | true | orbicularis oculi palpebral, levator palpebrae | `[eye_ring_left, eye_ring_right]` |
| `nasal_ala` | DEFORMABLE | true | nasalis, levator labii superioris alaeque nasi | `[nose_base]` |
| `cheek_malar` | DEFORMABLE | true | zygomaticus major and minor | `[]` |
| `nasolabial_fold` | DEFORMABLE | true | zygomaticus, levator labii | `[]` |
| `lip_vermilion` | DEFORMABLE | true | orbicularis oris | `[lip_outer, lip_inner]` |
| `oral_commissure` | DEFORMABLE | true | modiolus convergence: zygomaticus, risorius, depressor anguli oris, buccinator | `[]` |

`jaw_contour` is a single run spanning both gonial angles through the chin, so
`mandible_jawline` is bilateral with one run rather than two.

Where a region names two runs, the adapter supplies both and the region scalar is
computed over both sides together — one scalar per region, never one per side.

### `CONTOUR_RUNS`

Anatomically contiguous chains. Membership is what makes adjacent-landmark
spacing meaningful, so runs are the unit the contour metric iterates over.

`jaw_contour`, `brow_left`, `brow_right`, `eye_ring_left`, `eye_ring_right`,
`nose_bridge`, `nose_base`, `lip_outer`, `lip_inner`.

## Topology adapter

### Contract

```
{
  topologyId: string,
  landmarkCount: number,
  regionForIndex: Map<number, regionId>,
  runs: { [runId]: number[] },
}
```

`runs` arrays are ordered so that consecutive entries are anatomically adjacent.
That ordering is the whole point of the structure; an unordered set would not fix
the defect.

`runtime/topologies/index.js` exports the lookup plus `validateTopology(adapter)`,
which asserts:

- every entry in `FACIAL_REGIONS` receives at least `MIN_REGION_LANDMARKS` indices
- every entry in `CONTOUR_RUNS` has at least 2 indices
- no index is assigned to more than one region
- every index in every run is within `[0, landmarkCount)`

### Sourcing the MediaPipe 468 index map

The concrete index lists **must be derived from MediaPipe's published canonical
contour constants** (`FACEMESH_FACE_OVAL`, `FACEMESH_LIPS`, `FACEMESH_LEFT_EYE`,
`FACEMESH_RIGHT_EYE`, `FACEMESH_LEFT_EYEBROW`, `FACEMESH_RIGHT_EYEBROW`, and the
nose contours), not hand-written. Hand-transcribed index lists for a 468-point
topology are a fabrication risk and would produce a taxonomy that silently
measures the wrong landmarks.

`validateTopology` runs as a test, so an under-populated or mis-sourced map fails
the suite rather than degrading measurements quietly.

## Algorithm changes in `postprocess.js`

Current behaviour: one generalized Procrustes over all landmarks yields
`meanResidual`, `meanStep`, and `spacingCv`, which become `topology`, `temporal`,
and `contour`.

New behaviour:

**1. Align on the rigid set only.** The generalized Procrustes fit is computed
over the union of `nasion_bridge` and `orbital_rim` landmarks. The resulting
per-frame similarity transform is the reference frame. All other regions are
transformed by it and are never re-fit globally.

**2. Emit `alignmentQuality`.** After the rigid fit, compute the RMS residual of
the rigid landmarks against their own mean and map it through the existing
`consistencyFrom(residual, scale)` helper, using a dedicated
`RIGID_RESIDUAL_SCALE` of `0.04` rather than the default `residualScale` of
`0.08`. This answers "do the points I anchored on agree with themselves", and the
tighter scale encodes the expectation that bone is roughly twice as stable as the
face average.

**3. Abstain when alignment is untrustworthy.** If `alignmentQuality` is below
`MIN_ALIGNMENT_QUALITY`, set to `0.5`, return the existing `insufficient` shape
and emit **no** region scalars at all. Given `consistencyFrom` is
`1 / (1 + residual / scale)`, a floor of `0.5` at a scale of `0.04` means the
rigid landmarks must agree with themselves to within an RMS residual of `0.04`
normalized units.

Occlusion, a lost tracker, and an edited rigid region all land here, and all
three are reasons to say nothing rather than to report twelve anomalies. The
failure directions are asymmetric: too permissive a floor computes region
scalars against a corrupted reference frame and risks false positives, while too
strict a floor merely abstains. The repository bias is toward abstention, so this
constant should be tightened rather than loosened if it proves wrong.

Both `MIN_ALIGNMENT_QUALITY` and `RIGID_RESIDUAL_SCALE` are provisional and
uncalibrated. Both constants must be commented as such, and the provider's
limitations must state that the floor is not empirically validated.

**4. Per-region scalar.** For each region with at least `MIN_REGION_LANDMARKS`
usable landmarks, compute the mean frame-to-frame RMS displacement of that
region's landmarks after applying the rigid-frame transform and after removing
the region's own centroid translation, then map it through `consistencyFrom`
using the existing `options.residualScale`. Region scalars therefore stay on the
same scale as the retained whole-face scalars and remain directly comparable to
them.

Removing the region centroid is deliberate: it isolates *shape churn* from gross
region motion. Without it, a jaw that opens or a brow that raises would dominate
the scalar and the measure would be an expression detector rather than a
consistency check.

One scalar per region, not two. A per-region within-frame topology residual was
considered and rejected: over a 5-15 landmark region it mostly measures tracker
noise. Frame-to-frame shape churn is where a region-limited edit shows, because a
lip-sync model regenerates the mouth per frame independently and produces higher
churn than natural articulation.

**5. Articulated regions get a second local alignment.** Before computing the
scalar for `mandible_jawline` and `chin_mentum`, fit each region to itself across
frames, with translation, scale, and rotation removed. Jaw opening is thereby
removed and only jaw shape change survives into the scalar.

**6. Contour continuity per run.** Spacing variance iterates `CONTOUR_RUNS`,
accumulating distances only between consecutive entries *within* a run. Distances
across run boundaries are never accumulated. The aggregate `contour` scalar keeps
its existing name, meaning, and range, so nothing downstream changes shape.

### Absent is not zero

A region with fewer than `MIN_REGION_LANDMARKS` usable landmarks is **omitted
from the map entirely**. It is never emitted as `0` and never as `1`. Both would
be read downstream as a measurement, and the repository rule is that a layer
which cannot measure its quantity abstains rather than reporting a value.
`MIN_REGION_LANDMARKS` is 3, matching the existing `MIN_LANDMARKS`.

## What crosses the sanitization boundary

Added to the result:

- `metrics.regions` — a flat object mapping region id to a number in `[0, 1]`, at
  most twelve entries, absent entries meaning "not measured"
- `metrics.alignmentQuality` — a number in `[0, 1]`

Explicitly **not** crossing: per-region offsets, per-region ratios, per-region
bounds, per-region mean shapes, region centroids, or the rigid-fit transform.
Twelve clamped scalars are not a usable face template; any of the excluded items
would move materially toward one.

All existing whole-face scalars are retained unchanged, so Layer 10 and the
receipt continue to work without modification.

### Validation in `model-result.js`

`normalizeMetrics` gains handling for the two new fields, following the existing
untrusted-input discipline:

- `regions` must be a plain object; anything else becomes `{}`
- keys not present in `FACIAL_REGIONS` are dropped, not coerced
- values are clamped to `[0, 1]` via the existing `boundedNumber`; non-finite
  values cause the key to be dropped rather than clamped to an endpoint, so a
  missing measurement cannot arrive as `0`
- the map is capped at the taxonomy size
- `alignmentQuality` is clamped to `[0, 1]` by `boundedNumber`

## Independence

6B continues to emit **exactly one** evidence record. `independenceGroup` stays
`facial_mapping_consistency:${model.name}`. Per-region scalars live in
`details.metrics.regions` and are never promoted to separate evidence records.

This is a deliberate constraint, not an implementation convenience. CLAUDE.md's
own arithmetic applies directly: twelve members each falsely flagging clean
content 1% of the time would flag roughly 11% of authentic content, against a
99.5% specificity target. Region detail exists for the receipt and for human
review, not to become twelve votes at fusion.

## Testing

**New — `tests/layers/facial-regions.test.js`**

- every entry in `FACIAL_REGIONS` has a valid `rigidity` from `RIGIDITY_CLASS`
- exactly two regions are `RIGID` and exactly two are `ARTICULATED`
- every id in every `contourRuns` array names a real entry in `CONTOUR_RUNS`
- every entry in `CONTOUR_RUNS` is referenced by at least one region
- region ids are unique and stable, checked against an explicit expected-id list
  so a rename is a deliberate edit rather than a silent break
- the exports are frozen

**New — `tests/layers/facial-mapping-topologies.test.js`**

- `validateTopology` passes for `mediapipe-468`
- `validateTopology` rejects an adapter with an under-populated region
- `validateTopology` rejects an adapter with an out-of-range index
- `validateTopology` rejects an adapter assigning one index to two regions

**Extend — `tests/layers/facial-mapping-postprocess.test.js`**

- the existing privacy walk additionally rejects coordinate-shaped values nested
  under `metrics.regions`
- rigid-only alignment beats whole-face alignment on a synthetic region-limited
  edit: with a procedurally generated landmark sequence perturbed in one region
  only, the affected region's scalar degrades while the others stay high, and the
  whole-face scalar degrades less than the affected region's does
- spacing variance is unchanged when a large synthetic gap is introduced *between*
  two runs, and changes when the same gap is introduced *within* a run
- `alignmentQuality` below the floor returns the `insufficient` shape and emits no
  `regions` map
- a region with fewer than `MIN_REGION_LANDMARKS` landmarks is absent from the map
  rather than present with a value

**Extend — `tests/layers/facial-mapping-consistency.test.js`**

- an unknown region id in the incoming result is dropped
- an out-of-range region value is clamped to `[0, 1]`
- a non-finite region value causes the key to be dropped, not clamped
- an oversized `regions` map is capped at the taxonomy size
- a non-object `regions` value becomes `{}`

Fixtures are generated procedurally — a synthetic landmark constellation with
controlled perturbations. No real face data is required, and none should be added.

## Risks

**Changed numbers invalidate calibration.** The scalars 6B produces will differ
from today's. In practice the impact is zero: 6B returns `insufficient`
unconditionally because no landmark model is connected, so there is no live
calibration to invalidate. Any future calibration must be performed against the
region-aware outputs.

**Provisional thresholds.** `MIN_ALIGNMENT_QUALITY` and the residual scales are
uncalibrated. They must be commented as provisional and surfaced in the provider's
limitations, following the precedent set by `quality.thresholdsValidated: false`
in the passive-authenticity subsystem.

**Topology sourcing.** If the MediaPipe index map is transcribed incorrectly, the
regions measure the wrong landmarks and the failure is silent in normal operation.
`validateTopology` catches structural errors — under-population, collisions,
out-of-range — but cannot catch a plausible-looking but wrong assignment. The map
must be derived from published constants, not written from memory.
