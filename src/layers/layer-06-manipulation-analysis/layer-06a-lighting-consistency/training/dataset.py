import csv
import hashlib
import random
from pathlib import Path

import torch
from PIL import Image
from torch.utils.data import Dataset
from torchvision.transforms.functional import pil_to_tensor

from augmentations import globally_relight, locally_relight, make_insufficient_view


BRANCH_NAMES = ("original", "global", "local", "insufficient")
TRANSFORMATION_VERSION = "lighting-self-supervision-v2"
IMAGENET_MEAN = torch.tensor([0.485, 0.456, 0.406]).view(3, 1, 1)
IMAGENET_STD = torch.tensor([0.229, 0.224, 0.225]).view(3, 1, 1)


def _resolve_path(manifest_path, value):
    path = Path(value)
    if not path.is_absolute():
        path = manifest_path.parent / path
    return path.resolve()


def _letterbox(image, mask, size):
    source_width, source_height = image.size
    scale = min(size / source_width, size / source_height)
    resized = (
        max(1, round(source_width * scale)),
        max(1, round(source_height * scale)),
    )
    image = image.resize(resized, Image.Resampling.LANCZOS)
    mask = mask.resize(resized, Image.Resampling.BILINEAR)

    image_canvas = Image.new("RGB", (size, size), (127, 127, 127))
    mask_canvas = Image.new("L", (size, size), 0)
    offset = ((size - resized[0]) // 2, (size - resized[1]) // 2)
    image_canvas.paste(image, offset)
    mask_canvas.paste(mask, offset)
    return image_canvas, mask_canvas


def _normalize(image):
    return (image - IMAGENET_MEAN) / IMAGENET_STD


def _branch(image, anomaly_target, sufficiency_target, mask):
    return {
        "image": _normalize(image),
        "anomaly_target": torch.tensor([anomaly_target], dtype=torch.float32),
        "sufficiency_target": torch.tensor(
            [sufficiency_target], dtype=torch.float32
        ),
        "mask_target": mask,
    }


class LightingConsistencyDataset(Dataset):
    def __init__(
        self,
        manifest,
        split,
        input_size=384,
        training=None,
        seed=1337,
    ):
        self.manifest = Path(manifest).resolve()
        self.input_size = input_size
        self.split = split
        self.training = split == "train" if training is None else training
        self.seed = seed
        with self.manifest.open("r", encoding="utf-8-sig", newline="") as handle:
            rows = list(csv.DictReader(handle))

        self.rows = [row for row in rows if row.get("split") == split]
        if not self.rows:
            raise ValueError(f"No rows with split={split!r} in {self.manifest}")

        required = {
            "image_path",
            "mask_path",
            "split",
            "person_id",
            "scene_id",
            "source_id",
            "license",
            "terms_snapshot",
            "permitted_use",
            "training_permission",
        }
        missing = required.difference(rows[0])
        if missing:
            raise ValueError(f"Manifest is missing columns: {sorted(missing)}")
        # Both rights axes, checked here as well as at every gate that writes
        # them. This is the last code between a manifest and a model reading the
        # pixels, and a CSV is editable — a row asserting `confirmed` under a
        # licence that permits only evaluation must not train because the
        # builder that would have caught it was bypassed.
        not_permitted = [
            index + 2
            for index, row in enumerate(rows)
            if row.get("permitted_use") != "training_and_evaluation"
        ]
        if not_permitted:
            raise ValueError(
                "Manifest contains rows whose terms do not permit training "
                f"(permitted_use != 'training_and_evaluation'): {not_permitted[:10]}"
            )
        unconfirmed = [
            index + 2
            for index, row in enumerate(rows)
            if row.get("training_permission") != "confirmed"
        ]
        if unconfirmed:
            raise ValueError(
                "Manifest contains rows without confirmed training permission: "
                f"{unconfirmed[:10]}"
            )
        missing_rights = [
            index + 2
            for index, row in enumerate(rows)
            if not row.get("source_id")
            or not row.get("license")
            or not row.get("terms_snapshot")
        ]
        if missing_rights:
            raise ValueError(
                "Manifest contains rows without complete rights metadata: "
                f"{missing_rights[:10]}"
            )

    def __len__(self):
        return len(self.rows)

    def _rng(self, index):
        if self.training:
            return None
        row = self.rows[index]
        identity = "\0".join(
            (
                str(self.seed),
                self.split,
                row["image_path"],
                row["person_id"],
                row["scene_id"],
                TRANSFORMATION_VERSION,
            )
        )
        digest = hashlib.sha256(identity.encode("utf-8")).digest()
        return random.Random(int.from_bytes(digest[:8], "big"))

    def __getitem__(self, index):
        row = self.rows[index]
        image_path = _resolve_path(self.manifest, row["image_path"])
        mask_path = _resolve_path(self.manifest, row["mask_path"])

        with Image.open(image_path) as source_image:
            image = source_image.convert("RGB")
        with Image.open(mask_path) as source_mask:
            mask = source_mask.convert("L")

        image, mask = _letterbox(image, mask, self.input_size)
        image_tensor = pil_to_tensor(image).float() / 255
        mask_tensor = (pil_to_tensor(mask).float() / 255).clamp(0, 1)
        zero_mask = torch.zeros_like(mask_tensor)
        rng = self._rng(index)

        global_image = globally_relight(image_tensor, rng=rng)
        local_image, changed_mask = locally_relight(
            image_tensor,
            mask_tensor,
            rng=rng,
        )
        insufficient_image = make_insufficient_view(image_tensor, rng=rng)

        return {
            "original": _branch(image_tensor, 0, 1, zero_mask),
            "global": _branch(global_image, 0, 1, zero_mask),
            "local": _branch(local_image, 1, 1, changed_mask),
            "insufficient": _branch(insufficient_image, 0, 0, zero_mask),
            "metadata": {
                "image_path": str(image_path),
                "person_id": row["person_id"],
                "scene_id": row["scene_id"],
            },
        }


def stack_training_branches(batch, device):
    output = {}
    for key in ("image", "anomaly_target", "sufficiency_target", "mask_target"):
        output[key] = torch.cat(
            [batch[name][key] for name in BRANCH_NAMES], dim=0
        ).to(device)
    return output
