import argparse
import hashlib
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import torch
from sklearn.metrics import average_precision_score, roc_auc_score
from torch.utils.data import DataLoader

from config import TrainingConfig
from dataset import SyntheticMediaDataset
from model import load_checkpoint


def parse_args():
    parser = argparse.ArgumentParser(
        description="Evaluate Layer 6C on the held-out-generator test split."
    )
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--calibration")
    parser.add_argument("--threshold", type=float, default=0.8)
    parser.add_argument("--output")
    return parser.parse_args()


def safe_ratio(numerator, denominator):
    return numerator / denominator if denominator else 0.0


def checkpoint_sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def manifest_sha256(path):
    return checkpoint_sha256(path)


def expected_calibration_error(probabilities, targets, bins=15):
    edges = np.linspace(0, 1, bins + 1)
    total = len(probabilities)
    error = 0.0
    for index in range(bins):
        lower, upper = edges[index], edges[index + 1]
        if index == bins - 1:
            selected = (probabilities >= lower) & (probabilities <= upper)
        else:
            selected = (probabilities >= lower) & (probabilities < upper)
        if not selected.any():
            continue
        confidence = probabilities[selected].mean()
        frequency = targets[selected].mean()
        error += selected.sum() / total * abs(confidence - frequency)
    return float(error)


def grouped_metrics(probabilities, predictions, class_correct, group_values):
    groups = defaultdict(list)
    for probability, prediction, correct, value in zip(
        probabilities,
        predictions,
        class_correct,
        group_values,
    ):
        groups[value].append((probability, prediction, correct))
    return {
        name: {
            "count": len(values),
            "positiveRate": float(
                np.mean(
                    [prediction for _, prediction, _ in values]
                )
            ),
            "meanSyntheticProbability": float(
                np.mean(
                    [probability for probability, _, _ in values]
                )
            ),
            "manipulationClassAccuracy": float(
                np.mean([correct for _, _, correct in values])
            ),
        }
        for name, values in sorted(groups.items())
    }


def main():
    args = parse_args()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, checkpoint = load_checkpoint(args.checkpoint, device)
    expected_manifest_hash = checkpoint.get("dataset", {}).get(
        "manifestSha256"
    )
    actual_manifest_hash = manifest_sha256(args.manifest)
    if (
        expected_manifest_hash
        and expected_manifest_hash != actual_manifest_hash
    ):
        raise ValueError(
            "The evaluation manifest does not match the checkpoint manifest."
        )
    model = model.to(device).eval()
    config = TrainingConfig.from_dict(checkpoint.get("config", {}))
    dataset = SyntheticMediaDataset(
        args.manifest,
        "test",
        config.input_size,
        training=False,
    )
    loader = DataLoader(
        dataset,
        batch_size=config.batch_size,
        shuffle=False,
        num_workers=config.num_workers,
    )

    temperature = 1.0
    threshold = args.threshold
    calibration_version = "uncalibrated"
    if args.calibration:
        calibration = json.loads(
            Path(args.calibration).read_text(encoding="utf-8")
        )
        if (
            calibration.get("checkpointSha256")
            != checkpoint_sha256(args.checkpoint)
        ):
            raise ValueError(
                "The calibration artifact belongs to another checkpoint."
            )
        temperature = float(calibration["temperature"])
        threshold = float(calibration["warningThreshold"])
        calibration_version = calibration["version"]

    probabilities = []
    targets = []
    manipulation_types = []
    generator_families = []
    class_predictions = []
    class_targets = []
    with torch.inference_mode():
        for batch in loader:
            logits, class_logits, _ = model(batch["image"].to(device))
            probabilities.extend(
                torch.sigmoid(logits / temperature)
                .squeeze(1)
                .cpu()
                .tolist()
            )
            targets.extend(
                batch["synthetic_target"].squeeze(1).int().tolist()
            )
            manipulation_types.extend(batch["manipulation_type"])
            generator_families.extend(batch["generator_family"])
            class_predictions.extend(
                class_logits.argmax(dim=1).cpu().tolist()
            )
            class_targets.extend(batch["class_target"].tolist())

    probabilities = np.asarray(probabilities, dtype=np.float64)
    targets = np.asarray(targets, dtype=np.int64)
    if targets.min() == targets.max():
        raise ValueError(
            "The test split needs both authentic and synthetic samples."
        )
    predictions = probabilities >= threshold
    class_correct = (
        np.asarray(class_predictions, dtype=np.int64)
        == np.asarray(class_targets, dtype=np.int64)
    )
    true_positive = int(((predictions == 1) & (targets == 1)).sum())
    false_positive = int(((predictions == 1) & (targets == 0)).sum())
    true_negative = int(((predictions == 0) & (targets == 0)).sum())
    false_negative = int(((predictions == 0) & (targets == 1)).sum())
    metrics = {
        "checkpointSha256": checkpoint_sha256(args.checkpoint),
        "dataset": checkpoint.get("dataset", {}),
        "calibrationVersion": calibration_version,
        "threshold": threshold,
        "count": len(targets),
        "accuracy": safe_ratio(
            true_positive + true_negative,
            len(targets),
        ),
        "precision": safe_ratio(
            true_positive,
            true_positive + false_positive,
        ),
        "recall": safe_ratio(
            true_positive,
            true_positive + false_negative,
        ),
        "falsePositiveRate": safe_ratio(
            false_positive,
            false_positive + true_negative,
        ),
        "rocAuc": float(roc_auc_score(targets, probabilities)),
        "precisionRecallAuc": float(
            average_precision_score(targets, probabilities)
        ),
        "expectedCalibrationError": expected_calibration_error(
            probabilities,
            targets,
        ),
        "manipulationClassAccuracy": float(class_correct.mean()),
        "byManipulationType": grouped_metrics(
            probabilities,
            predictions,
            class_correct,
            manipulation_types,
        ),
        "byGeneratorFamily": grouped_metrics(
            probabilities,
            predictions,
            class_correct,
            generator_families,
        ),
        "warning": (
            "A separately reviewed, rights-cleared release set is required "
            "before these results can select a user-facing warning policy."
        ),
    }
    rendered = json.dumps(metrics, indent=2)
    if args.output:
        output = Path(args.output).resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(rendered, encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()
