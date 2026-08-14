"""Manifest rows, the rights gate, and the warnings this corpus has to carry.

The columns are Layer 6C's from `DATASET_SPECIFICATION.md` §6, plus
`permitted_use` — so what this writes merges with a workbench export and passes
through the same `validate_manifest.py` without a translation step.

`permitted_use` is the one addition, and it is additive in both directions:
`validate_manifest.py` checks that its required columns are *present*, not that
no others are, so carrying it breaks nothing that reads the §6 set. §6 itself
records only whether training permission was attested, which cannot express a
licence that permits evaluation and forbids training — the case this column
exists for.
"""

from __future__ import annotations

import hashlib
from collections import Counter

MANIFEST_COLUMNS = (
    "media_path",
    "sample_id",
    "label",
    "manipulation_type",
    "split",
    "source_id",
    "source_media_id",
    "capture_group_id",
    "derived_from_id",
    "person_id",
    "scene_id",
    "prompt_id",
    "generator_provider",
    "generator_family",
    "generator_model_version",
    "generation_date",
    "original_format",
    "width",
    "height",
    "license",
    "terms_snapshot",
    "permitted_use",
    "training_permission",
    "provenance_signal_state",
    "transformation_history",
)

# What the licence permits, on its own axis. `training_permission` records
# whether *you* attested; this records what the terms *allow*, and the two fail
# for different reasons. Collapsing them loses the distinction between "nobody
# has checked yet" and "checked, and the answer was no" — the same reason the
# evidence contract keeps `insufficient` apart from a negative result.
#
# `unreviewed` is the default and the honest answer for most sources. It sits
# first because an unread licence is not a permissive one.
PERMITTED_USE = (
    "unreviewed",
    "training_and_evaluation",
    "evaluation_only",
    "prohibited",
)
TRAINABLE_PERMITTED_USE = "training_and_evaluation"

# 70/15/15, matching `splitFor` in src/training/media-scan.js so a corpus built
# here and a corpus labeled in the workbench divide the same way.
SPLIT_WEIGHTS = (("train", 70), ("validation", 15), ("test", 15))


def stable_split(key):
    """Deterministic split assignment from a stable hash of the key.

    Keyed on the **title**, not the shot. Two shots of one film share actors, sets,
    lenses, stock and scan; splitting a film across train and test leaks all of
    them at once, and the leak is invisible because every row looks distinct.

    Deterministic so the same corpus divides identically on every machine, and so
    re-running intake after adding a film never reshuffles the existing rows into
    different splits.
    """
    digest = hashlib.sha1(str(key).encode("utf-8")).digest()
    position = int.from_bytes(digest[:4], "big") % 100
    cursor = 0
    for name, weight in SPLIT_WEIGHTS:
        cursor += weight
        if position < cursor:
            return name
    return SPLIT_WEIGHTS[-1][0]


def normalize_permitted_use(value):
    """Anything unrecognised becomes `unreviewed`.

    A typo must never read as a wider grant than the terms give. Falling back to
    the most restrictive value means the failure mode of a malformed sources.json
    is a row that cannot train, not a row that trains without permission.
    """
    candidate = str(value or "").strip().lower()
    return candidate if candidate in PERMITTED_USE else "unreviewed"


def resolve_rights(source):
    """Apply the rights gate, which has two axes that fail independently.

    `training_permission=confirmed` requires an explicit attestation *and* the two
    facts that make the attestation checkable: which license, and a stable
    reference to the terms it came from. An attestation without them is a claim
    with nothing behind it, so it degrades to unconfirmed rather than being
    rejected — the row still collects, it just cannot train.

    It also requires `permitted_use=training_and_evaluation`. **Attestation
    cannot confirm training the licence does not permit**: attesting is a record
    that you read the terms, not a power to widen them. A source that is fully
    attested under `evaluation_only` stays unconfirmed no matter how carefully it
    was checked, and that is a different failure from a missing terms snapshot —
    so the two are reported separately and never as one flag.

    This mirrors `DEFAULT_RIGHTS` in src/training/label-store.js and
    `--source-provenance` in datasets/composite-boundaries/build.py: the
    unverified value is always the default, and nothing silently upgrades it.
    """
    license_name = (source.get("license") or "").strip()
    terms = (source.get("terms_snapshot") or "").strip()
    attested = bool(source.get("attested"))
    permitted_use = normalize_permitted_use(source.get("permitted_use"))

    attestation_complete = bool(attested and license_name and terms)
    permits_training = permitted_use == TRAINABLE_PERMITTED_USE
    permission = (
        "confirmed" if (attestation_complete and permits_training) else "unconfirmed"
    )

    return {
        "license": license_name or "unspecified",
        "terms_snapshot": terms,
        "permitted_use": permitted_use,
        "training_permission": permission,
        # You attested but did not leave enough behind to check it.
        "attestation_incomplete": attested and not attestation_complete,
        # You left everything needed to check it, and the answer was no. More
        # attestation cannot fix this one; a different source can.
        "training_use_not_permitted": attestation_complete and not permits_training,
    }


def manifest_row(*, sample, source, rights):
    """One authentic row.

    Every generator field is `none` and `manipulation_type` is `none`, because a
    frame lifted from a film is authentic by construction — this tool has no
    manipulation step and must never be the thing that labels something synthetic.
    """
    return {
        "media_path": sample["media_path"],
        "sample_id": sample["sample_id"],
        "label": "authentic",
        "manipulation_type": "none",
        "split": sample["split"],
        "source_id": source["source_id"],
        "source_media_id": sample["source_media_id"],
        "capture_group_id": sample["capture_group_id"],
        "derived_from_id": "",
        "person_id": sample.get("person_id", ""),
        # A shot is the honest scene group: one set, one lighting setup, one
        # camera position, held for its duration.
        "scene_id": sample["capture_group_id"],
        "prompt_id": "",
        "generator_provider": "none",
        "generator_family": "none",
        "generator_model_version": "none",
        "generation_date": "",
        "original_format": sample["original_format"],
        "width": sample["width"],
        "height": sample["height"],
        "license": rights["license"],
        "terms_snapshot": rights["terms_snapshot"],
        "permitted_use": rights["permitted_use"],
        "training_permission": rights["training_permission"],
        # Nothing here inspects metadata or watermarks, and claiming otherwise
        # would satisfy the spec's shortcut-control audit without performing it.
        "provenance_signal_state": "unaudited",
        "transformation_history": sample["transformation_history"],
    }


def sampled_shot_count(rows):
    """Shots actually represented in the corpus, which is the sample size.

    Counted off the rows rather than off segmentation, because a detected shot
    that contributed no frame is not an observation. `--max-per-title` truncates
    a title mid-list, so the two numbers diverge by however much it cut — and
    they diverge in the direction that flatters the corpus.
    """
    return len({row["capture_group_id"] for row in rows})


def corpus_warnings(rows, sources, shot_count, detected_shots=None):
    """What this corpus cannot yet support, stated rather than fixed.

    Every item needs a human decision or a second source of media. Reporting them
    is the same discipline as `exportWarnings` in the label store: a corpus that
    hides its limits produces a model whose evaluation is a fiction.

    `shot_count` must be the number of shots that contributed a frame — see
    `sampled_shot_count`. `detected_shots` is optional and is only used to say
    how many were found and then dropped.
    """
    warnings = []
    if not rows:
        return ["No frames were extracted."]

    unconfirmed = [row for row in rows if row["training_permission"] != "confirmed"]
    if unconfirmed:
        warnings.append(
            f"{len(unconfirmed)} of {len(rows)} rows are training_permission="
            "unconfirmed, so validate_manifest.py will reject them."
        )

    # Then name the axis that actually blocks each row, permitted_use first.
    # Telling someone to attest a source whose licence forbids training sends
    # them to fix the one thing that is not broken, so attestation is the last
    # rung and is only reported for rows a licence would otherwise let through.
    unreviewed = [row for row in rows if row["permitted_use"] == "unreviewed"]
    if unreviewed:
        warnings.append(
            f"{len(unreviewed)} of {len(rows)} rows are permitted_use=unreviewed: "
            "nobody has recorded what the terms allow, and an unread licence is "
            "not a permissive one. Public domain is a claim about the work's "
            "copyright, not a record of what you may train on."
        )

    restricted = [
        row
        for row in rows
        if row["permitted_use"] in ("evaluation_only", "prohibited")
    ]
    if restricted:
        detail = ", ".join(
            f"{value}={count}"
            for value, count in sorted(
                Counter(row["permitted_use"] for row in restricted).items()
            )
        )
        warnings.append(
            f"{len(restricted)} of {len(rows)} rows carry a licence that does not "
            f"permit training ({detail}). Attesting cannot widen a licence, so no "
            "amount of checking makes these trainable — they collect, and they "
            "hold at whatever the terms do allow."
        )

    unattested = [
        row
        for row in rows
        if row["permitted_use"] == TRAINABLE_PERMITTED_USE
        and row["training_permission"] != "confirmed"
    ]
    if unattested:
        warnings.append(
            f"{len(unattested)} of {len(rows)} rows name terms that permit "
            "training but carry no complete attestation — attest per source, with "
            "both a license and a terms_snapshot, once you have checked it."
        )

    if all(not row["person_id"] for row in rows):
        warnings.append(
            "person_id is blank on every row, so the validator cannot enforce "
            "§4 person isolation. Splitting by title bounds the leak but does not "
            "close it: an actor appearing in two films in different splits is "
            "still the same face on both sides."
        )

    titles = {row["source_media_id"] for row in rows}
    if len(titles) < 3:
        warnings.append(
            f"Only {len(titles)} source title(s). Splits are assigned by title, "
            "so fewer than three cannot fill train, validation and test."
        )

    splits = {row["split"] for row in rows}
    missing = {"train", "validation", "test"} - splits
    if missing:
        warnings.append(
            f"No rows landed in {sorted(missing)}. Add more titles — the split is "
            "a hash of the title, so it evens out with count, not with retries."
        )

    warnings.append(
        f"{len(rows)} frames come from {shot_count} shots. The independent-sample "
        "count is the shot count: frames from one shot share a camera, a stock, a "
        "scan and a codec. Read any specificity or calibration figure against "
        f"{shot_count}, not {len(rows)}."
    )

    # Named separately because the gap runs the wrong way. A detected shot that
    # was truncated away contributed nothing, so counting detections as sample
    # size overstates independence — the one direction this report must never
    # err in, given the warning directly above tells a reader to divide by it.
    if detected_shots is not None and detected_shots > shot_count:
        warnings.append(
            f"{detected_shots - shot_count} of {detected_shots} detected shots "
            "contributed no frame, because --max-per-title truncates a title "
            f"once it has enough. {shot_count} is the sample size; "
            f"{detected_shots} is a decode statistic and is not independence."
        )

    warnings.append(
        "Film is its own capture signature — grain, telecine, 24fps motion blur, "
        "deliberate grading, heavy codec history. If this becomes the whole "
        "authentic class against a synthetic class of modern generator output, "
        "6C and 6D learn 'film vs digital' and will read as excellent while "
        "measuring nothing. Mix in modern authentic photography before training."
    )

    restored = [
        source for source in sources if not (source.get("terms_snapshot") or "").strip()
    ]
    if restored:
        warnings.append(
            f"{len(restored)} source(s) have no terms_snapshot. A restored or "
            "remastered scan of a public-domain film can carry a fresh copyright "
            "on the restoration itself; record where the terms came from."
        )

    return warnings
