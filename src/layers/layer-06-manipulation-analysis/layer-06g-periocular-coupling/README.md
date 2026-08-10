# Layer 6G: Periocular Coupling

"Periocular" means *around the eye*. **Frontalis** is the sheet of muscle across
the forehead; **orbicularis oculi** is the ring of muscle around the eye socket.

Layer 6G tests whether brow motion carries the forehead corrugation that
frontalis makes unavoidable, and whether both eyelids blink together. It does
not decide whether a face is real.

## The physical claim

[Frontalis is the only muscle that raises the eyebrows](https://www.kenhub.com/en/library/anatomy/frontalis-muscle),
and it raises them by pulling brow skin up against the fixed anchor of the
scalp. That pull is what
[wrinkles the forehead horizontally](https://www.ncbi.nlm.nih.gov/books/NBK557752/) —
raising the brows and corrugating the forehead are the *same contraction* seen
in two places. Brows that rise above a perfectly smooth forehead are not
something the anatomy permits.

A second, mechanically independent channel: the palpebral part of orbicularis
oculi is driven bilaterally from a single brainstem command, so both eyelids
close together within a few tens of milliseconds. Independent left and right
lids are not something a face does either.

## Why a generator violates it

Face swaps
[render only the inner face region and merge it into a real frame](https://www.duckduckgoose.ai/blog/how-face-swap-deepfakes-work).
Critically, the masks used
[commonly extend only to the eyebrow region](https://ietresearch.onlinelibrary.wiley.com/doi/10.1049/ipr2.70132) —
which is why "double eyebrows" is a recognised artifact of the technique.

So the **forehead above the mask is untouched original footage** while the brows
come from the swapped face. The frontalis contraction that should link them was
never modelled, because the muscle's upper half was never regenerated. Video
swaps produced frame by frame are also documented as showing unnatural blink
behaviour, which the second channel reads.

## How this differs from 6F

They catch different attacks:

| | 6F perioral | 6G periocular |
|---|---|---|
| Muscle | Zygomaticus major | Frontalis, orbicularis oculi |
| Region pair | Mouth corner ↔ cheek | Brow ↔ forehead |
| Catches | **Lip-sync** — mouth regenerated, cheeks untouched | **Face swap** — inner face swapped, forehead untouched |

A lip-sync edit leaves the upper face alone, so 6G sees nothing. A face swap
masked at the eyebrows leaves the forehead alone, so 6G fires where 6F may not.
They share a landmark dependency and a vulnerability to filters, so they are not
fully independent — but they fail to *different* manipulations, which is the
property that matters at Layer 10.

## What is measured

Input is per-frame displacement series derived inside the renderer, normalized
by interocular distance. **No landmark coordinates, eye crops, or iris
templates cross into this layer** — periocular and iris patterns are used for
identification, so coordinate-bearing fields are not read at all.

| Quantity | Expected under genuine musculature |
| --- | --- |
| `frontalisCorrelation` | Brow elevation and forehead furrow rise together — strongly positive |
| `frontalisBestLag` | Zero. One contraction drives both |
| `foreheadVariability` | Non-zero whenever the brows raise |
| `blink.maxOffsetFrames` | Near zero — one bilateral command |
| `blink.blinkCountMismatch` | Zero — lids blink the same number of times |

Blink synchrony is measured two ways because each misses something alone:
pairing closure midpoints catches a timing offset, while comparing counts
catches a lid that skipped a blink entirely.

## The distinction that keeps this honest

**Brow lowering does not corrugate the forehead.**

Brow motion has two sources and only one of them wrinkles the forehead.
Frontalis *raises* the brows and creases the forehead horizontally. Corrugator
supercilii and the other depressors pull the brows *down and together*,
furrowing vertically between them while the horizontal lines stay flat. A frown
therefore lowers the brows above an uncreased forehead, which is entirely
normal.

The coupling is tested on the **elevation component only**. Lowering excursions
are clamped to the baseline — not dropped, so the series stays sample-aligned —
and are reported separately. Treating a frown as decoupling would flag ordinary
concentration as manipulation, and a test asserts it does not.

When the brows are not raised enough to engage frontalis, the layer **abstains**
rather than reading a smooth forehead as evidence.

## Rejection paths

Each returns `insufficient` with `confidence: null` — never a verdict.

| Condition | `result` |
| --- | --- |
| No model result supplied | `periocular_coupling_model_not_connected` |
| `observationId` or `frameFingerprint` mismatch | `periocular_coupling_analysis_binding_failed` |
| Older than 10s, or no `sampledAt` | `periocular_coupling_analysis_stale` |
| Applicable status without finite confidence | `periocular_coupling_analysis_invalid` |
| Verdict supplied without the series to verify it | `periocular_coupling_analysis_invalid` |
| Verdict contradicted by its own series | `periocular_coupling_analysis_invalid` |
| Beauty-filter envelope closed (Layer 6D) | `periocular_coupling_analysis_out_of_processing_envelope` |
| Fewer than 24 tracked frames | `insufficient_periocular_coupling_evidence` |
| Brows never raised | `insufficient_periocular_coupling_evidence` |

The provider re-derives the coupling from the supplied series and **refuses a
verdict its own series contradict**. Re-deriving metrics and then ignoring a
flat disagreement would only be pretending to verify.

Lag tolerances are stated in milliseconds and converted using the reported
frame rate, because a threshold written in frames silently means different
things at 24, 30, and 60 fps. When no frame rate is reported the record carries
`lagToleranceAssumed: true`.

## Confounders — authentic faces that genuinely decouple

- **Botulinum toxin in the forehead** is extremely common and abolishes this
  coupling outright in authentic subjects. This is the most likely false
  positive in the layer.
- **Brow lifts and other aesthetic surgery** alter the mechanics.
- **Deep static wrinkles** can register as furrow that does not vary.
- **A high hairline, a fringe, a hat, or heavy makeup** hide or distort the
  forehead measurement.
- **Facial nerve conditions** change blink symmetry authentically.

Layer 6D gates this provider at the **tightest threshold of any consumer**,
because forehead smoothing is the most common beauty-filter operation of all
and does not merely degrade the measurement — it erases the corrugation
entirely, leaving brows that rise above a permanently smooth forehead. That is
indistinguishable from the swap signature.

## Calibration status

**Uncalibrated.** The values in `THRESHOLDS` are reasoned starting points, not
validated operating points. Every record carries `thresholdsCalibrated: false`.

Calibrating requires a corpus of authentic video containing genuine brow raises
— surprise, emphasis, questioning — with the distribution of
`frontalisCorrelation` measured across it, and ideally a botulinum-treated
subset to size the largest known confounder.
