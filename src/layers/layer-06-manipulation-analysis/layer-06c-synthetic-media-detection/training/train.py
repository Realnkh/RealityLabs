import argparse
import hashlib
import json
import random
import subprocess
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.optim import AdamW
from torch.optim.lr_scheduler import CosineAnnealingLR
from torch.utils.data import DataLoader, WeightedRandomSampler

from config import TrainingConfig
from dataset import SyntheticMediaDataset
from model import MANIPULATION_CLASSES, SyntheticMediaNet


def parse_args():
    parser = argparse.ArgumentParser(
        description="Train the Layer 6C synthetic-media image baseline."
    )
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--dataset-version", required=True)
    parser.add_argument("--output", default="runs/baseline")
    parser.add_argument("--epochs", type=int, default=TrainingConfig.epochs)
    parser.add_argument(
        "--batch-size",
        type=int,
        default=TrainingConfig.batch_size,
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=TrainingConfig.num_workers,
    )
    parser.add_argument("--no-pretrained", action="store_true")
    return parser.parse_args()


def select_device():
    if torch.cuda.is_available():
        return torch.device("cuda")
    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def set_seed(seed):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def manifest_sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def validate_manifest(path):
    validator = Path(__file__).with_name("validate_manifest.py")
    subprocess.run(
        [sys.executable, str(validator), "--manifest", str(path)],
        check=True,
    )


def balanced_sampler(dataset):
    counts = Counter(dataset.class_targets)
    weights = [
        1 / counts[target]
        for target in dataset.class_targets
    ]
    return WeightedRandomSampler(
        weights=weights,
        num_samples=len(weights),
        replacement=True,
    )


def run_epoch(model, loader, config, device, optimizer=None):
    training = optimizer is not None
    model.train(training)
    binary_loss = nn.BCEWithLogitsLoss()
    class_loss = nn.CrossEntropyLoss()
    totals = {"total": 0.0, "binary": 0.0, "class": 0.0}

    for batch in loader:
        images = batch["image"].to(device)
        synthetic_targets = batch["synthetic_target"].to(device)
        class_targets = batch["class_target"].to(device)
        with torch.set_grad_enabled(training):
            synthetic_logits, class_logits, _ = model(images)
            binary = binary_loss(synthetic_logits, synthetic_targets)
            classification = class_loss(class_logits, class_targets)
            total = (
                config.binary_loss_weight * binary
                + config.class_loss_weight * classification
            )
            if training:
                optimizer.zero_grad(set_to_none=True)
                total.backward()
                optimizer.step()

        totals["total"] += float(total)
        totals["binary"] += float(binary)
        totals["class"] += float(classification)

    return {
        name: value / max(1, len(loader))
        for name, value in totals.items()
    }


def main():
    args = parse_args()
    manifest = Path(args.manifest).resolve()
    validate_manifest(manifest)
    config = TrainingConfig(
        epochs=args.epochs,
        batch_size=args.batch_size,
        num_workers=args.workers,
    )
    set_seed(config.seed)
    device = select_device()
    output = Path(args.output).resolve()
    output.mkdir(parents=True, exist_ok=True)

    train_dataset = SyntheticMediaDataset(
        manifest,
        "train",
        config.input_size,
        training=True,
    )
    validation_dataset = SyntheticMediaDataset(
        manifest,
        "validation",
        config.input_size,
        training=False,
    )
    train_loader = DataLoader(
        train_dataset,
        batch_size=config.batch_size,
        sampler=balanced_sampler(train_dataset),
        num_workers=config.num_workers,
        pin_memory=device.type == "cuda",
    )
    validation_loader = DataLoader(
        validation_dataset,
        batch_size=config.batch_size,
        shuffle=False,
        num_workers=config.num_workers,
        pin_memory=device.type == "cuda",
    )

    model = SyntheticMediaNet(
        embedding_size=config.embedding_size,
        pretrained=not args.no_pretrained,
    ).to(device)
    optimizer = AdamW(
        model.parameters(),
        lr=config.learning_rate,
        weight_decay=config.weight_decay,
    )
    scheduler = CosineAnnealingLR(optimizer, T_max=config.epochs)
    best_validation = float("inf")
    dataset_metadata = {
        "version": args.dataset_version,
        "manifestSha256": manifest_sha256(manifest),
    }
    run_config = {
        **config.to_dict(),
        "dataset": dataset_metadata,
        "manipulationClasses": list(MANIPULATION_CLASSES),
    }
    (output / "config.json").write_text(
        json.dumps(run_config, indent=2),
        encoding="utf-8",
    )
    print(
        f"device={device} train={len(train_dataset)} "
        f"validation={len(validation_dataset)}"
    )

    for epoch in range(1, config.epochs + 1):
        train_losses = run_epoch(
            model,
            train_loader,
            config,
            device,
            optimizer,
        )
        validation_losses = run_epoch(
            model,
            validation_loader,
            config,
            device,
        )
        scheduler.step()

        checkpoint = {
            "model": model.state_dict(),
            "config": config.to_dict(),
            "dataset": dataset_metadata,
            "manipulation_classes": list(MANIPULATION_CLASSES),
            "epoch": epoch,
            "validation_loss": validation_losses["total"],
        }
        torch.save(checkpoint, output / "last.pt")
        if validation_losses["total"] < best_validation:
            best_validation = validation_losses["total"]
            torch.save(checkpoint, output / "best.pt")

        print(
            f"epoch={epoch:03d} "
            f"train={train_losses['total']:.4f} "
            f"validation={validation_losses['total']:.4f}"
        )


if __name__ == "__main__":
    main()
