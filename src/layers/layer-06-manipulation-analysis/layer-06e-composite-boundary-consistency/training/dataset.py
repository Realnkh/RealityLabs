"""Read `boundaries.csv` from the labeling workbench into a feature matrix.

The workbench writes one row per annotated join. This module resolves each row
to an image, extracts the features in `features.py`, and reports what it had to
drop — dropping is normal here and must be visible, because a corpus that
silently loses half its authentic joins produces a model that looks fine in
validation and fires on everything.

Grouping is by `sample_id`, never by row. Two joins annotated on one image are
not two independent samples: they share a camera, a compression history, and a
generator. Splitting them across train and test leaks all three.
"""

from __future__ import annotations

import csv
from collections import Counter
from pathlib import Path

import numpy as np

from config import BoundaryTrainingConfig
from features import FEATURE_NAMES, extract_features, load_image

IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}

# `continuous` is the authentic join. It is the majority class the product must
# not fire on, so it is class 0 and specificity is measured against it.
LABELS = {"continuous": 0, "discontinuous": 1}


class BoundaryCorpus:
    def __init__(self, features, labels, groups, kinds, region_ids, feature_names):
        self.features = features
        self.labels = labels
        self.groups = groups
        self.kinds = kinds
        self.region_ids = region_ids
        self.feature_names = feature_names

    def __len__(self):
        return int(self.features.shape[0])

    def summary(self):
        return {
            "rows": len(self),
            "continuous": int(np.sum(self.labels == 0)),
            "discontinuous": int(np.sum(self.labels == 1)),
            "images": len(set(self.groups)),
            "by_kind": dict(Counter(self.kinds)),
        }


def _index_images(images_root: Path) -> dict:
    """Map a filename stem to a path. The workbench keys regions by sample id,
    which `media-scan.js` derives from the relative path."""
    index = {}
    for path in images_root.rglob("*"):
        if path.suffix.lower() in IMAGE_SUFFIXES:
            index.setdefault(path.stem, path)
            flattened = str(path.relative_to(images_root)).replace("\\", "__")
            index.setdefault(Path(flattened).stem, path)
    return index


def _manifest_paths(manifest_path: Path) -> dict:
    """`media_path` keyed by `sample_id`, from the label-store manifest."""
    mapping = {}
    with manifest_path.open(newline="", encoding="utf-8-sig") as handle:
        for row in csv.DictReader(handle):
            sample_id = (row.get("sample_id") or "").strip()
            media_path = (row.get("media_path") or "").strip()
            if sample_id and media_path:
                mapping[sample_id] = media_path
    return mapping


def resolve_image(sample_id, images_root: Path, index: dict, manifest: dict):
    if sample_id in manifest:
        candidate = (images_root / manifest[sample_id]).resolve()
        if candidate.exists():
            return candidate
        fallback = Path(manifest[sample_id])
        if fallback.exists():
            return fallback
    return index.get(sample_id)


def load_corpus(
    boundaries_csv: Path,
    images_root: Path,
    manifest_csv: Path | None = None,
    config: BoundaryTrainingConfig | None = None,
):
    config = config or BoundaryTrainingConfig()
    index = _index_images(images_root)
    manifest = _manifest_paths(manifest_csv) if manifest_csv else {}

    rows, labels, groups, kinds, region_ids = [], [], [], [], []
    dropped = Counter()

    with boundaries_csv.open(newline="", encoding="utf-8-sig") as handle:
        for row in csv.DictReader(handle):
            continuity = (row.get("continuity") or "").strip()
            if continuity not in LABELS:
                dropped["unknown_continuity"] += 1
                continue

            sample_id = (row.get("sample_id") or "").strip()
            image_path = resolve_image(sample_id, images_root, index, manifest)
            if image_path is None:
                dropped["image_not_found"] += 1
                continue

            try:
                bounds = {
                    "x": float(row["x"]),
                    "y": float(row["y"]),
                    "width": float(row["width"]),
                    "height": float(row["height"]),
                }
            except (KeyError, TypeError, ValueError):
                dropped["malformed_bounds"] += 1
                continue

            try:
                image = load_image(image_path)
            except OSError:
                dropped["unreadable_image"] += 1
                continue

            vector, detail, patch_count = extract_features(
                image, bounds, config.patch_size, config.stride
            )

            if vector is None or patch_count < config.min_patches:
                dropped["box_too_small"] += 1
                continue
            # Not a negative — an unreadable measurement. Fitting on it would
            # teach the model that a destroyed band looks continuous.
            if detail < config.detail_floor:
                dropped["below_detail_floor"] += 1
                continue

            rows.append(vector)
            labels.append(LABELS[continuity])
            groups.append(sample_id)
            kinds.append((row.get("boundary_kind") or "unspecified").strip())
            region_ids.append((row.get("region_id") or "").strip())

    if not rows:
        raise SystemExit(
            "No usable boundary rows. Dropped: "
            + (", ".join(f"{key}={value}" for key, value in dropped.items()) or "none")
        )

    corpus = BoundaryCorpus(
        np.vstack(rows),
        np.asarray(labels, dtype=int),
        np.asarray(groups, dtype=object),
        np.asarray(kinds, dtype=object),
        np.asarray(region_ids, dtype=object),
        list(FEATURE_NAMES),
    )
    return corpus, dict(dropped)


def grouped_split(groups, fraction, seed):
    """Split whole images, never rows. Returns boolean masks."""
    unique = sorted(set(groups))
    generator = np.random.default_rng(seed)
    generator.shuffle(unique)
    held_out_count = max(1, int(round(len(unique) * fraction)))
    held_out = set(unique[:held_out_count])
    mask = np.asarray([group in held_out for group in groups], dtype=bool)
    return ~mask, mask
