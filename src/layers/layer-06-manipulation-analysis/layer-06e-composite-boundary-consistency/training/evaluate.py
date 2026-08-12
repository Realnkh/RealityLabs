"""Report held-out performance, specificity first.

Accuracy is not printed. On a problem this imbalanced it is the number that makes
a useless model look good: a classifier that calls every join authentic scores
well on it while providing nothing. Specificity — the rate at which genuine joins
are left alone — is what decides whether this layer can be allowed to speak, so
it leads, and sensitivity is reported as whatever that permits.

    python evaluate.py --model ./runs/v1/model.json --boundaries ./export/boundaries.csv --images ./corpus
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

import numpy as np

from calibrate import raw_scores
from config import BoundaryTrainingConfig
from dataset import load_corpus


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--boundaries", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, default=None)
    return parser.parse_args()


def apply_calibration(calibration, scores):
    return np.interp(
        scores,
        np.asarray(calibration["x"]),
        np.asarray(calibration["y"]),
        left=calibration["y"][0],
        right=calibration["y"][-1],
    )


def main():
    arguments = parse_arguments()
    config = BoundaryTrainingConfig()

    payload = json.loads(arguments.model.read_text(encoding="utf-8"))
    calibration = payload.get("calibration")
    if not calibration:
        raise SystemExit("Model is uncalibrated. Run calibrate.py first.")

    corpus, dropped = load_corpus(
        arguments.boundaries, arguments.images, arguments.manifest, config
    )

    test_groups = set(payload["splits"]["test"])
    mask = np.asarray([group in test_groups for group in corpus.groups], dtype=bool)
    if not mask.any():
        raise SystemExit("No test rows resolved from this corpus.")

    labels = corpus.labels[mask]
    kinds = corpus.kinds[mask]
    probabilities = apply_calibration(
        calibration, raw_scores(payload, corpus.features[mask])
    )
    flagged = probabilities >= calibration["threshold"]

    authentic = labels == 0
    composite = labels == 1

    print(f"Held-out images: {len(test_groups)}   joins: {int(mask.sum())}")
    print(f"Threshold: {calibration['threshold']:.4f}  "
          f"(calibration {calibration['version']})\n")

    if authentic.any():
        specificity = float(np.mean(~flagged[authentic]))
        false_flags = int(np.sum(flagged[authentic]))
        print(f"  SPECIFICITY        {specificity:.4f}   "
              f"({false_flags} false flags on {int(authentic.sum())} authentic joins)")
        print(f"  target             {config.target_specificity:.4f}   "
              f"{'MET' if specificity >= config.target_specificity else 'NOT MET'}")
    else:
        print("  SPECIFICITY        not measurable — no authentic joins held out")

    if composite.any():
        sensitivity = float(np.mean(flagged[composite]))
        print(f"  sensitivity        {sensitivity:.4f}   "
              f"({int(np.sum(flagged[composite]))} of {int(composite.sum())} composites caught)")
    else:
        print("  sensitivity        not measurable — no composite joins held out")

    # Per-kind, because a hairline and a subject/background join fail differently
    # and an aggregate number hides a layer that only works on one of them.
    print("\n  by boundary kind:")
    grouped = defaultdict(lambda: {"authentic": 0, "false": 0, "composite": 0, "caught": 0})
    for index, kind in enumerate(kinds):
        bucket = grouped[kind]
        if labels[index] == 0:
            bucket["authentic"] += 1
            bucket["false"] += int(flagged[index])
        else:
            bucket["composite"] += 1
            bucket["caught"] += int(flagged[index])

    for kind in sorted(grouped):
        bucket = grouped[kind]
        specificity = (
            f"{1 - bucket['false'] / bucket['authentic']:.3f}"
            if bucket["authentic"]
            else "  n/a"
        )
        sensitivity = (
            f"{bucket['caught'] / bucket['composite']:.3f}"
            if bucket["composite"]
            else "  n/a"
        )
        print(
            f"    {kind:<20} specificity {specificity} "
            f"({bucket['authentic']:>3} authentic)   "
            f"sensitivity {sensitivity} ({bucket['composite']:>3} composite)"
        )

    abstained = dropped.get("below_detail_floor", 0) + dropped.get("box_too_small", 0)
    print(f"\n  abstained (unreadable band or box too small): {abstained}")

    if not calibration["thresholdsValidated"]:
        print(
            "\n  thresholdsValidated=false — this corpus cannot demonstrate the "
            "target specificity. Every record this model produces must say so."
        )


if __name__ == "__main__":
    main()
