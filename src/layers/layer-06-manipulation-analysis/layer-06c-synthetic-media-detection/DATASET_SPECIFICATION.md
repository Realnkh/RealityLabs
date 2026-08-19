# Layer 6C Dataset Specification

This specification defines the collection boundary for the first image-based
Layer 6C model. Do not collect a large corpus until every intended source has a
documented right to be used for ML training.

## 1. First model scope

The first model should analyze still images and individual video frames. It may
learn these labels:

- `authentic`
- `fully_synthetic`
- `face_swap`
- `face_reenactment`
- `inpainting`
- `generative_edit`
- `synthetic_background`

Temporal video and audio detection require separate datasets and evaluation
protocols. They should be added as later providers rather than silently mixed
into the image baseline.

## 2. Required source balance

The dataset needs both genuine and synthetic media. Genuine examples must cover
the same subject matter, resolutions, formats, and delivery channels as the
synthetic examples. Include hard genuine negatives such as:

- ordinary photo editing, beauty filters, denoising, and HDR;
- CGI, animation, game footage, and virtual production;
- screenshots, screen recaptures, social-media recompression, and memes;
- unusual lighting, lenses, motion blur, and low-quality cameras.

Synthetic examples should cover multiple unrelated generator families and
multiple manipulation types. No single provider, benchmark, codec, resolution,
or watermark state should dominate a label.

## 3. Rights gate

Every row must name the source and record:

- the license or agreement;
- a stable terms snapshot or document reference;
- `permitted_use`, what the terms allow;
- `training_permission=confirmed`, that a human has attested.

The last two are separate axes and must not be collapsed. `permitted_use` is a
fact about the license, answerable by reading it. `training_permission` is a
fact about a person, answerable only by that person. Both must clear before a
row trains.

`permitted_use` is one of:

| Value | Meaning |
|---|---|
| `unreviewed` | Nobody has read the terms. The default. |
| `training_and_evaluation` | The terms permit both. |
| `evaluation_only` | The terms permit evaluation and withhold training. |
| `prohibited` | The terms do not cover this project at all. |

`evaluation_only` exists because good public corpora are routinely released
under exactly that condition, and section 7 wants a separately reviewed release
set. Filing such a corpus as `unreviewed` discards a usable release set; filing
it as permitted breaches the terms.

Attestation cannot raise a row above what `permitted_use` records. This rule
governs every corpus in the project, not only 6C's, so it is enforced at each
place a `training_permission=confirmed` can be minted, and re-checked at
every place one is consumed — five gates, one rule:

| Gate | Where |
|---|---|
| Labeling workbench | `normalizeRights` in `src/training/label-store.js` |
| Real-capture intake | `resolve_rights` in `datasets/real-capture/manifest.py` |
| Lighting-people intake | `resolveRights` in `datasets/lighting-people/rights.js` |
| Validators | `validate_manifest.py` under 6A and 6C |
| Dataset loaders | `dataset.py` under 6A and 6C, the last code before a model reads pixels |

Each forces `training_permission=unconfirmed` for anything short of
`training_and_evaluation`, and each names the actual blocker rather than telling
you to attest harder. They restate the rule rather than sharing an
implementation: four are Python, two are JavaScript, they run against different
manifest shapes, and the shared thing is this specification. A gate that only
checked at validation time would be too late — by then the corpus is assembled
and the manifest already reads as attested.

If permission is unclear, keep `permitted_use=unreviewed` and the row stays out
of all training and evaluation runs. Public availability does not itself grant
ML training rights. Do not collect real-person face swaps or reenactments
without the required consent and permitted dataset terms.

Determinations already recorded live in `training/terms/`. Three are refusals,
which is the normal outcome and is worth keeping: FaceForensics++ and anything
derived from it is non-commercial-research only, and Deepfake-Eval-2024 is
`evaluation_only` under a gated access agreement nobody has accepted yet.

## 4. Split before deriving media

Assign originals to `train`, `validation`, or `test` before making crops,
frames, recompressions, screenshots, or other variants. All derivatives of one
original must share a `capture_group_id` and remain in one split.

The following identifiers must not cross splits:

- `source_media_id`
- `capture_group_id`
- `prompt_id`
- `person_id`
- `scene_id`

For synthetic rows, `generator_family` and the pair `generator_provider` plus
`generator_model_version` must also remain in exactly one split. This makes the
validation and test partitions true held-out-generator evaluations. Record both
the stable model family and the exact model version where the source exposes
one.

## 5. Shortcut controls

Keep provenance information for auditing, but do not pass it into the visual
model. In particular:

- strip metadata only in derived copies, never the archival original;
- balance metadata-present and metadata-stripped samples across labels;
- balance visible/invisible watermark states where permitted;
- apply equivalent resizing, compression, screenshot, blur, and crop pipelines
  to genuine and synthetic samples;
- do not encode the label in paths or file names presented to the model;
- preserve lossless or original-quality media before laundering transforms.

If a provenance marker alone identifies a generator, evaluate it in Layer 3,
not as evidence that Layer 6C learned visual forensic artifacts.

## 6. Manifest

Start from `training/manifest.example.csv`. Required columns are:

| Column | Meaning |
|---|---|
| `media_path` | Original or derived sample path |
| `sample_id` | Unique row identifier |
| `label` | `authentic` or `synthetic` |
| `manipulation_type` | Detailed class or `none` |
| `split` | `train`, `validation`, or `test` |
| `source_id` | Dataset, collection, or generation run |
| `source_media_id` | Stable original-media identifier |
| `capture_group_id` | Original plus all derived forms |
| `derived_from_id` | Parent sample or blank for an original |
| `person_id` | Pseudonymous identity group or blank |
| `scene_id` | Stable scene group or blank |
| `prompt_id` | Stable prompt group or blank |
| `generator_provider` | Exact provider or `none` |
| `generator_family` | Stable model family or `none` |
| `generator_model_version` | Exact model/version or `none` |
| `generation_date` | ISO date or blank for authentic media |
| `original_format` | Original encoded format |
| `width` / `height` | Stored media dimensions |
| `license` | License or agreement identifier |
| `terms_snapshot` | Stable local or published terms reference |
| `permitted_use` | What the terms allow (see section 3) |
| `training_permission` | `confirmed` or `unconfirmed` |
| `provenance_signal_state` | Metadata/watermark audit state |
| `transformation_history` | Ordered, versioned transformations |

Run:

```powershell
python training\validate_manifest.py `
  --manifest C:\path\to\synthetic-media-manifest.csv
```

The validator fails on missing files, unconfirmed rights, inconsistent labels,
duplicate IDs, invalid dimensions, or split leakage.

Once a small, rights-cleared pilot manifest passes validation, follow
`training/README.md` to smoke-test the baseline, fit calibration on the
generator-family-held-out validation split, evaluate the frozen checkpoint on
test, and export ONNX. Do not use test results to repeatedly tune the model.

## 7. Release evaluation

Do not select a production threshold from accuracy alone. Record at minimum:

- ROC-AUC and precision-recall AUC;
- false-positive rate at the proposed warning threshold;
- true-positive rate for each held-out generator and manipulation type;
- expected calibration error and reliability plots;
- abstention and out-of-distribution rates;
- results by compression, resolution, screenshot state, and content category;
- worst-group results for consented demographic and capture-condition slices.

Evaluate a frozen model on a separately reviewed release set. A smoke-test
checkpoint trained on the initial manifest must not drive user-facing warnings.
