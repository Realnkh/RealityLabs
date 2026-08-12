"""Manifest rows, the rights gate, and the warnings this corpus has to carry.

The columns are Layer 6C's, unchanged, from `DATASET_SPECIFICATION.md` §6 — so
what this writes merges with a workbench export and passes through the same
`validate_manifest.py` without a translation step.
"""

from __future__ import annotations

import hashlib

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
    "training_permission",
    "provenance_signal_state",
    "transformation_history",
)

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


def resolve_rights(source):
    """Apply the rights gate.

    `training_permission=confirmed` requires an explicit attestation *and* the two
    facts that make the attestation checkable: which license, and a stable
    reference to the terms it came from. An attestation without them is a claim
    with nothing behind it, so it degrades to unconfirmed rather than being
    rejected — the row still collects, it just cannot train.

    This mirrors `DEFAULT_RIGHTS` in src/training/label-store.js and
    `--source-provenance` in datasets/composite-boundaries/build.py: the
    unverified value is always the default, and nothing silently upgrades it.
    """
    license_name = (source.get("license") or "").strip()
    terms = (source.get("terms_snapshot") or "").strip()
    attested = bool(source.get("attested"))

    permission = "confirmed" if (attested and license_name and terms) else "unconfirmed"
    return {
        "license": license_name or "unspecified",
        "terms_snapshot": terms,
        "training_permission": permission,
        "attestation_incomplete": attested and permission != "confirmed",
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
        "training_permission": rights["training_permission"],
        # Nothing here inspects metadata or watermarks, and claiming otherwise
        # would satisfy the spec's shortcut-control audit without performing it.
        "provenance_signal_state": "unaudited",
        "transformation_history": sample["transformation_history"],
    }


def corpus_warnings(rows, sources, shot_count):
    """What this corpus cannot yet support, stated rather than fixed.

    Every item needs a human decision or a second source of media. Reporting them
    is the same discipline as `exportWarnings` in the label store: a corpus that
    hides its limits produces a model whose evaluation is a fiction.
    """
    warnings = []
    if not rows:
        return ["No frames were extracted."]

    unconfirmed = [row for row in rows if row["training_permission"] != "confirmed"]
    if unconfirmed:
        warnings.append(
            f"{len(unconfirmed)} of {len(rows)} rows are training_permission="
            "unconfirmed, so validate_manifest.py will reject them. Public domain "
            "is a claim about the work's copyright, not an attestation you have "
            "recorded — attest per source once you have checked it."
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
