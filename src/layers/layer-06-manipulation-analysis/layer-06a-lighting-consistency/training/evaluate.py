"""Evaluate the complete Layer 6A runtime decision path."""

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader

from dataset import LightingConsistencyDataset, stack_training_branches
from inference import create_inference_source, file_sha256


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Evaluate Layer 6A with its calibrated anomaly, sufficiency, and "
            "connected-localization gates."
        )
    )
    parser.add_argument("--manifest", required=True)
    model = parser.add_mutually_exclusive_group(required=True)
    model.add_argument("--checkpoint")
    model.add_argument("--onnx-model")
    parser.add_argument("--calibration", required=True)
    parser.add_argument("--split", default="test")
    parser.add_argument("--allow-development-split", action="store_true")
    parser.add_argument("--output")
    return parser.parse_args()


def safe_ratio(numerator, denominator):
    return numerator / denominator if denominator else 0.0


def largest_component_fraction(mask):
    """Match the runtime's 4-connected localization gate."""
    height, width = mask.shape
    visited = np.zeros_like(mask, dtype=np.uint8)
    largest = 0
    for start_y in range(height):
        for start_x in range(width):
            if not mask[start_y, start_x] or visited[start_y, start_x]:
                continue
            stack = [(start_y, start_x)]
            visited[start_y, start_x] = 1
            size = 0
            while stack:
                y, x = stack.pop()
                size += 1
                for next_y, next_x in (
                    (y, x - 1),
                    (y, x + 1),
                    (y - 1, x),
                    (y + 1, x),
                ):
                    if (
                        0 <= next_y < height
                        and 0 <= next_x < width
                        and mask[next_y, next_x]
                        and not visited[next_y, next_x]
                    ):
                        visited[next_y, next_x] = 1
                        stack.append((next_y, next_x))
            largest = max(largest, size)
    return largest / mask.size


def load_calibration(path, inference, manifest_path):
    calibration_path = Path(path).resolve()
    calibration = json.loads(calibration_path.read_text(encoding="utf-8"))
    if calibration.get("modelSha256") != inference.sha256:
        raise ValueError(
            "Calibration model digest does not match the evaluated artifact."
        )
    manifest_hash = file_sha256(manifest_path)
    if calibration.get("manifestSha256") != manifest_hash:
        raise ValueError(
            "Calibration manifest digest does not match the evaluation manifest."
        )
    confidence = calibration.get("confidenceCalibration", {})
    if confidence.get("applied") is not True:
        raise ValueError("Calibration does not declare temperature scaling applied.")
    required = {"anomaly", "sufficiency", "mask", "minimumFindingArea"}
    if not required.issubset(calibration.get("thresholds", {})):
        raise ValueError("Calibration is missing one or more runtime thresholds.")
    return calibration, file_sha256(calibration_path)


def main():
    args = parse_args()
    if args.split != "test" and not args.allow_development_split:
        raise ValueError(
            "Evaluation defaults to the held-out test split. Pass "
            "--allow-development-split only for a deliberate smoke run."
        )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    inference = create_inference_source(
        checkpoint=args.checkpoint,
        onnx_model=args.onnx_model,
        device=device,
    )
    calibration, calibration_hash = load_calibration(
        args.calibration,
        inference,
        args.manifest,
    )
    dataset = LightingConsistencyDataset(
        args.manifest,
        args.split,
        inference.input_size,
        training=False,
    )
    config = getattr(inference, "config", None)
    loader = DataLoader(
        dataset,
        batch_size=config.batch_size if config else 8,
        shuffle=False,
        num_workers=0,
    )

    thresholds = calibration["thresholds"]
    confidence = calibration["confidenceCalibration"]
    counts = {
        "truePositive": 0,
        "falsePositive": 0,
        "trueNegative": 0,
        "falseNegative": 0,
        "sufficient": 0,
        "sufficientRetained": 0,
        "insufficient": 0,
        "insufficientAdmitted": 0,
        "unlocalizedHighScore": 0,
    }
    intersection = 0
    union = 0

    with torch.inference_mode():
        for batch in loader:
            samples = stack_training_branches(batch, torch.device("cpu"))
            anomaly_logits, sufficiency_logits, mask_logits = inference.run(
                samples["image"]
            )
            anomaly_probability = (
                anomaly_logits.squeeze(1)
                / confidence["anomalyTemperature"]
            ).sigmoid()
            sufficiency_probability = (
                sufficiency_logits.squeeze(1)
                / confidence["sufficiencyTemperature"]
            ).sigmoid()
            anomaly_target = samples["anomaly_target"].squeeze(1).bool()
            sufficient_target = (
                samples["sufficiency_target"].squeeze(1).bool()
            )
            admitted = sufficiency_probability >= thresholds["sufficiency"]
            high_score = anomaly_probability >= thresholds["anomaly"]

            predicted_masks = (
                mask_logits.sigmoid() >= thresholds["mask"]
            ).squeeze(1).numpy()
            localized = torch.tensor(
                [
                    largest_component_fraction(mask)
                    >= thresholds["minimumFindingArea"]
                    for mask in predicted_masks
                ],
                dtype=torch.bool,
            )
            flagged = admitted & high_score & localized

            positives = anomaly_target & sufficient_target
            negatives = ~anomaly_target & sufficient_target
            counts["truePositive"] += int((flagged & positives).sum())
            counts["falsePositive"] += int((flagged & negatives).sum())
            counts["trueNegative"] += int((~flagged & negatives).sum())
            counts["falseNegative"] += int((~flagged & positives).sum())
            counts["sufficient"] += int(sufficient_target.sum())
            counts["sufficientRetained"] += int(
                (admitted & sufficient_target).sum()
            )
            counts["insufficient"] += int((~sufficient_target).sum())
            counts["insufficientAdmitted"] += int(
                (admitted & ~sufficient_target).sum()
            )
            counts["unlocalizedHighScore"] += int(
                (admitted & high_score & ~localized).sum()
            )

            target_masks = samples["mask_target"].squeeze(1).bool()
            local_masks = anomaly_target
            predicted = torch.from_numpy(predicted_masks)[local_masks]
            target = target_masks[local_masks]
            intersection += int((predicted & target).sum())
            union += int((predicted | target).sum())

    determinate = (
        counts["truePositive"]
        + counts["falsePositive"]
        + counts["trueNegative"]
        + counts["falseNegative"]
    )
    negative_count = counts["falsePositive"] + counts["trueNegative"]
    positive_count = counts["truePositive"] + counts["falseNegative"]
    report = {
        "schemaVersion": 1,
        "evaluationDomain": "generated_self_supervised_transformations",
        "releaseEligible": False,
        "thresholdsValidated": False,
        "split": args.split,
        "metrics": {
            "specificity": safe_ratio(counts["trueNegative"], negative_count),
            "falsePositiveRate": safe_ratio(
                counts["falsePositive"], negative_count
            ),
            "sensitivity": safe_ratio(counts["truePositive"], positive_count),
            "sufficientViewRetention": safe_ratio(
                counts["sufficientRetained"], counts["sufficient"]
            ),
            "insufficientViewAdmitRate": safe_ratio(
                counts["insufficientAdmitted"], counts["insufficient"]
            ),
            "maskIouOnLocalRelighting": safe_ratio(intersection, union),
            "unlocalizedHighScoreRate": safe_ratio(
                counts["unlocalizedHighScore"], determinate
            ),
        },
        "counts": {**counts, "determinateTargets": determinate},
        "model": {
            "kind": inference.kind,
            "sha256": inference.sha256,
            "inputSize": inference.input_size,
        },
        "calibration": {
            "version": calibration.get("version"),
            "sha256": calibration_hash,
            "thresholds": thresholds,
        },
        "dataset": {
            **inference.dataset,
            "manifestSha256": file_sha256(args.manifest),
            "baseRowCount": len(dataset),
            "evaluatedTensorCount": len(dataset) * 4,
        },
        "warning": (
            "Generated transformations are a development test, not a reviewed "
            "real-world release evaluation. This report cannot set "
            "thresholdsValidated=true."
        ),
    }
    serialized = json.dumps(report, indent=2)
    print(serialized)
    if args.output:
        output = Path(args.output).resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(serialized + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
