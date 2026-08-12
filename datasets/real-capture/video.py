"""ffmpeg wrappers: probe, decode a low-resolution timeline, extract stills.

Video decoding is the one thing numpy and Pillow cannot do, so this is the only
place in the intake path that shells out. Everything downstream is arrays.

ffmpeg is found on PATH first, then via the `imageio-ffmpeg` wheel, which bundles
a binary. Neither is vendored here.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np

VIDEO_SUFFIXES = {".mp4", ".mkv", ".mov", ".avi", ".webm", ".m4v", ".mpg", ".mpeg", ".ogv"}

# Wide enough that a cut is unmistakable, small enough that a feature-length film
# fits in memory as a whole timeline.
TIMELINE_WIDTH = 64
TIMELINE_HEIGHT = 36


class FfmpegMissing(RuntimeError):
    pass


def find_tools():
    """Locate ffmpeg and ffprobe, or explain how to get them."""
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if ffmpeg and ffprobe:
        return ffmpeg, ffprobe

    try:
        import imageio_ffmpeg

        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        # imageio-ffmpeg ships ffmpeg only. ffprobe is optional below: the probe
        # falls back to parsing ffmpeg's own stream report.
        return bundled, ffprobe
    except Exception:  # noqa: BLE001 - any import or resolution failure means absent
        pass

    raise FfmpegMissing(
        "ffmpeg was not found.\n"
        "  Install it on PATH (winget install Gyan.FFmpeg), or\n"
        "  pip install imageio-ffmpeg  (bundles a binary, see requirements.txt)"
    )


def _run(command, *, capture_stdout=True):
    return subprocess.run(
        command,
        stdout=subprocess.PIPE if capture_stdout else subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        check=False,
    )


def probe(path, ffprobe):
    """Duration, dimensions and codec for a video file."""
    if not ffprobe:
        raise FfmpegMissing(
            "ffprobe is required for probing and was not found on PATH. "
            "Install the full ffmpeg build (winget install Gyan.FFmpeg)."
        )

    result = _run(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,codec_name,avg_frame_rate:format=duration",
            "-of",
            "json",
            str(path),
        ]
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"ffprobe failed on {path}: {result.stderr.decode('utf-8', 'replace')[:400]}"
        )

    payload = json.loads(result.stdout.decode("utf-8", "replace") or "{}")
    streams = payload.get("streams") or [{}]
    stream = streams[0]
    duration = float((payload.get("format") or {}).get("duration") or 0.0)

    rate = stream.get("avg_frame_rate") or "0/1"
    try:
        numerator, _, denominator = rate.partition("/")
        fps = float(numerator) / float(denominator or 1)
    except (TypeError, ValueError, ZeroDivisionError):
        fps = 0.0

    return {
        "durationSeconds": duration,
        "width": int(stream.get("width") or 0),
        "height": int(stream.get("height") or 0),
        "codec": stream.get("codec_name") or "unknown",
        "fps": round(fps, 3),
    }


def decode_timeline(path, ffmpeg, *, rate=2.0):
    """Decode the whole file to a small grayscale timeline.

    One pass, one process, downscaled hard. This is only ever used to find cuts
    and reject blank frames — the sampled stills are extracted at full resolution
    afterwards, so nothing here touches the pixels that become training data.
    """
    command = [
        ffmpeg,
        "-v",
        "error",
        "-i",
        str(path),
        "-vf",
        f"fps={rate},scale={TIMELINE_WIDTH}:{TIMELINE_HEIGHT},format=gray",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        "-",
    ]
    result = _run(command)
    if result.returncode != 0 and not result.stdout:
        raise RuntimeError(
            f"ffmpeg failed to decode {path}: "
            f"{result.stderr.decode('utf-8', 'replace')[:400]}"
        )

    frame_bytes = TIMELINE_WIDTH * TIMELINE_HEIGHT
    usable_length = (len(result.stdout) // frame_bytes) * frame_bytes
    if usable_length == 0:
        return np.zeros((0, TIMELINE_HEIGHT, TIMELINE_WIDTH), dtype=np.uint8)

    buffer = np.frombuffer(result.stdout[:usable_length], dtype=np.uint8)
    return buffer.reshape(-1, TIMELINE_HEIGHT, TIMELINE_WIDTH)


def detect_letterbox(path, ffmpeg, *, duration, samples=6):
    """Find the active picture area, or None if the frame is already full.

    This matters more than it looks. Letterbox bars are flat black: zero noise,
    zero high-frequency content, no quantization structure. They are a large
    fraction of a scope-ratio frame, and every feature the authentic-distribution
    model and 6E read is an average over the picture. Left in, the bars pull noise
    and blockiness statistics toward zero by an amount that depends on the aspect
    ratio — so "which film was this from" becomes readable in the feature vector,
    and the corpus teaches aspect ratio instead of capture history.
    """
    if duration <= 0:
        return None

    crops = []
    for index in range(samples):
        # Skip the first and last tenth: titles and credits are often windowboxed
        # differently from the feature itself.
        position = duration * (0.1 + 0.8 * (index + 0.5) / samples)
        result = _run(
            [
                ffmpeg,
                "-v",
                "info",
                "-ss",
                f"{position:.3f}",
                "-i",
                str(path),
                "-vf",
                "cropdetect=limit=24:round=2:reset=0",
                "-frames:v",
                "12",
                "-f",
                "null",
                "-",
            ]
        )
        for line in result.stderr.decode("utf-8", "replace").splitlines():
            marker = line.rfind("crop=")
            if marker != -1:
                crops.append(line[marker + 5 :].strip())

    if not crops:
        return None

    # The most frequently agreed crop across sampled points. A single reading can
    # land on a dark scene and crop away real picture.
    best = max(set(crops), key=crops.count)
    if crops.count(best) < max(2, samples // 2):
        return None

    try:
        width, height, x, y = (int(part) for part in best.split(":"))
    except ValueError:
        return None
    if width <= 0 or height <= 0:
        return None
    return {"width": width, "height": height, "x": x, "y": y, "expression": best}


def extract_still(path, ffmpeg, *, timestamp, destination, crop=None, quality=2):
    """Write one full-resolution still at `timestamp`.

    Input-side `-ss` seeks to the nearest keyframe before decoding, which is fast
    and accurate enough: the sample is a frame from that shot, and which frame
    within the shot is not a property the corpus depends on.

    Encoded as JPEG at high quality rather than PNG. The layers this feeds read
    quantization history, and a PNG frame carries the decoder's output with no
    quantization of its own — a corpus of PNGs would be separable from any real
    JPEG delivery by the one feature 6E leans on hardest.
    """
    filters = []
    if crop:
        filters.append(f"crop={crop['expression']}")

    command = [
        ffmpeg,
        "-v",
        "error",
        "-y",
        "-ss",
        f"{timestamp:.3f}",
        "-i",
        str(path),
        "-frames:v",
        "1",
    ]
    if filters:
        command += ["-vf", ",".join(filters)]
    command += ["-q:v", str(quality), str(destination)]

    result = _run(command, capture_stdout=False)
    return result.returncode == 0 and Path(destination).is_file()
