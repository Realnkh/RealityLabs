import argparse
import json

import torch
from torch.utils.data import DataLoader

from config import TrainingConfig
from dataset import LightingConsistencyDataset, stack_training_branches
from model import load_checkpoint


def parse_args():
    parser = argparse.ArgumentParser(
        description="Evaluate Layer 6A on the held-out self-supervised test split."
    )
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--threshold", type=float, default=0.5)
    return parser.parse_args()


def safe_ratio(numerator, denominator):
    return numerator / denominator if denominator else 0.0


def main():
    args = parse_args()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, checkpoint = load_checkpoint(args.checkpoint, device)
    model = model.to(device).eval()
    config = TrainingConfig.from_dict(checkpoint.get("config", {}))
    dataset = LightingConsistencyDataset(
        args.manifest, "test", config.input_size
    )
    loader = DataLoader(
        dataset,
        batch_size=config.batch_size,
        shuffle=False,
        num_workers=config.num_workers,
    )

    true_positive = false_positive = true_negative = false_negative = 0
    sufficient_correct = sufficient_total = 0
    intersection = union = 0.0

    with torch.inference_mode():
        for batch in loader:
            samples = stack_training_branches(batch, device)
            anomaly_logits, sufficiency_logits, mask_logits = model(
                samples["image"]
            )
            anomaly_predictions = anomaly_logits.sigmoid() >= args.threshold
            anomaly_targets = samples["anomaly_target"].bool()
            sufficient = samples["sufficiency_target"].bool()

            true_positive += int(
                (anomaly_predictions & anomaly_targets & sufficient).sum()
            )
            false_positive += int(
                (anomaly_predictions & ~anomaly_targets & sufficient).sum()
            )
            true_negative += int(
                (~anomaly_predictions & ~anomaly_targets & sufficient).sum()
            )
            false_negative += int(
                (~anomaly_predictions & anomaly_targets & sufficient).sum()
            )

            sufficiency_predictions = (
                sufficiency_logits.sigmoid() >= args.threshold
            )
            sufficient_correct += int(
                (sufficiency_predictions == sufficient).sum()
            )
            sufficient_total += sufficient.numel()

            predicted_mask = mask_logits.sigmoid() >= args.threshold
            target_mask = samples["mask_target"].bool()
            intersection += float((predicted_mask & target_mask).sum())
            union += float((predicted_mask | target_mask).sum())

    metrics = {
        "accuracy": safe_ratio(
            true_positive + true_negative,
            true_positive + false_positive + true_negative + false_negative,
        ),
        "precision": safe_ratio(true_positive, true_positive + false_positive),
        "recall": safe_ratio(true_positive, true_positive + false_negative),
        "false_positive_rate": safe_ratio(
            false_positive, false_positive + true_negative
        ),
        "sufficiency_accuracy": safe_ratio(
            sufficient_correct, sufficient_total
        ),
        "mask_iou": safe_ratio(intersection, union),
        "threshold": args.threshold,
        "warning": (
            "These metrics use generated transformations. A separately "
            "reviewed real-world evaluation set is required for release."
        ),
    }
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()
