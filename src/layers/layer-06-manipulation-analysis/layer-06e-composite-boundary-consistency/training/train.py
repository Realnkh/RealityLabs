"""Fit the boundary-continuity baseline.

Writes an uncalibrated model. It is deliberately not usable yet: `calibrate.py`
has to fit the probability mapping and choose the operating threshold before the
output means anything, and `export_model.py` refuses to emit a model whose
calibration block is missing. A raw sigmoid satisfies the evidence contract's
"finite confidence" check in letter while saying nothing about how sure the model
is, which is precisely the failure the contract exists to prevent.

    python train.py --boundaries ./export/boundaries.csv --images ./corpus --out ./runs/v1
"""

from __future__ import annotations

import argparse
import json
from datetime import date
from pathlib import Path

import numpy as np

from config import BoundaryTrainingConfig
from dataset import grouped_split, load_corpus
from estimators import fit_logistic


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--boundaries", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, default=None)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--model-version", default=f"6e-boundary-{date.today():%Y%m%d}")
    return parser.parse_args()


def standardize(features):
    mean = features.mean(axis=0)
    scale = features.std(axis=0)
    scale[scale < 1e-9] = 1.0
    return mean, scale


def main():
    arguments = parse_arguments()
    config = BoundaryTrainingConfig()

    corpus, dropped = load_corpus(
        arguments.boundaries, arguments.images, arguments.manifest, config
    )

    print("Corpus")
    for key, value in corpus.summary().items():
        print(f"  {key}: {value}")
    if dropped:
        print("Dropped rows")
        for key, value in dropped.items():
            print(f"  {key}: {value}")

    if corpus.summary()["continuous"] == 0:
        raise SystemExit(
            "No authentic joins in the corpus. 6E is a continuity test: trained on "
            "seams alone it learns what a seam looks like and fires on every intact "
            "hairline. Annotate authentic joins before training."
        )
    if corpus.summary()["discontinuous"] == 0:
        raise SystemExit("No composite joins in the corpus; nothing to separate.")

    # Three-way grouped split, images never shared between parts.
    fitting, test = grouped_split(corpus.groups, config.test_fraction, config.seed)
    inner_groups = corpus.groups[fitting]
    inner_fit, inner_calibration = grouped_split(
        inner_groups, config.calibration_fraction, config.seed + 1
    )

    fit_indices = np.where(fitting)[0]
    train_indices = fit_indices[inner_fit]
    calibration_indices = fit_indices[inner_calibration]
    test_indices = np.where(test)[0]

    if len(set(corpus.groups[train_indices])) < 2:
        raise SystemExit(
            "Fewer than two distinct images in the training split. Annotate more "
            "images — regions from one image are not independent samples."
        )

    train_features = corpus.features[train_indices]
    mean, scale = standardize(train_features)

    coefficients, intercept = fit_logistic(
        (train_features - mean) / scale,
        corpus.labels[train_indices],
        l2=config.regularization,
        iterations=config.max_iterations,
    )

    arguments.out.mkdir(parents=True, exist_ok=True)
    payload = {
        "modelVersion": arguments.model_version,
        "createdAt": f"{date.today():%Y-%m-%d}",
        "featureNames": corpus.feature_names,
        "standardizer": {"mean": mean.tolist(), "scale": scale.tolist()},
        "coefficients": coefficients.tolist(),
        "intercept": intercept,
        "patchSize": config.patch_size,
        "stride": config.stride,
        "detailFloor": config.detail_floor,
        # Filled in by calibrate.py. Absent means "not fit to speak yet".
        "calibration": None,
        "corpus": corpus.summary(),
        "dropped": dropped,
        "splits": {
            "train": sorted(set(corpus.groups[train_indices])),
            "calibration": sorted(set(corpus.groups[calibration_indices])),
            "test": sorted(set(corpus.groups[test_indices])),
        },
    }

    model_path = arguments.out / "model.json"
    model_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    print(f"\nWrote {model_path}")
    print("Largest coefficients (standardized):")
    for index in np.argsort(-np.abs(coefficients))[:8]:
        print(f"  {corpus.feature_names[index]:>24}: {coefficients[index]:+.3f}")
    print("\nUncalibrated. Run calibrate.py next; export_model.py will refuse this file.")


if __name__ == "__main__":
    main()
