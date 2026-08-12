"""Measure the spectral signature across two folders and report separation.

This is a measurement tool, not a detector and not a layer. It answers one
question before anything is built on top of it:

    does the frequency signature separate this generator's output from real
    photographs, and by how much?

Separation is reported per feature as **AUC** — the probability that a randomly
chosen synthetic image scores above a randomly chosen authentic one. AUC is used
rather than accuracy because it needs no threshold, is unaffected by how
unbalanced the folders are, and 0.5 means "this feature carries nothing", which
is the answer worth being able to see clearly.

Also reported: the false-positive rate on authentic images at the threshold that
catches 80% of synthetic ones. That is the number that decides whether a layer
built on this could ever be seated, given a 99.5% specificity target.

    python probe.py --authentic ./pilot/data/authentic --synthetic ./pilot/data/synthetic
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

from spectral import FEATURE_NAMES, extract_features

IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--authentic", type=Path, required=True)
    parser.add_argument("--synthetic", type=Path, required=True)
    parser.add_argument("--max-edge", type=int, default=512)
    parser.add_argument("--label", default=None, help="Name for the synthetic set.")
    return parser.parse_args()


def collect(root: Path, max_edge: int):
    vectors, skipped = [], 0
    for path in sorted(root.rglob("*")):
        if path.suffix.lower() not in IMAGE_SUFFIXES:
            continue
        try:
            vector = extract_features(path, max_edge)
        except OSError:
            vector = None
        if vector is None:
            skipped += 1
            continue
        vectors.append(vector)
    if not vectors:
        raise SystemExit(f"No readable images under {root}")
    return np.vstack(vectors), skipped


def auc(positive: np.ndarray, negative: np.ndarray) -> float:
    """Rank-based AUC, ties counted at half."""
    combined = np.concatenate([positive, negative])
    order = combined.argsort()
    ranks = np.empty(combined.size, dtype=np.float64)
    ranks[order] = np.arange(1, combined.size + 1)

    # Average ranks within ties so a constant feature scores exactly 0.5.
    unique, inverse, counts = np.unique(combined, return_inverse=True, return_counts=True)
    sums = np.bincount(inverse, ranks)
    ranks = (sums / counts)[inverse]

    positive_ranks = ranks[: positive.size].sum()
    return float(
        (positive_ranks - positive.size * (positive.size + 1) / 2)
        / (positive.size * negative.size)
    )


def false_positive_at_sensitivity(positive, negative, target=0.80):
    """FPR on authentic images at the threshold catching `target` of synthetic."""
    threshold = np.quantile(positive, 1.0 - target)
    return float(np.mean(negative >= threshold)), float(threshold)


def main():
    arguments = parse_arguments()
    authentic, authentic_skipped = collect(arguments.authentic, arguments.max_edge)
    synthetic, synthetic_skipped = collect(arguments.synthetic, arguments.max_edge)

    label = arguments.label or arguments.synthetic.name
    print(f"authentic {authentic.shape[0]} images ({authentic_skipped} skipped)")
    print(f"{label} {synthetic.shape[0]} images ({synthetic_skipped} skipped)\n")

    print(f"{'feature':<18} {'auth mean':>10} {'synth mean':>11} {'AUC':>7} {'FPR@80%':>9}")
    print("-" * 60)

    rows = []
    for index, name in enumerate(FEATURE_NAMES):
        authentic_values = authentic[:, index]
        synthetic_values = synthetic[:, index]

        # Direction-free: a feature that separates downward is as useful as one
        # that separates upward, so the reported AUC is the stronger orientation.
        forward = auc(synthetic_values, authentic_values)
        directed = max(forward, 1.0 - forward)
        sign = 1.0 if forward >= 0.5 else -1.0

        false_positive, _ = false_positive_at_sensitivity(
            sign * synthetic_values, sign * authentic_values
        )

        rows.append((name, directed, false_positive))
        print(
            f"{name:<18} {authentic_values.mean():>10.3f} "
            f"{synthetic_values.mean():>11.3f} {directed:>7.3f} {false_positive:>9.3f}"
        )

    best = max(rows, key=lambda row: row[1])
    print(f"\nstrongest single feature: {best[0]}  AUC {best[1]:.3f}  "
          f"FPR at 80% sensitivity {best[2]:.3f}")

    if best[1] < 0.65:
        print(
            "\n  No feature separates these sets meaningfully. Either this "
            "generator leaves no upsampling signature at this resolution, or the "
            "two folders differ in capture pipeline enough to mask it. Do not "
            "build a layer on this."
        )
    elif best[2] > 0.005:
        print(
            f"\n  Separation exists, but the false-positive rate at 80% "
            f"sensitivity is {best[2]:.1%} against a 0.5% target. As a single "
            "feature this cannot be seated alone; it needs the other columns, "
            "which is exactly why `spectral_upsampling` sits in the `artifacts` "
            "column and may never flag by itself."
        )

    grid_index = FEATURE_NAMES.index("grid_peak")
    offgrid_index = FEATURE_NAMES.index("offgrid_peak")
    if rows[grid_index][1] > rows[offgrid_index][1]:
        print(
            "\n  WARNING: the JPEG-grid peak separates better than the off-grid "
            "peak. That is the confound, not the signal — the two folders most "
            "likely differ in compression history. Re-encode both to a common "
            "quality and measure again before believing any of this."
        )


if __name__ == "__main__":
    main()
