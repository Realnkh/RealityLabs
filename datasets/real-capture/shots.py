"""Shot segmentation and frame selection.

Pure functions over a frame-difference signal, kept separate from `video.py` so
the part that decides *what becomes a sample* can be reasoned about and checked
without decoding a video.

The whole module exists to answer one question honestly: **how many independent
samples does a film actually contain?** Not the frame count. Two frames from one
shot share a camera, a lens, a lighting setup, a film stock, a scan, and a codec
history. Every feature the layers in this project read — noise floor, spectral
slope, blockiness, quantization history — is a property of that shared chain, not
of the individual frame.

So the sampling unit is the shot, and `capture_group_id` is a shot. A corpus that
called 5000 frames 5000 samples would report a confident number resting on maybe
300 real observations.
"""

from __future__ import annotations

import numpy as np

# A real cut moves a large fraction of the picture. Below this a "cut" is grain,
# a flicker, or a lighting change within one continuous take, and splitting there
# would hand two capture groups the same camera.
MIN_CUT = 0.08

# Consistent-estimator scaling for the median absolute deviation.
MAD_SCALE = 1.4826


def cut_threshold(diffs, sensitivity=4.0):
    """Adaptive threshold for what counts as a shot boundary.

    Fixed thresholds do not survive contact with real film. A grainy nitrate scan
    has a noise floor an order of magnitude above a clean digital transfer, and a
    constant tuned on one produces either every frame or no frames on the other.

    Median plus a multiple of the MAD adapts to the print. The MIN_CUT floor stops
    a locked-off static film — where the median difference is near zero, so any
    flicker clears the adaptive bar — from shattering into thousands of shots.
    """
    diffs = np.asarray(diffs, dtype=np.float64)
    if diffs.size == 0:
        return MIN_CUT

    median = float(np.median(diffs))
    mad = float(np.median(np.abs(diffs - median))) * MAD_SCALE
    return max(median + sensitivity * mad, MIN_CUT)


def segment_shots(diffs, *, sensitivity=4.0, min_shot_frames=4):
    """Split a difference signal into shots, as [start, end) index pairs.

    `diffs[i]` is the distance between sampled frame `i` and `i + 1`, so a value
    over the threshold means the boundary falls between them.

    Short shots are **dropped, not merged**. Merging is the obvious move and it is
    wrong here: a two-frame flash between two takes belongs to neither, and
    folding it into a neighbour puts two cameras inside one `capture_group_id`.
    That group is what keeps derivatives of one original in one split, so a merge
    would quietly reintroduce the split leakage the grouping exists to prevent.
    Losing a fast cut costs a few frames; corrupting a capture group costs the
    integrity of every split built from it.
    """
    diffs = np.asarray(diffs, dtype=np.float64)
    frame_count = diffs.size + 1
    if frame_count < min_shot_frames:
        return []

    threshold = cut_threshold(diffs, sensitivity)
    cuts = [index + 1 for index, value in enumerate(diffs) if value > threshold]

    bounds = [0, *cuts, frame_count]
    shots = []
    for start, end in zip(bounds, bounds[1:]):
        if end - start >= min_shot_frames:
            shots.append((start, end))
    return shots


def select_frames(shots, *, per_shot=2, edge_margin=1, usable=None):
    """Pick sample indices from each shot, evenly spaced away from its edges.

    `edge_margin` drops frames adjacent to a cut. Dissolves, fades and wipes are
    two shots composited together, so a frame taken there genuinely contains two
    capture histories blended across the whole picture. That is a real composite,
    and filing it as authentic would teach 6E that a blended frame is continuous —
    training the one model this corpus is meant to unblock against itself.

    `usable` is an optional boolean mask; unusable frames are never selected but
    still count toward spacing, so a shot half-covered by a fade still yields
    frames spread across its usable part rather than clustered at one end.
    """
    selected = []
    for start, end in shots:
        first = start + edge_margin
        last = end - edge_margin
        if last <= first:
            continue

        candidates = list(range(first, last))
        if usable is not None:
            candidates = [index for index in candidates if usable[index]]
        if not candidates:
            continue

        take = min(per_shot, len(candidates))
        # Evenly spaced positions inside the candidate list, biased to the middle
        # of the shot rather than its ends.
        for step in range(take):
            position = int((step + 0.5) * len(candidates) / take)
            selected.append(candidates[min(position, len(candidates) - 1)])

    return sorted(set(selected))


def usable_mask(frames, *, min_std=6.0, min_mean=12.0, max_mean=243.0):
    """Mark frames worth sampling.

    Rejects the near-uniform ones: fades to black, fades to white, blank leader,
    and title cards over flat backgrounds. They carry almost no capture statistics,
    and the authentic-distribution model reads exactly those statistics — a corpus
    padded with black frames would fit a distribution centred on "black frame" and
    then report genuine photographs as atypical.

    `frames` is (n, h, w) uint8.
    """
    frames = np.asarray(frames)
    if frames.ndim != 3:
        raise ValueError("frames must be (n, h, w)")

    per_frame = frames.reshape(frames.shape[0], -1).astype(np.float64)
    std = per_frame.std(axis=1)
    mean = per_frame.mean(axis=1)
    return (std >= min_std) & (mean >= min_mean) & (mean <= max_mean)


def frame_differences(frames):
    """Mean absolute difference between consecutive frames, normalized to 0..1."""
    frames = np.asarray(frames)
    if frames.shape[0] < 2:
        return np.zeros(0, dtype=np.float64)

    current = frames[:-1].reshape(frames.shape[0] - 1, -1).astype(np.float64)
    following = frames[1:].reshape(frames.shape[0] - 1, -1).astype(np.float64)
    return np.abs(following - current).mean(axis=1) / 255.0


def effective_sample_size(shot_count, frame_count, detected_shots=None):
    """What the corpus is worth, stated two ways.

    Reported so nobody reads a frame count as a sample count. The honest figure
    for anything that depends on independent observations — a specificity target,
    a calibration split — is the shot count, not the frame count.

    `shot_count` must be the shots that contributed a frame. Segmentation counts
    shots on the timeline, which is a larger number whenever a per-title cap
    truncated the tail, and a shot that yielded no frame is not an observation.
    `detected_shots` carries that larger number under a name that cannot be
    mistaken for sample size; `framesPerShot` divides by the honest one, so a
    figure below the configured `--per-shot` is a signal the denominator is
    wrong rather than a property of the footage.
    """
    reported = {
        "frames": frame_count,
        "shots": shot_count,
        "framesPerShot": (
            round(frame_count / shot_count, 2) if shot_count else 0.0
        ),
    }
    if detected_shots is not None:
        reported["shotsDetected"] = detected_shots
    return reported
