"""Spectral signature of upsampled and generated imagery.

A diffusion image is not drawn pixel by pixel. It is decoded from a latent by a
VAE whose final stages are transposed convolutions, and a transposed convolution
is *zero-insertion followed by a filter*. Zero-insertion replicates the spectrum:
content that was at frequency f reappears at the sampling frequency minus f. The
filter suppresses those replicas but never removes them, so a decoded image keeps
faint periodic peaks at simple fractions of Nyquist that a camera image has no
mechanism to produce.

That is what this measures. It is decoder physics, not appearance, which is why
it stays independent of a learned classifier trained on how generated images
look.

## The confound that decides whether this works

**JPEG blocking produces peaks in the same places.** An 8-pixel block period puts
energy at 0.25 of Nyquist and its harmonics at 0.50, 0.75 and 1.00 — and 2x
upsampling puts its replica at exactly 0.50. They collide.

Any implementation that ignores this detects JPEG quality and reports it as
generation. So the peaks are measured in two separate families — on the JPEG grid
and off it — and `offgrid_peak` is the one that carries information about a
decoder. `grid_peak` is reported beside it so the collision is visible rather
than silently folded in.

numpy and Pillow only.
"""

from __future__ import annotations

import numpy as np
from PIL import Image

FEATURE_NAMES = (
    "rolloff_slope",     # log-log slope of the radial power spectrum
    "slope_break",       # how much the slope changes between low and high band
    "offgrid_peak",      # strongest detrended peak away from JPEG grid frequencies
    "offgrid_radius",    # where it sits, as a fraction of Nyquist
    "grid_peak",         # strongest peak ON the JPEG grid — the confound, reported
    "nyquist_excess",    # energy at on-axis Nyquist vs the power law's prediction
    "corner_excess",     # energy at the (0.5, 0.5) corner — the stride-2 signature
    "axial_ratio",       # energy on the horizontal/vertical axes vs off them
    "residual_energy",   # total departure from a clean power law
)

EPSILON = 1e-12

# 8-pixel JPEG blocks put energy at 0.25 of Nyquist and its harmonics.
JPEG_GRID_RADII = (0.25, 0.50, 0.75, 1.00)
GRID_TOLERANCE = 0.03


def load_luma(path, max_edge: int = 512):
    """Square, centre-cropped luma in [0, 1].

    Square because a radial profile over a non-square spectrum mixes different
    frequency scales along each axis; centre-cropped rather than resized because
    resizing would impose this script's own resampling signature on every image
    it measures, which is the one thing it must never do.
    """
    with Image.open(path) as handle:
        image = handle.convert("RGB")
        width, height = image.size
        side = min(width, height)
        left = (width - side) // 2
        top = (height - side) // 2
        image = image.crop((left, top, left + side, top + side))
        if side > max_edge:
            offset = (side - max_edge) // 2
            image = image.crop((offset, offset, offset + max_edge, offset + max_edge))
        array = np.asarray(image, dtype=np.float64) / 255.0

    if array.ndim != 3:
        return None
    luma = 0.299 * array[..., 0] + 0.587 * array[..., 1] + 0.114 * array[..., 2]
    return luma if min(luma.shape) >= 64 else None


def power_spectrum(luma: np.ndarray):
    """Windowed 2D power spectrum, DC at centre.

    The Hann window is not cosmetic. Without it the image edges act as a step
    discontinuity and leak a bright cross along the frequency axes — which would
    land directly on top of `axial_ratio`, the feature meant to detect
    checkerboard artifacts, and manufacture the signal this is looking for.
    """
    height, width = luma.shape
    window = np.hanning(height)[:, None] * np.hanning(width)[None, :]
    windowed = (luma - luma.mean()) * window
    return np.abs(np.fft.fftshift(np.fft.fft2(windowed))) ** 2


def radial_profile(spectrum: np.ndarray):
    """Mean power per radius, and the matching radii as fractions of Nyquist.

    The profile runs past 1.0, out to the spectrum's corners at ~1.41. That is
    not a detail: stride-2 zero insertion puts its strongest component at
    frequency (0.5, 0.5) cycles/pixel, which is the *corner*, and a profile that
    stopped at on-axis Nyquist would be structurally blind to the exact artifact
    this module exists to find. An earlier version of this function did stop
    there and measured checkerboards at chance.
    """
    height, width = spectrum.shape
    centre_y, centre_x = height / 2.0, width / 2.0
    y, x = np.ogrid[:height, :width]
    radius = np.hypot(y - centre_y, x - centre_x)

    nyquist = float(min(centre_y, centre_x))
    limit = int(np.ceil(radius.max()))
    bins = radius.astype(int)
    totals = np.bincount(bins.ravel(), spectrum.ravel(), minlength=limit + 1)
    counts = np.bincount(bins.ravel(), minlength=limit + 1)

    # Radii beyond the corners of the shifted array have too few samples to mean
    # anything, so bins with thin support are dropped rather than averaged.
    keep = counts[1:limit] >= 8
    profile = (totals[1:limit] / np.maximum(counts[1:limit], 1))[keep]
    fractions = (np.arange(1, limit, dtype=np.float64) / nyquist)[keep]
    return profile, fractions


def axial_ratio(spectrum: np.ndarray) -> float:
    """Energy on the frequency axes relative to off them.

    This reads *separable resampling* — a bilinear or bicubic resize filters rows
    and columns independently and concentrates its residue on the axes. It does
    **not** read the diagonal checkerboard, which lands at the corner and is what
    `corner_excess` measures. The two are different artifacts from different
    operations and were conflated in an earlier version of this file.
    """
    height, width = spectrum.shape
    centre_y, centre_x = height // 2, width // 2
    band = max(2, min(height, width) // 128)

    axial = np.concatenate(
        [
            spectrum[centre_y - band : centre_y + band + 1, :].ravel(),
            spectrum[:, centre_x - band : centre_x + band + 1].ravel(),
        ]
    )

    mask = np.ones(spectrum.shape, dtype=bool)
    mask[centre_y - band : centre_y + band + 1, :] = False
    mask[:, centre_x - band : centre_x + band + 1] = False
    off_axis = spectrum[mask]

    if axial.size == 0 or off_axis.size == 0:
        return 0.0
    return float(np.mean(axial) / (np.mean(off_axis) + EPSILON))


def extract_features(path, max_edge: int = 512):
    luma = load_luma(path, max_edge)
    if luma is None:
        return None

    spectrum = power_spectrum(luma)
    profile, fractions = radial_profile(spectrum)
    if profile.size < 32:
        return None

    usable = profile > 0
    if usable.sum() < 24:
        return None

    log_frequency = np.log(fractions[usable])
    log_power = np.log(profile[usable])

    # The power law is fitted on the mid band. The lowest frequencies carry scene
    # content rather than sensor or decoder behaviour, and the very top is where
    # the artifact lives — fitting through it would absorb the thing being looked
    # for into the baseline.
    band = (fractions[usable] >= 0.10) & (fractions[usable] <= 0.70)
    if band.sum() < 12:
        return None

    slope, intercept = np.polyfit(log_frequency[band], log_power[band], 1)
    residual = log_power - (slope * log_frequency + intercept)

    # Robust noise scale, so a peak is measured in sigmas rather than in units
    # that depend on how textured the picture is.
    noise = np.median(np.abs(residual - np.median(residual))) * 1.4826 + EPSILON

    radii = fractions[usable]
    on_grid = np.zeros(radii.shape, dtype=bool)
    for grid_radius in JPEG_GRID_RADII:
        on_grid |= np.abs(radii - grid_radius) < GRID_TOLERANCE

    upper = radii >= 0.15
    offgrid_mask = upper & ~on_grid
    grid_mask = upper & on_grid

    if offgrid_mask.sum() >= 4:
        offgrid_values = residual[offgrid_mask] / noise
        best = int(np.argmax(offgrid_values))
        offgrid_peak = float(offgrid_values[best])
        offgrid_radius = float(radii[offgrid_mask][best])
    else:
        offgrid_peak, offgrid_radius = 0.0, 0.0

    grid_peak = (
        float(np.max(residual[grid_mask] / noise)) if grid_mask.sum() >= 2 else 0.0
    )

    # A second slope over the top of the band. Upsampled content often falls off
    # steeply and then shelves, which one straight line cannot express.
    high = fractions[usable] > 0.70
    if high.sum() >= 8:
        high_slope, _ = np.polyfit(log_frequency[high], log_power[high], 1)
        slope_break = float(high_slope - slope)
    else:
        slope_break = 0.0

    top = (radii >= 0.90) & (radii <= 1.02)
    nyquist_excess = float(np.mean(residual[top] / noise)) if top.sum() >= 3 else 0.0

    # The corner band. Stride-2 zero insertion puts its strongest component at
    # (0.5, 0.5) cycles/pixel, which is radius sqrt(2) in these units.
    corner = radii >= 1.25
    corner_excess = float(np.max(residual[corner] / noise)) if corner.sum() >= 3 else 0.0

    values = {
        "rolloff_slope": float(slope),
        "slope_break": slope_break,
        "offgrid_peak": offgrid_peak,
        "offgrid_radius": offgrid_radius,
        "grid_peak": grid_peak,
        "nyquist_excess": nyquist_excess,
        "corner_excess": corner_excess,
        "axial_ratio": axial_ratio(spectrum),
        "residual_energy": float(np.sqrt(np.mean(residual**2)) / noise),
    }

    vector = np.asarray([values[name] for name in FEATURE_NAMES], dtype=np.float64)
    return vector if np.all(np.isfinite(vector)) else None
