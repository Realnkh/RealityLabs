import argparse
import csv
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path


REQUIRED_COLUMNS = {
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
}
VALID_SPLITS = {"train", "validation", "test"}
# What the source's terms permit, as distinct from whether a human attested.
# This validator gates a *training* manifest, so only training_and_evaluation
# passes; the other values are recorded so the reason a corpus was refused
# survives in the manifest instead of being rediscovered later.
VALID_PERMITTED_USE = {
    "unreviewed",
    "training_and_evaluation",
    "evaluation_only",
    "prohibited",
}
VALID_LABELS = {"authentic", "synthetic"}
VALID_MANIPULATION_TYPES = {
    "none",
    "fully_synthetic",
    "face_swap",
    "face_reenactment",
    "inpainting",
    "generative_edit",
    "synthetic_background",
}
GROUP_FIELDS = {
    "source_media_id",
    "capture_group_id",
    "prompt_id",
    "person_id",
    "scene_id",
}


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Validate Layer 6C paths, rights metadata, labels, and split "
            "isolation."
        )
    )
    parser.add_argument("--manifest", required=True)
    return parser.parse_args()


def resolve_path(manifest, value):
    path = Path(value)
    if not path.is_absolute():
        path = manifest.parent / path
    return path.resolve()


def parse_positive_integer(value):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def validate_iso_date(value):
    if not value:
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def main():
    args = parse_args()
    manifest = Path(args.manifest).resolve()
    with manifest.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        rows = list(reader)
        columns = set(reader.fieldnames or [])

    errors = []
    if not rows:
        errors.append("The manifest contains no data rows.")
    missing = REQUIRED_COLUMNS.difference(columns)
    if missing:
        errors.append(f"Missing columns: {sorted(missing)}")

    split_counts = Counter()
    label_counts = Counter()
    seen_sample_ids = set()
    seen_media_paths = set()
    group_splits = {
        field: defaultdict(set)
        for field in GROUP_FIELDS
    }
    generator_splits = defaultdict(set)
    generator_family_splits = defaultdict(set)
    samples_by_id = {}

    for row_number, row in enumerate(rows, start=2):
        split = row.get("split", "")
        label = row.get("label", "")
        manipulation_type = row.get("manipulation_type", "")
        sample_id = row.get("sample_id", "")

        if split not in VALID_SPLITS:
            errors.append(f"Row {row_number}: invalid split {split!r}.")
        else:
            split_counts[split] += 1
        if label not in VALID_LABELS:
            errors.append(f"Row {row_number}: invalid label {label!r}.")
        else:
            label_counts[(split, label)] += 1
        if manipulation_type not in VALID_MANIPULATION_TYPES:
            errors.append(
                f"Row {row_number}: invalid manipulation_type "
                f"{manipulation_type!r}."
            )

        if not sample_id:
            errors.append(f"Row {row_number}: sample_id is required.")
        elif sample_id in seen_sample_ids:
            errors.append(
                f"Row {row_number}: duplicate sample_id {sample_id!r}."
            )
        seen_sample_ids.add(sample_id)
        if sample_id:
            samples_by_id[sample_id] = row

        if not row.get("source_id"):
            errors.append(f"Row {row_number}: source_id is required.")
        if not row.get("original_format"):
            errors.append(f"Row {row_number}: original_format is required.")
        if not row.get("provenance_signal_state"):
            errors.append(
                f"Row {row_number}: provenance_signal_state is required."
            )
        if not row.get("transformation_history"):
            errors.append(
                f"Row {row_number}: transformation_history is required."
            )
        if not row.get("license") or not row.get("terms_snapshot"):
            errors.append(
                f"Row {row_number}: license and terms_snapshot are required."
            )
        # A ladder, not three independent checks: report the actual blocker
        # once. "training_permission must be confirmed" is misleading advice
        # when the terms are what withhold training.
        permitted_use = row.get("permitted_use", "")
        if permitted_use not in VALID_PERMITTED_USE:
            errors.append(
                f"Row {row_number}: invalid permitted_use {permitted_use!r}."
            )
        elif permitted_use == "unreviewed":
            errors.append(
                f"Row {row_number}: permitted_use is 'unreviewed'. Read the "
                "source's terms and record what they permit."
            )
        elif permitted_use != "training_and_evaluation":
            errors.append(
                f"Row {row_number}: permitted_use is {permitted_use!r}, which "
                "does not permit training. This is a training manifest."
            )
        elif row.get("training_permission") != "confirmed":
            errors.append(
                f"Row {row_number}: training_permission must be 'confirmed'."
            )

        width = parse_positive_integer(row.get("width"))
        height = parse_positive_integer(row.get("height"))
        if width is None or height is None:
            errors.append(
                f"Row {row_number}: width and height must be positive integers."
            )

        media_path = resolve_path(manifest, row.get("media_path", ""))
        if media_path in seen_media_paths:
            errors.append(
                f"Row {row_number}: duplicate media path {media_path}."
            )
        seen_media_paths.add(media_path)
        if not media_path.is_file():
            errors.append(f"Row {row_number}: missing media {media_path}.")

        source_media_id = row.get("source_media_id", "")
        capture_group_id = row.get("capture_group_id", "")
        if not source_media_id or not capture_group_id:
            errors.append(
                f"Row {row_number}: source_media_id and capture_group_id "
                "are required."
            )

        for field, groups in group_splits.items():
            value = row.get(field, "")
            if value and split in VALID_SPLITS:
                groups[value].add(split)

        provider = row.get("generator_provider", "")
        generator_family = row.get("generator_family", "")
        model_version = row.get("generator_model_version", "")
        generation_date = row.get("generation_date", "")
        if label == "authentic":
            if manipulation_type != "none":
                errors.append(
                    f"Row {row_number}: authentic media must use "
                    "manipulation_type 'none'."
                )
            if (
                provider != "none"
                or generator_family != "none"
                or model_version != "none"
            ):
                errors.append(
                    f"Row {row_number}: authentic media must use generator "
                    "provider/family/version 'none'."
                )
        elif label == "synthetic":
            if manipulation_type == "none":
                errors.append(
                    f"Row {row_number}: synthetic media needs a manipulation "
                    "type."
                )
            if not provider or provider == "none":
                errors.append(
                    f"Row {row_number}: synthetic media needs a generator "
                    "provider."
                )
            if not generator_family or generator_family == "none":
                errors.append(
                    f"Row {row_number}: synthetic media needs a generator "
                    "family."
                )
            if not model_version or model_version == "none":
                errors.append(
                    f"Row {row_number}: synthetic media needs an exact model "
                    "version."
                )
            if not validate_iso_date(generation_date):
                errors.append(
                    f"Row {row_number}: synthetic media needs an ISO "
                    "generation_date."
                )
            if (
                provider
                and provider != "none"
                and model_version
                and model_version != "none"
                and split in VALID_SPLITS
            ):
                generator_splits[(provider, model_version)].add(split)
            if (
                generator_family
                and generator_family != "none"
                and split in VALID_SPLITS
            ):
                generator_family_splits[generator_family].add(split)

    for field, groups in group_splits.items():
        for group_id, splits in groups.items():
            if len(splits) > 1:
                errors.append(
                    f"{field} {group_id!r} appears in multiple splits: "
                    f"{sorted(splits)}"
                )

    for generator, splits in generator_splits.items():
        if len(splits) > 1:
            errors.append(
                f"Generator {generator!r} appears in multiple splits: "
                f"{sorted(splits)}"
            )

    for generator_family, splits in generator_family_splits.items():
        if len(splits) > 1:
            errors.append(
                f"Generator family {generator_family!r} appears in multiple "
                f"splits: {sorted(splits)}"
            )

    for row_number, row in enumerate(rows, start=2):
        parent_id = row.get("derived_from_id", "")
        if not parent_id:
            continue
        parent = samples_by_id.get(parent_id)
        if not parent:
            errors.append(
                f"Row {row_number}: derived_from_id {parent_id!r} does not "
                "exist in the manifest."
            )
            continue
        if parent.get("split") != row.get("split"):
            errors.append(
                f"Row {row_number}: derived sample and parent are in "
                "different splits."
            )
        if parent.get("capture_group_id") != row.get("capture_group_id"):
            errors.append(
                f"Row {row_number}: derived sample and parent need the same "
                "capture_group_id."
            )

    for split in VALID_SPLITS:
        if split_counts[split] == 0:
            errors.append(f"Split {split!r} contains no rows.")
        for label in VALID_LABELS:
            if label_counts[(split, label)] == 0:
                errors.append(
                    f"Split {split!r} contains no {label!r} rows."
                )

    if errors:
        print("Manifest validation failed:")
        for error in errors:
            print(f"- {error}")
        raise SystemExit(1)

    print(
        "Manifest valid: "
        + ", ".join(
            (
                f"{split}={split_counts[split]} "
                f"(authentic={label_counts[(split, 'authentic')]}, "
                f"synthetic={label_counts[(split, 'synthetic')]})"
            )
            for split in sorted(VALID_SPLITS)
        )
    )


if __name__ == "__main__":
    main()
