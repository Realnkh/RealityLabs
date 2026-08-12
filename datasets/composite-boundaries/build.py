"""Generate composite joins with exact ground truth for Layer 6E.

Hand-annotation is the bottleneck in this project, and for boundary continuity it
is also unnecessary: if the composite is *made* here, the seam location is known
to the pixel and the label is `known` rather than `inferred` by construction.

Every image yields both classes. A composite carries a join where two capture
histories meet; the same image also yields an authentic control box drawn well
away from that join. 6E is a continuity test and refuses to train without both.

## What this is not

**These are not deepfakes.** A feathered splice is not a face swap, and a model
trained only on this learns to detect *this script*. Use it to bootstrap the
pipeline, to calibrate, and to supply hard negatives — not as a substitute for
real manipulated media.

Two design choices exist to make the task honest rather than trivially easy:

- **Seams are never rectangles.** Ellipses and polygons with feathering from 1 to
  9 pixels. An unfeathered rectangular paste is detectable by anything and would
  produce a model that looks excellent and transfers nowhere.
- **The final encode is varied.** If every composite ended at one JPEG quality,
  "composite" and "that quality" would be the same feature.

Regions are labelled `arbitrary_region`, never `hairline` or `jawline`. This
script has no face detection and inventing anatomical labels would put false
ground truth into the corpus. That costs nothing: 6E's trainer deliberately
excludes `boundary_kind` from its features, so an arbitrary-region join teaches
the mechanism exactly as well.

Python rather than JS, unlike `datasets/lighting-people/`, because the mechanism
being manufactured *is* JPEG quantization history and Pillow already ships with
the 6E trainer.

    python build.py --authentic ./corpus/authentic --out ./corpus/boundaries
"""

from __future__ import annotations

import argparse
import csv
import io
import json
from datetime import date
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}

# Each manipulation forces a different physical discontinuity, so a model cannot
# pass by learning one of them.
MANIPULATIONS = (
    "recompress",   # region carries a different quantization history
    "rescale",      # region downscaled then upsampled — the generated-content signature
    "denoise",      # region smoothed, its noise floor removed
    "noise",        # region given noise that does not match the sensor
    "splice",       # region taken from a different image entirely
    "tone_curve",   # region pushed through an S-curve
    "color_grade",  # region's channel gains shifted
    "sharpen",      # unsharp mask, leaving halos
    "warp",         # local geometric displacement
)

SIGNAL_FOR = {
    "recompress": "quantization_discontinuity",
    "rescale": "frequency_discontinuity",
    "denoise": "noise_discontinuity",
    "noise": "noise_discontinuity",
    "splice": "blend_seam",
    "tone_curve": "blend_seam",
    "color_grade": "blend_seam",
    "sharpen": "frequency_discontinuity",
    "warp": "boundary_instability",
}

# The same manipulation named in Layer 6D's vocabulary. 6D characterises what was
# done to a region; 6E asks whether two sides of a join disagree. One generated
# image answers both questions, which is the point of emitting three boxes below.
#
# `rescale` and `noise` have no honest 6D signature — resampling and sensor-noise
# mismatch are not in `PROCESSING_SIGNATURES`, and mapping them to
# `unknown_processing_signature` would file "I do not know" as ground truth. They
# are emitted for 6E only.
PROCESSING_SIGNATURE_FOR = {
    "recompress": "recompression",
    "denoise": "local_smoothing",
    "splice": "overlay_composite",
    "tone_curve": "tone_mapping",
    "color_grade": "color_grading",
    "sharpen": "sharpening_halos",
    "warp": "geometric_warp",
}

REGION_COLUMNS = (
    "sample_id",
    "region_id",
    "processing_signature",
    "strength",
    "certainty",
    "x",
    "y",
    "width",
    "height",
    "explanation",
    "provenance",
    "source_attested",
)

BOUNDARY_COLUMNS = (
    "sample_id",
    "region_id",
    "boundary_kind",
    "continuity",
    "boundary_signals",
    "certainty",
    "x",
    "y",
    "width",
    "height",
    "explanation",
    "provenance",
    "source_attested",
)

# What this script did to the image. This is a fact it can certify.
PROVENANCE = ("unmodified", "generated_composite")

# What the *source* images were is a different question, and this script cannot
# answer it: point it at a folder of AI-generated pictures and every "unmodified"
# image is still synthetic. So the caller asserts it with --source-provenance and
# it defaults to `unattested`, matching how `training_permission` and region
# `basis` default to the unverified value elsewhere in this repository.
SOURCE_PROVENANCE = ("unattested", "authentic_capture", "synthetic", "mixed")


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--authentic", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--per-image", type=int, default=1)
    parser.add_argument("--seed", type=int, default=20260810)
    parser.add_argument("--max-edge", type=int, default=640)
    parser.add_argument(
        "--source-provenance",
        choices=SOURCE_PROVENANCE,
        default="unattested",
        help="What the SOURCE images are. This script cannot verify it — pointed "
        "at generated pictures, every unmodified output is still synthetic. The "
        "value is recorded verbatim so the claim travels with the data.",
    )
    return parser.parse_args()


def load(path, max_edge):
    with Image.open(path) as handle:
        image = handle.convert("RGB")
        if max(image.size) > max_edge:
            scale = max_edge / max(image.size)
            image = image.resize(
                (max(8, int(image.size[0] * scale)), max(8, int(image.size[1] * scale))),
                Image.BICUBIC,
            )
        return image.copy()


def jpeg_roundtrip(image, quality):
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=int(quality))
    buffer.seek(0)
    with Image.open(buffer) as handle:
        return handle.convert("RGB").copy()


def build_mask(size, rng):
    """An ellipse or polygon, feathered. Never a hard rectangle."""
    width, height = size
    mask = Image.new("L", size, 0)
    draw = ImageDraw.Draw(mask)

    centre_x = rng.uniform(0.3, 0.7) * width
    centre_y = rng.uniform(0.3, 0.7) * height
    radius_x = rng.uniform(0.15, 0.30) * width
    radius_y = rng.uniform(0.15, 0.30) * height

    if rng.random() < 0.5:
        draw.ellipse(
            [centre_x - radius_x, centre_y - radius_y,
             centre_x + radius_x, centre_y + radius_y],
            fill=255,
        )
    else:
        vertices = rng.integers(5, 9)
        angles = np.sort(rng.uniform(0, 2 * np.pi, vertices))
        points = [
            (
                centre_x + np.cos(angle) * radius_x * rng.uniform(0.7, 1.2),
                centre_y + np.sin(angle) * radius_y * rng.uniform(0.7, 1.2),
            )
            for angle in angles
        ]
        draw.polygon(points, fill=255)

    feather = float(rng.uniform(1.0, 9.0))
    mask = mask.filter(ImageFilter.GaussianBlur(feather))
    return mask, feather


def _warp(base, rng):
    """Smooth sinusoidal displacement, bilinearly sampled.

    Local geometry reshaping is what a beauty filter does, and it is the
    signature 6D must detect at low strength because 6F and 6G are blinded by it
    long before it is visible.
    """
    array = np.asarray(base, dtype=np.float64)
    height, width = array.shape[:2]
    amplitude = float(rng.uniform(1.5, 4.0))
    periods = float(rng.uniform(1.0, 3.0))

    rows, columns = np.mgrid[0:height, 0:width].astype(np.float64)
    source_x = columns + amplitude * np.sin(2 * np.pi * periods * rows / height)
    source_y = rows + amplitude * np.cos(2 * np.pi * periods * columns / width)
    source_x = np.clip(source_x, 0, width - 1.001)
    source_y = np.clip(source_y, 0, height - 1.001)

    left = np.floor(source_x).astype(int)
    top = np.floor(source_y).astype(int)
    fraction_x = (source_x - left)[..., None]
    fraction_y = (source_y - top)[..., None]

    top_row = array[top, left] * (1 - fraction_x) + array[top, left + 1] * fraction_x
    bottom_row = (
        array[top + 1, left] * (1 - fraction_x)
        + array[top + 1, left + 1] * fraction_x
    )
    warped = top_row * (1 - fraction_y) + bottom_row * fraction_y
    return Image.fromarray(np.clip(warped, 0, 255).astype(np.uint8))


def donor_for(manipulation, base, other, rng):
    if manipulation == "recompress":
        return jpeg_roundtrip(base, rng.integers(18, 45))
    if manipulation == "rescale":
        factor = float(rng.uniform(0.25, 0.5))
        small = base.resize(
            (max(8, int(base.width * factor)), max(8, int(base.height * factor))),
            Image.BILINEAR,
        )
        return small.resize(base.size, Image.BICUBIC)
    if manipulation == "denoise":
        return base.filter(ImageFilter.GaussianBlur(float(rng.uniform(0.8, 2.0))))
    if manipulation == "noise":
        array = np.asarray(base, dtype=np.float64)
        array += rng.normal(0, float(rng.uniform(4.0, 12.0)), array.shape)
        return Image.fromarray(np.clip(array, 0, 255).astype(np.uint8))
    if manipulation == "tone_curve":
        array = np.asarray(base, dtype=np.float64) / 255.0
        strength = float(rng.uniform(0.25, 0.7))
        # S-curve around mid grey: lifts contrast the way a grade does.
        curved = array + strength * (array - 0.5) * (1.0 - np.abs(array - 0.5) * 2.0)
        return Image.fromarray(
            np.clip(curved * 255.0, 0, 255).astype(np.uint8)
        )
    if manipulation == "color_grade":
        array = np.asarray(base, dtype=np.float64)
        gains = rng.uniform(0.85, 1.18, 3)
        return Image.fromarray(np.clip(array * gains, 0, 255).astype(np.uint8))
    if manipulation == "sharpen":
        radius = float(rng.uniform(1.0, 2.5))
        percent = int(rng.integers(120, 260))
        return base.filter(
            ImageFilter.UnsharpMask(radius=radius, percent=percent, threshold=2)
        )
    if manipulation == "warp":
        return _warp(base, rng)
    if manipulation == "splice" and other is not None:
        return other.resize(base.size, Image.BICUBIC)
    return jpeg_roundtrip(base, rng.integers(18, 45))


def seam_box(mask, rng, image_size):
    """A normalized box centred on a point of the seam.

    Centred on the boundary, not on the mask, so both capture histories are
    inside it. A box containing only the pasted region has no join in it and
    would be labelled discontinuous while showing nothing.
    """
    array = np.asarray(mask, dtype=np.float64) / 255.0
    # The feathered transition band is where the two histories meet.
    edge = np.argwhere((array > 0.2) & (array < 0.8))
    if edge.size == 0:
        edge = np.argwhere((array > 0.4) & (array < 0.6))
    if edge.size == 0:
        return None

    row, column = edge[rng.integers(0, edge.shape[0])]
    width, height = image_size
    box_fraction = float(rng.uniform(0.22, 0.34))
    box_width = box_fraction * width
    box_height = box_fraction * height

    x = float(np.clip(column - box_width / 2, 0, width - box_width))
    y = float(np.clip(row - box_height / 2, 0, height - box_height))
    return {
        "x": round(x / width, 6),
        "y": round(y / height, 6),
        "width": round(box_width / width, 6),
        "height": round(box_height / height, 6),
    }


def interior_box(mask, rng, image_size):
    """A box fully inside the manipulated region, where processing is uniform.

    This is 6D's sample, and it is deliberately *not* the seam box. 6D asks what
    was done to a region and needs a homogeneous one; 6E asks whether two sides
    of a join disagree and needs a box straddling the edge. Handing both layers
    the same box would make them answer the same question from the same pixels.
    """
    array = np.asarray(mask, dtype=np.float64) / 255.0
    width, height = image_size

    for _ in range(60):
        box_fraction = float(rng.uniform(0.10, 0.16))
        x = float(rng.uniform(0, 1 - box_fraction))
        y = float(rng.uniform(0, 1 - box_fraction))
        left = int(x * width)
        top = int(y * height)
        right = int((x + box_fraction) * width)
        bottom = int((y + box_fraction) * height)
        window = array[top:bottom, left:right]
        if window.size and window.min() > 0.9:
            return {
                "x": round(x, 6),
                "y": round(y, 6),
                "width": round(box_fraction, 6),
                "height": round(box_fraction, 6),
            }
    return None


def region_strength(base, donor, mask, box, image_size):
    """How much the pixels actually moved, in [0, 1].

    Recorded instead of the manipulation's own parameters because a blur radius
    and a JPEG quality are not comparable quantities, whereas "how far did this
    region travel" is the same question for every manipulation — and it is what
    an evaluability threshold should key on.
    """
    width, height = image_size
    left = int(box["x"] * width)
    top = int(box["y"] * height)
    right = int((box["x"] + box["width"]) * width)
    bottom = int((box["y"] + box["height"]) * height)

    base_window = np.asarray(base, dtype=np.float64)[top:bottom, left:right]
    donor_window = np.asarray(donor, dtype=np.float64)[top:bottom, left:right]
    alpha = (np.asarray(mask, dtype=np.float64) / 255.0)[top:bottom, left:right]
    if base_window.size == 0:
        return 0.0

    difference = np.abs(donor_window - base_window).mean(axis=2) * alpha
    # /32 rather than /255: a 32-level mean shift is already heavy processing,
    # and dividing by the full range would compress every real case into a
    # sliver near zero.
    return float(np.clip(difference.mean() / 32.0, 0.0, 1.0))


def free_box(rng, low=0.20, high=0.32):
    """A box anywhere, for images that carry no mask at all."""
    box_fraction = float(rng.uniform(low, high))
    return {
        "x": round(float(rng.uniform(0, 1 - box_fraction)), 6),
        "y": round(float(rng.uniform(0, 1 - box_fraction)), 6),
        "width": round(box_fraction, 6),
        "height": round(box_fraction, 6),
    }


def control_box(mask, rng, image_size):
    """A box on untouched pixels — the authentic join 6E needs as a negative."""
    array = np.asarray(mask, dtype=np.float64) / 255.0
    width, height = image_size

    for _ in range(40):
        box_fraction = float(rng.uniform(0.22, 0.34))
        x = float(rng.uniform(0, 1 - box_fraction))
        y = float(rng.uniform(0, 1 - box_fraction))
        left = int(x * width)
        top = int(y * height)
        right = int((x + box_fraction) * width)
        bottom = int((y + box_fraction) * height)
        # Untouched means the mask never rises anywhere inside it.
        if array[top:bottom, left:right].max() < 0.02:
            return {
                "x": round(x, 6),
                "y": round(y, 6),
                "width": round(box_fraction, 6),
                "height": round(box_fraction, 6),
            }
    return None


def main():
    arguments = parse_arguments()
    rng = np.random.default_rng(arguments.seed)

    sources = [
        path
        for path in sorted(arguments.authentic.rglob("*"))
        if path.suffix.lower() in IMAGE_SUFFIXES
    ]
    if len(sources) < 2:
        raise SystemExit(
            "Need at least two authentic images (the splice manipulation draws a "
            "donor from a different one)."
        )

    real_out = arguments.out / "real"
    fake_out = arguments.out / "fake"
    real_out.mkdir(parents=True, exist_ok=True)
    fake_out.mkdir(parents=True, exist_ok=True)

    rows = []
    region_rows = []
    counts = {name: 0 for name in MANIPULATIONS}
    skipped = 0
    attested = arguments.source_provenance

    for index, path in enumerate(sources):
        try:
            base = load(path, arguments.max_edge)
        except OSError:
            skipped += 1
            continue

        # --- the unmodified counterpart -------------------------------------
        #
        # Encoded once at the same quality distribution the composites end at, so
        # "was this re-encoded" cannot separate the two folders. Without this the
        # corpus contains no clean image at all: every control box would sit on
        # an untouched region of a *manipulated* picture, which is a valid 6E
        # negative but is not a real image, and cannot fit the distribution
        # advisor or support an image-level real/fake comparison.
        real_quality = int(rng.integers(72, 96))
        real_id = f"real-{index:04d}"
        jpeg_roundtrip(base, real_quality).save(
            real_out / f"{real_id}.jpg", quality=real_quality
        )

        for slot in range(2):
            box = free_box(rng)
            rows.append(
                {
                    "sample_id": real_id,
                    "region_id": f"{real_id}-r{slot}",
                    "boundary_kind": "arbitrary_region",
                    "continuity": "continuous",
                    "boundary_signals": "",
                    "certainty": "high",
                    **box,
                    "explanation": "unmodified image",
                    "provenance": "unmodified",
                    "source_attested": attested,
                }
            )
        region_rows.append(
            {
                "sample_id": real_id,
                "region_id": f"{real_id}-clean",
                "processing_signature": "none",
                "strength": 0.0,
                "certainty": "high",
                **free_box(rng, 0.10, 0.16),
                "explanation": "unmodified image",
                "provenance": "unmodified",
                "source_attested": attested,
            }
        )

        for repeat in range(arguments.per_image):
            manipulation = MANIPULATIONS[int(rng.integers(0, len(MANIPULATIONS)))]
            other = None
            if manipulation == "splice":
                candidates = [p for p in sources if p != path]
                try:
                    other = load(
                        candidates[int(rng.integers(0, len(candidates)))],
                        arguments.max_edge,
                    )
                except OSError:
                    other = None

            mask, feather = build_mask(base.size, rng)
            donor = donor_for(manipulation, base, other, rng)

            alpha = (np.asarray(mask, dtype=np.float64) / 255.0)[..., None]
            blended = (
                np.asarray(base, dtype=np.float64) * (1 - alpha)
                + np.asarray(donor, dtype=np.float64) * alpha
            )
            composite = Image.fromarray(np.clip(blended, 0, 255).astype(np.uint8))

            # Varied final encode, so "composite" never becomes "this quality".
            final_quality = int(rng.integers(72, 96))
            composite = jpeg_roundtrip(composite, final_quality)

            sample_id = f"fake-{index:04d}-{repeat}"
            composite.save(fake_out / f"{sample_id}.jpg", quality=final_quality)

            seam = seam_box(mask, rng, base.size)
            control = control_box(mask, rng, base.size)
            interior = interior_box(mask, rng, base.size)
            if seam is None:
                skipped += 1
                continue

            # --- Layer 6D: what was done to a homogeneous region ---
            signature = PROCESSING_SIGNATURE_FOR.get(manipulation)
            if interior is not None and signature is not None:
                region_rows.append(
                    {
                        "sample_id": sample_id,
                        "region_id": f"{sample_id}-interior",
                        "processing_signature": signature,
                        "strength": round(
                            region_strength(base, donor, mask, interior, base.size), 6
                        ),
                        "certainty": "high",
                        **interior,
                        "explanation": f"generated {manipulation}",
                        "provenance": "generated_composite",
                        "source_attested": attested,
                    }
                )
            if control is not None:
                region_rows.append(
                    {
                        "sample_id": sample_id,
                        "region_id": f"{sample_id}-clean",
                        "processing_signature": "none",
                        "strength": 0.0,
                        "certainty": "high",
                        **control,
                        "explanation": "untouched region of the same image",
                        "provenance": "generated_composite",
                        "source_attested": attested,
                    }
                )

            counts[manipulation] += 1
            rows.append(
                {
                    "sample_id": sample_id,
                    "region_id": f"{sample_id}-seam",
                    "boundary_kind": "arbitrary_region",
                    "continuity": "discontinuous",
                    "boundary_signals": SIGNAL_FOR[manipulation],
                    "certainty": "high",
                    **seam,
                    "explanation": f"generated {manipulation} seam, feather {feather:.1f}px",
                    "provenance": "generated_composite",
                    "source_attested": attested,
                }
            )
            if control is not None:
                rows.append(
                    {
                        "sample_id": sample_id,
                        "region_id": f"{sample_id}-control",
                        "boundary_kind": "arbitrary_region",
                        "continuity": "continuous",
                        "boundary_signals": "",
                        "certainty": "high",
                        **control,
                        "explanation": "untouched region of the same image",
                        "provenance": "generated_composite",
                        "source_attested": attested,
                    }
                )

    if not rows:
        raise SystemExit("No usable samples were produced.")

    with (arguments.out / "boundaries.csv").open(
        "w", newline="", encoding="utf-8"
    ) as handle:
        writer = csv.DictWriter(handle, fieldnames=BOUNDARY_COLUMNS)
        writer.writeheader()
        writer.writerows(rows)

    if region_rows:
        with (arguments.out / "regions.csv").open(
            "w", newline="", encoding="utf-8"
        ) as handle:
            writer = csv.DictWriter(handle, fieldnames=REGION_COLUMNS)
            writer.writeheader()
            writer.writerows(region_rows)

    discontinuous = sum(1 for row in rows if row["continuity"] == "discontinuous")
    report = {
        "generatedAt": f"{date.today():%Y-%m-%d}",
        "sourceImages": len(sources),
        "samples": len({row["sample_id"] for row in rows}),
        "rows": len(rows),
        "discontinuous": discontinuous,
        "continuous": len(rows) - discontinuous,
        "sourceProvenance": attested,
        "images": {
            "real": len({row["sample_id"] for row in rows
                         if row["provenance"] == "unmodified"}),
            "fake": len({row["sample_id"] for row in rows
                         if row["provenance"] == "generated_composite"}),
        },
        "regionRows": len(region_rows),
        "bySignature": {
            signature: sum(
                1 for row in region_rows if row["processing_signature"] == signature
            )
            for signature in sorted(
                {row["processing_signature"] for row in region_rows}
            )
        },
        "byManipulation": counts,
        "skipped": skipped,
        "seed": arguments.seed,
        "limitations": [
            "Generated splices, not deepfakes. A model trained only on these "
            "learns to detect this script and will not transfer to real "
            "manipulated media.",
            "Regions are arbitrary_region: this script has no face detection and "
            "does not label anatomical joins.",
            "Ground truth is exact by construction, so every row is basis=known.",
            f"`real/` means this script did not modify the image. The source "
            f"images are recorded as '{attested}' on the caller's assertion and "
            "were not verified here.",
        ],
    }
    (arguments.out / "report.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )

    print(f"{report['samples']} samples -> {arguments.out}")
    print(f"  real/  {report['images']['real']} unmodified images")
    print(f"  fake/  {report['images']['fake']} composites")
    print(f"  source images asserted as: {attested}")
    print(f"  6E boundaries.csv  {len(rows)} rows "
          f"({discontinuous} discontinuous, {len(rows) - discontinuous} continuous)")
    print(f"  6D regions.csv     {len(region_rows)} rows")
    for signature, count in report["bySignature"].items():
        print(f"      {signature:<22} {count}")
    if skipped:
        print(f"  skipped {skipped}")


if __name__ == "__main__":
    main()
