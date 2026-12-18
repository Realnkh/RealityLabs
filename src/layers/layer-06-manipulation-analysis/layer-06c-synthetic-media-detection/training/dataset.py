import csv
import io
import random
from pathlib import Path

import torch
from PIL import Image
from torch.utils.data import Dataset
from torchvision import transforms

from model import MANIPULATION_CLASSES


IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)
CLASS_TO_INDEX = {
    name: index
    for index, name in enumerate(MANIPULATION_CLASSES)
}


class RandomJpegReencode:
    def __init__(self, probability=0.5, quality_range=(35, 95)):
        self.probability = probability
        self.quality_range = quality_range

    def __call__(self, image):
        if random.random() >= self.probability:
            return image
        quality = random.randint(*self.quality_range)
        buffer = io.BytesIO()
        image.save(buffer, format="JPEG", quality=quality)
        buffer.seek(0)
        with Image.open(buffer) as encoded:
            return encoded.convert("RGB")


def _resolve_path(manifest_path, value):
    path = Path(value)
    if not path.is_absolute():
        path = manifest_path.parent / path
    return path.resolve()


def build_transform(input_size, training):
    if training:
        geometry = [
            transforms.RandomResizedCrop(
                input_size,
                scale=(0.6, 1.0),
                ratio=(0.75, 1.3333),
                antialias=True,
            ),
            transforms.RandomHorizontalFlip(),
            transforms.RandomApply(
                [transforms.ColorJitter(0.15, 0.15, 0.1, 0.03)],
                p=0.35,
            ),
            transforms.RandomApply(
                [transforms.GaussianBlur(kernel_size=5, sigma=(0.1, 1.5))],
                p=0.2,
            ),
            RandomJpegReencode(),
        ]
    else:
        geometry = [
            transforms.Resize(
                input_size,
                interpolation=transforms.InterpolationMode.BICUBIC,
                antialias=True,
            ),
            transforms.CenterCrop(input_size),
        ]

    return transforms.Compose(
        [
            *geometry,
            transforms.ToTensor(),
            transforms.Normalize(IMAGENET_MEAN, IMAGENET_STD),
        ]
    )


class SyntheticMediaDataset(Dataset):
    def __init__(self, manifest, split, input_size=384, training=False):
        self.manifest = Path(manifest).resolve()
        self.transform = build_transform(input_size, training)
        with self.manifest.open(
            "r",
            encoding="utf-8-sig",
            newline="",
        ) as handle:
            rows = list(csv.DictReader(handle))

        self.rows = [row for row in rows if row.get("split") == split]
        if not self.rows:
            raise ValueError(
                f"No rows with split={split!r} in {self.manifest}"
            )
        for row in self.rows:
            # Both rights axes. The gates that write a manifest already enforce
            # this, and it is re-checked here because a CSV is editable and this
            # is the last code before a model reads the pixels. The two are
            # reported apart so the message names the fix that would work.
            if row.get("permitted_use") != "training_and_evaluation":
                raise ValueError(
                    f"Sample {row.get('sample_id')!r} has permitted_use="
                    f"{row.get('permitted_use')!r}, which does not permit "
                    "training. Attesting cannot widen a licence."
                )
            if row.get("training_permission") != "confirmed":
                raise ValueError(
                    f"Sample {row.get('sample_id')!r} does not have confirmed "
                    "ML-training permission."
                )
            class_name = (
                "authentic"
                if row.get("label") == "authentic"
                else row.get("manipulation_type")
            )
            if class_name not in CLASS_TO_INDEX:
                raise ValueError(
                    f"Sample {row.get('sample_id')!r} has unsupported class "
                    f"{class_name!r}."
                )

    def __len__(self):
        return len(self.rows)

    @property
    def binary_targets(self):
        return [
            1 if row["label"] == "synthetic" else 0
            for row in self.rows
        ]

    @property
    def class_targets(self):
        return [
            CLASS_TO_INDEX[
                "authentic"
                if row["label"] == "authentic"
                else row["manipulation_type"]
            ]
            for row in self.rows
        ]

    def __getitem__(self, index):
        row = self.rows[index]
        media_path = _resolve_path(self.manifest, row["media_path"])
        with Image.open(media_path) as source:
            image = source.convert("RGB")

        class_name = (
            "authentic"
            if row["label"] == "authentic"
            else row["manipulation_type"]
        )
        return {
            "image": self.transform(image),
            "synthetic_target": torch.tensor(
                [1 if row["label"] == "synthetic" else 0],
                dtype=torch.float32,
            ),
            "class_target": torch.tensor(
                CLASS_TO_INDEX[class_name],
                dtype=torch.long,
            ),
            "sample_id": row["sample_id"],
            "manipulation_type": row["manipulation_type"],
            "generator_family": row["generator_family"],
            "provenance_signal_state": row["provenance_signal_state"],
        }
