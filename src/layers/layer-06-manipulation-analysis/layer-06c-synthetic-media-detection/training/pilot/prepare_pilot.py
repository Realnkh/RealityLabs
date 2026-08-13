import argparse
import csv
import hashlib
import html
import inspect
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter
from datetime import date
from pathlib import Path

from PIL import Image


# The Hub's Xet transport can stall on some managed Windows networks. Standard
# resumable HTTPS is slower but much more predictable for this local workflow.
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", "120")
os.environ.setdefault("HF_HUB_ETAG_TIMEOUT", "30")

PILOT_ROOT = Path(__file__).resolve().parent
REPOSITORY_ROOT = next(
    parent
    for parent in (PILOT_ROOT, *PILOT_ROOT.parents)
    if (parent / ".git").exists()
)
CONFIG_PATH = PILOT_ROOT / "pilot_config.json"
RIGHTS_PATH = PILOT_ROOT / "rights-sources.json"
PROMPTS_PATH = PILOT_ROOT / "prompts.jsonl"
RECORDS_PATH = PILOT_ROOT / "source-records.jsonl"
MANIFEST_PATH = PILOT_ROOT / "manifest.csv"
REPORT_PATH = PILOT_ROOT / "dataset-report.json"
DATA_ROOT = PILOT_ROOT / "data"
CACHE_ROOT = REPOSITORY_ROOT / ".model-cache" / "layer-06c-pilot"
COMMONS_API = "https://commons.wikimedia.org/w/api.php"
USER_AGENT = (
    "Transpaency-6C-Pilot/0.1 "
    "(local synthetic-media detector dataset preparation)"
)
MANIFEST_FIELDS = [
    "media_path",
    "sample_id",
    "label",
    "manipulation_type",
    "split",
    "source_id",
    "source_media_id",
    "capture_group_id",
    "derived_from_id",
    "person_id",
    "scene_id",
    "prompt_id",
    "generator_provider",
    "generator_family",
    "generator_model_version",
    "generation_date",
    "original_format",
    "width",
    "height",
    "license",
    "terms_snapshot",
    "permitted_use",
    "permitted_use",
    "training_permission",
    "provenance_signal_state",
    "transformation_history",
]


def parse_args():
    parser = argparse.ArgumentParser(
        description="Prepare the rights-gated Layer 6C pilot dataset."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    authentic = subparsers.add_parser(
        "authentic",
        help="Download allow-listed Wikimedia Commons photographs.",
    )
    authentic.add_argument(
        "--per-split",
        type=int,
        help="Override authenticPerSplit from pilot_config.json.",
    )
    authentic.add_argument(
        "--source",
        choices=("open-images", "commons"),
        default="open-images",
        help="Authentic source. Open Images is the rate-safe default.",
    )

    synthetic = subparsers.add_parser(
        "synthetic",
        help="Generate a split with its held-out open-weight model.",
    )
    synthetic.add_argument(
        "--split",
        choices=("train", "validation", "test", "all"),
        default="all",
    )
    synthetic.add_argument(
        "--count",
        type=int,
        help="Override each selected model targetCount.",
    )

    subparsers.add_parser(
        "rebuild",
        help="Rebuild the manifest and report from source records.",
    )
    return parser.parse_args()


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def load_jsonl(path):
    if not path.exists():
        return []
    rows = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                rows.append(json.loads(line))
    return rows


def write_jsonl(path, rows):
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        for row in sorted(rows, key=lambda item: item["sample_id"]):
            handle.write(json.dumps(row, sort_keys=True) + "\n")


def api_json(url, params):
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(
        f"{url}?{query}",
        headers={"User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def download(url, destination, maximum_bytes):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=120) as response:
        content_length = int(response.headers.get("Content-Length", "0"))
        if content_length and content_length > maximum_bytes:
            raise ValueError(
                f"remote file is {content_length} bytes; limit is "
                f"{maximum_bytes}"
            )
        payload = response.read(maximum_bytes + 1)
    if len(payload) > maximum_bytes:
        raise ValueError(f"download exceeded {maximum_bytes} bytes")
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(payload)


def clean_metadata_text(value):
    without_tags = re.sub(r"<[^>]+>", " ", value or "")
    return " ".join(html.unescape(without_tags).split())


def normalize_license(label, allowed):
    normalized = " ".join((label or "").split()).casefold()
    for candidate in allowed:
        if normalized == candidate.casefold():
            return candidate
    return None


def commons_pages(search_query, continuation=None):
    params = {
        "action": "query",
        "format": "json",
        "formatversion": "2",
        "generator": "search",
        "gsrsearch": f"{search_query} filetype:bitmap",
        "gsrnamespace": "6",
        "gsrlimit": "50",
        "prop": "imageinfo",
        "iiprop": "url|size|mime|sha1|extmetadata",
        "iiurlwidth": "1024",
        "maxlag": "5",
    }
    if continuation:
        params.update(continuation)
    payload = api_json(COMMONS_API, params)
    return payload.get("query", {}).get("pages", []), payload.get(
        "continue"
    )


def image_extension(mime, source_url):
    extensions = {
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp",
    }
    if mime in extensions:
        return extensions[mime]
    suffix = Path(urllib.parse.urlparse(source_url).path).suffix.lower()
    return suffix if suffix in extensions.values() else None


def build_authentic_record(page, split, config, rights):
    info_rows = page.get("imageinfo") or []
    if not info_rows:
        return None
    info = info_rows[0]
    mime = info.get("mime", "")
    source_url = info.get("url", "")
    download_url = info.get("thumburl") or source_url
    download_mime = info.get("thumbmime") or mime
    extension = image_extension(download_mime, download_url)
    if not extension:
        return None
    minimum = config["minimumAuthenticDimension"]
    if min(info.get("width", 0), info.get("height", 0)) < minimum:
        return None

    metadata = info.get("extmetadata") or {}
    label = (metadata.get("LicenseShortName") or {}).get("value", "")
    commons_rights = rights["sources"]["wikimedia-commons"]
    license_name = normalize_license(
        label,
        commons_rights["allowedLicenseLabels"],
    )
    if not license_name:
        return None

    page_id = str(page["pageid"])
    sample_id = f"commons-{page_id}"
    relative_path = Path("data") / "authentic" / split / (
        f"{sample_id}-{info.get('sha1', 'unknown')[:10]}-thumb1024"
        f"{extension}"
    )
    local_path = PILOT_ROOT / relative_path
    if not local_path.exists():
        download(
            download_url,
            local_path,
            config["maximumDownloadBytes"],
        )
        time.sleep(0.25)

    with Image.open(local_path) as opened:
        opened.verify()
    with Image.open(local_path) as opened:
        width, height = opened.size
        original_format = (opened.format or extension.lstrip(".")).lower()

    return {
        "sample_id": sample_id,
        "media_path": relative_path.as_posix(),
        "label": "authentic",
        "manipulation_type": "none",
        "split": split,
        "source_id": "wikimedia-commons-open-license-pilot",
        "source_media_id": f"commons-page-{page_id}",
        "capture_group_id": f"commons-capture-{page_id}",
        "derived_from_id": "",
        "person_id": "",
        "scene_id": f"commons-scene-{page_id}",
        "prompt_id": "",
        "generator_provider": "none",
        "generator_family": "none",
        "generator_model_version": "none",
        "generation_date": "",
        "original_format": original_format,
        "width": width,
        "height": height,
        "license": license_name,
        "terms_snapshot": "rights-sources.json#wikimedia-commons",
        "permitted_use": "training_and_evaluation",
        "permitted_use": "training_and_evaluation",
        "training_permission": "confirmed",
        "provenance_signal_state": "metadata_present",
        "transformation_history": (
            "wikimedia_thumbnail_width_1024"
            if download_url != source_url
            else "original"
        ),
        "source_url": source_url,
        "landing_url": info.get("descriptionurl", ""),
        "commons_title": page.get("title", ""),
        "author": clean_metadata_text(
            (metadata.get("Artist") or {}).get("value", "")
        ),
        "credit": clean_metadata_text(
            (metadata.get("Credit") or {}).get("value", "")
        ),
        "license_url": (
            metadata.get("LicenseUrl") or {}
        ).get("value", ""),
        "source_sha1": info.get("sha1", ""),
    }


def acquire_commons(config, per_split):
    rights = load_json(RIGHTS_PATH)
    records = load_jsonl(RECORDS_PATH)
    by_id = {row["sample_id"]: row for row in records}
    target = per_split or config["authenticPerSplit"]
    existing_counts = Counter(
        row["split"]
        for row in records
        if row["label"] == "authentic"
    )
    seen_sources = {
        row["source_media_id"]
        for row in records
    }

    for split in ("train", "validation", "test"):
        if existing_counts[split] >= target:
            continue
        print(
            f"commons split={split} existing={existing_counts[split]} "
            f"target={target}",
            flush=True,
        )
        no_progress_rounds = 0
        while existing_counts[split] < target:
            made_progress = False
            for search_query in (
                "landscape photograph",
                "street photograph",
                "interior photograph",
                "food photograph",
                "animal photograph",
                "architecture photograph",
                "night photograph",
                "nature photograph",
            ):
                continuation = None
                page_rounds = 0
                while existing_counts[split] < target and page_rounds < 8:
                    pages, continuation = commons_pages(
                        search_query,
                        continuation,
                    )
                    page_rounds += 1
                    for page in pages:
                        source_media_id = (
                            f"commons-page-{page.get('pageid', '')}"
                        )
                        if source_media_id in seen_sources:
                            continue
                        try:
                            record = build_authentic_record(
                                page,
                                split,
                                config,
                                rights,
                            )
                        except Exception as error:
                            print(
                                f"skip commons page={page.get('pageid')} "
                                f"reason={error}",
                                flush=True,
                            )
                            continue
                        if not record:
                            continue
                        by_id[record["sample_id"]] = record
                        seen_sources.add(record["source_media_id"])
                        existing_counts[split] += 1
                        made_progress = True
                        print(
                            f"saved authentic split={split} "
                            f"{existing_counts[split]}/{target} "
                            f"id={record['sample_id']}",
                            flush=True,
                        )
                        if existing_counts[split] >= target:
                            break
                        time.sleep(0.05)
                    if not continuation:
                        break
                    time.sleep(0.1)
                if existing_counts[split] >= target:
                    break
            if made_progress:
                no_progress_rounds = 0
            else:
                no_progress_rounds += 1
            if no_progress_rounds:
                raise RuntimeError(
                    f"Could not find enough allow-listed Commons files for "
                    f"{split}; collected {existing_counts[split]} of {target}."
                )

    write_jsonl(RECORDS_PATH, by_id.values())
    rebuild_outputs(by_id.values(), config)


def acquire_open_images(config, per_split):
    rights = load_json(RIGHTS_PATH)
    source_rights = rights["sources"]["open-images"]
    records = load_jsonl(RECORDS_PATH)
    by_id = {row["sample_id"]: row for row in records}
    target = per_split or config["authenticPerSplit"]
    existing_counts = Counter(
        row["split"]
        for row in records
        if row["label"] == "authentic"
    )
    seen_sources = {
        row["source_media_id"]
        for row in records
    }
    metadata_path = CACHE_ROOT / "open-images" / "validation-metadata.csv"
    if not metadata_path.exists():
        print("downloading Open Images validation metadata", flush=True)
        download(
            config["openImagesMetadataUrl"],
            metadata_path,
            20 * 1024 * 1024,
        )

    deficits = {
        split: max(0, target - existing_counts[split])
        for split in ("train", "validation", "test")
    }
    print(
        "open-images deficits="
        + ",".join(f"{key}:{value}" for key, value in deficits.items()),
        flush=True,
    )
    with metadata_path.open(
        "r",
        encoding="utf-8-sig",
        newline="",
    ) as handle:
        metadata_rows = list(csv.DictReader(handle))

    ordered_rows = sorted(
        metadata_rows,
        key=lambda row: hashlib.sha256(
            (
                f"{config['datasetVersion']}:"
                f"{row.get('ImageID', '')}"
            ).encode()
        ).hexdigest(),
    )
    split_cursor = 0
    splits = ("train", "validation", "test")
    for row in ordered_rows:
        if not any(deficits.values()):
            break
        license_url = row.get("License", "")
        if license_url not in source_rights["allowedLicenseUrls"]:
            continue
        image_id = row.get("ImageID", "").lower()
        if not re.fullmatch(r"[a-f0-9]{16}", image_id):
            continue
        source_media_id = f"open-images-validation-{image_id}"
        if source_media_id in seen_sources:
            continue
        available_splits = [
            split
            for split in splits
            if deficits[split] > 0
        ]
        if not available_splits:
            break
        split = available_splits[split_cursor % len(available_splits)]
        split_cursor += 1
        sample_id = f"open-images-{image_id}"
        relative_path = (
            Path("data")
            / "authentic"
            / split
            / f"{sample_id}.jpg"
        )
        local_path = PILOT_ROOT / relative_path
        object_url = config["openImagesObjectUrl"].format(
            image_id=image_id
        )
        try:
            if not local_path.exists():
                download(
                    object_url,
                    local_path,
                    config["maximumDownloadBytes"],
                )
            with Image.open(local_path) as opened:
                opened.verify()
            with Image.open(local_path) as opened:
                width, height = opened.size
                original_format = (opened.format or "jpeg").lower()
            if min(width, height) < config["minimumAuthenticDimension"]:
                local_path.unlink(missing_ok=True)
                continue
        except Exception as error:
            print(
                f"skip open-images id={image_id} reason={error}",
                flush=True,
            )
            continue

        record = {
            "sample_id": sample_id,
            "media_path": relative_path.as_posix(),
            "label": "authentic",
            "manipulation_type": "none",
            "split": split,
            "source_id": "open-images-v7-validation-pilot",
            "source_media_id": source_media_id,
            "capture_group_id": f"open-images-capture-{image_id}",
            "derived_from_id": "",
            "person_id": "",
            "scene_id": f"open-images-scene-{image_id}",
            "prompt_id": "",
            "generator_provider": "none",
            "generator_family": "none",
            "generator_model_version": "none",
            "generation_date": "",
            "original_format": original_format,
            "width": width,
            "height": height,
            "license": "CC BY 2.0",
            "terms_snapshot": "rights-sources.json#open-images",
            "permitted_use": "training_and_evaluation",
            "permitted_use": "training_and_evaluation",
            "training_permission": "confirmed",
            "provenance_signal_state": "metadata_stripped",
            "transformation_history": "open_images_distribution_copy",
            "source_url": row.get("OriginalURL", ""),
            "landing_url": row.get("OriginalLandingURL", ""),
            "open_images_object_url": object_url,
            "open_images_id": image_id,
            "author": row.get("Author", ""),
            "author_profile_url": row.get("AuthorProfileURL", ""),
            "title": row.get("Title", ""),
            "license_url": license_url,
            "source_md5": row.get("OriginalMD5", ""),
        }
        by_id[sample_id] = record
        seen_sources.add(source_media_id)
        deficits[split] -= 1
        existing_counts[split] += 1
        print(
            f"saved authentic split={split} "
            f"{existing_counts[split]}/{target} id={sample_id}",
            flush=True,
        )
        if len(by_id) % 12 == 0:
            write_jsonl(RECORDS_PATH, by_id.values())
            rebuild_outputs(by_id.values(), config)
        time.sleep(0.03)

    if any(deficits.values()):
        raise RuntimeError(
            f"Open Images source exhausted before targets: {deficits}"
        )
    write_jsonl(RECORDS_PATH, by_id.values())
    rebuild_outputs(by_id.values(), config)


def acquire_authentic(config, per_split, source):
    if source == "commons":
        acquire_commons(config, per_split)
        return
    acquire_open_images(config, per_split)


def load_prompts(split):
    return [
        row
        for row in load_jsonl(PROMPTS_PATH)
        if row["split"] == split
    ]


def model_slug(model_id):
    return re.sub(r"[^a-z0-9]+", "-", model_id.casefold()).strip("-")


def cached_model_snapshot(model_id, resolved_revision):
    repository_key = f"models--{model_id.replace('/', '--')}"
    candidate = (
        CACHE_ROOT
        / "huggingface"
        / repository_key
        / "snapshots"
        / resolved_revision
    )
    if (candidate / "model_index.json").is_file():
        return candidate
    return None


def pipeline_arguments(pipe, model, prompt, generator, image_size):
    parameters = inspect.signature(pipe.__call__).parameters
    candidates = {
        "prompt": prompt,
        "generator": generator,
        "num_inference_steps": model["steps"],
        "guidance_scale": model["guidanceScale"],
        "height": image_size,
        "width": image_size,
    }
    return {
        key: value
        for key, value in candidates.items()
        if key in parameters
    }


def acquire_synthetic(config, selected_split, count_override):
    try:
        import torch
        from diffusers import DiffusionPipeline
        from huggingface_hub import model_info
    except ImportError as error:
        raise SystemExit(
            "Synthetic generation requires torch, diffusers, accelerate, "
            "transformers, safetensors, and huggingface_hub."
        ) from error

    if not torch.cuda.is_available():
        raise SystemExit(
            "CUDA is required for this constrained local pilot. "
            "Install a Blackwell-compatible PyTorch build first."
        )
    print(
        f"cuda={torch.cuda.get_device_name(0)} "
        f"vram={torch.cuda.get_device_properties(0).total_memory / 2**30:.1f}GB",
        flush=True,
    )

    records = load_jsonl(RECORDS_PATH)
    by_id = {row["sample_id"]: row for row in records}
    today = date.today().isoformat()
    selected_models = [
        model
        for model in config["syntheticModels"]
        if selected_split in ("all", model["split"])
    ]

    for model in selected_models:
        split = model["split"]
        target = count_override or model["targetCount"]
        family_records = [
            row
            for row in by_id.values()
            if row["label"] == "synthetic"
            and row["generator_family"] == model["family"]
        ]
        if len(family_records) >= target:
            print(
                f"synthetic family={model['family']} already has "
                f"{len(family_records)}/{target}",
                flush=True,
            )
            continue

        prompts = load_prompts(split)
        if not prompts:
            raise RuntimeError(f"No prompts configured for split {split}.")
        info = model_info(model["id"], revision=model["revision"])
        resolved_revision = info.sha
        print(
            f"loading model={model['id']} revision={resolved_revision} "
            f"split={split}",
            flush=True,
        )
        dtype = torch.float16
        local_snapshot = cached_model_snapshot(
            model["id"],
            resolved_revision,
        )
        model_source = (
            str(local_snapshot)
            if local_snapshot
            else model["id"]
        )
        pipe = DiffusionPipeline.from_pretrained(
            model_source,
            revision=None if local_snapshot else resolved_revision,
            torch_dtype=dtype,
            use_safetensors=True,
            cache_dir=CACHE_ROOT / "huggingface",
            local_files_only=bool(local_snapshot),
            low_cpu_mem_usage=True,
        )
        if hasattr(pipe, "enable_attention_slicing"):
            pipe.enable_attention_slicing()
        if hasattr(pipe, "vae") and hasattr(pipe.vae, "enable_slicing"):
            pipe.vae.enable_slicing()
        if model.get("cpuOffload"):
            pipe.enable_model_cpu_offload()
        else:
            pipe.to("cuda")

        slug = model_slug(model["family"])
        start = len(family_records)
        for index in range(start, target):
            prompt = prompts[index % len(prompts)]
            seed = int(
                hashlib.sha256(
                    f"{config['datasetVersion']}:{slug}:{index}".encode()
                ).hexdigest()[:8],
                16,
            )
            sample_id = f"generated-{slug}-{index:05d}"
            relative_path = (
                Path("data")
                / "synthetic"
                / split
                / slug
                / f"{sample_id}.png"
            )
            local_path = PILOT_ROOT / relative_path
            if not local_path.exists():
                local_path.parent.mkdir(parents=True, exist_ok=True)
                generator = torch.Generator(device="cpu").manual_seed(seed)
                kwargs = pipeline_arguments(
                    pipe,
                    model,
                    prompt["text"],
                    generator,
                    config["imageSize"],
                )
                result = pipe(**kwargs)
                flagged = getattr(result, "nsfw_content_detected", None)
                if flagged and any(flagged):
                    print(
                        f"skip synthetic id={sample_id} safety-filtered",
                        flush=True,
                    )
                    continue
                result.images[0].convert("RGB").save(
                    local_path,
                    format="PNG",
                    optimize=True,
                )

            with Image.open(local_path) as opened:
                width, height = opened.size
            record = {
                "sample_id": sample_id,
                "media_path": relative_path.as_posix(),
                "label": "synthetic",
                "manipulation_type": "fully_synthetic",
                "split": split,
                "source_id": (
                    f"local-generation-{config['datasetVersion']}-{slug}"
                ),
                "source_media_id": sample_id,
                "capture_group_id": f"capture-{sample_id}",
                "derived_from_id": "",
                "person_id": "",
                "scene_id": f"{split}-scene-{prompt['id']}",
                "prompt_id": prompt["id"],
                "generator_provider": "huggingface-local",
                "generator_family": model["family"],
                "generator_model_version": (
                    f"{model['version']}@{resolved_revision[:12]}"
                ),
                "generation_date": today,
                "original_format": "png",
                "width": width,
                "height": height,
                "license": model["license"],
                "terms_snapshot": (
                    f"rights-sources.json#{model['family']}"
                ),
                "permitted_use": "training_and_evaluation",
                "permitted_use": "training_and_evaluation",
                "training_permission": "confirmed",
                "provenance_signal_state": "none",
                "transformation_history": "original",
                "model_id": model["id"],
                "model_revision": resolved_revision,
                "prompt_text": prompt["text"],
                "seed": seed,
                "inference_steps": model["steps"],
                "guidance_scale": model["guidanceScale"],
            }
            by_id[sample_id] = record
            print(
                f"saved synthetic family={model['family']} "
                f"{index + 1}/{target} id={sample_id}",
                flush=True,
            )

        del pipe
        torch.cuda.empty_cache()
        write_jsonl(RECORDS_PATH, by_id.values())
        rebuild_outputs(by_id.values(), config)


def manifest_row(record):
    return {
        field: record.get(field, "")
        for field in MANIFEST_FIELDS
    }


def rebuild_outputs(records, config):
    records = sorted(records, key=lambda item: item["sample_id"])
    write_jsonl(RECORDS_PATH, records)
    with MANIFEST_PATH.open(
        "w",
        encoding="utf-8",
        newline="",
    ) as handle:
        writer = csv.DictWriter(handle, fieldnames=MANIFEST_FIELDS)
        writer.writeheader()
        writer.writerows(manifest_row(record) for record in records)

    split_labels = Counter(
        f"{row['split']}:{row['label']}"
        for row in records
    )
    families = Counter(
        row["generator_family"]
        for row in records
        if row["label"] == "synthetic"
    )
    licenses = Counter(row["license"] for row in records)
    media_bytes = sum(
        (PILOT_ROOT / row["media_path"]).stat().st_size
        for row in records
        if (PILOT_ROOT / row["media_path"]).is_file()
    )
    missing = [
        row["sample_id"]
        for row in records
        if not (PILOT_ROOT / row["media_path"]).is_file()
    ]
    report = {
        "datasetVersion": config["datasetVersion"],
        "generatedAt": date.today().isoformat(),
        "sampleCount": len(records),
        "mediaBytes": media_bytes,
        "splitLabelCounts": dict(sorted(split_labels.items())),
        "generatorFamilyCounts": dict(sorted(families.items())),
        "licenseCounts": dict(sorted(licenses.items())),
        "missingMedia": missing,
        "commercialReleaseApproved": False,
        "limitations": [
            "The pilot contains authentic and fully synthetic still images only.",
            "No face-swap, reenactment, inpainting, video-temporal, or audio examples are included.",
            "Source terms and model provenance require review before commercial checkpoint release."
        ],
    }
    REPORT_PATH.write_text(
        json.dumps(report, indent=2) + "\n",
        encoding="utf-8",
    )
    print(
        f"rebuilt manifest samples={len(records)} "
        f"media={media_bytes / 2**20:.1f}MiB missing={len(missing)}",
        flush=True,
    )


def main():
    args = parse_args()
    config = load_json(CONFIG_PATH)
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
    CACHE_ROOT.mkdir(parents=True, exist_ok=True)
    if args.command == "authentic":
        acquire_authentic(config, args.per_split, args.source)
    elif args.command == "synthetic":
        acquire_synthetic(config, args.split, args.count)
    elif args.command == "rebuild":
        rebuild_outputs(load_jsonl(RECORDS_PATH), config)
    else:
        raise AssertionError(args.command)


if __name__ == "__main__":
    main()
