# canonical_face_model.obj

Source geometry for deriving the `mediapipe-468` region index map. It is **not**
loaded at runtime — nothing in `src/` or `desktop/` reads it. It is committed so
that the derivation of region membership is reproducible and re-checkable rather
than asserted.

## Provenance

| Field | Value |
| --- | --- |
| Origin | `https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/mediapipe/modules/face_geometry/data/canonical_face_model.obj` |
| Retrieved | 2026-08-17 |
| Size | 45,999 bytes |
| SHA-256 | `8bac80443397e113f41a8b565ea72c59390bc031d9defab289dba7bc0c54e618` |
| Upstream project | Google MediaPipe |
| Upstream licence | Apache License 2.0 — retained by the original authors |

Contents are 468 `v` lines, 468 `vt` lines, and 898 `f` lines, with no material
references, includes, or any other directive. It is inert geometry data.

## Why this file rather than the npm package

`@mediapipe/tasks-vision` publishes eight face contour constants covering 136 of
the 468 vertices. Those name the eyelid margins, brows, lips, face oval, and
irises. They do **not** name the nose, the bony orbital rim, the cheeks, or the
forehead surface — which leaves six of this layer's twelve regions, including
both rigid alignment anchors, without a published source.

Hand-writing indices for the missing six would be a fabrication risk: a wrong but
plausible-looking list measures the wrong landmarks and fails silently. This file
carries 3D positions for every vertex, so region membership can instead be
derived geometrically from anatomy — the nasal dorsum by sagittal position and
protrusion, the orbital rim by radial offset outside the palpebral contour — and
a committed script can reproduce the result.

The npm package was not added as a dependency. Its constants are transcribed into
the derivation as literal edge lists, since they are small, stable, and needed
only at derivation time.

## Coordinate frame

Established empirically from this file and cross-validated against the published
contours, whose centroids land where anatomy says they should.

| Axis | Range | Meaning |
| --- | --- | --- |
| `x` | `-7.74 .. 7.74` | Lateral. **Positive is the subject's left** — MediaPipe's `LEFT_EYE` centroid sits at `x = +3.16`. |
| `y` | `-9.40 .. 8.26` | Vertical, positive up. |
| `z` | `-2.44 .. 7.59` | Depth, positive forward. |

Landmarks confirming the frame:

- Maximum `z` is vertex 4 at `(0.00, -0.46, 7.59)` — on the midline and the most
  protruding point, the nose tip.
- Minimum `y` is vertex 152 at `(0.00, -9.40, 4.26)` — the base of the chin.
- Maximum `y` is vertex 10 at `(0.00, 8.26, 4.48)` — the top of the hairline arc.
- Eyebrow centroids sit at `y = 4.56`, above the eye centroids at `y = 2.64`.
- The lips centroid sits at `y = -4.29`, below both.

## Irises are excluded

`FACE_LANDMARKS_LEFT_IRIS` and `FACE_LANDMARKS_RIGHT_IRIS` reference indices
469-477, which do not exist in this 468-vertex model — they come from MediaPipe's
separate iris model. They are excluded on that ground and on a second, stronger
one: iris geometry is the most identifying landmark set on a face, and no region
in this taxonomy needs it.

## How the derivation is validated

Geometric thresholds could silently catch the wrong vertices, so the derivation is
checked by **bilateral symmetry**: every region the taxonomy marks `bilateral`
must contain an equal count either side of the midline. The thresholds are applied
without reference to which side a vertex is on, so a rule that caught arbitrary
vertices would almost certainly produce unequal counts. At the time this file was
committed, all twelve regions derived symmetrically, with zero skew.

Symmetry is a necessary condition, not a sufficient one. It cannot detect a rule
that is symmetrically wrong — one that consistently claims the same incorrect band
on both sides. Region counts and spatial extent still warrant review against the
anatomy before the map is trusted.
