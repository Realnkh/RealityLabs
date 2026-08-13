"""Export, validate, and manifest a Layer 6A development ONNX artifact."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys

import numpy as np
import onnx
import onnxruntime as ort
import torch

from config import TrainingConfig
from inference import OUTPUT_NAMES, file_sha256
from model import load_checkpoint


MODEL_NAME = "transpaency-lighting-consistency"


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Export a trained Layer 6A checkpoint to ONNX, verify numerical "
            "parity with ONNX Runtime, and write an artifact manifest."
        )
    )
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--model-version", required=True)
    parser.add_argument("--output", default="lighting-consistency.onnx")
    parser.add_argument("--manifest-output")
    parser.add_argument("--absolute-tolerance", type=float, default=1e-4)
    parser.add_argument("--relative-tolerance", type=float, default=1e-3)
    return parser.parse_args()


def add_metadata(model_path, values):
    model = onnx.load(str(model_path))
    metadata = {entry.key: entry.value for entry in model.metadata_props}
    metadata.update({key: str(value) for key, value in values.items()})
    onnx.helper.set_model_props(model, metadata)
    onnx.checker.check_model(model, full_check=True)
    onnx.save_model(model, str(model_path), save_as_external_data=False)


def verify_parity(model, model_path, input_size, absolute, relative):
    session = ort.InferenceSession(
        str(model_path),
        providers=["CPUExecutionProvider"],
    )
    generator = torch.Generator().manual_seed(1337)
    samples = [
        torch.zeros(1, 3, input_size, input_size, dtype=torch.float32),
        torch.rand(
            1,
            3,
            input_size,
            input_size,
            dtype=torch.float32,
            generator=generator,
        ),
    ]
    maximum_errors = {name: 0.0 for name in OUTPUT_NAMES}

    with torch.inference_mode():
        for sample in samples:
            torch_outputs = model(sample)
            onnx_outputs = session.run(
                list(OUTPUT_NAMES),
                {"image": sample.numpy()},
            )
            for name, torch_output, onnx_output in zip(
                OUTPUT_NAMES,
                torch_outputs,
                onnx_outputs,
            ):
                expected = torch_output.detach().cpu().numpy()
                if expected.shape != onnx_output.shape:
                    raise RuntimeError(
                        f"ONNX parity failed for {name}: shape "
                        f"{onnx_output.shape} != {expected.shape}."
                    )
                error = float(np.max(np.abs(expected - onnx_output)))
                maximum_errors[name] = max(maximum_errors[name], error)
                np.testing.assert_allclose(
                    onnx_output,
                    expected,
                    atol=absolute,
                    rtol=relative,
                    err_msg=f"ONNX parity failed for {name}",
                )

    return {
        "provider": "CPUExecutionProvider",
        "sampleCount": len(samples),
        "absoluteTolerance": absolute,
        "relativeTolerance": relative,
        "maximumAbsoluteError": maximum_errors,
        "passed": True,
    }


def main():
    args = parse_args()
    # The current PyTorch exporter prints Unicode status glyphs. Windows often
    # defaults redirected output to cp1252, which otherwise makes a successful
    # export crash while writing its progress line.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    checkpoint_path = Path(args.checkpoint).resolve()
    model, checkpoint = load_checkpoint(checkpoint_path)
    model.eval()
    config = TrainingConfig.from_dict(checkpoint.get("config", {}))
    dataset = checkpoint.get("dataset", {})
    if not dataset.get("version") or not dataset.get("manifestSha256"):
        raise ValueError(
            "Checkpoint has no dataset version or manifest digest. Retrain "
            "with the current train.py before exporting."
        )

    sample = torch.zeros(
        1,
        3,
        config.input_size,
        config.input_size,
        dtype=torch.float32,
    )
    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)

    torch.onnx.export(
        model,
        (sample,),
        str(output),
        input_names=["image"],
        output_names=list(OUTPUT_NAMES),
        opset_version=18,
        dynamo=True,
        optimize=True,
        external_data=False,
    )
    add_metadata(
        output,
        {
            "transpaency.model_name": MODEL_NAME,
            "transpaency.model_version": args.model_version,
            "transpaency.precision": "float32",
            "transpaency.input_size": config.input_size,
            "transpaency.checkpoint_sha256": file_sha256(checkpoint_path),
            "transpaency.dataset_version": dataset["version"],
            "transpaency.manifest_sha256": dataset["manifestSha256"],
            "transpaency.transformation_version": dataset.get(
                "transformationVersion", "unreported"
            ),
        },
    )
    parity = verify_parity(
        model,
        output,
        config.input_size,
        args.absolute_tolerance,
        args.relative_tolerance,
    )

    artifact = {
        "schemaVersion": 1,
        "artifactKind": "development_onnx",
        "releaseEligible": False,
        "thresholdsValidated": False,
        "model": {
            "name": MODEL_NAME,
            "version": args.model_version,
            "precision": "float32",
            "format": "onnx",
            "opset": 18,
        },
        "input": {
            "name": "image",
            "shape": [1, 3, config.input_size, config.input_size],
            "dtype": "float32",
            "normalization": "imagenet",
        },
        "outputs": list(OUTPUT_NAMES),
        "dataset": dataset,
        "source": {
            "checkpointSha256": file_sha256(checkpoint_path),
            "checkpointEpoch": checkpoint.get("epoch"),
            "checkpointValidationLoss": checkpoint.get("validation_loss"),
        },
        "artifact": {
            "fileName": output.name,
            "sha256": file_sha256(output),
            "byteSize": output.stat().st_size,
        },
        "parity": parity,
        "toolchain": {
            "torch": torch.__version__,
            "onnx": onnx.__version__,
            "onnxruntime": ort.__version__,
        },
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "warning": (
            "Development artifact only. Calibration, independent held-out "
            "evaluation, ONNX Runtime Web parity, and Chrome benchmarks are "
            "required before release."
        ),
    }
    manifest_output = (
        Path(args.manifest_output).resolve()
        if args.manifest_output
        else output.with_suffix(".manifest.json")
    )
    manifest_output.parent.mkdir(parents=True, exist_ok=True)
    manifest_output.write_text(
        json.dumps(artifact, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(artifact, indent=2))
    print(f"Exported {output}")
    print(f"Manifest {manifest_output}")


if __name__ == "__main__":
    main()
