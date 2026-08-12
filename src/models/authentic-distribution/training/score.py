"""Score a folder against the fitted authentic distribution.

Two uses, both legitimate, neither a verdict:

**Gate check.** Point it at content from a different capture pipeline and see how
much falls outside. A high rate means the supervised layers were not trained on
anything like it, and should abstain rather than speak.

**Labeling queue.** Point it at unlabeled images with `--rank`. The most unusual
inputs are the ones the corpus covers worst, so they are where annotation time
buys the most. This is the only place this model is allowed to influence what
happens next, and it does so by choosing what a human looks at — never by
producing evidence.

    python score.py --model ./runs/dist-v1/distribution-model.json --images ./new-corpus --rank 15
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from features import FEATURE_NAMES, extract_features
from fit import IMAGE_SUFFIXES, distance_attribution, mahalanobis


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument(
        "--rank",
        type=int,
        default=0,
        help="Print the N most unusual images as a labeling queue.",
    )
    return parser.parse_args()


def main():
    arguments = parse_arguments()
    payload = json.loads(arguments.model.read_text(encoding="utf-8"))

    mean = np.asarray(payload["standardizer"]["mean"])
    scale = np.asarray(payload["standardizer"]["scale"])
    centre = np.asarray(payload["centre"])
    inverse_covariance = np.asarray(payload["inverseCovariance"])
    threshold = payload["threshold"]

    vectors, names = [], []
    skipped = 0
    for path in sorted(arguments.images.rglob("*")):
        if path.suffix.lower() not in IMAGE_SUFFIXES:
            continue
        try:
            vector = extract_features(path)
        except OSError:
            vector = None
        if vector is None:
            skipped += 1
            continue
        vectors.append(vector)
        names.append(str(path.relative_to(arguments.images)))

    if not vectors:
        raise SystemExit("No readable images found.")

    standardized = (np.vstack(vectors) - mean) / scale
    distances = mahalanobis(standardized, centre, inverse_covariance)
    attribution = distance_attribution(standardized, centre, inverse_covariance)
    outside = distances > threshold

    print(f"{len(names)} images scored ({skipped} skipped)")
    print(f"  threshold              {threshold:.3f}")
    print(f"  median distance        {np.median(distances):.3f}")
    print(f"  outside distribution   {outside.mean():.3f} "
          f"({int(outside.sum())} of {len(names)})")

    # Compare against what authentic content actually did at this threshold, not
    # against the requested budget — on a small holdout those differ, and using
    # the budget makes the gate cry wolf on its own training distribution.
    reference = max(payload["abstainBudget"], payload.get("measuredAbstainRate", 0.0))
    if outside.mean() > max(3.0 * reference, reference + 0.10):
        print(
            f"\n  This folder sits well outside the fitted distribution "
            f"({outside.mean():.1%} vs {reference:.1%} on held-out authentic "
            "content). The supervised layers were not trained on capture "
            "conditions like these; treat their output here as unscoped rather "
            "than as a finding."
        )

    if not payload.get("budgetResolvable", True):
        print(
            f"\n  The model's abstention threshold is unvalidated: its holdout was "
            "too small to locate the requested budget. Rates above are indicative."
        )

    # What is driving the distance, corpus-wide. This is what the advisor hands
    # to the reconciliation step: "unusual" is not actionable, "unusual in
    # blockiness and noise" tells another model whether they share a cause.
    mean_attribution = attribution[outside].mean(axis=0) if outside.any() else None
    if mean_attribution is not None:
        print("\n  what makes these unusual (share of distance):")
        for index in np.argsort(-mean_attribution)[:5]:
            print(f"    {FEATURE_NAMES[index]:<20} {mean_attribution[index]:.3f}")

    if arguments.rank:
        print(f"\n  Most unusual — annotate these first:")
        for index in np.argsort(-distances)[: arguments.rank]:
            marker = "*" if outside[index] else " "
            drivers = ", ".join(
                FEATURE_NAMES[position]
                for position in np.argsort(-attribution[index])[:2]
            )
            print(f"    {marker} {distances[index]:8.3f}  {names[index]:<24} {drivers}")


if __name__ == "__main__":
    main()
