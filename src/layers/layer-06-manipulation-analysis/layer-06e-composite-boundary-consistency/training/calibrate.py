"""Turn the model's score into a probability, and choose the operating threshold.

Two separate jobs, both required before the model may speak:

1. **Calibration.** Layer 10 admits a probabilistic record only with a finite
   confidence, and treats that number as meaning something. A logistic score is
   not a calibrated probability on a corpus this small and this class-imbalanced.
   Isotonic regression on a held-out split makes it one.

2. **The threshold.** Specificity is the product's binding constraint, so the
   threshold is chosen as the lowest score that holds `target_specificity` on
   held-out authentic joins — never by maximising accuracy, which on this problem
   optimises the wrong thing entirely.

If the corpus cannot demonstrate the target specificity, that is written into the
model as a refusal rather than rounded away.

    python calibrate.py --model ./runs/v1/model.json --boundaries ./export/boundaries.csv --images ./corpus
"""

from __future__ import annotations

import argparse
import json
from datetime import date
from pathlib import Path

import numpy as np

from config import BoundaryTrainingConfig
from dataset import load_corpus
from estimators import apply_isotonic, fit_isotonic


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--boundaries", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, default=None)
    return parser.parse_args()


def raw_scores(payload, features):
    mean = np.asarray(payload["standardizer"]["mean"])
    scale = np.asarray(payload["standardizer"]["scale"])
    coefficients = np.asarray(payload["coefficients"])
    logits = ((features - mean) / scale) @ coefficients + payload["intercept"]
    return 1.0 / (1.0 + np.exp(-logits))


def main():
    arguments = parse_arguments()
    config = BoundaryTrainingConfig()

    payload = json.loads(arguments.model.read_text(encoding="utf-8"))
    corpus, _ = load_corpus(
        arguments.boundaries, arguments.images, arguments.manifest, config
    )

    calibration_groups = set(payload["splits"]["calibration"])
    mask = np.asarray(
        [group in calibration_groups for group in corpus.groups], dtype=bool
    )
    if not mask.any():
        raise SystemExit(
            "No calibration rows resolved. The corpus must be the one train.py saw."
        )

    features = corpus.features[mask]
    labels = corpus.labels[mask]
    scores = raw_scores(payload, features)

    authentic = scores[labels == 0]
    if authentic.size == 0:
        raise SystemExit(
            "The calibration split holds no authentic joins, so specificity cannot "
            "be measured and no threshold can be justified."
        )

    x_thresholds, y_thresholds = fit_isotonic(scores, labels)

    # The lowest threshold that still holds the target on authentic joins.
    authentic_calibrated = np.sort(apply_isotonic(x_thresholds, y_thresholds, authentic))
    position = int(np.ceil(config.target_specificity * authentic_calibrated.size)) - 1
    position = min(max(position, 0), authentic_calibrated.size - 1)
    threshold = float(np.nextafter(authentic_calibrated[position], 1.0))

    measured_specificity = float(np.mean(authentic_calibrated < threshold))
    synthetic = scores[labels == 1]
    sensitivity = (
        float(
            np.mean(
                apply_isotonic(x_thresholds, y_thresholds, synthetic) >= threshold
            )
        )
        if synthetic.size
        else None
    )

    # With few authentic joins the estimate cannot resolve the target at all:
    # you cannot demonstrate 99.5% specificity from 20 examples.
    resolvable = authentic.size >= int(round(1.0 / (1.0 - config.target_specificity)))
    validated = bool(resolvable and measured_specificity >= config.target_specificity)

    payload["calibration"] = {
        "version": f"isotonic-{date.today():%Y%m%d}",
        "kind": "isotonic",
        "x": [float(value) for value in x_thresholds],
        "y": [float(value) for value in y_thresholds],
        "threshold": threshold,
        "targetSpecificity": config.target_specificity,
        "measuredSpecificity": measured_specificity,
        "sensitivityAtThreshold": sensitivity,
        "authenticJoinsMeasured": int(authentic.size),
        # The honesty flag the passive subsystem already uses. False means every
        # downstream record must say its thresholds are unvalidated.
        "thresholdsValidated": validated,
    }

    arguments.model.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    print(f"Calibrated on {authentic.size} authentic and {synthetic.size} composite joins")
    print(f"  threshold            : {threshold:.4f}")
    print(f"  specificity (measured): {measured_specificity:.4f}")
    print(f"  sensitivity at that  : {sensitivity if sensitivity is None else f'{sensitivity:.4f}'}")
    print(f"  thresholdsValidated  : {validated}")
    if not resolvable:
        needed = int(round(1.0 / (1.0 - config.target_specificity)))
        print(
            f"\n  {authentic.size} authentic joins cannot resolve a "
            f"{config.target_specificity:.1%} target; {needed}+ are needed before the "
            "number means anything. Calibration is recorded as unvalidated."
        )


if __name__ == "__main__":
    main()
