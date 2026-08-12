"""Fit the authentic-capture distribution. Trained on authentic images only.

No deepfakes are used, and none should be. The model is not learning to tell real
from fake — it is learning what the capture conditions of the training corpus
look like, so that every downstream layer can be told when an input falls outside
them and its confidence is therefore not meaningful.

That is also why the threshold is chosen from an *abstention budget* rather than
from any detection target: "how much authentic content am I willing to be silent
on" is a cost you choose, whereas "how much fake content do I catch" is a
question this model is not entitled to answer.

    python fit.py --images ./corpus/authentic --out ./runs/dist-v1
"""

from __future__ import annotations

import argparse
import json
from datetime import date
from pathlib import Path

import numpy as np

from features import FEATURE_NAMES, extract_features

IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument(
        "--abstain-budget",
        type=float,
        default=0.01,
        help="Fraction of held-out authentic content to treat as out of "
        "distribution. 0.01 means the gate silences one authentic input in a "
        "hundred in exchange for never letting a layer speak confidently about "
        "content unlike anything it was trained on.",
    )
    parser.add_argument("--holdout", type=float, default=0.3)
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument(
        "--model-version", default=f"authentic-dist-{date.today():%Y%m%d}"
    )
    return parser.parse_args()


def collect(images_root: Path):
    vectors, paths, skipped = [], [], 0
    for path in sorted(images_root.rglob("*")):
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
        paths.append(str(path.relative_to(images_root)))
    return vectors, paths, skipped


def shrunk_covariance(standardized: np.ndarray):
    """Covariance with shrinkage toward a scaled identity.

    With more features than comfortable relative to sample count the empirical
    covariance is singular or near-singular, and its inverse turns tiny
    directions into enormous distances — the model would then flag on noise.
    Shrinkage scales with how little data there is.
    """
    samples, dimensions = standardized.shape
    empirical = np.cov(standardized, rowvar=False)
    if empirical.ndim == 0:
        empirical = empirical.reshape(1, 1)

    target = np.eye(dimensions) * (np.trace(empirical) / dimensions)
    alpha = min(1.0, dimensions / max(samples, 1) * 0.5 + 0.05)
    return (1.0 - alpha) * empirical + alpha * target, float(alpha)


def mahalanobis(standardized, mean, inverse_covariance):
    delta = standardized - mean
    return np.sqrt(np.maximum(np.einsum("ij,jk,ik->i", delta, inverse_covariance, delta), 0.0))


def distance_attribution(standardized, mean, inverse_covariance):
    """Per-feature share of the squared distance.

    "Unusual" is not a useful thing to tell another model — "unusual *in
    blockiness and noise*" is. Without this the advisor cannot tell genuine
    corroboration from a shared cause: if it is far away because the image is
    heavily recompressed, and 6E flagged because recompression broke the band it
    reads, those are one observation wearing two hats, not two votes.

    Rows sum to 1. The decomposition splits each cross term evenly between the
    two features involved, which is the standard symmetric attribution.
    """
    delta = standardized - mean
    contributions = np.einsum("ij,jk->ijk", delta, inverse_covariance) * delta[:, None, :]
    per_feature = contributions.sum(axis=2)
    per_feature = np.maximum(per_feature, 0.0)
    totals = per_feature.sum(axis=1, keepdims=True)
    return per_feature / np.maximum(totals, 1e-12)


def main():
    arguments = parse_arguments()
    vectors, paths, skipped = collect(arguments.images)

    if len(vectors) < 20:
        raise SystemExit(
            f"Only {len(vectors)} usable images. A distribution fitted on fewer "
            "than 20 describes the sample, not the distribution, and the gate "
            "would abstain on ordinary content."
        )

    features = np.vstack(vectors)
    generator = np.random.default_rng(arguments.seed)
    order = generator.permutation(features.shape[0])
    holdout_count = max(5, int(round(features.shape[0] * arguments.holdout)))
    holdout_indices = order[:holdout_count]
    fit_indices = order[holdout_count:]

    fit_features = features[fit_indices]

    # Standardize first: megapixels and ratios differ by orders of magnitude, and
    # conditioning the covariance matters more than the scale-invariance the
    # Mahalanobis form would nominally give.
    mean = fit_features.mean(axis=0)
    scale = fit_features.std(axis=0)
    scale[scale < 1e-9] = 1.0
    standardized = (fit_features - mean) / scale

    covariance, alpha = shrunk_covariance(standardized)
    inverse_covariance = np.linalg.pinv(covariance)
    centre = standardized.mean(axis=0)

    holdout_standardized = (features[holdout_indices] - mean) / scale
    holdout_distances = mahalanobis(holdout_standardized, centre, inverse_covariance)

    # The threshold is a quantile of *authentic* distance. Nothing else.
    threshold = float(np.quantile(holdout_distances, 1.0 - arguments.abstain_budget))
    measured_abstain = float(np.mean(holdout_distances > threshold))

    # A budget of 1% cannot be located with 18 held-out images: the quantile
    # lands between the two largest distances and the realised rate is 1/n
    # whatever you asked for. Recorded rather than rounded away, in the same
    # spirit as 6E's `thresholdsValidated`.
    required_holdout = int(np.ceil(1.0 / max(arguments.abstain_budget, 1e-9)))
    budget_resolvable = holdout_count >= required_holdout

    payload = {
        "modelVersion": arguments.model_version,
        "createdAt": f"{date.today():%Y-%m-%d}",
        "role": "out_of_distribution_gate",
        "featureNames": list(FEATURE_NAMES),
        "standardizer": {"mean": mean.tolist(), "scale": scale.tolist()},
        "centre": centre.tolist(),
        "inverseCovariance": inverse_covariance.tolist(),
        "shrinkage": alpha,
        "threshold": threshold,
        "abstainBudget": arguments.abstain_budget,
        "measuredAbstainRate": measured_abstain,
        "budgetResolvable": bool(budget_resolvable),
        "holdoutRequiredForBudget": required_holdout,
        "trainedOn": {
            "images": int(fit_features.shape[0]),
            "holdout": int(holdout_count),
            "skipped": skipped,
        },
        "distanceQuantiles": {
            str(quantile): float(np.quantile(holdout_distances, quantile))
            for quantile in (0.5, 0.9, 0.99, 1.0)
        },
        "limitations": [
            "Describes capture conditions only. It does not measure whether "
            "content is generated and must never be read as a verdict.",
            "A high distance means the supervised layers were not trained on "
            "content like this, not that the content is suspect.",
            "Fitted on authentic content only; it has never seen a manipulation.",
        ],
    }

    arguments.out.mkdir(parents=True, exist_ok=True)
    (arguments.out / "distribution-model.json").write_text(
        json.dumps(payload, indent=2), encoding="utf-8"
    )

    print(f"Fitted on {fit_features.shape[0]} authentic images "
          f"({holdout_count} held out, {skipped} skipped)")
    print(f"  shrinkage           {alpha:.3f}")
    print(f"  threshold           {threshold:.3f}")
    print(f"  abstain budget      {arguments.abstain_budget:.3f}")
    print(f"  measured abstain    {measured_abstain:.3f}")
    print(f"  budget resolvable   {budget_resolvable}")
    if not budget_resolvable:
        print(
            f"\n  {holdout_count} held-out images cannot locate a "
            f"{arguments.abstain_budget:.1%} budget; {required_holdout}+ are needed. "
            f"The realised rate ({measured_abstain:.3f}) is an artifact of the "
            "holdout size, not a property of the threshold."
        )
    print(f"\nWrote {arguments.out / 'distribution-model.json'}")


if __name__ == "__main__":
    main()
