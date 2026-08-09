# Layer 6B runtime postprocess

`postprocess.js` runs **inside the renderer**, next to the landmark tracker. It
converts raw face tracks into the sanitized `FacialMappingModelResult` the
provider accepts.

## Why this module is the privacy boundary

A landmark tracker emits per-frame coordinates, and those are biometric: a mean
face shape is a template, and a landmark sequence identifies a person. The
repository invariant is that landmark coordinates never leave the renderer.

Everything here therefore reduces tracks to scalars and bounding boxes. The
per-frame shapes, the Procrustes-aligned shapes, and the mean shape are all
local variables that are computed and dropped. What is returned contains counts,
normalized bounds, and metrics in `[0, 1]`.

That guarantee is **tested, not asserted**: a test walks the entire returned
object and fails on any `{x, y}` pair that is not one of the four declared
bounds keys, and on any key named like `landmarks`, `points`, `shape`,
`template`, `embedding`, or `descriptor`.

## Pose compensation

Geometry is compared after Procrustes alignment, with translation, scale, and
rotation removed. Without it, a subject turning their head or leaning toward the
camera reads as a topology break — the obvious way this check would produce
false positives on ordinary video.

The mean shape is computed by **generalized** Procrustes: each frame is rotated
onto a reference before averaging, and the mean is refined twice. Averaging
unaligned shapes collapses a rotating face toward its centroid, after which
every frame disagrees with the mean it helped produce.

## Scoring

Three independent consistency channels are computed per track, then averaged
across tracks:

| channel | what breaks it |
|---|---|
| `landmarkTopologyConsistency` | frames disagreeing with the track's own mean shape |
| `temporalGeometryConsistency` | geometry jumping between consecutive frames |
| `contourContinuity` | adjacent-landmark spacing becoming irregular |

The anomaly score is `1 - min(channels)`, not `1 - mean(channels)`. The channels
measure independent kinds of consistency, so a break in any one is a real
inconsistency, and averaging dilutes exactly the signal being sought. Measured
on synthetic tracks:

| case | topology | temporal | contour | mean-based | worst-based |
|---|---|---|---|---|---|
| stable | 1.00 | 1.00 | 1.00 | 0.00 | 0.00 |
| rigid motion (pose + scale) | 1.00 | 1.00 | 1.00 | 0.00 | 0.00 |
| uniformly odd shape | 1.00 | 1.00 | 1.00 | 0.00 | 0.00 |
| mid-sequence break | 0.25 | 0.64 | 0.42 | 0.56 | **0.76** |

A mean-based score puts a genuine break at 0.56, below any threshold that also
clears rigid motion with margin. The worst channel separates cleanly at the
default threshold of 0.7.

Note the third row: a face whose shape is unusual but *consistently* unusual
scores 0. This tests consistency, not whether a face looks strange.

## Known miss

A subtler distortion — roughly half the landmarks displaced by a small offset
partway through — scores 0.61 and is **not** reported at the default threshold.
That is a miss, not a false positive, and it is the expected shape of the
trade-off: a negative result from this provider has never meant the face is
authentic, only that this test did not find the signal. Lower `thresholds.anomaly`
to trade specificity for sensitivity.

## Sufficiency

`faceTrackContinuity`, `occlusionRobustness`, and `poseCompensationQuality` gate
sufficiency rather than feeding the anomaly score. A short, half-occluded, or
poorly tracked face cannot support a verdict in either direction, so the result
becomes `insufficient` with `confidence: null`. Face summaries and metrics still
travel so a reviewer can see why it was withheld.
