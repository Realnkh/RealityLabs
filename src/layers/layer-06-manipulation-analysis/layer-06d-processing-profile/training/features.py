"""Absolute region statistics for the Layer 6D processing profile.

## Why these features and not 6E's

6D and 6E are handed the same generated images and must not become one voice.
The split is in the *question*, and the features enforce it:

- **6E** asks "do the two sides of this join disagree?" — every one of its
  features is a *dispersion* statistic: variance across patches, two-means
  separation, spatial coherence of that separation. It is blind to a uniformly
  processed image, because a uniform image has no disagreement in it.
- **6D** asks "what was done to this region?" — every feature here is an
  *absolute* level measured on a homogeneous patch. It is blind to a seam,
  because a seam is a relationship between two regions and this looks at one.

So a globally graded photograph lights up 6D and leaves 6E silent, and a
perfectly matched splice lights up 6E and leaves 6D silent. **Nothing in this
file may be a dispersion statistic.** That is the invariant that keeps them
independent at Layer 10, and it is easy to break by adding "just one" variance
feature.

## What each signature leaves behind

| Signature | Reads as |
|---|---|
| `recompression` | blockiness up on the 8x8 grid |
| `local_smoothing` | high-frequency energy, noise floor and sharpness all down together |
| `sharpening_halos` | overshoot near edges — the halo index — with high frequency *up* |
| `tone_mapping` | luma histogram stretched, clipping at both ends |
| `color_grading` | channel balance shifted off neutral |
| `overlay_composite` | pixels from another capture entirely: no single tell, several at once |
| `geometric_warp` | the hard one. Resampling softens the spectrum slightly and little else |

numpy and Pillow only.
"""

from __future__ import annotations

import numpy as np
from PIL import Image

FEATURE_NAMES = (
    "noise_fine",
    "noise_coarse",
    "noise_ratio",
    "blockiness",
    "highfreq_ratio",
    "spectral_slope",
    "sharpness",
    "edge_density",
    "halo_index",
    "luma_mean",
    "luma_std",
    "luma_skew",
    "highlight_clip",
    "shadow_clip",
    "midtone_contrast",
    "red_balance",
    "blue_balance",
    "saturation_mean",
    "saturation_std",
)

EPSILON = 1e-9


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


def _spectral(luma: np.ndarray):
    spectrum = np.abs(np.fft.fftshift(np.fft.fft2(luma - luma.mean()))) ** 2
    height, width = spectrum.shape
    y, x = np.ogrid[:height, :width]
    radius = np.hypot(y - height / 2, x - width / 2).astype(int)
    limit = max(4, min(height, width) // 2)

    totals = np.bincount(radius.ravel(), spectrum.ravel(), minlength=limit + 1)
    counts = np.bincount(radius.ravel(), minlength=limit + 1)
    profile = totals[1:limit] / np.maximum(counts[1:limit], 1)
    if profile.size < 6:
        return 0.0, 0.0

    midpoint = max(1, profile.size // 4)
    highfreq_ratio = float(np.sum(profile[midpoint:]) / (np.sum(profile) + EPSILON))

    frequencies = np.arange(1, profile.size + 1, dtype=np.float64)
    mask = profile > 0
    if mask.sum() < 6:
        return highfreq_ratio, 0.0
    slope, _ = np.polyfit(np.log(frequencies[mask]), np.log(profile[mask]), 1)
    return highfreq_ratio, float(slope)


def _halo_index(luma: np.ndarray) -> float:
    """Overshoot beside strong edges.

    An unsharp mask pushes pixels adjacent to an edge past the local range, so
    the local extremes spread further than the local gradient explains. Natural
    edges do not overshoot. This is what separates `sharpening_halos` from
    ordinary high-frequency content, which is why it is worth its own feature
    rather than leaning on `highfreq_ratio`.
    """
    if min(luma.shape) < 9:
        return 0.0
    blurred = _box_blur(luma, 2)
    residual = luma - blurred

    gradient_y, gradient_x = np.gradient(luma)
    magnitude = np.hypot(gradient_x, gradient_y)
    threshold = np.percentile(magnitude, 80)
    edges = magnitude >= threshold
    if edges.sum() < 8:
        return 0.0

    overshoot = np.abs(residual[edges]).mean()
    return float(overshoot / (magnitude[edges].mean() + EPSILON))


def load_region(path, bounds):
    """Crop a normalized box and return YCbCr-ish channels in [0, 1]."""
    with Image.open(path) as handle:
        image = handle.convert("RGB")
        width, height = image.size
        left = int(round(bounds["x"] * width))
        top = int(round(bounds["y"] * height))
        right = int(round((bounds["x"] + bounds["width"]) * width))
        bottom = int(round((bounds["y"] + bounds["height"]) * height))
        left = max(0, min(left, width - 2))
        top = max(0, min(top, height - 2))
        right = max(left + 2, min(right, width))
        bottom = max(top + 2, min(bottom, height))
        crop = image.crop((left, top, right, bottom))
        return np.asarray(crop, dtype=np.float64) / 255.0


def extract_features(path, bounds):
    region = load_region(path, bounds)
    if region.ndim != 3 or min(region.shape[:2]) < 24:
        return None

    red, green, blue = region[..., 0], region[..., 1], region[..., 2]
    luma = 0.299 * red + 0.587 * green + 0.114 * blue

    fine = luma - _box_blur(luma, 1)
    coarse = luma - _box_blur(luma, 4)
    noise_fine = float(np.std(fine))
    noise_coarse = float(np.std(coarse))

    highfreq_ratio, spectral_slope = _spectral(luma)

    gradient_y, gradient_x = np.gradient(luma)
    magnitude = np.hypot(gradient_x, gradient_y)

    centred = luma - luma.mean()
    luma_std = float(np.std(luma))

    # Midtone contrast rather than plain std: an S-curve moves the middle of the
    # histogram much more than its ends, which is what distinguishes a tone
    # mapping from a scene that simply has more contrast in it.
    midtones = luma[(luma > 0.25) & (luma < 0.75)]
    midtone_contrast = float(np.std(midtones)) if midtones.size > 32 else 0.0

    green_mean = float(np.mean(green)) + EPSILON
    saturation = np.sqrt((red - luma) ** 2 + (blue - luma) ** 2)

    values = {
        "noise_fine": noise_fine,
        "noise_coarse": noise_coarse,
        "noise_ratio": noise_fine / (noise_coarse + EPSILON),
        "blockiness": _blockiness(luma),
        "highfreq_ratio": highfreq_ratio,
        "spectral_slope": spectral_slope,
        "sharpness": float(np.mean(magnitude)),
        "edge_density": float(np.mean(magnitude > np.percentile(magnitude, 90))),
        "halo_index": _halo_index(luma),
        "luma_mean": float(np.mean(luma)),
        "luma_std": luma_std,
        "luma_skew": float(np.mean(centred**3) / (luma_std**3 + EPSILON)),
        "highlight_clip": float(np.mean(luma > 0.97)),
        "shadow_clip": float(np.mean(luma < 0.03)),
        "midtone_contrast": midtone_contrast,
        "red_balance": float(np.mean(red)) / green_mean,
        "blue_balance": float(np.mean(blue)) / green_mean,
        "saturation_mean": float(np.mean(saturation)),
        "saturation_std": float(np.std(saturation)),
    }

    vector = np.asarray([values[name] for name in FEATURE_NAMES], dtype=np.float64)
    return vector if np.all(np.isfinite(vector)) else None
