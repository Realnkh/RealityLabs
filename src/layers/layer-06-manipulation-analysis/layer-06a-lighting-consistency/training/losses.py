import torch
from torch import nn
from torch.nn import functional as F


def _dice_loss(mask_logits, targets, sample_weights):
    probabilities = mask_logits.sigmoid().flatten(1)
    targets = targets.flatten(1)
    intersection = (probabilities * targets).sum(dim=1)
    denominator = probabilities.sum(dim=1) + targets.sum(dim=1)
    loss = 1 - ((2 * intersection + 1) / (denominator + 1))
    return (loss * sample_weights).sum() / sample_weights.sum().clamp_min(1)


class LightingConsistencyLoss(nn.Module):
    def __init__(
        self,
        anomaly_weight=1.0,
        mask_weight=1.5,
        sufficiency_weight=0.5,
    ):
        super().__init__()
        self.anomaly_weight = anomaly_weight
        self.mask_weight = mask_weight
        self.sufficiency_weight = sufficiency_weight

    def forward(
        self,
        anomaly_logits,
        sufficiency_logits,
        mask_logits,
        anomaly_targets,
        sufficiency_targets,
        mask_targets,
    ):
        sufficient = sufficiency_targets.flatten()
        anomaly = F.binary_cross_entropy_with_logits(
            anomaly_logits,
            anomaly_targets,
            reduction="none",
        ).flatten()
        anomaly = (anomaly * sufficient).sum() / sufficient.sum().clamp_min(1)

        pixel_loss = F.binary_cross_entropy_with_logits(
            mask_logits,
            mask_targets,
            reduction="none",
        ).flatten(1).mean(dim=1)
        pixel_loss = (
            (pixel_loss * sufficient).sum() / sufficient.sum().clamp_min(1)
        )
        dice = _dice_loss(mask_logits, mask_targets, sufficient)
        mask = 0.5 * pixel_loss + 0.5 * dice

        sufficiency = F.binary_cross_entropy_with_logits(
            sufficiency_logits,
            sufficiency_targets,
        )
        total = (
            self.anomaly_weight * anomaly
            + self.mask_weight * mask
            + self.sufficiency_weight * sufficiency
        )
        return {
            "total": total,
            "anomaly": anomaly.detach(),
            "mask": mask.detach(),
            "sufficiency": sufficiency.detach(),
        }
