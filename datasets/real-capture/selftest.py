"""Checks for the two things here that decide whether a corpus means anything:
shot grouping (which is split isolation) and the rights gate.

Plain assertions, stdlib plus numpy. There is no Python test runner in this repo
and this does not introduce one — `python selftest.py` is the whole interface.

    python selftest.py
"""

from __future__ import annotations

import numpy as np

import shots as shot_tools
from manifest import (
    MANIFEST_COLUMNS,
    corpus_warnings,
    manifest_row,
    resolve_rights,
    sampled_shot_count,
    stable_split,
)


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

    # The number segmentation found is not the number that contributed a frame,
    # and only the second is a sample size. Keeping both is fine; letting the
    # larger one occupy `shots` is what would overstate independence.
    truncated = shot_tools.effective_sample_size(50, 200, detected_shots=80)
    check(
        "the sample size stays the shots that contributed a frame",
        truncated["shots"] == 50,
    )
    check(
        "detected shots are carried under their own name",
        truncated["shotsDetected"] == 80,
    )
    check(
        "frames per shot divides by the honest denominator",
        truncated["framesPerShot"] == 4.0,
    )
    check(
        "a corpus with nothing truncated reports no detected count",
        "shotsDetected" not in reported,
    )


def test_sampled_shot_count():
    print("sampled shot count")

    rows = [
        {"capture_group_id": "film-shot0001"},
        {"capture_group_id": "film-shot0001"},
        {"capture_group_id": "film-shot0002"},
    ]
    check("frames collapse to their shot", sampled_shot_count(rows) == 2)
    check("an empty corpus has no shots", sampled_shot_count([]) == 0)


def test_split():
    print("split assignment")

    check(
        "the same title always lands in the same split",
        stable_split("Nosferatu (1922)") == stable_split("Nosferatu (1922)"),
    )
    assigned = {stable_split(f"title-{index}") for index in range(200)}
    check("all three splits are reachable", assigned == {"train", "validation", "test"})


def attested(**overrides):
    """A source that clears every rights check, before `overrides` breaks one."""
    source = {
        "attested": True,
        "license": "public-domain-us",
        "terms_snapshot": "t.txt",
        "permitted_use": "training_and_evaluation",
    }
    source.update(overrides)
    return resolve_rights(source)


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

    check("a complete attestation confirms", attested()["training_permission"] == "confirmed")

    partial = resolve_rights({"attested": True, "license": "public-domain-us"})
    check("an incomplete attestation is reported, not silently ignored", partial["attestation_incomplete"])


def test_permitted_use_gate():
    print("permitted-use gate")

    check(
        "permitted_use is unreviewed by default",
        resolve_rights({})["permitted_use"] == "unreviewed",
    )
    check(
        "an unreviewed licence is not a licence to train",
        attested(permitted_use="unreviewed")["training_permission"] == "unconfirmed",
    )
    check(
        "evaluation_only does not confirm training",
        attested(permitted_use="evaluation_only")["training_permission"] == "unconfirmed",
    )
    check(
        "prohibited does not confirm training",
        attested(permitted_use="prohibited")["training_permission"] == "unconfirmed",
    )
    check(
        "an unrecognised permitted_use degrades to unreviewed rather than passing",
        attested(permitted_use="training-and-evaluation")["permitted_use"] == "unreviewed",
    )

    # The two axes fail for different reasons and must not be reported as one.
    # Attesting harder cannot widen a licence, and a missing terms snapshot is
    # not a restriction the licence imposed.
    restricted = attested(permitted_use="evaluation_only")
    check(
        "attestation cannot confirm training the licence does not permit",
        restricted["training_use_not_permitted"],
    )
    check(
        "a restricted use is not reported as an incomplete attestation",
        not restricted["attestation_incomplete"],
    )
    check(
        "an incomplete attestation is not reported as a licence restriction",
        not attested(terms_snapshot="")["training_use_not_permitted"],
    )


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
    check("the second rights axis is on the row", row["permitted_use"] == "unreviewed")
    # A column declared but never filled writes a blank the validator reads as a
    # missing value; a key filled but never declared is dropped silently by
    # DictWriter. Both are the same bug and neither shows up until export.
    check("the row fills exactly the declared columns", set(row) == set(MANIFEST_COLUMNS))
    check("provenance is not claimed as audited", row["provenance_signal_state"] == "unaudited")


def warning_rows(rights, count=4):
    return [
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
            rights=rights,
        )
        for index in range(count)
    ]


def test_warnings():
    print("corpus warnings")

    rows = warning_rows(resolve_rights({}))
    warnings = corpus_warnings(rows, [{"terms_snapshot": ""}], shot_count=4)
    joined = " ".join(warnings)

    check("unconfirmed rights are named", "unconfirmed" in joined)
    check("an unreviewed licence is named as the blocker", "permitted_use=unreviewed" in joined)
    check("blank person_id is named", "person_id" in joined)
    check("the shot count is stated against the frame count", "shots" in joined)
    check("the film-signature trap is named", "film vs digital" in joined)
    check("a missing terms snapshot is named", "terms_snapshot" in joined)
    check("an empty corpus says so", corpus_warnings([], [], shot_count=0) == ["No frames were extracted."])

    # Fully attested, and the licence still forbids training. Telling someone to
    # attest here sends them to fix the one thing they already did.
    restricted = warning_rows(attested(permitted_use="evaluation_only"))
    joined = " ".join(corpus_warnings(restricted, [{"terms_snapshot": "t"}], shot_count=4))
    check("a restricted licence is named as the blocker", "evaluation_only" in joined)
    check(
        "a restricted licence is not blamed on a missing attestation",
        "attest per source" not in joined,
    )

    # The warning above tells a reader to divide by the shot count, so a gap
    # between shots detected and shots sampled has to be stated rather than
    # left for someone to find in the manifest.
    truncated = " ".join(
        corpus_warnings(rows, [{"terms_snapshot": "t"}], shot_count=4, detected_shots=10)
    )
    check(
        "shots that contributed no frame are named",
        "6 of 10 detected shots contributed no frame" in truncated,
    )
    check(
        "the sample size is still the sampled count",
        "4 is the sample size" in truncated,
    )
    untruncated = " ".join(
        corpus_warnings(rows, [{"terms_snapshot": "t"}], shot_count=4, detected_shots=4)
    )
    check(
        "no gap raises no truncation warning",
        "detected shots contributed no frame" not in untruncated,
    )


def main():
    for suite in (
        test_shots,
        test_selection,
        test_usable_mask,
        test_sample_size,
        test_sampled_shot_count,
        test_split,
        test_rights_gate,
        test_permitted_use_gate,
        test_rows,
        test_warnings,
    ):
        suite()
    print("\nall checks passed")


if __name__ == "__main__":
    main()
