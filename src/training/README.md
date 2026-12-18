# Training data tooling

Support code for the labeling workbench in `desktop/lab`. It curates a Layer 6C
training corpus from files that already exist on disk.

This is **not** part of the observation pipeline. The pipeline observes a live
screen and retains nothing. This tooling records decisions *about files* — it
never copies, rewrites, or transmits media, and the only things it writes are a
manifest CSV and a session JSON that the user names in a save dialog.

## `media-scan.js`

Pure functions of the relative path, so the same folder always produces the same
sample ids, the same interleaved order, and the same split on every machine.

- `buildCorpus(entries)` — filters to still images, assigns ids and splits, and
  shuffles with a seeded Fisher-Yates so synthetic and authentic samples arrive
  interleaved. A person labeling a folder-ordered corpus rides streaks of one
  class; interleaving removes that cue.
- `inferGroundTruth(path)` — reads folder conventions (`authentic/`,
  `synthetic/`, `ai-generated/`, …) by whole token, so `training/` never reads as
  a label. This scores **the person**, never the model. Layer 6C must learn from
  pixels; see invariant 6 in `CLAUDE.md`.
- `splitFor(captureGroupId)` — a stable 70/15/15 hash split keyed on the capture
  group, so once real grouping exists every derivative of an original lands in
  one partition.

## `label-store.js`

Session state, scoring, and manifest export against the 23 columns in
[DATASET_SPECIFICATION.md](../layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/DATASET_SPECIFICATION.md).

- `summarize()` — coverage plus, where ground truth exists, a confusion matrix
  and per-class recall for the person labeling.
- `manifestRows()` / `toCsv()` — only `authentic` and `synthetic` rows export;
  `unsure` and `skip` are recorded and excluded.
- `exportWarnings()` — reports what the manifest cannot yet satisfy instead of
  papering over it.

### The rights gate is a default, not a prompt

Every row exports as `training_permission=unconfirmed` until the user attests in
the workbench. `validate_manifest.py` excludes unconfirmed rows, so an unattested
corpus cannot silently become a training set. Public availability is not a
training right.

### Two axes: what the terms permit, and whether a human attested

`permitted_use` records what the source's terms allow — `unreviewed`,
`training_and_evaluation`, `evaluation_only`, or `prohibited`.
`training_permission` records whether a person signed off. They answer different
questions and do not collapse: the first is answerable by reading the licence,
the second only by that person.

`normalizeRights()` enforces the direction. Attesting cannot raise a row above
what the terms permit, so anything short of `training_and_evaluation` returns
`training_permission=unconfirmed` regardless of the checkbox. Catching it later
in `validate_manifest.py` would be too late — by then the corpus is assembled
and the manifest reads as attested.

`evaluation_only` exists because good public corpora are routinely released
under exactly that condition, and `DATASET_SPECIFICATION.md` section 7 wants a
separately reviewed release set. Recording such a corpus as `unreviewed` would
discard a usable release set; recording it as permitted would breach the terms.
Determinations made so far live in
`src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/training/terms/`.

## `region-store.js`

Human-drawn ground truth for the `findings[]` a Layer 6 model will emit. The
image-level manifest answers "is this whole image synthetic"; a region answers
"which part, and why".

The vocabulary is the runtime finding vocabulary minus `unknown_synthetic_signal`
— a model may report that it does not know, a person filing training ground truth
may not. Bounds use the house convention (normalized, top-left origin); the
conversion to YOLO's centre origin happens only at export, in `toYoloLine`.

### Two axes, two exports, two models

A region carries *what was done* (`manipulation_type`) and, optionally, *where
the join is* (`boundary_kind`). They are recorded together and exported apart:

| Axis | Vocabulary | Export | Consumer |
|---|---|---|---|
| `manipulation_type` | `face_swap`, `inpainting`, … | `labels/*.txt` + `data.yaml` | 6C detector |
| `boundary_kind` + `boundary_signals` | `hairline`, `jawline`, `subject_background`, … | `boundaries.csv` | 6E composite boundary |

One drawn box can feed both. That is the whole point — annotation time is the
scarce resource, so a single pass should supply every provider it legitimately
can.

**A join location never becomes a detection class.** Folding `hairline` into the
YOLO class list would put "where" and "what" in one head, and 6C and 6E would
then fail together — one voice at Layer 10, not two. A test asserts no boundary
kind appears in `DETECTION_CLASSES`. Sharing a corpus is free; sharing a model
costs a vote.

`boundary_kind` defaults to **null**, never to a kind. Most regions are not join
annotations, and a guessed seam becomes ground truth a model trains on — the
same reasoning behind an abstaining layer reporting `anomaly: null` rather
than `0`.

**Authentic joins are exported, not discarded.** 6E asks whether both sides of a
join behave like one capture, so an intact hairline is a positive example of
continuity rather than a rejected negative. It exports with
`continuity=continuous` and no signals, because an authentic join showing a
"blend seam" is a contradiction. `boundaryExportWarnings()` says so out loud
when a corpus has seams and no clean joins: trained on those alone, 6E learns
what a seam looks like and never what an intact hairline looks like.

The vocabulary is declared locally rather than imported from 6E — `src/training`
is not part of the observation pipeline and must not depend on a layer. A test
asserts it stays a subset of 6E's runtime `BOUNDARY_TYPES` and `FINDING_TYPES`,
so drift fails loudly instead of silently. As with `unknown_synthetic_signal`,
the annotatable vocabulary drops `unknown_boundary` and
`unknown_boundary_signal`: a model may report that it cannot place a join, a
person filing ground truth may not.

### Basis is the gate, mirroring `training_permission`

Every region records a `basis`:

- `known` — the annotator generated the image or holds the original;
- `inferred` — the annotator looked at it and formed a judgement.

It defaults to `inferred` and **only `known` regions reach the YOLO export**.
Training a detector on inferred boxes teaches it human intuition rather than
generation artifacts, and the resulting validation score would look fine while
the model generalized to nothing. `regionExportWarnings()` reports how many
regions the gate excluded rather than silently dropping them.

The two are not averaged, and a confidence rating is kept separately: how sure
someone is and how they know are different facts.

### Known limits of an exported manifest

The exporter surfaces these as warnings; they need a human pass before the
manifest is fit for training:

- `capture_group_id` defaults to `sample_id`. A folder scan cannot know which
  files are crops, frames, or recompressions of the same original, so split
  leakage is not yet controlled.
- `generator_family` is one value for the whole corpus. Until per-sample
  generator identity is recorded, validation and test are not held-out-generator
  evaluations.
- `person_id`, `scene_id`, and `prompt_id` are blank, so those identifiers are
  not held out either.

Run `training/validate_manifest.py` on the export before using it.
