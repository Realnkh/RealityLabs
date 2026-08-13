import argparse
import csv
from collections import Counter, defaultdict
from pathlib import Path

from PIL import Image


REQUIRED_COLUMNS = {
    "image_path",
    "mask_path",
    "split",
    "person_id",
    "scene_id",
    "source_id",
    "license",
    "terms_snapshot",
    "training_permission",
}
VALID_SPLITS = {"train", "validation", "test"}


def parse_args():
    parser = argparse.ArgumentParser(
        description="Validate Layer 6A data paths, masks, and split isolation."
    )
    parser.add_argument("--manifest", required=True)
    return parser.parse_args()


def resolve_path(manifest, value):
    path = Path(value)
    if not path.is_absolute():
        path = manifest.parent / path
    return path.resolve()


def main():
    args = parse_args()
    manifest = Path(args.manifest).resolve()
    with manifest.open("r", encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))

    errors = []
    if not rows:
        errors.append("The manifest contains no data rows.")
    columns = set(rows[0]) if rows else set()
    missing = REQUIRED_COLUMNS.difference(columns)
    if missing:
        errors.append(f"Missing columns: {sorted(missing)}")

    split_counts = Counter()
    person_splits = defaultdict(set)
    scene_splits = defaultdict(set)
    seen_images = set()

    for row_number, row in enumerate(rows, start=2):
        split = row.get("split", "")
        if split not in VALID_SPLITS:
            errors.append(f"Row {row_number}: invalid split {split!r}.")
        split_counts[split] += 1
        person_splits[row.get("person_id", "")].add(split)
        scene_splits[row.get("scene_id", "")].add(split)

        if (
            not row.get("source_id")
            or not row.get("license")
            or not row.get("terms_snapshot")
        ):
            errors.append(
                f"Row {row_number}: source_id, license, and terms_snapshot "
                "are required."
            )
        if row.get("training_permission") != "confirmed":
            errors.append(
                f"Row {row_number}: training_permission must be 'confirmed'."
            )

        image_path = resolve_path(manifest, row.get("image_path", ""))
        mask_path = resolve_path(manifest, row.get("mask_path", ""))
        if image_path in seen_images:
            errors.append(f"Row {row_number}: duplicate image {image_path}.")
        seen_images.add(image_path)
        if not image_path.is_file():
            errors.append(f"Row {row_number}: missing image {image_path}.")
            continue
        if not mask_path.is_file():
            errors.append(f"Row {row_number}: missing mask {mask_path}.")
            continue

        try:
            with Image.open(image_path) as image, Image.open(mask_path) as mask:
                if image.size != mask.size:
                    errors.append(
                        f"Row {row_number}: image size {image.size} does not "
                        f"match mask size {mask.size}."
                    )
                minimum, maximum = mask.convert("L").getextrema()
                if maximum < 128:
                    errors.append(f"Row {row_number}: mask has no subject pixels.")
                if minimum >= 128:
                    errors.append(
                        f"Row {row_number}: mask has no surrounding context."
                    )
        except OSError as error:
            errors.append(f"Row {row_number}: unreadable image or mask: {error}")

    for person_id, splits in person_splits.items():
        if person_id and len(splits) > 1:
            errors.append(
                f"Person {person_id!r} appears in multiple splits: {sorted(splits)}"
            )
    for scene_id, splits in scene_splits.items():
        if scene_id and len(splits) > 1:
            errors.append(
                f"Scene {scene_id!r} appears in multiple splits: {sorted(splits)}"
            )
    for split in VALID_SPLITS:
        if split_counts[split] == 0:
            errors.append(f"Split {split!r} contains no rows.")

    if errors:
        print("Manifest validation failed:")
        for error in errors:
            print(f"- {error}")
        raise SystemExit(1)

    print(
        "Manifest valid: "
        + ", ".join(
            f"{split}={split_counts[split]}" for split in sorted(VALID_SPLITS)
        )
    )


if __name__ == "__main__":
    main()
