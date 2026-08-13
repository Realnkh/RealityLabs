import argparse
import hashlib
import json
import random
import subprocess
import sys
from pathlib import Path

import numpy as np
import torch
from torch.optim import AdamW
from torch.optim.lr_scheduler import CosineAnnealingLR
from torch.utils.data import DataLoader

from config import TrainingConfig
from dataset import (
    TRANSFORMATION_VERSION,
    LightingConsistencyDataset,
    stack_training_branches,
)
from losses import LightingConsistencyLoss
from model import LightingConsistencyNet


def parse_args():
    parser = argparse.ArgumentParser(
        description="Train the Layer 6A self-supervised lighting model."
    )
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--dataset-version", required=True)
    parser.add_argument("--output", default="runs/baseline")
    parser.add_argument("--epochs", type=int, default=TrainingConfig.epochs)
    parser.add_argument("--batch-size", type=int, default=TrainingConfig.batch_size)
    parser.add_argument("--workers", type=int, default=TrainingConfig.num_workers)
    parser.add_argument("--input-size", type=int, default=TrainingConfig.input_size)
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
    if torch.backends.cudnn.is_available():
        torch.backends.cudnn.benchmark = False
        torch.backends.cudnn.deterministic = True


def file_sha256(path):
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


def run_epoch(model, loader, criterion, device, optimizer=None):
    training = optimizer is not None
    model.train(training)
    totals = {"total": 0.0, "anomaly": 0.0, "mask": 0.0, "sufficiency": 0.0}

    for batch in loader:
        samples = stack_training_branches(batch, device)
        with torch.set_grad_enabled(training):
            outputs = model(samples["image"])
            losses = criterion(
                *outputs,
                samples["anomaly_target"],
                samples["sufficiency_target"],
                samples["mask_target"],
            )
            if training:
                optimizer.zero_grad(set_to_none=True)
                losses["total"].backward()
                optimizer.step()

        for name in totals:
            # detach() before float(): these tensors still carry requires_grad
            # outside the grad block, and converting one to a scalar directly
            # makes PyTorch warn on every batch. The logged value is identical.
            totals[name] += float(losses[name].detach())

    return {name: value / len(loader) for name, value in totals.items()}


def main():
    args = parse_args()
    config = TrainingConfig(
        input_size=args.input_size,
        epochs=args.epochs,
        batch_size=args.batch_size,
        num_workers=args.workers,
    )
    set_seed(config.seed)
    device = select_device()
    manifest = Path(args.manifest).resolve()
    validate_manifest(manifest)
    output = Path(args.output).resolve()
    output.mkdir(parents=True, exist_ok=True)

    train_dataset = LightingConsistencyDataset(
        manifest,
        "train",
        config.input_size,
        training=True,
        seed=config.seed,
    )
    validation_dataset = LightingConsistencyDataset(
        manifest,
        "validation",
        config.input_size,
        training=False,
        seed=config.seed,
    )
    train_loader = DataLoader(
        train_dataset,
        batch_size=config.batch_size,
        shuffle=True,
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

    model = LightingConsistencyNet(pretrained=not args.no_pretrained).to(device)
    criterion = LightingConsistencyLoss(
        config.anomaly_loss_weight,
        config.mask_loss_weight,
        config.sufficiency_loss_weight,
    )
    optimizer = AdamW(
        model.parameters(),
        lr=config.learning_rate,
        weight_decay=config.weight_decay,
    )
    scheduler = CosineAnnealingLR(optimizer, T_max=config.epochs)
    best_validation = float("inf")

    dataset_metadata = {
        "version": args.dataset_version,
        "manifestSha256": file_sha256(manifest),
        "transformationVersion": TRANSFORMATION_VERSION,
    }
    run_config = {
        **config.to_dict(),
        "dataset": dataset_metadata,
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
            model, train_loader, criterion, device, optimizer
        )
        validation_losses = run_epoch(
            model, validation_loader, criterion, device
        )
        scheduler.step()

        checkpoint = {
            "model": model.state_dict(),
            "config": config.to_dict(),
            "dataset": dataset_metadata,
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
