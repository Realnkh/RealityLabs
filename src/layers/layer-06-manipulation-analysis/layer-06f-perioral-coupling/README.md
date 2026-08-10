# Layer 6F: Perioral Coupling

"Perioral" means *around the mouth*.

Layer 6F tests whether mouth motion is accompanied by the cheek motion that
facial musculature makes unavoidable. It does not decide whether a face is real.

## The physical claim

The face is skin over muscle over bone, not a set of independent surfaces.

[**Zygomaticus major**](https://www.kenhub.com/en/library/anatomy/zygomaticus-major-muscle)
originates on the zygomatic bone — the cheekbone — and inserts into the
**modiolus**, the dense knot of muscle fibres at the corner of the mouth where
several facial muscles converge. When it contracts to raise a mouth corner, it
necessarily displaces the cheek tissue along its length and
[deepens the nasolabial fold](https://cyvigor.com/article/what-muscle-causes-nasolabial-folds),
the crease running from the side of the nose to the mouth corner. At the
modiolus it also integrates with risorius, transmitting force into lateral
cheek retraction.

Raising a mouth corner while the cheek stays still is not something a face can
do. That is the constraint this layer measures.

## Why a generator violates it

Lip-sync tools regenerate the mouth and composite it back onto the original
footage. Wav2Lip, the most widely used, generates a bounding box around the
**lower half of the face** and blends the new pixels at the boundary, producing
video that is
[identical to the source everywhere except the mouth](https://www.duckduckgoose.ai/blog/how-lip-sync-deepfakes-work).
The published difficulty of detecting these manipulations rests on exactly that
property: only the mouth changes.

So the cheeks are untouched source pixels. They carry whatever the original
speaker's face was doing, which has no reason to match a mouth now driven by
different audio. The muscle that should link them was never modelled, because
the region containing it was never regenerated.

This matters because a lip-sync manipulation with a cloned voice passes most
other tests in this pipeline — lighting is untouched, identity is genuine,
landmark topology is largely intact, and audio-video sync matches *by
construction*, since matching the fake audio is the point.

## What is measured

Input is a set of per-frame displacement series derived inside the renderer,
each normalized by interocular distance so it is scale-invariant. **No landmark
coordinates cross into this layer** — they are biometric, and the normalizer
drops any coordinate-bearing field rather than clamping it.

| Quantity | Expected under genuine musculature |
| --- | --- |
| `zygomaticCorrelation` | Corner elevation and cheek elevation rise and fall together — strongly positive |
| `nasolabialCorrelation` | Fold deepens as corners rise — strongly positive |
| `zygomaticBestLag` | Zero. One contraction drives both, so there is nothing to delay |
| `cheekVariability` | Non-zero whenever the corners move |

A cheek that is completely static while the corners move is the strongest
signature, and it is reported distinctly: a constant series has no direction to
agree with, so correlation returns `null` rather than `0`.

## The distinction that keeps this honest

**Mouth opening is not mouth-corner elevation.**

Opening the jaw for a vowel is driven by the mandible and its depressors. It
does not require zygomaticus and therefore does **not** require cheek
displacement. Someone speaking in a flat tone opens and closes their mouth
constantly with nearly still cheeks, and that is entirely normal.

Every measurement here keys on corner elevation and lateral retraction, never
on opening. `mouthOpening` is recorded for context only, so a reviewer can
confirm the subject was speaking rather than still. Confusing the two would
make this layer fire on ordinary calm speech — the failure mode that would
destroy its specificity — and a test asserts it does not.

When the corners barely move, there is no zygomaticus activity to test and the
layer **abstains** rather than reading a still cheek as evidence.

## Rejection paths

Each returns `insufficient` with `confidence: null` — never a verdict.

| Condition | `result` |
| --- | --- |
| No model result supplied | `perioral_coupling_model_not_connected` |
| `observationId` or `frameFingerprint` mismatch | `perioral_coupling_analysis_binding_failed` |
| Older than 10s, or carrying no `sampledAt` | `perioral_coupling_analysis_stale` |
| Applicable status without finite confidence | `perioral_coupling_analysis_invalid` |
| Verdict supplied without the series needed to verify it | `perioral_coupling_analysis_invalid` |
| Beauty-filter envelope closed (Layer 6D) | `perioral_coupling_analysis_out_of_processing_envelope` |
| Fewer than 24 tracked frames | `insufficient_perioral_coupling_evidence` |
| Corners barely moved | `insufficient_perioral_coupling_evidence` |

The provider **re-derives the coupling from the supplied series** rather than
trusting the worker's reported metrics. A provider that accepts a model's
self-assessment cannot detect a broken or hostile worker.

## Confounders — authentic faces that genuinely decouple

These are real, and they are why a positive result is probabilistic evidence
rather than a finding:

- **Botulinum toxin** in the mid-face reduces zygomaticus excursion directly.
- **Facial nerve conditions** — Bell's palsy, post-surgical weakness — reduce or
  asymmetrically alter coupling.
- **Dermal fillers** change how cheek tissue transmits displacement.
- **Restrained, tired, or deliberately deadpan expression** produces small
  excursions that sit near the abstain floor.
- **Beauty filters** reshape cheeks and mouth corners independently of muscle,
  which is why Layer 6D's envelope gates this provider at a tighter threshold
  than it gates facial mapping.

A decoupling result indicates **region-limited editing**, not synthesis. Real
footage that was re-edited can show it.

## Calibration status

**Uncalibrated.** The thresholds in `THRESHOLDS` are reasoned starting points,
not validated operating points — no corpus of authentic expressive speech has
been measured. Every emitted record carries `thresholdsCalibrated: false` and
says so in its limitations.

Calibrating requires a corpus of authentic video containing genuine smiles and
expressive speech, with the distribution of `zygomaticCorrelation` measured
across it. Until then this layer should be read as a mechanism that works on
constructed series, not as an operating detector.

## Relationship to neighbouring providers

- **6B facial mapping** measures whether landmark geometry is *self-consistent*
  over time. 6F measures whether two regions move together as muscle requires.
  A lip-sync edit can keep each region internally consistent while breaking the
  relationship between them.
- **6E composite boundary** looks for the seam. 6F looks for the missing
  physiology behind it. They fail independently: a perfectly blended seam still
  cannot invent zygomaticus.
- **6D processing profile** supplies the envelope that suppresses this test when
  a filter is reshaping the same geometry.
