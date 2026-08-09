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

## `region-store.js`

Human-drawn ground truth for the `findings[]` a Layer 6 model will emit. The
image-level manifest answers "is this whole image synthetic"; a region answers
"which part, and why".

The vocabulary is the runtime finding vocabulary minus `unknown_synthetic_signal`
— a model may report that it does not know, a person filing training ground truth
may not. Bounds use the house convention (normalized, top-left origin); the
conversion to YOLO's centre origin happens only at export, in `toYoloLine`.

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
