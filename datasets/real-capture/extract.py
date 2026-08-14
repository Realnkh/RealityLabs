"""Intake real footage of real people into the Layer 6 training corpus.

Public-domain film and TV, or any free source. Frames come out as stills with a
6C manifest, grouped by shot and split by title.

    python extract.py --sources sources.json --out ./corpus/real
    python extract.py --source ./films/nosferatu.mkv --title "Nosferatu (1922)" \
        --source-id archive-org-nosferatu --license public-domain-us \
        --terms-snapshot ./terms/nosferatu.txt \
        --permitted-use training_and_evaluation --attest --out ./corpus/real

## What this is for

Every measured number in this project so far came from generated source images.
The composite-boundaries README says so, and says what it costs: colour and tone
signatures "should be re-measured on real photographs before anyone reads them as
performance". This is the intake that makes that possible.

Three consumers, in the order they pay off:

1. **6E authentic joins.** The first connected model is stuck below the ~200
   authentic joins needed to resolve a 99.5% specificity target, and the joins it
   has are untouched regions of generated composites. Real faces have real
   hairlines and jawlines. Annotate these frames in the workbench.
2. **The authentic-distribution advisor.** `fit.py --images` takes this directory
   as-is. It is currently fitted on 42 synthetic "native capture" images; real
   film gives it a real distribution.
3. **Composite-boundaries source material.** `build.py --authentic` pointed here
   generates seams on real photographs instead of on generated noise.

## What it never does

No manipulation, no generation, no synthesis. Every row it writes is `authentic`
with `manipulation_type=none`, and there is no code path that emits anything else.
The synthetic half of a corpus has to come from somewhere this tool cannot reach.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from datetime import date, datetime, timezone
from pathlib import Path

from PIL import Image

import shots as shot_tools
import video as video_tools
from manifest import (
    MANIFEST_COLUMNS,
    PERMITTED_USE,
    corpus_warnings,
    manifest_row,
    resolve_rights,
    sampled_shot_count,
    stable_split,
)


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Extract stills from real footage into a Layer 6C authentic corpus, "
            "grouped by shot and split by title."
        )
    )
    parser.add_argument(
        "--sources",
        help="JSON file describing several titles. See sources.example.json.",
    )
    parser.add_argument("--source", help="A single video file.")
    parser.add_argument("--title", help="Human title for --source.")
    parser.add_argument("--source-id", help="Collection or archive id for --source.")
    parser.add_argument("--license", default="", help="License for --source.")
    parser.add_argument(
        "--terms-snapshot",
        default="",
        help="Stable reference to the terms the license was read from.",
    )
    parser.add_argument(
        "--permitted-use",
        choices=PERMITTED_USE,
        default="unreviewed",
        help=(
            "What the terms for --source allow (default unreviewed). Only "
            "'training_and_evaluation' can reach a confirmed training "
            "permission — --attest records that you read the terms, it cannot "
            "widen them."
        ),
    )
    parser.add_argument(
        "--attest",
        action="store_true",
        help=(
            "Assert training permission for --source. Requires --license, "
            "--terms-snapshot and --permitted-use training_and_evaluation; "
            "short of all three, rows stay unconfirmed."
        ),
    )
    parser.add_argument("--out", required=True, help="Output directory.")
    parser.add_argument(
        "--per-shot",
        type=int,
        default=2,
        help="Frames to take from each shot (default 2).",
    )
    parser.add_argument(
        "--rate",
        type=float,
        default=2.0,
        help="Timeline sampling rate in fps used to find cuts (default 2).",
    )
    parser.add_argument(
        "--sensitivity",
        type=float,
        default=4.0,
        help="Cut sensitivity in MADs above the median (default 4).",
    )
    parser.add_argument(
        "--max-per-title",
        type=int,
        default=400,
        help="Cap on frames from one title (default 400).",
    )
    parser.add_argument(
        "--quality",
        type=int,
        default=2,
        help="JPEG quality scale for extracted stills, 2 is high (default 2).",
    )
    return parser.parse_args()


def slugify(value):
    slug = re.sub(r"[^a-z0-9]+", "-", str(value).lower()).strip("-")
    return slug[:64] or "untitled"


def load_sources(arguments):
    if arguments.sources:
        payload = json.loads(Path(arguments.sources).read_text(encoding="utf-8"))
        entries = payload.get("sources") if isinstance(payload, dict) else payload
        if not isinstance(entries, list) or not entries:
            raise SystemExit("--sources must contain a non-empty list of sources.")
        return [
            {
                "path": Path(entry["path"]),
                "title": entry.get("title") or Path(entry["path"]).stem,
                "source_id": entry.get("source_id") or "unspecified-collection",
                "license": entry.get("license", ""),
                "terms_snapshot": entry.get("terms_snapshot", ""),
                # Absent means unreviewed, as does anything unrecognised —
                # resolve_rights normalizes it, so a typo cannot read as a
                # wider grant than the terms give.
                "permitted_use": entry.get("permitted_use", ""),
                "attested": bool(entry.get("attested")),
                "person_id": entry.get("person_id", ""),
            }
            for entry in entries
        ]

    if not arguments.source:
        raise SystemExit("Pass --source or --sources.")

    path = Path(arguments.source)
    return [
        {
            "path": path,
            "title": arguments.title or path.stem,
            "source_id": arguments.source_id or "unspecified-collection",
            "license": arguments.license,
            "terms_snapshot": arguments.terms_snapshot,
            "permitted_use": arguments.permitted_use,
            "attested": arguments.attest,
            "person_id": "",
        }
    ]


def process_source(source, *, tools, arguments, images_directory):
    """Decode one title into selected stills. Returns (rows, record)."""
    ffmpeg, ffprobe = tools
    path = source["path"]
    if not path.is_file():
        return [], {"title": source["title"], "skipped": "missing file"}
    if path.suffix.lower() not in video_tools.VIDEO_SUFFIXES:
        return [], {"title": source["title"], "skipped": f"not video: {path.suffix}"}

    details = video_tools.probe(path, ffprobe)
    timeline = video_tools.decode_timeline(path, ffmpeg, rate=arguments.rate)
    if timeline.shape[0] < 2:
        return [], {"title": source["title"], "skipped": "no decodable frames"}

    differences = shot_tools.frame_differences(timeline)
    usable = shot_tools.usable_mask(timeline)
    segments = shot_tools.segment_shots(
        differences, sensitivity=arguments.sensitivity
    )
    selected = shot_tools.select_frames(
        segments, per_shot=arguments.per_shot, usable=usable
    )

    crop = video_tools.detect_letterbox(
        path, ffmpeg, duration=details["durationSeconds"]
    )

    # Which shot each selected index belongs to, so the capture group is the shot.
    shot_of = {}
    for shot_index, (start, end) in enumerate(segments):
        for frame_index in range(start, end):
            shot_of[frame_index] = shot_index

    title_slug = slugify(source["title"])
    split = stable_split(source["title"])
    rights = resolve_rights(source)

    history = ["source_encode"]
    if crop:
        history.append("letterbox_crop")
    history.append(f"still_extract_q{arguments.quality}")
    transformation_history = ";".join(history)

    rows = []
    per_shot_counter = {}
    failures = 0

    for frame_index in selected:
        if len(rows) >= arguments.max_per_title:
            break

        shot_index = shot_of.get(frame_index)
        if shot_index is None:
            continue

        ordinal = per_shot_counter.get(shot_index, 0)
        per_shot_counter[shot_index] = ordinal + 1

        capture_group = f"{title_slug}-shot{shot_index:04d}"
        sample_id = f"{capture_group}-f{ordinal:02d}"
        destination = images_directory / f"{sample_id}.jpg"
        timestamp = frame_index / arguments.rate

        if not destination.is_file():
            written = video_tools.extract_still(
                path,
                ffmpeg,
                timestamp=timestamp,
                destination=destination,
                crop=crop,
                quality=arguments.quality,
            )
            if not written:
                failures += 1
                continue

        try:
            with Image.open(destination) as image:
                width, height = image.size
        except Exception:  # noqa: BLE001 - an unreadable still is simply skipped
            failures += 1
            continue

        rows.append(
            manifest_row(
                sample={
                    "media_path": f"images/{destination.name}",
                    "sample_id": sample_id,
                    "split": split,
                    "source_media_id": title_slug,
                    "capture_group_id": capture_group,
                    "person_id": source.get("person_id", ""),
                    "original_format": "jpeg",
                    "width": width,
                    "height": height,
                    "transformation_history": transformation_history,
                },
                source=source,
                rights=rights,
            )
        )

    record = {
        "title": source["title"],
        "sourceId": source["source_id"],
        "file": path.name,
        "split": split,
        "probe": details,
        "letterbox": crop["expression"] if crop else None,
        "timelineFrames": int(timeline.shape[0]),
        "shots": len(segments),
        "framesWritten": len(rows),
        "extractionFailures": failures,
        "license": rights["license"],
        "termsSnapshot": rights["terms_snapshot"],
        "permittedUse": rights["permitted_use"],
        "trainingPermission": rights["training_permission"],
        "attestationIncomplete": rights["attestation_incomplete"],
        "trainingUseNotPermitted": rights["training_use_not_permitted"],
        "recordedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    return rows, record


def main():
    arguments = parse_args()

    try:
        tools = video_tools.find_tools()
    except video_tools.FfmpegMissing as error:
        raise SystemExit(str(error)) from error

    sources = load_sources(arguments)
    out = Path(arguments.out)
    images_directory = out / "images"
    images_directory.mkdir(parents=True, exist_ok=True)

    all_rows = []
    records = []
    detected_shots = 0

    for source in sources:
        print(f"{source['title']} ...", flush=True)
        rows, record = process_source(
            source,
            tools=tools,
            arguments=arguments,
            images_directory=images_directory,
        )
        all_rows.extend(rows)
        records.append(record)
        detected_shots += record.get("shots", 0)

        if record.get("skipped"):
            print(f"  skipped: {record['skipped']}")
        else:
            print(
                f"  {record['shots']} shots -> {record['framesWritten']} frames "
                f"[{record['split']}] {record['trainingPermission']} "
                f"(permitted_use={record['permittedUse']})"
            )

    if not all_rows:
        raise SystemExit("No frames were extracted.")

    with (out / "manifest.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=MANIFEST_COLUMNS)
        writer.writeheader()
        writer.writerows(all_rows)

    with (out / "sources.jsonl").open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record) + "\n")

    # The sample size is the number of shots that produced a frame, not the
    # number segmentation found. `--max-per-title` stops a title mid-list, so
    # the tail of its shots contributes nothing — counting those would inflate
    # the one figure the README tells every downstream reader to divide by.
    sampled_shots = sampled_shot_count(all_rows)
    warnings = corpus_warnings(
        all_rows, sources, sampled_shots, detected_shots=detected_shots
    )
    confirmed = sum(
        1 for row in all_rows if row["training_permission"] == "confirmed"
    )

    report = {
        "generatedAt": f"{date.today():%Y-%m-%d}",
        "titles": len(records),
        "rows": len(all_rows),
        "trainable": confirmed,
        # `trainable` alone hides why the rest are not. These two axes fail for
        # different reasons and only one of them is fixable by attesting.
        "byPermittedUse": {
            value: sum(1 for row in all_rows if row["permitted_use"] == value)
            for value in PERMITTED_USE
        },
        "sampleSize": shot_tools.effective_sample_size(
            sampled_shots, len(all_rows), detected_shots=detected_shots
        ),
        "bySplit": {
            name: sum(1 for row in all_rows if row["split"] == name)
            for name in ("train", "validation", "test")
        },
        # This manifest is authentic-only by design. validate_manifest.py requires
        # both labels in every split, so it fails on this file alone — correctly.
        # Merge with synthetic rows before validating.
        "validatorReady": False,
        "validatorNote": (
            "Authentic-only corpus. Merge with synthetic rows before running "
            "validate_manifest.py, which requires both labels in every split."
        ),
        "warnings": warnings,
        "limitations": [
            "Frames from one shot are not independent samples.",
            "Film carries its own capture signature and must not be the whole "
            "authentic class.",
            "person_id is unrecorded unless asserted per source, so actor "
            "identity is not held out across titles.",
            "No metadata or watermark audit was performed; every row is "
            "provenance_signal_state=unaudited.",
        ],
    }
    (out / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

    print()
    print(f"{len(all_rows)} frames from {sampled_shots} shots -> {out}")
    print(f"  train {report['bySplit']['train']}  "
          f"validation {report['bySplit']['validation']}  "
          f"test {report['bySplit']['test']}")
    print(f"  trainable now: {confirmed} (rest are training_permission=unconfirmed)")
    print()
    for warning in warnings:
        print(f"  ! {warning}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
