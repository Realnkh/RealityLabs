"""Capture-condition features for the authentic-distribution model.

This model answers "is this input inside the distribution the supervised models
were trained on", so the features describe **how the image was captured and
encoded**, never what it depicts.

That restriction is load-bearing, not stylistic. A one-class model built on
semantic features flags unusual *subjects* — unusual faces, unusual skin tones,
unusual makeup — which is both a specificity failure and a fairness failure.
Built on capture statistics it flags unusual *cameras and codecs*, which is the
nuisance variable several supervised layers read directly (6E's blockiness and
DCT energy are literally quantization features). Those are the inputs on which
every layer's baseline can be wrong at once, and they are exactly what this
should catch.

Nothing here is imported from a layer's training pipeline. A small amount of
duplication with 6E's `features.py` is deliberate: the two answer different
questions at different scopes and will diverge.

numpy and Pillow only.
"""

from __future__ import annotations

import numpy as np
from PIL import Image

FEATURE_NAMES = (
    "noise_fine",           # residual energy at radius 1
    "noise_coarse",         # residual energy at radius 4
    "noise_ratio",          # fine/coarse — sensor noise vs denoised-then-sharpened
    "blockiness",           # energy on the JPEG 8x8 grid vs off it
    "highfreq_ratio",       # fraction of spectral energy above the midband
    "spectral_slope",       # log-log slope of the radial power spectrum
    "sharpness",            # mean gradient magnitude
    "luma_mean",
    "luma_std",
    "luma_skew",
    "highlight_clip",       # fraction at the top of the range
    "shadow_clip",          # fraction at the bottom
    "saturation_mean",
    "saturation_std",
    "chroma_bandwidth",     # chroma high-frequency vs luma — subsampling signature
    "aspect_ratio",
    "megapixels",
)

EPSILON = 1e-9
MAX_EDGE = 768


def _box_blur(channel: np.ndarray, radius: int) -> np.ndarray:
    height, width = channel.shape
    size = 2 * radius + 1
    padded = np.pad(channel, radius, mode="edge")
    integral = np.zeros((padded.shape[0] + 1, padded.shape[1] + 1))
    integral[1:, 1:] = padded.cumsum(axis=0).cumsum(axis=1)
    return (
        integral[size : size + height, size : size + width]
        - integral[:height, size : size + width]
        - integral[size : size + height, :width]
        + integral[:height, :width]
    ) / (size * size)


def _blockiness(luma: np.ndarray) -> float:
    if luma.shape[0] < 17 or luma.shape[1] < 17:
        return 0.0
    vertical = np.abs(np.diff(luma, axis=0))
    horizontal = np.abs(np.diff(luma, axis=1))

    on_grid = np.mean(vertical[7::8]) + np.mean(horizontal[:, 7::8])

    rows = np.ones(vertical.shape[0], dtype=bool)
    rows[7::8] = False
    columns = np.ones(horizontal.shape[1], dtype=bool)
    columns[7::8] = False
    off_grid = np.mean(vertical[rows]) + np.mean(horizontal[:, columns])

    return float(on_grid / (off_grid + EPSILON))


def _radial_spectrum(luma: np.ndarray):
    windowed = luma - luma.mean()
    spectrum = np.abs(np.fft.fftshift(np.fft.fft2(windowed))) ** 2

    height, width = spectrum.shape
    y, x = np.ogrid[:height, :width]
    radius = np.hypot(y - height / 2, x - width / 2).astype(int)
    limit = min(height, width) // 2

    profile = np.bincount(radius.ravel(), spectrum.ravel(), minlength=limit + 1)
    counts = np.bincount(radius.ravel(), minlength=limit + 1)
    profile = profile[1:limit] / np.maximum(counts[1:limit], 1)
    return profile


def _spectral_slope(profile: np.ndarray) -> float:
    """Natural images fall off roughly as 1/f^2. Resampling, upscaling and heavy
    denoising all bend this slope, which is why it separates capture pipelines."""
    if profile.size < 8:
        return 0.0
    frequencies = np.arange(1, profile.size + 1, dtype=np.float64)
    mask = profile > 0
    if mask.sum() < 8:
        return 0.0
    slope, _ = np.polyfit(np.log(frequencies[mask]), np.log(profile[mask]), 1)
    return float(slope)


def load_image(path, max_edge: int = MAX_EDGE):
    """Load as YCbCr float. Large images are downscaled to a common working size
    so that resolution alone does not dominate the distance — resolution enters
    as its own feature instead."""
    with Image.open(path) as handle:
        original_width, original_height = handle.size
        image = handle.convert("YCbCr")
        longest = max(image.size)
        if longest > max_edge:
            scale = max_edge / longest
            image = image.resize(
                (max(1, int(image.size[0] * scale)), max(1, int(image.size[1] * scale))),
                Image.BICUBIC,
            )
        array = np.asarray(image, dtype=np.float64) / 255.0
    return array, (original_width, original_height)


def extract_features(path):
    """Feature vector describing how this image was captured and encoded."""
    array, (original_width, original_height) = load_image(path)
    if array.ndim != 3 or array.shape[0] < 32 or array.shape[1] < 32:
        return None

    luma = array[..., 0]
    blue_difference = array[..., 1] - 0.5
    red_difference = array[..., 2] - 0.5
    saturation = np.sqrt(blue_difference**2 + red_difference**2)

    fine = luma - _box_blur(luma, 1)
    coarse = luma - _box_blur(luma, 4)
    noise_fine = float(np.std(fine))
    noise_coarse = float(np.std(coarse))

    profile = _radial_spectrum(luma)
    midpoint = max(1, profile.size // 4)
    highfreq_ratio = float(
        np.sum(profile[midpoint:]) / (np.sum(profile) + EPSILON)
    )

    gradient_y, gradient_x = np.gradient(luma)
    sharpness = float(np.mean(np.hypot(gradient_x, gradient_y)))

    centred = luma - luma.mean()
    luma_std = float(np.std(luma))
    luma_skew = float(np.mean(centred**3) / (luma_std**3 + EPSILON))

    chroma_gradient = float(
        np.mean(np.abs(np.diff(blue_difference, axis=1)))
        + np.mean(np.abs(np.diff(red_difference, axis=1)))
    )
    luma_gradient = float(np.mean(np.abs(np.diff(luma, axis=1))))

    values = {
        "noise_fine": noise_fine,
        "noise_coarse": noise_coarse,
        "noise_ratio": noise_fine / (noise_coarse + EPSILON),
        "blockiness": _blockiness(luma),
        "highfreq_ratio": highfreq_ratio,
        "spectral_slope": _spectral_slope(profile),
        "sharpness": sharpness,
        "luma_mean": float(np.mean(luma)),
        "luma_std": luma_std,
        "luma_skew": luma_skew,
        "highlight_clip": float(np.mean(luma > 0.98)),
        "shadow_clip": float(np.mean(luma < 0.02)),
        "saturation_mean": float(np.mean(saturation)),
        "saturation_std": float(np.std(saturation)),
        "chroma_bandwidth": chroma_gradient / (luma_gradient + EPSILON),
        "aspect_ratio": original_width / max(original_height, 1),
        "megapixels": (original_width * original_height) / 1e6,
    }

    vector = np.asarray([values[name] for name in FEATURE_NAMES], dtype=np.float64)
    if not np.all(np.isfinite(vector)):
        return None
    return vector
