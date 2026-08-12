"""Fit the Layer 6D processing-signature model.

Consumes `regions.csv` from `datasets/composite-boundaries`, where each row is a
homogeneous region with a known processing signature and a measured strength.

6D matters beyond its own evidence record: it supplies the **evaluability
envelope** that makes 6A, 6B, 6F and 6G abstain when processing has made their
measurements unreadable. Those thresholds are currently placeholders declared in
`model-result.js`, and this is the pipeline that can replace them with measured
numbers.

    python train.py --regions ./corpus/boundaries/regions.csv --images ./corpus/boundaries/images --out ./runs/v1
"""

from __future__ import annotations

import argparse
import csv
import json
from collections import Counter
from datetime import date
from pathlib import Path

import numpy as np

from estimators import fit_one_vs_rest, predict_one_vs_rest
from features import FEATURE_NAMES, extract_features

# The annotatable subset of 6D's runtime `PROCESSING_SIGNATURES`, minus
# `unknown_processing_signature`: a model may report that it cannot name the
# processing, a corpus filing ground truth may not. `none` is a class here
# because "this region was not processed" is the answer 6D gives most often and
# it must be learned, not assumed.
SIGNATURES = (
    "none",
    "tone_mapping",
    "color_grading",
    "local_smoothing",
    "sharpening_halos",
    "geometric_warp",
    "recompression",
    "overlay_composite",
)

IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--regions", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--test-fraction", type=float, default=0.25)
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--model-version", default=f"6d-profile-{date.today():%Y%m%d}")
    return parser.parse_args()


def index_images(images_root: Path):
    index = {}
    for path in images_root.rglob("*"):
        if path.suffix.lower() in IMAGE_SUFFIXES:
            index.setdefault(path.stem, path)
    return index


def load_corpus(regions_csv: Path, images_root: Path):
    index = index_images(images_root)
    rows, labels, groups, strengths = [], [], [], []
    dropped = Counter()

    with regions_csv.open(newline="", encoding="utf-8-sig") as handle:
        for row in csv.DictReader(handle):
            signature = (row.get("processing_signature") or "").strip()
            if signature not in SIGNATURES:
                dropped["unknown_signature"] += 1
                continue

            sample_id = (row.get("sample_id") or "").strip()
            path = index.get(sample_id)
            if path is None:
                dropped["image_not_found"] += 1
                continue

            try:
                bounds = {
                    "x": float(row["x"]),
                    "y": float(row["y"]),
                    "width": float(row["width"]),
                    "height": float(row["height"]),
                }
                strength = float(row.get("strength") or 0.0)
            except (KeyError, TypeError, ValueError):
                dropped["malformed_row"] += 1
                continue

            try:
                vector = extract_features(path, bounds)
            except OSError:
                vector = None
            if vector is None:
                dropped["region_too_small"] += 1
                continue

            rows.append(vector)
            labels.append(signature)
            groups.append(sample_id)
            strengths.append(strength)

    if not rows:
        raise SystemExit(
            "No usable rows. Dropped: "
            + (", ".join(f"{k}={v}" for k, v in dropped.items()) or "none")
        )

    return (
        np.vstack(rows),
        np.asarray(labels, dtype=object),
        np.asarray(groups, dtype=object),
        np.asarray(strengths, dtype=np.float64),
        dict(dropped),
    )


def grouped_split(groups, fraction, seed):
    unique = sorted(set(groups))
    generator = np.random.default_rng(seed)
    generator.shuffle(unique)
    held = set(unique[: max(1, int(round(len(unique) * fraction)))])
    mask = np.asarray([group in held for group in groups], dtype=bool)
    return ~mask, mask


def main():
    arguments = parse_arguments()
    features, labels, groups, strengths, dropped = load_corpus(
        arguments.regions, arguments.images
    )

    counts = Counter(labels)
    print("Corpus")
    print(f"  rows: {len(labels)}   images: {len(set(groups))}")
    for signature in SIGNATURES:
        if counts.get(signature):
            print(f"    {signature:<22} {counts[signature]}")
    if dropped:
        print("Dropped: " + ", ".join(f"{k}={v}" for k, v in dropped.items()))

    present = [name for name in SIGNATURES if counts.get(name, 0) >= 4]
    missing = [name for name in SIGNATURES if counts.get(name, 0) < 4]
    if "none" not in present:
        raise SystemExit(
            "No unprocessed regions in the corpus. 6D's most common answer is "
            "'nothing was done here'; without that class it will name a "
            "processing signature on every region it sees."
        )
    if len(present) < 2:
        raise SystemExit("Fewer than two signatures have enough rows to fit.")

    train_mask, test_mask = grouped_split(groups, arguments.test_fraction, arguments.seed)

    train_features = features[train_mask]
    mean = train_features.mean(axis=0)
    scale = train_features.std(axis=0)
    scale[scale < 1e-9] = 1.0

    coefficients, intercepts = fit_one_vs_rest(
        (train_features - mean) / scale, labels[train_mask], present
    )

    probabilities = predict_one_vs_rest(
        (features[test_mask] - mean) / scale, coefficients, intercepts
    )
    predicted = np.asarray(present)[np.argmax(probabilities, axis=1)]
    truth = labels[test_mask]

    # `none` is the class that matters most: naming a signature on an
    # unprocessed region is what makes 6A/6B/6F/6G abstain for no reason.
    clean = truth == "none"
    clean_specificity = (
        float(np.mean(predicted[clean] == "none")) if clean.any() else None
    )

    print(f"\nHeld out {int(test_mask.sum())} regions from "
          f"{len(set(groups[test_mask]))} images")
    if clean_specificity is not None:
        print(f"  unprocessed regions left alone   {clean_specificity:.3f} "
              f"({int(np.sum(predicted[clean] != 'none'))} wrongly named "
              f"of {int(clean.sum())})")

    print("\n  per signature (recall):")
    for signature in present:
        mask = truth == signature
        if not mask.any():
            continue
        recall = float(np.mean(predicted[mask] == signature))
        print(f"    {signature:<22} {recall:.3f}  ({int(mask.sum())} held out)")

    arguments.out.mkdir(parents=True, exist_ok=True)
    payload = {
        "modelVersion": arguments.model_version,
        "createdAt": f"{date.today():%Y-%m-%d}",
        "featureNames": list(FEATURE_NAMES),
        "signatures": present,
        "standardizer": {"mean": mean.tolist(), "scale": scale.tolist()},
        "coefficients": coefficients.tolist(),
        "intercepts": intercepts.tolist(),
        "cleanRegionSpecificity": clean_specificity,
        "corpus": {name: int(counts[name]) for name in present},
        "signaturesWithoutEnoughData": missing,
        "envelopeCalibrated": False,
        "limitations": [
            "Trained on generated processing, not on real filter pipelines. A "
            "real beauty filter stacks several of these at once.",
            "One signature per region in the corpus; the model is one-vs-rest so "
            "it can report several, but it has never seen them combined.",
            "The evaluability-envelope thresholds in model-result.js are NOT set "
            "from this model and remain placeholders.",
        ],
    }
    (arguments.out / "model.json").write_text(
        json.dumps(payload, indent=2), encoding="utf-8"
    )
    print(f"\nWrote {arguments.out / 'model.json'}")
    if missing:
        print(f"  no fit for: {', '.join(missing)} (too few rows)")


if __name__ == "__main__":
    main()
