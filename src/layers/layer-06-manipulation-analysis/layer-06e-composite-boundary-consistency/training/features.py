"""Forensic features for composite-boundary continuity.

The mechanism 6E reads is *statistical continuity across a join*, not appearance.
That distinction is what keeps 6E an independent voice from 6C at Layer 10, so it
is encoded here explicitly rather than left for a network to discover: a model
trained on raw pixels would be free to learn "this looks generated", which is
6C's measurement, and two providers that fail together are one voice.

The unit of annotation is a box, not a traced curve, so the features describe the
box as a population of small patches and ask one question of it:

    do these patches form *two* populations that are *spatially separated*?

An intact join is one capture throughout: patch statistics vary smoothly and any
clustering is spatially incoherent. A composite seam splits the box into two
populations that fall on either side of a line. Texture alone produces the first
half of that signature; only a seam produces both.

No scipy. numpy and Pillow only, so the training environment stays small.
"""

from __future__ import annotations

import numpy as np
from PIL import Image

# Per-patch measures. Each becomes four box-level statistics below.
MEASURES = (
    "noise",       # residual energy after a local blur — sensor/compression noise
    "highfreq",    # fraction of energy above the midband
    "dct",         # 8x8 DCT high-coefficient energy
    "blockiness",  # discontinuity on the JPEG 8x8 grid — quantization history
    "luma",        # mean brightness
    "chroma",      # mean chroma magnitude
)

# Statistics computed over the patch population of one box.
STATISTICS = ("dispersion", "iqr_ratio", "separation", "coherence")

FEATURE_NAMES = tuple(
    f"{measure}_{statistic}" for measure in MEASURES for statistic in STATISTICS
) + ("patch_count", "detail")

EPSILON = 1e-6


def _box_blur(channel: np.ndarray, radius: int = 2) -> np.ndarray:
    """Box blur via a summed-area table. Avoids a scipy dependency."""
    height, width = channel.shape
    size = 2 * radius + 1
    padded = np.pad(channel, radius, mode="edge")

    # Zero-prepended so the four-corner formula needs no special case at 0.
    integral = np.zeros((padded.shape[0] + 1, padded.shape[1] + 1))
    integral[1:, 1:] = padded.cumsum(axis=0).cumsum(axis=1)

    lower_right = integral[size : size + height, size : size + width]
    upper_right = integral[:height, size : size + width]
    lower_left = integral[size : size + height, :width]
    upper_left = integral[:height, :width]

    return (lower_right - upper_right - lower_left + upper_left) / (size * size)


def _dct_matrix(size: int = 8) -> np.ndarray:
    indices = np.arange(size)
    matrix = np.cos(np.pi * (2 * indices[None, :] + 1) * indices[:, None] / (2 * size))
    matrix *= np.sqrt(2.0 / size)
    matrix[0] /= np.sqrt(2.0)
    return matrix


_DCT_8 = _dct_matrix(8)


def _dct_high_energy(patch: np.ndarray) -> float:
    """Energy outside the top-left 3x3 of the 8x8 DCT, averaged over blocks."""
    height = (patch.shape[0] // 8) * 8
    width = (patch.shape[1] // 8) * 8
    if height < 8 or width < 8:
        return 0.0

    blocks = (
        patch[:height, :width]
        .reshape(height // 8, 8, width // 8, 8)
        .transpose(0, 2, 1, 3)
        .reshape(-1, 8, 8)
    )
    coefficients = _DCT_8 @ blocks @ _DCT_8.T
    total = np.sum(coefficients**2, axis=(1, 2))
    low = np.sum(coefficients[:, :3, :3] ** 2, axis=(1, 2))
    return float(np.mean((total - low) / (total + EPSILON)))


def _blockiness(patch: np.ndarray) -> float:
    """Ratio of gradient energy on the 8x8 grid to gradient energy off it.

    Two regions that passed through different quantizers carry different block
    structure even after they are blended, which is why this survives a seam that
    is visually invisible.
    """
    if patch.shape[0] < 17 or patch.shape[1] < 17:
        return 0.0

    vertical = np.abs(np.diff(patch, axis=0))
    horizontal = np.abs(np.diff(patch, axis=1))

    on_rows = vertical[7::8]
    on_columns = horizontal[:, 7::8]
    on_grid = np.mean(on_rows) + np.mean(on_columns)

    off_mask_rows = np.ones(vertical.shape[0], dtype=bool)
    off_mask_rows[7::8] = False
    off_mask_columns = np.ones(horizontal.shape[1], dtype=bool)
    off_mask_columns[7::8] = False
    off_grid = np.mean(vertical[off_mask_rows]) + np.mean(horizontal[:, off_mask_columns])

    return float(on_grid / (off_grid + EPSILON))


def _patch_measures(luma: np.ndarray, chroma: np.ndarray) -> dict:
    residual = luma - _box_blur(luma)
    spectrum = np.abs(np.fft.rfft2(luma - luma.mean()))
    midpoint = max(1, spectrum.shape[0] // 4)

    return {
        "noise": float(np.std(residual)),
        "highfreq": float(
            np.sum(spectrum[midpoint:]) / (np.sum(spectrum) + EPSILON)
        ),
        "dct": _dct_high_energy(luma),
        "blockiness": _blockiness(luma),
        "luma": float(np.mean(luma)),
        "chroma": float(np.mean(chroma)),
    }


def _two_means(values: np.ndarray) -> tuple[np.ndarray, float]:
    """1-D 2-means on a sorted split. Returns assignment and separation ratio.

    Separation is between-cluster variance over within-cluster variance: high
    when the patches genuinely form two populations, near zero when they form
    one. Scanning every split point is exact for 1-D and costs nothing at these
    sizes, so there is no initialisation to get unlucky with.
    """
    if values.size < 4:
        return np.zeros(values.size, dtype=int), 0.0

    order = np.argsort(values)
    ordered = values[order]
    total_variance = float(np.var(ordered))
    if total_variance < EPSILON:
        return np.zeros(values.size, dtype=int), 0.0

    best_score = -1.0
    best_index = 1
    for index in range(1, ordered.size):
        left, right = ordered[:index], ordered[index:]
        within = (left.size * np.var(left) + right.size * np.var(right)) / ordered.size
        between = total_variance - within
        score = between / (within + EPSILON)
        if score > best_score:
            best_score = score
            best_index = index

    assignment = np.zeros(values.size, dtype=int)
    assignment[order[best_index:]] = 1
    return assignment, float(best_score)


def _spatial_coherence(assignment: np.ndarray, positions: np.ndarray) -> float:
    """How linearly separable the two clusters are in space.

    This is the feature that separates a seam from ordinary texture. Texture
    gives two intensity populations scattered across the box; a seam gives two
    populations lying on either side of a line. Returns the best accuracy over a
    sweep of orientations, rescaled so chance maps to 0.
    """
    if assignment.min() == assignment.max() or positions.shape[0] < 4:
        return 0.0

    best = 0.5
    for angle in np.linspace(0.0, np.pi, 12, endpoint=False):
        projected = positions @ np.array([np.cos(angle), np.sin(angle)])
        order = np.argsort(projected)
        labels = assignment[order]
        # Best threshold along this direction: cumulative agreement either way.
        ones = np.cumsum(labels)
        zeros = np.cumsum(1 - labels)
        total_ones = ones[-1]
        total_zeros = zeros[-1]
        forward = (zeros + (total_ones - ones)) / labels.size
        backward = (ones + (total_zeros - zeros)) / labels.size
        best = max(best, float(forward.max()), float(backward.max()))

    return float((best - 0.5) * 2.0)


def patch_grid(image: np.ndarray, bounds: dict, patch_size: int, stride: int):
    """Yield (luma, chroma, centre) for each patch inside a normalized box."""
    height, width = image.shape[:2]
    left = int(round(bounds["x"] * width))
    top = int(round(bounds["y"] * height))
    right = int(round((bounds["x"] + bounds["width"]) * width))
    bottom = int(round((bounds["y"] + bounds["height"]) * height))

    left = max(0, min(left, width - 1))
    top = max(0, min(top, height - 1))
    right = max(left + 1, min(right, width))
    bottom = max(top + 1, min(bottom, height))

    for y in range(top, bottom - patch_size + 1, stride):
        for x in range(left, right - patch_size + 1, stride):
            window = image[y : y + patch_size, x : x + patch_size]
            luma = window[..., 0]
            chroma = np.sqrt(window[..., 1] ** 2 + window[..., 2] ** 2)
            centre = ((x + patch_size / 2) / width, (y + patch_size / 2) / height)
            yield luma, chroma, centre


def load_image(path) -> np.ndarray:
    """Load as float YCbCr in [0, 1], centred chroma. Never returns raw RGB."""
    with Image.open(path) as handle:
        converted = handle.convert("YCbCr")
        array = np.asarray(converted, dtype=np.float64) / 255.0
    array[..., 1] -= 0.5
    array[..., 2] -= 0.5
    return array


def extract_features(
    image: np.ndarray, bounds: dict, patch_size: int = 32, stride: int = 16
):
    """Feature vector for one annotated box, plus the detail measure.

    Returns (features, detail, patch_count). `detail` is how much high-frequency
    content survived compression in this box. 6E's runtime contract rejects a
    result that cannot say the band it reads was present, so a box below the
    detail floor must abstain rather than score — the same rule, enforced at
    training time so the model is never fitted on boxes it could not read.
    """
    measures = {name: [] for name in MEASURES}
    positions = []

    for luma, chroma, centre in patch_grid(image, bounds, patch_size, stride):
        values = _patch_measures(luma, chroma)
        for name in MEASURES:
            measures[name].append(values[name])
        positions.append(centre)

    patch_count = len(positions)
    if patch_count < 4:
        return None, 0.0, patch_count

    position_array = np.asarray(positions, dtype=np.float64)
    features = []

    for name in MEASURES:
        values = np.asarray(measures[name], dtype=np.float64)
        scale = float(np.mean(np.abs(values))) + EPSILON

        dispersion = float(np.std(values)) / scale
        quartiles = np.percentile(values, [25, 75])
        iqr_ratio = float(quartiles[1] - quartiles[0]) / scale
        assignment, separation = _two_means(values)
        coherence = _spatial_coherence(assignment, position_array)

        features.extend([dispersion, iqr_ratio, separation, coherence])

    detail = float(np.mean(measures["highfreq"]))
    features.extend([float(patch_count), detail])

    return np.asarray(features, dtype=np.float64), detail, patch_count
