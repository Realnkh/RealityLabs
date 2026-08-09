"""Fit Layer 6A temperature scaling and select runtime thresholds.

Layer 6A has three heads, and the runtime gates them in a fixed order: a view
below the sufficiency threshold abstains outright, and an anomaly is reported
only when the global score clears its threshold *and* the mask localizes a
region. This selects all three thresholds against that order, on the validation
split, and never on test.

Threshold decisions are monotone in the logit, so a temperature does not change
which samples clear a cut -- it changes what the reported confidence means.
`runtime/postprocess.js` currently applies a plain sigmoid with no temperature,
so the emitted `thresholds` are expressed in that same uncalibrated space and
drop straight into it. The fitted temperatures are emitted separately, under
`confidenceCalibration`, for the reported confidence to become meaningful once
the runtime divides by them.
"""

import argparse
import hashlib
import json
from pathlib import Path

import torch
from torch import nn
from torch.utils.data import DataLoader

from config import TrainingConfig
from dataset import LightingConsistencyDataset, stack_training_branches
from model import load_checkpoint


MASK_THRESHOLD_GRID = [round(0.05 * step, 2) for step in range(1, 20)]


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Fit Layer 6A temperature scaling and select the anomaly, "
            "sufficiency, and mask thresholds."
        )
    )
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--split", default="validation")
    parser.add_argument(
        "--max-false-positive-rate",
        type=float,
        default=0.01,
        help="Cap on anomaly false positives among sufficient views.",
    )
    parser.add_argument(
        "--max-insufficient-admit-rate",
        type=float,
        default=0.05,
        help=(
            "Cap on insufficient views wrongly admitted as testable. This is "
            "the unsafe direction: an admitted unusable view produces a "
            "verdict from nothing."
        ),
    )
    parser.add_argument(
        "--minimum-finding-area",
        type=float,
        default=0.004,
        help="Matches the runtime default; used to report the unlocalized rate.",
    )
    return parser.parse_args()


def file_sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def fit_temperature(logits, targets):
    log_temperature = nn.Parameter(torch.zeros(1, device=logits.device))
    optimizer = torch.optim.LBFGS([log_temperature], lr=0.05, max_iter=100)
    criterion = nn.BCEWithLogitsLoss()

    def closure():
        optimizer.zero_grad(set_to_none=True)
        temperature = log_temperature.exp().clamp(0.05, 20)
        loss = criterion(logits / temperature, targets)
        loss.backward()
        return loss

    optimizer.step(closure)
    return float(log_temperature.exp().clamp(0.05, 20).detach().cpu().item())


def expected_calibration_error(probabilities, targets, bins=15):
    """Reliability gap, reported so a temperature that did not help is visible."""
    error = 0.0
    total = probabilities.numel()
    if total == 0:
        return 0.0
    for index in range(bins):
        low = index / bins
        high = (index + 1) / bins
        in_bin = (probabilities > low) & (probabilities <= high)
        count = int(in_bin.sum())
        if count == 0:
            continue
        confidence = float(probabilities[in_bin].mean())
        accuracy = float(targets[in_bin].float().mean())
        error += (count / total) * abs(confidence - accuracy)
    return error


def select_positive_threshold(probabilities, positives, negatives, maximum_fpr):
    """Highest true-positive rate whose false-positive rate stays under the cap."""
    candidates = sorted({float(value) for value in probabilities}, reverse=True)
    best = None
    for threshold in [1.000001, *candidates]:
        predictions = probabilities >= threshold
        if not bool(negatives.any()):
            continue
        false_positive_rate = float(predictions[negatives].float().mean())
        if false_positive_rate > maximum_fpr:
            continue
        true_positive_rate = (
            float(predictions[positives].float().mean())
            if bool(positives.any())
            else 0.0
        )
        candidate = (true_positive_rate, -threshold, threshold)
        if best is None or candidate > best:
            best = candidate
    if best is None:
        raise RuntimeError(
            "No anomaly threshold met the requested false-positive rate."
        )
    if best[0] <= 0:
        # The only admissible cut catches nothing. Returning it would ship a
        # calibration that can never fire, so fail here instead.
        raise RuntimeError(
            "No anomaly threshold both met the false-positive cap and caught "
            "any anomaly. The head does not separate the classes at this cap; "
            "raise --max-false-positive-rate or retrain."
        )
    return best[2]


def select_sufficiency_threshold(probabilities, sufficient, maximum_admit_rate):
    """Keep the most usable views while capping admitted unusable ones."""
    candidates = sorted({float(value) for value in probabilities}, reverse=True)
    insufficient = ~sufficient
    best = None
    for threshold in [1.000001, *candidates]:
        admitted = probabilities >= threshold
        admit_rate = (
            float(admitted[insufficient].float().mean())
            if bool(insufficient.any())
            else 0.0
        )
        if admit_rate > maximum_admit_rate:
            continue
        retention = (
            float(admitted[sufficient].float().mean())
            if bool(sufficient.any())
            else 0.0
        )
        candidate = (retention, -threshold, threshold)
        if best is None or candidate > best:
            best = candidate
    if best is None:
        raise RuntimeError(
            "No sufficiency threshold met the requested admit rate. The "
            "sufficiency head cannot separate usable from unusable views."
        )
    if best[0] <= 0:
        # Admitting nothing means the layer always abstains, which is not a
        # calibration but a disabled provider.
        raise RuntimeError(
            "No sufficiency threshold both met the admit cap and retained any "
            "usable view. The layer would abstain on everything; raise "
            "--max-insufficient-admit-rate or retrain."
        )
    return best[2]


def main():
    args = parse_args()
    if not 0 <= args.max_false_positive_rate < 1:
        raise ValueError("--max-false-positive-rate must be in [0, 1).")
    if not 0 <= args.max_insufficient_admit_rate < 1:
        raise ValueError("--max-insufficient-admit-rate must be in [0, 1).")
    if args.split == "test":
        raise ValueError(
            "Refusing to calibrate on the test split. Calibrating on test "
            "makes every later test number a fitted number."
        )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, checkpoint = load_checkpoint(args.checkpoint, device)

    expected_manifest_hash = checkpoint.get("dataset", {}).get("manifestSha256")
    actual_manifest_hash = file_sha256(args.manifest)
    if expected_manifest_hash and expected_manifest_hash != actual_manifest_hash:
        raise ValueError(
            "The calibration manifest does not match the checkpoint manifest."
        )

    model = model.to(device).eval()
    config = TrainingConfig.from_dict(checkpoint.get("config", {}))
    dataset = LightingConsistencyDataset(
        args.manifest, args.split, config.input_size
    )
    loader = DataLoader(
        dataset,
        batch_size=config.batch_size,
        shuffle=False,
        num_workers=config.num_workers,
    )

    anomaly_logits = []
    sufficiency_logits = []
    anomaly_targets = []
    sufficiency_targets = []
    intersection = torch.zeros(len(MASK_THRESHOLD_GRID), dtype=torch.float64)
    union = torch.zeros(len(MASK_THRESHOLD_GRID), dtype=torch.float64)
    mask_area = []

    with torch.inference_mode():
        for batch in loader:
            samples = stack_training_branches(batch, device)
            anomaly, sufficiency, mask = model(samples["image"])
            anomaly_logits.append(anomaly.squeeze(1).cpu())
            sufficiency_logits.append(sufficiency.squeeze(1).cpu())
            anomaly_targets.append(samples["anomaly_target"].squeeze(1).cpu())
            sufficiency_targets.append(
                samples["sufficiency_target"].squeeze(1).cpu()
            )

            mask_probabilities = mask.sigmoid()
            target_mask = samples["mask_target"].bool()
            areas = []
            for index, threshold in enumerate(MASK_THRESHOLD_GRID):
                predicted = mask_probabilities >= threshold
                intersection[index] += float((predicted & target_mask).sum())
                union[index] += float((predicted | target_mask).sum())
                areas.append(
                    predicted.flatten(1).float().mean(dim=1).cpu()
                )
            mask_area.append(torch.stack(areas, dim=1))

    anomaly_logits = torch.cat(anomaly_logits)
    sufficiency_logits = torch.cat(sufficiency_logits)
    anomaly_targets = torch.cat(anomaly_targets)
    sufficiency_targets = torch.cat(sufficiency_targets)
    mask_area = torch.cat(mask_area)

    sufficient = sufficiency_targets.bool()
    anomalous = anomaly_targets.bool()
    if not bool(sufficient.any()) or not bool((~sufficient).any()):
        raise ValueError(
            "The calibration split needs both sufficient and insufficient views."
        )
    # Anomaly performance is only meaningful where the view was usable, which
    # is also the only path the runtime lets an anomaly through.
    positives = anomalous & sufficient
    negatives = (~anomalous) & sufficient
    if not bool(positives.any()) or not bool(negatives.any()):
        raise ValueError(
            "The calibration split needs both anomalous and clean sufficient views."
        )

    anomaly_temperature = fit_temperature(
        anomaly_logits.unsqueeze(1).to(device),
        anomaly_targets.unsqueeze(1).to(device),
    )
    sufficiency_temperature = fit_temperature(
        sufficiency_logits.unsqueeze(1).to(device),
        sufficiency_targets.unsqueeze(1).to(device),
    )

    # Thresholds are selected in the uncalibrated space the runtime uses.
    anomaly_probabilities = anomaly_logits.sigmoid()
    sufficiency_probabilities = sufficiency_logits.sigmoid()
    anomaly_threshold = select_positive_threshold(
        anomaly_probabilities,
        positives,
        negatives,
        args.max_false_positive_rate,
    )
    sufficiency_threshold = select_sufficiency_threshold(
        sufficiency_probabilities,
        sufficient,
        args.max_insufficient_admit_rate,
    )

    iou = torch.where(union > 0, intersection / union, torch.zeros_like(union))
    best_mask_index = int(torch.argmax(iou))
    mask_threshold = MASK_THRESHOLD_GRID[best_mask_index]

    predicted_anomaly = anomaly_probabilities >= anomaly_threshold
    localized = mask_area[:, best_mask_index] >= args.minimum_finding_area
    flagged = predicted_anomaly & sufficient
    unlocalized = flagged & ~localized
    unlocalized_rate = (
        float(unlocalized.sum() / flagged.sum()) if bool(flagged.any()) else 0.0
    )

    calibrated_anomaly = (anomaly_logits / anomaly_temperature).sigmoid()
    calibrated_sufficiency = (
        sufficiency_logits / sufficiency_temperature
    ).sigmoid()

    calibration = {
        "version": args.version,
        "split": args.split,
        "thresholds": {
            "anomaly": anomaly_threshold,
            "sufficiency": sufficiency_threshold,
            "mask": mask_threshold,
            "minimumFindingArea": args.minimum_finding_area,
        },
        "confidenceCalibration": {
            "anomalyTemperature": anomaly_temperature,
            "sufficiencyTemperature": sufficiency_temperature,
            "applied": False,
            "note": (
                "runtime/postprocess.js applies a plain sigmoid. Thresholds "
                "above are in that uncalibrated space and are correct as they "
                "stand. Until the runtime divides the logits by these "
                "temperatures, the reported confidence is uncalibrated even "
                "though the decision is unaffected."
            ),
        },
        "validation": {
            "anomalyFalsePositiveRate": float(
                predicted_anomaly[negatives].float().mean()
            ),
            "anomalyTruePositiveRate": float(
                predicted_anomaly[positives].float().mean()
            ),
            "maximumRequestedFalsePositiveRate": args.max_false_positive_rate,
            "sufficientViewRetention": float(
                (sufficiency_probabilities >= sufficiency_threshold)[sufficient]
                .float()
                .mean()
            ),
            "insufficientViewAdmitRate": float(
                (sufficiency_probabilities >= sufficiency_threshold)[~sufficient]
                .float()
                .mean()
            ),
            "maximumRequestedInsufficientAdmitRate": (
                args.max_insufficient_admit_rate
            ),
            "maskIou": float(iou[best_mask_index]),
            "unlocalizedFlagRate": unlocalized_rate,
            "unlocalizedFlagRateNote": (
                "Optimistic lower bound. It compares total mask area against "
                "minimumFindingArea, while the runtime requires one connected "
                "region of that area, so the real rate is at least this. A "
                "high value means the runtime downgrades most anomalies to "
                "insufficient."
            ),
            "expectedCalibrationErrorBefore": expected_calibration_error(
                anomaly_probabilities, anomaly_targets
            ),
            "expectedCalibrationErrorAfter": expected_calibration_error(
                calibrated_anomaly, anomaly_targets
            ),
            "sufficiencyExpectedCalibrationErrorBefore": (
                expected_calibration_error(
                    sufficiency_probabilities, sufficiency_targets
                )
            ),
            "sufficiencyExpectedCalibrationErrorAfter": (
                expected_calibration_error(
                    calibrated_sufficiency, sufficiency_targets
                )
            ),
            "sampleCount": int(anomaly_targets.numel()),
        },
        "checkpointSha256": file_sha256(args.checkpoint),
        "manifestSha256": actual_manifest_hash,
        "dataset": checkpoint.get("dataset", {}),
        "warning": (
            "This calibration is a development artifact. Production policy "
            "requires a separately reviewed release evaluation."
        ),
        "scopeWarning": (
            "Anomaly labels come from generated relighting, so these numbers "
            "measure the model against its own augmentation distribution, not "
            "against real manipulations. Thresholds fitted here do not carry a "
            "claim about real-world false-positive rates."
        ),
    }

    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(calibration, indent=2), encoding="utf-8")
    print(json.dumps(calibration, indent=2))


if __name__ == "__main__":
    main()
