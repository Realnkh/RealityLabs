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

`rigidity` and `contourRuns` are consumed by the algorithm. `muscleDrive` and
`bilateral` are **documentation only** and are read by nothing — they record the
anatomical basis for the grouping so that a later reader can tell whether a
proposed change respects it. `bilateral` in particular is not a left/right
asymmetry check; that would be a different measurement and is not in scope.

`contourRuns` is always an **array** of run ids — empty where the region is not a
contour, one entry for a midline contour, two for a bilateral one. It is an array
rather than a nullable string so that bilateral regions do not need a special
case at the call site.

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

Hand-transcribed index lists for a 468-point topology are a fabrication risk and
would produce a taxonomy that silently measures the wrong landmarks. The indices
must therefore come from a checkable source. **The published constants are not a
sufficient source**, which was measured rather than assumed.

`@mediapipe/tasks-vision@1.0.1` exposes eight face constants on `FaceLandmarker`,
named `FACE_LANDMARKS_*` — not the legacy `FACEMESH_*` names. Each is an edge
list of `{ start, end }` pairs, which is the right shape for building ordered
contour runs. Measured coverage:

| Constant | Unique vertices |
| --- | --- |
| `FACE_LANDMARKS_LIPS` | 40 |
| `FACE_LANDMARKS_FACE_OVAL` | 36 |
| `FACE_LANDMARKS_LEFT_EYE` / `RIGHT_EYE` | 16 each |
| `FACE_LANDMARKS_LEFT_EYEBROW` / `RIGHT_EYEBROW` | 10 each |
| `FACE_LANDMARKS_LEFT_IRIS` / `RIGHT_IRIS` | 4 each |

Those cover **136 of 468 vertices. The remaining 332 are unnamed** — there is no
published nose contour, no bony orbital rim contour, no cheek, and no forehead
surface. Against the twelve regions:

- **Three map cleanly.** `brow_ridge`, `eyelid_aperture`, `lip_vermilion`.
- **Three need a geometric split** of an existing constant. `mandible_jawline` and
  `chin_mentum` from the lower arc of `FACE_OVAL`; `oral_commissure` from the
  corner vertices of `LIPS`.
- **Six have no published source.** `nasion_bridge`, `orbital_rim`,
  `forehead_frontalis`, `nasal_ala`, `cheek_malar`, `nasolabial_fold`.

Note that `FACE_LANDMARKS_LEFT_EYE` traces the eyelid margin — the palpebral
fissure — so it supplies the *deformable* `eyelid_aperture`, not the rigid
`orbital_rim`. Both rigid anchors fall in the unsourced six, which means the
published constants do not supply the alignment basis the whole design rests on.

The package was therefore **not added as a dependency**: 36MB to source three
regions cleanly and neither rigid anchor is poor value. It remains useful as a
one-off extraction for the six regions it does cover.

The iris constants are deliberately excluded. Iris geometry is the most
identifying landmark set on the face and no region in this taxonomy needs it.

### Resolution: geometric derivation from the canonical model

The six unsourced regions are derived instead from MediaPipe's
`canonical_face_model.obj`, committed at
`runtime/topologies/canonical/` with its hash, origin, and licence recorded in
`PROVENANCE.md` beside it. It carries 3D positions for all 468 vertices, is inert
geometry data, and is never loaded at runtime — it exists so the derivation is
reproducible rather than asserted.

With real coordinates, region membership becomes a geometric derivation from
anatomy: the nasal dorsum by sagittal position and protrusion, the orbital rim by
radial offset outside the palpebral contour, the jaw by the lower arc of
`FACE_OVAL`. The published contours are used where they exist and are
authoritative; the derivation fills only what they leave unnamed.

**Feasibility is confirmed, not assumed.** Running the derivation over the
canonical model assigns 338 of 468 vertices, populates all twelve regions, and
leaves every region above `MIN_REGION_LANDMARKS`. The 130 unassigned vertices are
interior tesselation and scalp, which no region claims by design.

**Symmetry is the validation method.** Thresholds are applied without reference
to which side of the midline a vertex falls on, so a rule catching arbitrary
vertices would almost certainly produce unequal left and right counts. Every
bilateral region must therefore derive with zero skew, and at the time of writing
all twelve do.

This check belongs to the derivation, **not** to `validateTopology`. The adapter
carries indices and no coordinates, so it cannot tell which side of the midline
an index falls on; only the derivation, which has the canonical model open, can.
`validateTopology` keeps the structural checks — population, collisions, range —
and the symmetry assertion lives in the derivation's own test.

Symmetry is necessary, not sufficient: it cannot catch a rule that is
symmetrically wrong — one claiming the same incorrect band on both sides. Region
extent still needs review against anatomy, which is why the derivation script is
committed and re-runnable rather than its output being taken on trust.

**Known tuning item.** The first derivation gives `nasal_ala` 86 vertices, which
is anatomically too many — the alae are small, and that threshold is claiming the
whole lower nose including the tip and columella. Either the bounds tighten or
the region is renamed to the wider structure it is actually capturing. This must
be settled during implementation; it is recorded here so the count is reviewed
rather than inherited. `orbital_rim` at 58 warrants the same check.

## Algorithm changes in `postprocess.js`

Current behaviour: one generalized Procrustes over all landmarks yields
`meanResidual`, `meanStep`, and `spacingCv`, which become `topology`, `temporal`,
and `contour`.

New behaviour:

**0. Two fits, not one.** The existing whole-face generalized Procrustes fit is
**retained**, because `topology`, `temporal`, and `contour` are computed from it
and must keep their current meaning for Layer 10. A **second** fit over the rigid
set is added, and it is that fit — not the whole-face one — that provides the
reference frame for all per-region work. Two Procrustes fits over a few hundred
points across a short window is negligible cost in the renderer.

One existing scalar does change basis. `poseQuality` is currently
`consistencyFrom(meanResidual, residualScale * 2)`, derived from the whole-face
fit. It is re-derived from the **rigid** fit residual instead, because what it
claims to measure — how well pose was compensated — is precisely a statement
about the anchor, not about how much the subject's expression varied. This is a
correction to an existing scalar, and it is called out here so it is not mistaken
for an incidental side effect.

**1. Align on the rigid set only.** The second fit is computed over the union of
`nasion_bridge` and `orbital_rim` landmarks. The resulting per-frame similarity
transform is the reference frame for every per-region measurement. Regions are
transformed by it and are never re-fit globally.

If the rigid set yields fewer than `MIN_LANDMARKS` usable landmarks, the fit
cannot be attempted at all. That returns the existing `insufficient` shape by the
same path as step 3, with no region scalars — a missing anchor and an untrusted
anchor are the same answer.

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

**4. Per-region scalar: trajectory smoothness, not displacement magnitude.**

The obvious per-region measure — mean frame-to-frame shape displacement — is
wrong, and wrong in a way that would produce false positives on the most ordinary
content there is. A person talking moves their lips a great deal between
consecutive frames. A magnitude-based scalar would score `lip_vermilion` as
inconsistent for every speaking subject in the corpus.

What separates natural motion from generated motion is not how far the tissue
moves but how *smoothly* it does so. Facial motion is muscle-driven, and muscle
acting on tissue has inertia and damping, so natural trajectories are smooth: the
second derivative stays small relative to the first. Generation that produces
each frame independently — the lip-sync case — has no such mechanical constraint
and yields a trajectory of comparable magnitude but higher jerk.

The scalar is therefore a **roughness ratio**, which is scale-free with respect to
how much the region actually moved:

- `d1[i]` — RMS shape change of the region between frames `i-1` and `i`, computed
  after applying the rigid-frame transform and after removing the region's own
  centroid translation
- `d2[i]` — RMS magnitude of the second difference of the region's shape over the
  same frames, that is, the acceleration of shape
- `roughness = mean(d2) / mean(d1)`
- scalar = `consistencyFrom(roughness, SHAPE_ROUGHNESS_SCALE)`

Removing the region centroid before differencing is deliberate: it isolates shape
change from gross region motion, so a jaw that opens or a brow that raises does
not dominate the measure.

`SHAPE_ROUGHNESS_SCALE` is `0.5`, and unlike the other provisional constants this
one has a derivation rather than a guess behind it. For a smoothly moving region
sampled at video rates, second differences are much smaller than first
differences and `roughness` sits well below 1. At the opposite extreme, if a
region's shape were independently sampled each frame, first differences would
have variance `2σ²` and second differences `6σ²`, putting `roughness` at
`sqrt(3) ≈ 1.73`. A scale of `0.5` separates those two regimes near the middle of
the useful range. The value remains provisional until fixtures exist.

**Static regions abstain.** If `mean(d1)` falls below `MIN_REGION_MOTION`, set to
`residualScale / 4`, the region did not move enough for the ratio to be
meaningful — a near-zero denominator makes `roughness` numerically unstable — and
the region is omitted from the map.

A frozen region is of course itself a signal: a nasolabial fold that stays still
while the mouth moves is exactly the decoupling 6F exists to detect. That is a
coupling question, not a geometry-consistency question, and 6B abstaining here
keeps it inside its declared competence rather than duplicating 6F's voice with a
correlated one.

One scalar per region, not two. A per-region within-frame topology residual was
considered and rejected: over a 5-15 landmark region it mostly measures tracker
noise.

**5. Articulated regions get a second local alignment.** Before computing the
scalar for `mandible_jawline` and `chin_mentum`, fit each region to itself across
frames, with translation, scale, and rotation removed. Jaw opening is thereby
removed and only jaw shape change survives into the scalar.

**6. Contour continuity per run.** Spacing variance iterates `CONTOUR_RUNS`,
accumulating distances only between consecutive entries *within* a run. Distances
across run boundaries are never accumulated. The aggregate `contour` scalar keeps
its existing name, range, and place in the result, so nothing downstream changes
shape — but its *values* will differ, which is the entire point of the fix. It is
the same quantity measured correctly, not an unchanged one.

### Absent is not zero

A region is **omitted from the map entirely** when it has fewer than
`MIN_REGION_LANDMARKS` usable landmarks, or when its `mean(d1)` falls below
`MIN_REGION_MOTION`. It is never emitted as `0` and never as `1`. Both would be
read downstream as a measurement, and the repository rule is that a layer which
cannot measure its quantity abstains rather than reporting a value.
`MIN_REGION_LANDMARKS` is 3, matching the existing `MIN_LANDMARKS`.

## Interaction with the 6D evaluability envelope

Layer 6 derives the processing envelope from 6D and injects it into 6B, which
reads it before classifying model status and returns
`facial_mapping_analysis_out_of_processing_envelope` when `evaluable` is false.
That gate is binary and applies to the whole provider. This design does not
change it, and region scalars are never computed when the provider is outside the
envelope.

There is a real refinement available here that is **deliberately deferred**:
envelope sensitivity is not uniform across regions. Heavy smoothing and
aggressive grading destroy fine structure — `nasolabial_fold`, `eyelid_aperture`,
`oral_commissure` — well before they affect a coarse one like `jaw_contour`. A
per-region envelope would let coarse regions keep speaking after fine ones have
gone blind, instead of the whole provider abstaining at once.

That is not built here because it requires per-region envelope thresholds, and
those cannot be chosen without fixtures. Recording it explicitly matters: the
current binary gate is a known conservative simplification, not an oversight, and
implementers should not invent per-region envelope logic on their own.

## What crosses the sanitization boundary

Added to the result:

- `metrics.regions` — a flat object mapping region id to a number in `[0, 1]`, at
  most twelve entries, absent entries meaning "not measured"
- `metrics.alignmentQuality` — a number in `[0, 1]`

Explicitly **not** crossing: per-region offsets, per-region ratios, per-region
bounds, per-region mean shapes, region centroids, or the rigid-fit transform.
Twelve clamped scalars are not a usable face template; any of the excluded items
would move materially toward one.

Every existing scalar keeps its name, range, and position in the result, so Layer
10 and the receipt continue to work without modification. Two of them change
value: `contour`, because the run fix is the point, and `poseQuality`, because it
is re-derived from the rigid fit. `topology` and `temporal` keep both their
meaning and their basis, since the whole-face fit they are computed from is
retained.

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
- at least two regions are `RIGID` and at least one is `ARTICULATED`, since a
  similarity fit needs more than one anchor region and the articulated path needs
  something to run on. The exact composition is already pinned by the stable-id
  assertion below, so this checks the property rather than re-counting the table.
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
- **a region-limited edit is localized.** On a procedurally generated landmark
  sequence with high-jerk perturbation applied to one region only, that region's
  scalar is materially below every unperturbed region's scalar. Asserting the
  separation between affected and unaffected regions is the real claim; comparing
  against the whole-face scalar is a weaker statement about an average.
- **natural articulation does not read as anomalous.** A region given large but
  smooth motion — a synthetic speaking mouth — keeps a high scalar. This is the
  regression guard for the magnitude-versus-smoothness decision, and it must fail
  if anyone reverts the scalar to a displacement magnitude.
- spacing variance is unchanged when a large synthetic gap is introduced *between*
  two runs, and changes when the same gap is introduced *within* a run
- `alignmentQuality` below the floor returns the `insufficient` shape and emits no
  `regions` map
- a rigid set with fewer than `MIN_LANDMARKS` usable landmarks returns the
  `insufficient` shape and emits no `regions` map
- a region with fewer than `MIN_REGION_LANDMARKS` landmarks is absent from the map
  rather than present with a value
- a region whose `mean(d1)` is below `MIN_REGION_MOTION` is absent from the map
  rather than present with a value
- `poseQuality` tracks the rigid fit: holding the rigid anchor stable while
  varying expression leaves `poseQuality` high, whereas perturbing the anchor
  lowers it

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

**Provisional thresholds.** Four constants are introduced and none is calibrated:
`MIN_ALIGNMENT_QUALITY` (`0.5`), `RIGID_RESIDUAL_SCALE` (`0.04`),
`SHAPE_ROUGHNESS_SCALE` (`0.5`), and `MIN_REGION_MOTION` (`residualScale / 4`).
`MIN_REGION_LANDMARKS` is `3`, matching the existing `MIN_LANDMARKS`, and is a
structural minimum rather than a tuned threshold. All four must be commented as
provisional and surfaced in the provider's limitations, following the precedent
set by `quality.thresholdsValidated: false` in the passive-authenticity
subsystem. `SHAPE_ROUGHNESS_SCALE` has a derivation behind it — the white-noise
roughness limit of `sqrt(3)` — but a derivation is not a calibration.

**The smoothness hypothesis is untested here.** The per-region scalar rests on the
claim that frame-independent generation produces higher shape jerk than
muscle-driven motion at comparable displacement. That is a physically motivated
claim and it is the reason the scalar is a roughness ratio rather than a
magnitude, but no fixture in this repository demonstrates it yet. The
natural-articulation test guards the false-positive direction; nothing yet
confirms the true-positive direction. Until real lip-sync fixtures exist, treat
the separation as designed-for rather than measured.

**Topology sourcing is resolved but not yet verified in detail.** MediaPipe's
published constants cover only 136 of 468 vertices and supply neither rigid
anchor, so six regions are derived geometrically from the committed canonical
model. All twelve populate with zero left/right skew, which confirms the approach
works.

What remains is that a wrong index assignment fails *silently* in normal
operation. `validateTopology` catches structural errors — under-population,
collisions, out-of-range, asymmetry — but cannot catch an assignment that is
plausible, symmetric, and still wrong. The known example is already recorded:
`nasal_ala` currently claims 86 vertices, far more than the alae occupy. Region
extents must be reviewed against anatomy during implementation rather than
trusted because the structural checks pass.

The adapter is still sequenced last. The taxonomy, the postprocess changes, and
every test can be built and verified against a synthetic topology, so none of
them wait on the index map being final.
