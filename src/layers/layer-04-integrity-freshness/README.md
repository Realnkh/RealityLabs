# Layer 4: Integrity, Freshness, and Replay

Determines whether the observed content is intact, current, and bound to the
expected session.

Checks:

- Exact and perceptual digests
- Nonces and timestamps
- Duplicate and replay evidence
- Stream discontinuities
- Container and metadata inconsistencies
- Visible-link and destination mismatch

Outputs integrity, freshness, replay, and substitution evidence independently.

## The two paths produce very different evidence

**File path** — with exact bytes, the comparison is cryptographic and decisive
within its scope. Two records:

| Test | Result | Class |
|---|---|---|
| Digest vs. supplied reference | matches | `determinate_positive` → integrity **supported** |
| | differs | `determinate_negative` → integrity **disputed** |
| | no reference supplied | `insufficient` — nothing to compare against |
| Container vs. declared extension | contradicts | `determinate_negative` → **disputed** |
| | agrees | `probabilistic_negative` — see below |
| | either side unknown | `insufficient` |

**Screen path** — one record, and its ceiling is low by nature. There is no
reference asset, so nothing here can ever support an integrity claim.

## Why the screen path uses a perceptual hash

It used to compare exact SHA-256 digests of the sampled luma raster. That is the
wrong instrument for a screen: a blinking cursor, a ticking clock, or an
antialiasing difference all change the digest, so `sample_stable` rarely fired
and the stable/changed distinction carried much less information than it looked
like it did.

The comparison is now a 64-bit difference hash. The renderer computes it
(`desktop/app/frame-hash.js`, next to the pixels); the distance is compared here
via `src/shared/perceptual-hash.js`, because deciding what a distance *means* is
forensic logic and belongs in the layer. The exact digest is still recorded in
`details.exactDigestChanged`.

Results: `baseline_established` and `perceptual_hash_unavailable` are
`insufficient` — the test could not run. `no_change_between_samples`,
`minor_variation_between_samples`, and `content_changed_between_samples` are
`probabilistic_negative` — the test ran and found no sign of substitution.

That distinction is the point. It is the first place on the screen path where
"could not test" and "tested, found nothing" are different states.

## Agreement is never promoted

A matching extension, and a stable frame, are both `probabilistic_negative` and
never `determinate_positive`. Promoting them would let "a `.jpg` really is a
JPEG" or "the screen did not change" carry integrity to `supported`, which is
what invariant 2 forbids. A contradiction is decisive; agreement is nearly
worthless. The asymmetry is deliberate.

## Recurrence is recorded, not promoted

A frame that reappears after the content moved on is the model's replay
indicator — but only when the source is known to be live media. On a general
desktop observation it is overwhelmingly ordinary: switching windows and back, a
looping video, a UI returning to the same state. This layer cannot establish that
the source is live, so recurrence lands in `details.recurrenceDetected` with a
limitation, and never raises suspicion. Promoting it would make the product a
false-positive machine on the most common desktop behaviour there is.

