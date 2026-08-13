"""Fit Layer 6A temperature scaling and select runtime thresholds.

Layer 6A has three heads, and the runtime gates them in a fixed order: a view
below the sufficiency threshold abstains outright, and an anomaly is reported
only when the global score clears its threshold *and* the mask localizes a
region. This selects all three thresholds against that order, on the validation
split, and never on test.

Threshold decisions are monotone in the logit, but their numeric probability
values change under temperature scaling. The emitted thresholds are therefore
selected after calibration, and `runtime/postprocess.js` applies the exact same
temperatures before comparing its probabilities to those cuts.
"""

import argparse
import json
from pathlib import Path

import torch
from torch import nn
from torch.utils.data import DataLoader

from dataset import LightingConsistencyDataset, stack_training_branches
from inference import create_inference_source, file_sha256


MASK_THRESHOLD_GRID = [round(0.05 * step, 2) for step in range(1, 20)]


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Fit Layer 6A temperature scaling and select the anomaly, "
            "sufficiency, and mask thresholds."
        )
    )
    parser.add_argument("--manifest", required=True)
    model = parser.add_mutually_exclusive_group(required=True)
    model.add_argument("--checkpoint")
    model.add_argument("--onnx-model")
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
    parser.add_argument(
        "--allow-degenerate-smoke",
        action="store_true",
        help=(
            "Allow error-rate caps of 1.0 solely to exercise the pipeline on "
            "the procedural smoke corpus. The artifact remains unvalidated."
        ),
    )
    return parser.parse_args()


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
    maximum_cap = 1 if args.allow_degenerate_smoke else 1 - 1e-12
    if not 0 <= args.max_false_positive_rate <= maximum_cap:
        raise ValueError(
            "--max-false-positive-rate must be in [0, 1); 1.0 is allowed "
            "only with --allow-degenerate-smoke."
        )
    if not 0 <= args.max_insufficient_admit_rate <= maximum_cap:
        raise ValueError(
            "--max-insufficient-admit-rate must be in [0, 1); 1.0 is allowed "
            "only with --allow-degenerate-smoke."
        )
    if args.split == "test":
        raise ValueError(
            "Refusing to calibrate on the test split. Calibrating on test "
            "makes every later test number a fitted number."
        )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    inference = create_inference_source(
        checkpoint=args.checkpoint,
        onnx_model=args.onnx_model,
        device=device,
    )

    expected_manifest_hash = inference.dataset.get("manifestSha256")
    actual_manifest_hash = file_sha256(args.manifest)
    if expected_manifest_hash and expected_manifest_hash != actual_manifest_hash:
        raise ValueError(
            "The calibration manifest does not match the checkpoint manifest."
        )

    dataset = LightingConsistencyDataset(
        args.manifest,
        args.split,
        inference.input_size,
        training=False,
    )
    loader = DataLoader(
        dataset,
        batch_size=getattr(inference, "config", None).batch_size
        if getattr(inference, "config", None)
        else 8,
        shuffle=False,
        num_workers=0,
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
            samples = stack_training_branches(batch, torch.device("cpu"))
            anomaly, sufficiency, mask = inference.run(samples["image"])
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
        anomaly_logits[sufficient].unsqueeze(1).to(device),
        anomaly_targets[sufficient].unsqueeze(1).to(device),
    )
    sufficiency_temperature = fit_temperature(
        sufficiency_logits.unsqueeze(1).to(device),
        sufficiency_targets.unsqueeze(1).to(device),
    )

    # The runtime consumes this same temperature scaling, so thresholds are
    # selected in calibrated probability space rather than against raw sigmoid.
    anomaly_probabilities = (anomaly_logits / anomaly_temperature).sigmoid()
    sufficiency_probabilities = (
        sufficiency_logits / sufficiency_temperature
    ).sigmoid()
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
    admitted = sufficiency_probabilities >= sufficiency_threshold
    localized = mask_area[:, best_mask_index] >= args.minimum_finding_area
    flagged = predicted_anomaly & admitted
    unlocalized = flagged & ~localized
    unlocalized_rate = (
        float(unlocalized.sum() / flagged.sum()) if bool(flagged.any()) else 0.0
    )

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
            "applied": True,
            "note": (
                "runtime/postprocess.js divides the anomaly and sufficiency "
                "logits by these temperatures before applying sigmoid. The "
                "thresholds above are selected in that calibrated space."
            ),
        },
        "thresholdsValidated": False,
        "smokeOnly": args.allow_degenerate_smoke,
        "validation": {
            "anomalyFalsePositiveRate": float(
                predicted_anomaly[negatives].float().mean()
            ),
            "anomalyTruePositiveRate": float(
                predicted_anomaly[positives].float().mean()
            ),
            "runtimeFalsePositiveRateUpperBound": float(
                flagged[negatives].float().mean()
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
                anomaly_logits[sufficient].sigmoid(),
                anomaly_targets[sufficient],
            ),
            "expectedCalibrationErrorAfter": expected_calibration_error(
                anomaly_probabilities[sufficient],
                anomaly_targets[sufficient],
            ),
            "sufficiencyExpectedCalibrationErrorBefore": (
                expected_calibration_error(
                    sufficiency_logits.sigmoid(), sufficiency_targets
                )
            ),
            "sufficiencyExpectedCalibrationErrorAfter": (
                expected_calibration_error(
                    sufficiency_probabilities, sufficiency_targets
                )
            ),
            "sampleCount": int(anomaly_targets.numel()),
        },
        "modelSha256": inference.sha256,
        "modelKind": inference.kind,
        "checkpointSha256": (
            inference.sha256 if inference.kind == "pytorch_checkpoint" else None
        ),
        "manifestSha256": actual_manifest_hash,
        "dataset": inference.dataset,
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
