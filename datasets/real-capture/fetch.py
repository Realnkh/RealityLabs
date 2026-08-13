"""Re-download the source footage described by sources.json.

The corpus itself is never committed: `corpus/`, `films/` and every video
extension are gitignored because the frames show real, identifiable people, and
a public-domain film is not a release from the people in it. What is committed
is the provenance -- sources.json and the terms/ snapshots -- which says what
the corpus is but cannot rebuild it.

This closes that gap. sources.json is the input, not a second manifest kept in
sync by hand: every entry already carries the archive.org identifier in
`source_id` and the destination in `path`, so a clone can reconstruct the same
footage without anyone re-deriving which file to pull.

    python fetch.py                       # everything named in sources.json
    python fetch.py --only night his-girl # substring filter
    python fetch.py --dry-run             # resolve derivatives, download nothing

Stdlib only. Re-running skips what is already present, so a failed title can be
retried without re-pulling the corpus.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
METADATA = "https://archive.org/metadata/{identifier}"
DOWNLOAD = "https://archive.org/download/{identifier}/{filename}"

# archive.org items commonly carry a multi-GB broadcast master (MPEG2 .mxf or a
# very large .mp4) beside a modest h.264 web derivative. The master is not worth
# the bandwidth here: the intake decodes a low-resolution timeline to find cuts
# and samples stills, so the derivative's encode is what the corpus records
# either way. Anything above this is assumed to be a master.
MAX_DERIVATIVE_BYTES = 700 * 1024 * 1024

SOURCE_ID_PREFIX = "archive-org-"


def parse_args():
    parser = argparse.ArgumentParser(
        description="Re-download source footage described by sources.json."
    )
    parser.add_argument(
        "--sources",
        type=Path,
        default=HERE / "sources.json",
        help="Provenance file to read (default: ./sources.json).",
    )
    parser.add_argument(
        "--only",
        nargs="*",
        default=[],
        help="Only fetch titles whose path or id contains one of these strings.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Resolve which derivative would be pulled, then stop.",
    )
    parser.add_argument(
        "--retries", type=int, default=4, help="Attempts per file (default 4)."
    )
    return parser.parse_args()


def read_json(url, *, timeout=90):
    with urllib.request.urlopen(url, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def identifier_of(source):
    """archive.org identifier from a sources.json entry.

    `source_id` is written as `archive-org-<identifier>` by the intake, but an
    entry hand-added from another collection will not match. Returning None
    rather than guessing keeps such a row reported instead of silently fetched
    from the wrong place.
    """
    raw = str(source.get("source_id", ""))
    if not raw.startswith(SOURCE_ID_PREFIX):
        return None
    return raw[len(SOURCE_ID_PREFIX) :] or None


def pinned_filename(source, sources_path):
    """The exact derivative this corpus was built from, per its terms snapshot.

    Re-selecting by size would not reproduce the corpus. An item often carries
    several encodes of one title, and which one was used is part of the capture
    history the corpus exists to record -- McLintock! (1963) resolves to a
    525MB 512kb encode under the size rule but was built from the 1482MB
    original, and those differ in exactly the bitrate that 6D and 6E read.

    The snapshot already names it, so the pin costs no new provenance. Falling
    back to selection keeps a hand-added source without a snapshot working.
    """
    reference = str(source.get("terms_snapshot", "")).strip()
    if not reference:
        return None
    snapshot = (sources_path.parent / reference).resolve()
    if not snapshot.is_file():
        return None
    for line in snapshot.read_text(encoding="utf-8", errors="replace").splitlines():
        key, separator, value = line.partition(":")
        if separator and key.strip() == "file" and value.strip():
            return value.strip()
    return None


def select_derivative(files):
    """Pick the best web-sized video derivative from an item's file list."""
    candidates = []
    for entry in files:
        name = str(entry.get("name", ""))
        if not name.lower().endswith((".mp4", ".m4v")):
            continue
        try:
            size = int(entry.get("size") or 0)
        except (TypeError, ValueError):
            continue
        if size <= 0:
            continue
        candidates.append((name, size, str(entry.get("format", ""))))

    if not candidates:
        return None, 0

    within = [c for c in candidates if c[1] <= MAX_DERIVATIVE_BYTES]
    # Prefer h.264 within budget, largest first: best quality that is not a
    # master. Falling back to the smallest overall keeps a title with only a
    # master reachable rather than skipped.
    h264 = [c for c in within if "h.264" in c[2].lower()]
    for pool in (h264, within):
        if pool:
            name, size, _ = max(pool, key=lambda c: c[1])
            return name, size
    name, size, _ = min(candidates, key=lambda c: c[1])
    return name, size


def download(url, destination, *, retries):
    """Fetch to a .part file and rename on success.

    archive.org routinely answers with a transient 500 or a dead data node, and
    a partially written file that already exists would be skipped by the next
    run. Renaming only on success means an interrupted fetch retries cleanly.
    """
    partial = destination.with_suffix(destination.suffix + ".part")
    for attempt in range(1, retries + 1):
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                with partial.open("wb") as handle:
                    while chunk := response.read(1024 * 1024):
                        handle.write(chunk)
            partial.replace(destination)
            return True, ""
        except (urllib.error.URLError, urllib.error.HTTPError, OSError) as error:
            partial.unlink(missing_ok=True)
            if attempt == retries:
                return False, str(error)
            time.sleep(5 * attempt)
    return False, "exhausted retries"


def main():
    arguments = parse_args()

    if not arguments.sources.exists():
        print(f"No such sources file: {arguments.sources}", file=sys.stderr)
        return 1

    payload = json.loads(arguments.sources.read_text(encoding="utf-8"))
    sources = payload.get("sources", [])
    if not sources:
        print("sources.json lists no sources.", file=sys.stderr)
        return 1

    fetched = skipped = 0
    failures = []

    for source in sources:
        path = str(source.get("path", ""))
        destination = (HERE / path).resolve()
        identifier = identifier_of(source)
        label = destination.stem

        if arguments.only and not any(
            token.lower() in f"{path} {source.get('source_id','')}".lower()
            for token in arguments.only
        ):
            continue

        if identifier is None:
            print(f"  ! {label}: source_id is not an archive.org id, skipping")
            failures.append(label)
            continue

        if destination.exists():
            megabytes = destination.stat().st_size / (1024 * 1024)
            print(f"skip  {label:<44} present ({megabytes:.0f} MB)")
            skipped += 1
            continue

        try:
            metadata = read_json(METADATA.format(identifier=identifier))
        except (urllib.error.URLError, urllib.error.HTTPError, OSError) as error:
            print(f"  ! {label}: metadata unavailable ({error})")
            failures.append(label)
            continue

        files = metadata.get("files", [])
        pinned = pinned_filename(source, arguments.sources)
        filename = size = None
        if pinned:
            match = next((f for f in files if str(f.get("name", "")) == pinned), None)
            if match:
                filename, size = pinned, int(match.get("size") or 0)
            else:
                # Say so rather than quietly substituting: the rebuild is no
                # longer the corpus the manifest describes.
                print(
                    f"  ! {label}: pinned file {pinned!r} is gone from the item; "
                    "selecting a replacement, so this title will not match the "
                    "original corpus"
                )
        if not filename:
            filename, size = select_derivative(files)
        if not filename:
            print(f"  ! {label}: no video derivative in item {identifier}")
            failures.append(label)
            continue

        megabytes = size / (1024 * 1024)
        if arguments.dry_run:
            print(f"would  {label:<43} <- {filename} ({megabytes:.0f} MB)")
            continue

        print(f"get   {label:<44} <- {filename} ({megabytes:.0f} MB)")
        destination.parent.mkdir(parents=True, exist_ok=True)
        url = DOWNLOAD.format(
            identifier=urllib.parse.quote(identifier),
            filename=urllib.parse.quote(filename),
        )
        ok, error = download(url, destination, retries=arguments.retries)
        if not ok:
            print(f"  ! {label}: {error}")
            failures.append(label)
            continue
        fetched += 1

    print()
    if arguments.dry_run:
        print("dry run, nothing downloaded")
    else:
        print(f"fetched {fetched}, already present {skipped}")
    if failures:
        print(f"FAILED: {', '.join(failures)}")
        print("Re-run to retry; present files are skipped.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
