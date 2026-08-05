# Layer 6C local pilot dataset

This directory prepares a small, reproducible still-image dataset that fits an
8 GB laptop GPU. It is development data, not an approved production corpus.

The pilot targets 288 samples:

- 48 CC BY Open Images/Wikimedia Commons photographs in each split;
- 48 locally generated Stable Diffusion v1.5 images in `train`;
- 48 locally generated aMUSEd images in `validation`;
- 48 locally generated Tiny-SD images in `test`.

Each synthetic generator family is isolated to one split. Raw images and model
caches are ignored by Git. Git tracks the acquisition code, exact prompts,
rights allow-list, source records, manifest, and dataset report.

## Prepare

Use a CUDA build that supports the RTX 5060:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install `
  torch==2.10.0 torchvision==0.25.0 `
  --index-url https://download.pytorch.org/whl/cu128
.\.venv\Scripts\python.exe -m pip install `
  -r .\training\requirements.txt
.\.venv\Scripts\python.exe -m pip install `
  -r .\training\pilot\requirements-generation.txt
```

## Acquire

Commands are resumable:

```powershell
.\.venv\Scripts\python.exe .\training\pilot\prepare_pilot.py authentic
.\.venv\Scripts\python.exe .\training\pilot\prepare_pilot.py synthetic `
  --split train
.\.venv\Scripts\python.exe .\training\pilot\prepare_pilot.py synthetic `
  --split validation
.\.venv\Scripts\python.exe .\training\pilot\prepare_pilot.py synthetic `
  --split test
```

Run from the Layer 6C directory, or use absolute paths.

For a quick end-to-end check, pass `--per-split 2` to `authentic` and
`--count 2` to each synthetic command. Re-running without overrides fills the
configured targets without replacing completed samples.

Validate the finished manifest:

```powershell
.\.venv\Scripts\python.exe .\training\validate_manifest.py `
  --manifest .\training\pilot\manifest.csv
```

## Rights boundary

Only exact per-file licenses allow-listed in `rights-sources.json` are accepted.
The default collector uses the official Open Images metadata and object store;
Commons remains a low-rate fallback. Attribution, landing URL, source hash,
prompt, seed, model revision, and generation settings are retained in
`source-records.jsonl`.

`training_permission=confirmed` means the sample passed this pilot's mechanical
source policy. It is not a legal opinion or approval to release a commercial
checkpoint. Re-review the source terms and distilled-model provenance before
promotion.

Do not add consumer-service output, scraped social-media content, recognizable
face manipulation without consent, or evaluation-only benchmark material to
this manifest.
