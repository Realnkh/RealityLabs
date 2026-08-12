# Layer 6D training: processing profile

Learns which processing signature was applied to a homogeneous region, from the
`regions.csv` written by [`datasets/composite-boundaries`](../../../../../datasets/composite-boundaries/README.md).

## Why this layer first among the remaining ones

6D's own evidence record is the smaller half of its job. It also supplies the
**evaluability envelope** that makes 6A, 6B, 6F and 6G abstain when processing
has made their measurements unreadable — and those thresholds in
[`model-result.js`](../model-result.js) are declared placeholders today, never
calibrated against a labelled filter corpus. This is the pipeline that can
replace them with measured numbers, so it has leverage over four other layers.

## The independence constraint, and how it is enforced

6D and 6E are handed the same generated images. They stay independent because
they ask different questions, and the feature families make that structural:

| | Question | Features | Blind to |
|---|---|---|---|
| **6E** | Do the two sides of this join disagree? | dispersion, two-means separation, spatial coherence | a uniformly processed image |
| **6D** | What was done to this region? | absolute levels on one homogeneous patch | a seam |

A globally graded photograph lights up 6D and leaves 6E silent. A perfectly
matched splice lights up 6E and leaves 6D silent.

**No feature in `features.py` may be a dispersion statistic.** That is the
invariant, and it is easy to break by adding "just one" variance feature.

The boxes differ too: 6D trains on an *interior* box fully inside the processed
region, 6E on a *seam* box straddling the edge. Handing both the same box would
have them answer the same question from the same pixels.

## Run

```bash
python train.py --regions ./corpus/boundaries/regions.csv --images ./corpus/boundaries/images --out ./runs/v1
```

numpy and Pillow. Splits are grouped by image.

One-vs-rest rather than softmax: real processing stacks — a beauty filter smooths
*and* grades *and* recompresses — and a softmax would force the signatures to
compete for one unit of probability. The generated corpus applies one at a time,
but the model should not be built around a limitation of the corpus.

## Measured

605 regions from 60 unmodified + 360 composite images, grouped split:

| Signature | Recall | Held out |
|---|---:|---:|
| `sharpening_halos` | 1.000 | 4 |
| `local_smoothing` | 0.900 | 10 |
| `none` | **0.808** | 104 |
| `recompression` | 0.800 | 5 |
| `tone_mapping` | 0.571 | 7 |
| `color_grading` | 0.429 | 7 |
| `geometric_warp` | 0.200 | 5 |
| `overlay_composite` | 0.200 | 10 |

### What the real/fake split changed

On the earlier corpus — where every image was a composite and `none` regions were
untouched *areas of manipulated pictures* — `none` scored 0.978. Adding genuinely
unmodified images dropped it to **0.808**.

The model had not learned "unprocessed". It had learned the encode signature that
untouched regions of composites happen to carry. Real clean images have a
different one, and it misfires on them.

Nothing about the model got worse. The measurement got honest.

### Reading these honestly

**`none` at 0.808 is the number that matters and it is nowhere near good enough.**
Naming a signature on an unprocessed region makes four other layers abstain for
no reason. At 19%, the envelope would silence 6A/6B/6F/6G on nearly one clean
region in five. This model must not be connected to the envelope in this state.

Corpus volume is a real factor — at a third of the earlier corpus size,
`color_grading`, `geometric_warp` and `overlay_composite` all scored 0.000 and
every class improved with more data — but volume alone will not fix `none`. That
needs clean images from *varied* capture pipelines, which is the same corpus the
distribution advisor needs.

**`color_grading` and `tone_mapping` are handicapped by the source corpus.** These
were fitted on generated noise images, which have no natural colour or luma
statistics — "channel balance shifted off neutral" means little when the base is
already arbitrary. Expect both to improve substantially on real photographs.

**`overlay_composite` may not belong to 6D at all.** A region spliced from another
image looks like an ordinary region unless the two captures differ; the evidence
that something was composited lives at the *seam*, which is 6E's measurement. A
low number here is close to the correct answer.

## Browser deployment target

6D is the second Chrome provider after the 6E vertical slice. Its intended
runtime artifact is a compact JSON estimator evaluated in the offscreen worker,
so it should not require ONNX Runtime or neural-model compression. It still needs
the artifact manifest, digest, calibration identity, browser parity tests, and
performance report required by
[`CHROME_EXTENSION_TARGET.md`](../../../../../CHROME_EXTENSION_TARGET.md).

Small does not mean releasable: the current model cannot control the evaluability
envelope until its clean-region behavior and consumer thresholds are calibrated
on varied authentic capture pipelines.

## Not done

- **The envelope thresholds are untouched.** `envelopeCalibrated: false` is
  written into every model. Setting `CONSUMER_ENVELOPES` from measured numbers is
  the point of this pipeline and has not been done — it needs a real filter
  corpus, not generated approximations.
- No calibration step, so the one-vs-rest probabilities are not calibrated
  confidences and must not be handed to Layer 10 as such.
- No export to a runtime artifact.
