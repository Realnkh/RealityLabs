# Real-capture intake

Turns free footage of real people — public-domain film and TV first — into a
Layer 6C authentic corpus, grouped by shot and split by title.

Every measured number in this project so far came from generated source images.
[composite-boundaries](../composite-boundaries/README.md) says so directly:
colour and tone signatures "should be re-measured on real photographs before
anyone reads them as performance". This is the intake that makes that possible.

## Why film, and what it buys

**6E is the bottleneck, and it is a bottleneck about authentic data.** The first
connected model needs ~200 authentic joins in its calibration split to resolve a
99.5% specificity target; it has 124, and they are untouched regions of generated
composites — a matched control, not a representative one. Real faces have real
hairlines and jawlines under real lighting. That is the shortest path to
`thresholdsValidated: true`.

Three consumers, in the order they pay off:

| Consumer | How it takes this corpus |
|---|---|
| **6E authentic joins** | annotate `images/` in the labeling workbench |
| **[authentic-distribution](../../src/models/authentic-distribution/README.md)** | `fit.py --images ./corpus/real/images` directly |
| **[composite-boundaries](../composite-boundaries/README.md)** | `build.py --authentic ./corpus/real/images` — real seams on real photographs |

## What it never does

No manipulation, no generation, no synthesis. Every row is `authentic` with
`manipulation_type=none` and every generator field `none`; there is no code path
that emits anything else. The synthetic half of a corpus has to come from
somewhere this tool cannot reach.

## Use

```powershell
python -m pip install -r requirements.txt
```

ffmpeg is needed and is not vendored. PATH first, then the `imageio-ffmpeg`
wheel:

```powershell
winget install Gyan.FFmpeg
```

```powershell
python extract.py --sources sources.json --out ..\..\corpus\real
```

Start from [sources.example.json](sources.example.json). Single titles work too:

```powershell
python extract.py --source .\films\night-1968.mkv --title "Night of the Living Dead (1968)" --source-id archive-org-notld --license public-domain-us-no-notice --terms-snapshot .\terms\notld.txt --permitted-use training_and_evaluation --attest --out ..\..\corpus\real
```

`--permitted-use` and `--attest` are the two halves of [the rights
gate](#the-rights-gate); without both, rows collect but cannot train.

Re-running skips stills that already exist, so adding a title does not re-decode
the corpus.

```
out/
  images/          extracted stills, <sample_id>.jpg
  manifest.csv     the 25 Layer 6C columns, authentic rows only
  sources.jsonl    per-title provenance: probe, licence, permitted use,
                   attestation, timestamp
  report.json      counts, splits, warnings, limitations
```

`python selftest.py` checks the shot grouping and the rights gate. It is stdlib
plus numpy and introduces no test runner — Python here is not wired into
`npm test`, same as every other trainer in this repo.

## The sampling unit is the shot, not the frame

This is the design, and everything else follows from it.

Two frames from one shot share a camera, a lens, a lighting setup, a film stock,
a scan and a codec history. Every feature the layers here read — noise floor,
spectral slope, blockiness, quantization history — is a property of that shared
chain. So `capture_group_id` is the shot, `scene_id` is the shot, and the report
prints the shot count next to the frame count.

**Read every downstream figure against the shot count.** A corpus calling 5000
frames 5000 samples would report a confident specificity resting on maybe 300
real observations.

Which makes it matter *which* shot count. `sampleSize.shots` counts the shots
that contributed a frame, taken off `capture_group_id` in the rows themselves.
`sampleSize.shotsDetected` counts what segmentation found on the timeline, and
is always the larger of the two whenever `--max-per-title` truncated a title —
a detected shot that yielded no frame is not an observation, and counting it
would overstate independence in a report whose whole job is to stop that.
`framesPerShot` divides by the honest one, so a value below `--per-shot` is a
signal the denominator is wrong rather than a property of the footage.

Three consequences worth knowing:

- **Short shots are dropped, not merged.** Folding a two-frame flash into a
  neighbour would put two cameras inside one capture group, quietly reintroducing
  the split leakage the grouping exists to prevent.
- **Frames adjacent to a cut are never sampled.** A dissolve is two shots
  composited across the whole picture — a real composite. Filing one as authentic
  would train 6E against itself.
- **Letterbox bars are cropped.** Flat black has no noise, no high-frequency
  content and no quantization structure. Left in, the bars pull exactly the
  features 6E and the advisor read, by an amount set by the aspect ratio — so the
  corpus would teach aspect ratio instead of capture history.

## Splits are by title

A hash of the title, 70/15/15, matching `splitFor` in
[media-scan.js](../../src/training/media-scan.js). Deterministic, so the same
corpus divides identically everywhere and adding a title never reshuffles
existing rows.

By title rather than by shot because two shots of one film share actors, sets,
lenses, stock and scan. Splitting a film across train and test leaks all of them
at once, and the leak is invisible — every row looks distinct.

**This does not close person leakage.** `person_id` is blank unless asserted per
source, so an actor appearing in two films in different splits is the same face
on both sides. Title-splitting bounds the problem; it does not solve it, and the
report says so rather than implying held-out identity the corpus cannot deliver.

## Three traps

**Film is its own capture signature.** Grain, telecine, 24fps motion blur,
deliberate grading, heavy codec history. If this becomes the *whole* authentic
class against a synthetic class of modern generator output, 6C and 6D learn "film
vs digital" — and will validate beautifully while measuring nothing. Mix in
modern authentic photography before training. This is the same failure the
composite-boundaries README describes when a model learns to detect *that
script*.

**Public domain is about the work, not the people in it.** The copyright on a
1922 film expiring says nothing about the rights of anyone depicted. For an
authentic corpus of frames-as-shot this is a much smaller issue than it would be
for face swaps — which is why the authentic side is the right place to start —
but it is not nothing, and the [Layer 6C
specification](../../src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/DATASET_SPECIFICATION.md)
§3 prohibition on real-person manipulation without consent still governs anything
built *from* these frames.

**A restoration can carry a fresh copyright.** The 4K rescan of a public-domain
film is often a new work with new terms. Record where you read the terms in
`terms_snapshot`; the report warns when a source has none.

## The rights gate

Two axes, and both have to clear. They answer different questions and fail for
different reasons, so neither substitutes for the other:

| Column | Question | Default |
|---|---|---|
| `permitted_use` | What do the terms **allow**? | `unreviewed` |
| `training_permission` | Did **you** check, and record enough to prove it? | `unconfirmed` |

`permitted_use` is one of `unreviewed`, `training_and_evaluation`,
`evaluation_only`, or `prohibited`. Anything unrecognised — a typo in
`sources.json`, a value from a future vocabulary — reads as `unreviewed`, so a
malformed source can only ever narrow a grant, never widen one.

`training_permission` becomes `confirmed` only when a source is explicitly
attested, carries both a `license` and a `terms_snapshot`, **and** is
`permitted_use=training_and_evaluation`.

**Attestation cannot confirm training the licence does not permit.** Attesting is
a record that you read the terms, not a power to rewrite them. A fully attested
source under `evaluation_only` stays `unconfirmed` however carefully it was
checked — and that is a different failure from a missing `terms_snapshot`, so the
two are reported separately (`training_use_not_permitted` and
`attestation_incomplete`) and the warnings name whichever one actually blocks the
row. Telling someone to attest harder when the licence is the blocker sends them
to fix the one thing they already did.

Either way the row still collects and can be inspected; it just cannot train.

Both are set per title in `sources.json`, or with `--permitted-use` and
`--attest` for a single `--source`. `report.json` breaks the corpus down by
`permitted_use` next to its `trainable` count, because that count alone hides
which of the two axes is holding each row back.

This is the same shape as `DEFAULT_RIGHTS` in
[label-store.js](../../src/training/label-store.js) and `--source-provenance` in
[build.py](../composite-boundaries/build.py): the unverified value is always the
default, and nothing silently upgrades it.

Free to download is not free to train on. That distinction is the whole reason
the field exists.

## Nothing here is committed

Source footage and extracted frames show real, identifiable people. `.gitignore`
excludes `corpus/`, `films/`, `**/images/` and every video extension. Committed
instead: this code, `sources.jsonl`, `report.json`, and the `terms/` snapshots.

Do not redistribute the frames or publish derived crops of identifiable subjects
outside the terms you accepted — the same rule
[lighting-people](../lighting-people/README.md) sets for its subjects.

## Known limits

- `manifest.csv` is **authentic-only**, so `validate_manifest.py` fails on it
  alone — it requires both labels in every split. Merge with synthetic rows
  first. `report.json` carries `validatorReady: false` and says why.
- `person_id` is unrecorded unless asserted per source.
- No metadata or watermark audit is performed; every row is
  `provenance_signal_state=unaudited`. Spec §5 wants metadata-present and
  metadata-stripped balanced across labels, and nothing here measures that yet.
- Shot detection is a threshold on frame difference. It handles cuts well and
  slow dissolves poorly; a long cross-fade may register as one shot.
