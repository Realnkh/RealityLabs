import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader

from config import TrainingConfig
from dataset import SyntheticMediaDataset
from model import load_checkpoint


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Fit Layer 6C temperature scaling and select a validation "
            "warning threshold."
        )
    )
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--max-false-positive-rate", type=float, default=0.01)
    return parser.parse_args()


def file_sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def fit_temperature(logits, targets):
    log_temperature = nn.Parameter(torch.zeros(1, device=logits.device))
    optimizer = torch.optim.LBFGS(
        [log_temperature],
        lr=0.05,
        max_iter=100,
    )
    criterion = nn.BCEWithLogitsLoss()

    def closure():
        optimizer.zero_grad(set_to_none=True)
        temperature = log_temperature.exp().clamp(0.05, 20)
        loss = criterion(logits / temperature, targets)
        loss.backward()
        return loss

    optimizer.step(closure)
    return float(
        log_temperature.exp().clamp(0.05, 20).detach().cpu().item()
    )


def select_threshold(probabilities, targets, maximum_fpr):
    candidates = sorted(
        {float(value) for value in probabilities},
        reverse=True,
    )
    candidates = [1.000001, *candidates, 0.0]
    best = None
    authentic = targets == 0
    synthetic = targets == 1
    for threshold in candidates:
        predictions = probabilities >= threshold
        false_positive_rate = float(predictions[authentic].mean())
        true_positive_rate = float(predictions[synthetic].mean())
        if false_positive_rate > maximum_fpr:
            continue
        candidate = (true_positive_rate, -threshold, threshold)
        if best is None or candidate > best:
            best = candidate
    if best is None:
        raise RuntimeError("No threshold met the requested false-positive rate.")
    return best[2]


def main():
    args = parse_args()
    if not 0 <= args.max_false_positive_rate < 1:
        raise ValueError("--max-false-positive-rate must be in [0, 1).")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, checkpoint = load_checkpoint(args.checkpoint, device)
    expected_manifest_hash = checkpoint.get("dataset", {}).get(
        "manifestSha256"
    )
    actual_manifest_hash = file_sha256(args.manifest)
    if (
        expected_manifest_hash
        and expected_manifest_hash != actual_manifest_hash
    ):
        raise ValueError(
            "The calibration manifest does not match the checkpoint manifest."
        )
    model = model.to(device).eval()
    config = TrainingConfig.from_dict(checkpoint.get("config", {}))
    dataset = SyntheticMediaDataset(
        args.manifest,
        "validation",
        config.input_size,
        training=False,
    )
    loader = DataLoader(
        dataset,
        batch_size=config.batch_size,
        shuffle=False,
        num_workers=config.num_workers,
    )

    all_logits = []
    all_targets = []
    with torch.inference_mode():
        for batch in loader:
            logits, _, _ = model(batch["image"].to(device))
            all_logits.append(logits)
            all_targets.append(batch["synthetic_target"].to(device))
    logits = torch.cat(all_logits)
    targets = torch.cat(all_targets)
    if targets.min() == targets.max():
        raise ValueError(
            "The validation split needs both authentic and synthetic samples."
        )

    temperature = fit_temperature(logits, targets)
    probabilities = (
        torch.sigmoid(logits / temperature)
        .squeeze(1)
        .detach()
        .cpu()
        .numpy()
    )
    target_values = targets.squeeze(1).int().cpu().numpy()
    threshold = select_threshold(
        probabilities,
        target_values,
        args.max_false_positive_rate,
    )
    predictions = probabilities >= threshold
    authentic = target_values == 0
    synthetic = target_values == 1
    calibration = {
        "version": args.version,
        "temperature": temperature,
        "warningThreshold": threshold,
        "findingThreshold": threshold,
        "minimumSufficiency": 0.6,
        "maximumDistributionShift": 0.7,
        "minimumPatchCoverage": 0.5,
        "maximumTopPatches": 3,
        "validationFalsePositiveRate": float(
            predictions[authentic].mean()
        ),
        "validationTruePositiveRate": float(
            predictions[synthetic].mean()
        ),
        "maximumRequestedFalsePositiveRate": (
            args.max_false_positive_rate
        ),
        "checkpointSha256": file_sha256(args.checkpoint),
        "dataset": checkpoint.get("dataset", {}),
        "warning": (
            "This calibration is a development artifact. Production policy "
            "requires a separately reviewed release evaluation."
        ),
    }
    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(calibration, indent=2),
        encoding="utf-8",
    )
    print(json.dumps(calibration, indent=2))


if __name__ == "__main__":
    main()
