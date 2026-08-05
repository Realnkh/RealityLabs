import torch
from torch import nn
from torchvision.models import MobileNet_V3_Small_Weights, mobilenet_v3_small


MANIPULATION_CLASSES = (
    "authentic",
    "fully_synthetic",
    "face_swap",
    "face_reenactment",
    "inpainting",
    "generative_edit",
    "synthetic_background",
)


class SyntheticMediaNet(nn.Module):
    def __init__(self, embedding_size=256, pretrained=True):
        super().__init__()
        weights = MobileNet_V3_Small_Weights.DEFAULT if pretrained else None
        backbone = mobilenet_v3_small(weights=weights)
        self.encoder = backbone.features
        self.pool = nn.AdaptiveAvgPool2d(1)
        self.embedding = nn.Sequential(
            nn.Linear(576, embedding_size),
            nn.LayerNorm(embedding_size),
            nn.Hardswish(),
            nn.Dropout(p=0.2),
        )
        self.synthetic_head = nn.Linear(embedding_size, 1)
        self.class_head = nn.Linear(
            embedding_size,
            len(MANIPULATION_CLASSES),
        )

    def forward(self, image):
        features = self.encoder(image)
        pooled = self.pool(features).flatten(1)
        embedding = self.embedding(pooled)
        synthetic_logits = self.synthetic_head(embedding)
        class_logits = self.class_head(embedding)
        return synthetic_logits, class_logits, embedding


def load_checkpoint(path, device="cpu"):
    checkpoint = torch.load(path, map_location=device, weights_only=False)
    checkpoint_classes = tuple(
        checkpoint.get("manipulation_classes", MANIPULATION_CLASSES)
    )
    if checkpoint_classes != MANIPULATION_CLASSES:
        raise ValueError(
            "Checkpoint manipulation classes do not match this runtime."
        )
    config = checkpoint.get("config", {})
    model = SyntheticMediaNet(
        embedding_size=config.get("embedding_size", 256),
        pretrained=False,
    )
    model.load_state_dict(checkpoint["model"])
    return model, checkpoint
