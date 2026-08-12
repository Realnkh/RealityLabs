"""Checks for the two things here that decide whether a corpus means anything:
shot grouping (which is split isolation) and the rights gate.

Plain assertions, stdlib plus numpy. There is no Python test runner in this repo
and this does not introduce one — `python selftest.py` is the whole interface.

    python selftest.py
"""

from __future__ import annotations

import numpy as np

import shots as shot_tools
from manifest import corpus_warnings, manifest_row, resolve_rights, stable_split


def check(name, condition):
    if not condition:
        raise AssertionError(name)
    print(f"  ok  {name}")


def timeline(*runs):
    """Build a (n, h, w) gray timeline from (value, length) runs."""
    frames = []
    for value, length in runs:
        block = np.full((length, 8, 8), value, dtype=np.uint8)
        # A little texture, so a shot is not mistaken for a blank frame.
        block[:, ::2, ::2] = min(255, value + 20)
        frames.append(block)
    return np.concatenate(frames, axis=0)


def test_shots():
    print("shot segmentation")

    frames = timeline((40, 10), (200, 10), (90, 10))
    differences = shot_tools.frame_differences(frames)
    segments = shot_tools.segment_shots(differences, min_shot_frames=4)
    check("three takes segment into three shots", len(segments) == 3)
    check("shots tile the timeline", segments[0][0] == 0 and segments[-1][1] == 30)

    # A two-frame flash between two long takes. Merging it would put two cameras
    # in one capture group; dropping it loses two frames.
    frames = timeline((40, 10), (250, 2), (90, 10))
    differences = shot_tools.frame_differences(frames)
    segments = shot_tools.segment_shots(differences, min_shot_frames=4)
    check("a short flash is dropped, not merged", len(segments) == 2)
    covered = sum(end - start for start, end in segments)
    check("the dropped flash leaves a gap rather than widening a shot", covered == 20)

    check(
        "a timeline shorter than one shot yields nothing",
        shot_tools.segment_shots(np.zeros(2), min_shot_frames=8) == [],
    )


def test_selection():
    print("frame selection")

    segments = [(0, 20), (20, 40)]
    selected = shot_tools.select_frames(segments, per_shot=2, edge_margin=1)
    check("per_shot frames come from each shot", len(selected) == 4)
    check("no frame sits on a cut", all(index not in (0, 19, 20, 39) for index in selected))

    mask = np.ones(40, dtype=bool)
    mask[20:38] = False
    selected = shot_tools.select_frames(segments, per_shot=2, edge_margin=1, usable=mask)
    check(
        "an unusable stretch is never selected from",
        all(not (20 <= index < 38) for index in selected),
    )

    check(
        "a shot with no usable frames is skipped entirely",
        shot_tools.select_frames(
            [(0, 10)], per_shot=2, edge_margin=1, usable=np.zeros(10, dtype=bool)
        )
        == [],
    )


def test_usable_mask():
    print("blank-frame rejection")

    frames = np.concatenate(
        [
            np.zeros((3, 8, 8), dtype=np.uint8),          # fade to black
            np.full((3, 8, 8), 255, dtype=np.uint8),      # fade to white
            timeline((120, 3)),                            # real picture
        ]
    )
    mask = shot_tools.usable_mask(frames)
    check("black frames are unusable", not mask[:3].any())
    check("white frames are unusable", not mask[3:6].any())
    check("textured frames are usable", mask[6:].all())


def test_sample_size():
    print("effective sample size")

    reported = shot_tools.effective_sample_size(50, 200)
    check("shots are reported alongside frames", reported["shots"] == 50)
    check("frames per shot is exposed", reported["framesPerShot"] == 4.0)
    check("no shots does not divide by zero", shot_tools.effective_sample_size(0, 0)["framesPerShot"] == 0.0)


def test_split():
    print("split assignment")

    check(
        "the same title always lands in the same split",
        stable_split("Nosferatu (1922)") == stable_split("Nosferatu (1922)"),
    )
    assigned = {stable_split(f"title-{index}") for index in range(200)}
    check("all three splits are reachable", assigned == {"train", "validation", "test"})


def test_rights_gate():
    print("rights gate")

    check(
        "nothing is confirmed by default",
        resolve_rights({})["training_permission"] == "unconfirmed",
    )
    check(
        "attesting without a license does not confirm",
        resolve_rights({"attested": True, "terms_snapshot": "t.txt"})[
            "training_permission"
        ]
        == "unconfirmed",
    )
    check(
        "attesting without a terms snapshot does not confirm",
        resolve_rights({"attested": True, "license": "public-domain-us"})[
            "training_permission"
        ]
        == "unconfirmed",
    )

    complete = resolve_rights(
        {"attested": True, "license": "public-domain-us", "terms_snapshot": "t.txt"}
    )
    check("a complete attestation confirms", complete["training_permission"] == "confirmed")

    partial = resolve_rights({"attested": True, "license": "public-domain-us"})
    check("an incomplete attestation is reported, not silently ignored", partial["attestation_incomplete"])


def test_rows():
    print("manifest rows")

    sample = {
        "media_path": "images/film-shot0001-f00.jpg",
        "sample_id": "film-shot0001-f00",
        "split": "train",
        "source_media_id": "film",
        "capture_group_id": "film-shot0001",
        "original_format": "jpeg",
        "width": 1440,
        "height": 1080,
        "transformation_history": "source_encode;still_extract_q2",
    }
    row = manifest_row(
        sample=sample,
        source={"source_id": "archive"},
        rights=resolve_rights({"license": "public-domain-us", "terms_snapshot": "t"}),
    )

    check("every row is authentic", row["label"] == "authentic")
    check("no row carries a manipulation", row["manipulation_type"] == "none")
    check(
        "generator fields are none on authentic media",
        row["generator_provider"] == row["generator_family"] == row["generator_model_version"] == "none",
    )
    check("the capture group is the shot", row["capture_group_id"] == "film-shot0001")
    check("the scene group is the shot", row["scene_id"] == "film-shot0001")
    check(
        "an unattested row is unconfirmed even with a license",
        row["training_permission"] == "unconfirmed",
    )
    check("provenance is not claimed as audited", row["provenance_signal_state"] == "unaudited")


def test_warnings():
    print("corpus warnings")

    rows = [
        manifest_row(
            sample={
                "media_path": f"images/film-shot000{index}-f00.jpg",
                "sample_id": f"film-shot000{index}-f00",
                "split": "train",
                "source_media_id": "film",
                "capture_group_id": f"film-shot000{index}",
                "original_format": "jpeg",
                "width": 1440,
                "height": 1080,
                "transformation_history": "source_encode",
            },
            source={"source_id": "archive"},
            rights=resolve_rights({}),
        )
        for index in range(4)
    ]
    warnings = corpus_warnings(rows, [{"terms_snapshot": ""}], shot_count=4)
    joined = " ".join(warnings)

    check("unconfirmed rights are named", "unconfirmed" in joined)
    check("blank person_id is named", "person_id" in joined)
    check("the shot count is stated against the frame count", "shots" in joined)
    check("the film-signature trap is named", "film vs digital" in joined)
    check("a missing terms snapshot is named", "terms_snapshot" in joined)
    check("an empty corpus says so", corpus_warnings([], [], shot_count=0) == ["No frames were extracted."])


def main():
    for suite in (
        test_shots,
        test_selection,
        test_usable_mask,
        test_sample_size,
        test_split,
        test_rights_gate,
        test_rows,
        test_warnings,
    ):
        suite()
    print("\nall checks passed")


if __name__ == "__main__":
    main()
