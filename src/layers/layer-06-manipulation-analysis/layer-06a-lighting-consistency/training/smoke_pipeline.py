"""Run the complete Layer 6A development and compression pipeline."""

import argparse
import json
from pathlib import Path
import subprocess
import sys


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Train a procedural smoke checkpoint, export FP32 ONNX, create a "
            "static INT8 candidate, recalibrate both, evaluate both, and prove "
            "that the unvalidated release gate stays closed."
        )
    )
    parser.add_argument("--output")
    parser.add_argument("--pilot", action="store_true",
                        help="Fine-tune pretrained weights on 192 procedural fixtures.")
    return parser.parse_args()


def run(script, *arguments, expected_code=0):
    command = [sys.executable, str(script), *map(str, arguments)]
    completed = subprocess.run(command, check=False)
    if completed.returncode != expected_code:
        raise RuntimeError(
            f"{script.name} returned {completed.returncode}; "
            f"expected {expected_code}."
        )


def main():
    args = parse_args()
    training = Path(__file__).resolve().parent
    pilot = args.pilot
    tag = "procedural-pilot" if pilot else "procedural-smoke"
    default = "runs/6a-pilot" if pilot else "runs/6a-pipeline-smoke"
    output = Path(args.output or default).resolve()
    if output.exists() and any(output.iterdir()):
        raise FileExistsError(
            f"{output} is not empty. Use a fresh smoke output directory."
        )
    output.mkdir(parents=True, exist_ok=True)

    data = output / "data"
    data_options = ["--pilot", "--size", 192] if pilot else []
    run(training / "create_smoke_dataset.py", "--output", data, *data_options)
    manifest = data / "lighting-manifest.csv"
    run(training / "validate_manifest.py", "--manifest", manifest)

    model_dir = output / "model"
    run(
        training / "train.py",
        "--manifest",
        manifest,
        "--dataset-version",
        f"{tag}-v1",
        "--output",
        model_dir,
        "--epochs",
        12 if pilot else 1,
        "--batch-size",
        8 if pilot else 2,
        "--workers",
        0,
        "--input-size",
        192 if pilot else 96,
        *([] if pilot else ["--no-pretrained"]),
    )
    checkpoint = model_dir / "best.pt"
    fp32 = model_dir / "lighting-consistency-fp32.onnx"
    int8 = model_dir / "lighting-consistency-int8.onnx"
    run(
        training / "export_onnx.py",
        "--checkpoint",
        checkpoint,
        "--model-version",
        f"6a-{tag}-fp32-v1",
        "--output",
        fp32,
    )
    run(
        training / "quantize_onnx.py",
        "--input",
        fp32,
        "--input-manifest",
        fp32.with_suffix(".manifest.json"),
        "--manifest",
        manifest,
        "--output",
        int8,
        "--model-version",
        f"6a-{tag}-int8-v1",
        "--calibration-rows",
        32 if pilot else 2,
        "--weight-type",
        "int8" if pilot else "uint8",
    )

    evaluations = {}
    for name, model in (("fp32", fp32), ("int8", int8)):
        calibration = model_dir / f"calibration-{name}.json"
        evaluation = model_dir / f"evaluation-{name}.json"
        smoke_options = [
            "--max-false-positive-rate", 1,
            "--max-insufficient-admit-rate", 1,
            "--allow-degenerate-smoke",
        ]
        run(
            training / "calibrate.py",
            "--manifest",
            manifest,
            "--onnx-model",
            model,
            "--output",
            calibration,
            "--version",
            f"{tag}-{name}-calibration-v1",
            *([] if pilot else smoke_options),
        )
        run(
            training / "evaluate.py",
            "--manifest",
            manifest,
            "--onnx-model",
            model,
            "--calibration",
            calibration,
            "--output",
            evaluation,
        )
        evaluations[name] = evaluation

    comparison = model_dir / "comparison.json"
    run(
        training / "compare_artifacts.py",
        "--baseline-manifest",
        fp32.with_suffix(".manifest.json"),
        "--baseline-evaluation",
        evaluations["fp32"],
        "--candidate-manifest",
        int8.with_suffix(".manifest.json"),
        "--candidate-evaluation",
        evaluations["int8"],
        "--output",
        comparison,
        expected_code=1,
    )

    result = json.loads(comparison.read_text(encoding="utf-8"))
    if result.get("passed") is not False:
        raise RuntimeError("Unvalidated smoke artifact unexpectedly passed release.")
    if pilot:
        if not result["checks"]["artifactIsSmaller"]:
            raise RuntimeError("Quantization did not reduce the ONNX file size.")
        for name in ("fp32", "int8"):
            report = json.loads(evaluations[name].read_text(encoding="utf-8"))
            if (report["split"] != "test"
                    or report["dataset"]["baseRowCount"] != 32
                    or report["dataset"]["evaluatedTensorCount"] != 128
                    or report["thresholdsValidated"] is not False):
                raise RuntimeError(f"Unexpected pilot evaluation for {name}.")
    print(f"Layer 6A {tag} completed.")
    print(
        "FP32 -> INT8: "
        f"{result['size']['baselineBytes']} -> "
        f"{result['size']['candidateBytes']} bytes "
        f"({result['size']['candidateToBaselineRatio']:.3f}x)."
    )
    print("Release gate: correctly closed (thresholdsValidated=false).")
    print(f"Artifacts: {model_dir}")


if __name__ == "__main__":
    main()
