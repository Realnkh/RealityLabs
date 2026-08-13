import torch
from torch import nn
from torch.nn import functional as F
from torchvision.models import MobileNet_V3_Small_Weights, mobilenet_v3_small


class LightingConsistencyNet(nn.Module):
    def __init__(self, pretrained=True):
        super().__init__()
        weights = MobileNet_V3_Small_Weights.DEFAULT if pretrained else None
        backbone = mobilenet_v3_small(weights=weights)
        self.encoder = backbone.features
        feature_channels = 576

        self.mask_head = nn.Sequential(
            nn.Conv2d(feature_channels, 128, kernel_size=1, bias=False),
            nn.BatchNorm2d(128),
            nn.Hardswish(),
            nn.Conv2d(128, 1, kernel_size=1),
        )
        self.pool = nn.AdaptiveAvgPool2d(1)
        self.anomaly_head = nn.Linear(feature_channels, 1)
        self.sufficiency_head = nn.Linear(feature_channels, 1)

    def forward(self, image):
        features = self.encoder(image)
        pooled = self.pool(features).flatten(1)
        anomaly_logits = self.anomaly_head(pooled)
        sufficiency_logits = self.sufficiency_head(pooled)
        mask_logits = self.mask_head(features)
        mask_logits = F.interpolate(
            mask_logits,
            size=image.shape[-2:],
            mode="bilinear",
            align_corners=False,
        )
        return anomaly_logits, sufficiency_logits, mask_logits


def load_checkpoint(path, device="cpu"):
    checkpoint = torch.load(path, map_location=device, weights_only=True)
    if not isinstance(checkpoint, dict) or "model" not in checkpoint:
        raise ValueError("Layer 6A checkpoint is missing its model state.")
    model = LightingConsistencyNet(pretrained=False)
    model.load_state_dict(checkpoint["model"])
    return model, checkpoint
