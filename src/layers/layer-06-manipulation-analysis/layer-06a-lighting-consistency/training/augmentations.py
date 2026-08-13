import random

import torch
from torchvision.transforms.functional import gaussian_blur


def _photometric_transform(image, exposure, temperature, gamma):
    transformed = image.clamp(1e-4, 1).pow(gamma)
    temperature_scale = torch.tensor(
        [1 + temperature, 1.0, 1 - temperature],
        dtype=transformed.dtype,
        device=transformed.device,
    ).view(3, 1, 1)
    return (transformed * exposure * temperature_scale).clamp(0, 1)


def _random_source(rng):
    return rng if rng is not None else random


def globally_relight(image, rng=None):
    rng = _random_source(rng)
    return _photometric_transform(
        image,
        exposure=rng.uniform(0.72, 1.3),
        temperature=rng.uniform(-0.16, 0.16),
        gamma=rng.uniform(0.78, 1.28),
    )


def locally_relight(image, subject_mask, rng=None):
    rng = _random_source(rng)
    height, width = subject_mask.shape[-2:]
    kernel = max(5, round(min(height, width) * 0.035))
    if kernel % 2 == 0:
        kernel += 1
    feathered_mask = gaussian_blur(subject_mask, [kernel, kernel]).clamp(0, 1)
    altered = _photometric_transform(
        image,
        exposure=rng.choice(
            [rng.uniform(0.42, 0.7), rng.uniform(1.35, 1.75)]
        ),
        temperature=rng.choice(
            [rng.uniform(-0.34, -0.18), rng.uniform(0.18, 0.34)]
        ),
        gamma=rng.choice(
            [rng.uniform(0.58, 0.78), rng.uniform(1.3, 1.65)]
        ),
    )
    composite = image * (1 - feathered_mask) + altered * feathered_mask
    return composite.clamp(0, 1), (feathered_mask >= 0.08).float()


def make_insufficient_view(image, rng=None):
    rng = _random_source(rng)
    if rng.random() < 0.5:
        return (image * rng.uniform(0.03, 0.12)).clamp(0, 1)

    kernel = max(9, round(min(image.shape[-2:]) * 0.09))
    if kernel % 2 == 0:
        kernel += 1
    blurred = gaussian_blur(image, [kernel, kernel])
    mean = blurred.mean(dim=(-2, -1), keepdim=True)
    return (mean + (blurred - mean) * 0.12).clamp(0, 1)
