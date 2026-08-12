# Authentic-distribution model

An unsupervised model fitted on **authentic content only**. It is not a council
member, it does not produce evidence, and it never contributes to a verdict.

## What it is for

The supervised layers can only detect what their corpus contained. Outside that
distribution their confidence is not wrong so much as meaningless — they were
never asked about content like this. Nothing currently notices when that happens.

This model does. It answers one question:

> Is this input inside the distribution the supervised models were trained on?

and its output is used to make layers **abstain**, which is the generalisation of
what 6D's evaluability envelope already does by hand for 6A and 6B.

## The advisor protocol

Two phases, and the silence in phase 1 is the point.

**Phase 1 — independent.** The specialists evaluate the observation and the
advisor evaluates it, neither seeing the other. An advisor that ran first would
anchor the specialists; one that ran last with their output in hand would be
agreeing with them rather than checking them.

**Phase 2 — reconciliation.** [`reconcile.js`](reconcile.js) compares the two
views and reports where they *disagree*. It never averages them, never adjusts a
confidence, and emits no evidence of its own — it produces findings that Layer 10
records alongside the evidence.

| Finding | Situation | What it means |
|---|---|---|
| `concordant` | Both quiet, input typical | Nothing to add |
| `unscoped_silence` | Provider silent, input atypical | That silence is not evidence of absence — the provider may have found nothing, or been unable to look |
| `atypical_flag` | Provider flagged, input typical | A finding on statistically ordinary content. Deserves scrutiny |
| `shared_cause` | Both fired, driven by the same features | One observation wearing two hats. Must not be counted as two sources |
| `independent_support` | Both fired, for unrelated reasons | Genuine corroboration |

### Why the drivers matter

The advisor reports *which* features drove its distance, not just that the input
was unusual. Without that it cannot tell corroboration from a shared cause.

Measured on the verification corpus below, the shifted pipeline's distance is
60% `blockiness` and 21% `noise_ratio`. **Both are things 6E reads directly.** So
if 6E flagged there, the advisor agreeing would be the same observation twice,
and Layer 10 counting two `independenceGroup` values would overstate the case.
`reconcile.js` says so and hands back the group to merge.

6C reads none of these — it is a learned appearance model — so agreement between
6C and the advisor is real support. That is the same reason 6A and 6C are the
strongest pair in the council.

### The asymmetry

The advisor may move a claim toward **"we do not know"** — marking a silence
uninformative, or a flag unsupported — and may never move one toward
**"something is wrong."** A test asserts no finding carries a `confidence`,
`evidenceClass`, or `result`.

This is the same seat the `context` column already occupies: it speaks, it is
recorded, and it does not count toward the two columns a flag requires.

## Why it must not flag alone

A one-class model's false positives are *unusual authentic content*. 6A's own
[MODEL_DEVELOPMENT.md](../../layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/MODEL_DEVELOPMENT.md)
already says it:

> A purely one-class model is likely to treat uncommon but genuine lighting as an
> anomaly.

Against a 99.5% specificity target, a flagging one-class member would be the
worst seat in the council: it fires hardest on the authentic content that is
least common, which correlates with unusual people, unusual cameras and unusual
conditions. That is a specificity failure and a fairness failure at once.

Converting "confidently wrong" into "I don't know" costs one abstention. Letting
this model flag costs trust across every future flag.

## Why it reads capture conditions, not content

The features are compression, noise, sharpness, spectral slope, and colour
statistics — [`features.py`](training/features.py). Never semantics.

That restriction is load-bearing. Built on semantic features, a one-class model
flags unusual *subjects*. Built on capture statistics it flags unusual *cameras
and codecs* — which is the nuisance variable several supervised layers read
directly. 6E's blockiness and DCT energy *are* quantization features; 6A's noise
assumptions depend on the capture pipeline. Those are the inputs on which many
layers' baselines can be wrong simultaneously, and they are exactly what this
catches.

## Independence

It has never seen a manipulation, so it cannot inherit the labeled corpus's
generator bias. That makes it independent of every supervised layer by
construction rather than by assertion — the one member whose blind spots are
guaranteed not to be the corpus's blind spots.

## Use

```bash
python fit.py --images ./corpus/authentic --out ./runs/dist-v1
python score.py --model ./runs/dist-v1/distribution-model.json --images ./new-corpus
python score.py --model ./runs/dist-v1/distribution-model.json --images ./unlabeled --rank 20
```

numpy and Pillow only. The exported model is a mean vector, an inverse covariance
and a threshold — JSON, evaluable in plain JS like 6E's.

**The threshold comes from an abstention budget, not a detection target.** "How
much authentic content am I willing to be silent on" is a cost you choose; "how
much fake content do I catch" is a question this model is not entitled to answer.

Resolving a 1% budget needs ~100 held-out authentic images. Below that,
`budgetResolvable` is false and every consumer must treat the rate as indicative
— the same discipline as 6E's `thresholdsValidated`.

## The second use: what to label next

`--rank` orders images by distance. The most unusual are where the corpus is
thinnest, so that is where annotation time buys most. This is the only place the
model influences anything, and it does so by choosing what a human looks at —
never by producing evidence.

## Verified

Fitted on 42 synthetic "native capture" images (high-quality JPEG, camera-like
noise); scored against 60 of the same scenes pushed through a different pipeline
(denoised, downscaled 3x, recompressed at quality 22):

| Corpus | Median distance | Outside |
|---|---:|---:|
| native (training distribution) | 3.19 | 3.3% |
| shifted pipeline | 1072.39 | 100% |

Neither corpus contains a manipulation. The separation is entirely capture
pipeline, which is the claim.

## Not built yet

The JS side. Nothing yet computes these features in the renderer or feeds the
result into `providerContext` as an abstention signal. Until then this runs
offline only, as a corpus-analysis and labeling-priority tool.
