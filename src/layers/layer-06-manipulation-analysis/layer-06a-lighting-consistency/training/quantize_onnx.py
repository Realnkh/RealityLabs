"""Create a statically quantized browser candidate for Layer 6A."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile

import numpy as np
import onnx
import onnxruntime as ort
from onnxruntime.quantization import (
    CalibrationDataReader,
    CalibrationMethod,
    QuantFormat,
    QuantType,
    quant_pre_process,
    quantize_static,
)

from dataset import BRANCH_NAMES, LightingConsistencyDataset
from inference import OUTPUT_NAMES, file_sha256


class LightingCalibrationReader(CalibrationDataReader):
    def __init__(self, manifest, split, input_size, input_name, maximum_rows):
        dataset = LightingConsistencyDataset(
            manifest,
            split,
            input_size,
            training=False,
        )
        self.samples = []
        for index in range(min(len(dataset), maximum_rows)):
            branches = dataset[index]
            for name in BRANCH_NAMES:
                array = branches[name]["image"].unsqueeze(0).numpy()
                self.samples.append(
                    {input_name: np.ascontiguousarray(array, dtype=np.float32)}
                )
        self.position = 0

    def get_next(self):
        if self.position >= len(self.samples):
            return None
        sample = self.samples[self.position]
        self.position += 1
        return sample

    def rewind(self):
        self.position = 0


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Preprocess and statically quantize a Layer 6A ONNX model for the "
            "browser WASM candidate. This does not make the model releasable."
        )
    )
    parser.add_argument("--input", required=True)
    parser.add_argument("--input-manifest", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--model-version", required=True)
    parser.add_argument("--split", default="train")
    parser.add_argument("--calibration-rows", type=int, default=128)
    parser.add_argument(
        "--weight-type",
        choices=("uint8", "int8"),
        default="uint8",
    )
    return parser.parse_args()


def validate_parent(model_path, manifest_path):
    manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
    expected = manifest.get("artifact", {}).get("sha256")
    actual = file_sha256(model_path)
    if not expected or expected != actual:
        raise ValueError(
            "The input ONNX digest does not match its artifact manifest."
        )
    if not manifest.get("parity", {}).get("passed"):
        raise ValueError("The input artifact did not pass ONNX parity.")
    return manifest


def set_metadata(model_path, values):
    model = onnx.load(str(model_path))
    metadata = {entry.key: entry.value for entry in model.metadata_props}
    metadata.update({key: str(value) for key, value in values.items()})
    onnx.helper.set_model_props(model, metadata)
    onnx.checker.check_model(model, full_check=True)
    onnx.save_model(model, str(model_path), save_as_external_data=False)


def smoke_inference(model_path):
    session = ort.InferenceSession(
        str(model_path),
        providers=["CPUExecutionProvider"],
    )
    model_input = session.get_inputs()[0]
    shape = model_input.shape
    if len(shape) != 4 or not all(isinstance(value, int) for value in shape):
        raise ValueError("Quantized Layer 6A input must remain fully static.")
    outputs = session.run(
        list(OUTPUT_NAMES),
        {model_input.name: np.zeros(shape, dtype=np.float32)},
    )
    for name, value in zip(OUTPUT_NAMES, outputs):
        if value.size == 0 or not np.isfinite(value).all():
            raise RuntimeError(
                f"Quantized model produced invalid values for {name}."
            )
    return {
        "provider": "CPUExecutionProvider",
        "inputShape": shape,
        "outputs": {
            name: list(value.shape)
            for name, value in zip(OUTPUT_NAMES, outputs)
        },
        "passed": True,
    }


def main():
    args = parse_args()
    if args.calibration_rows < 1:
        raise ValueError("--calibration-rows must be at least 1.")

    input_model = Path(args.input).resolve()
    input_manifest = validate_parent(input_model, args.input_manifest)
    session = ort.InferenceSession(
        str(input_model),
        providers=["CPUExecutionProvider"],
    )
    model_input = session.get_inputs()[0]
    input_shape = model_input.shape
    if (
        len(input_shape) != 4
        or input_shape[0] != 1
        or not isinstance(input_shape[-1], int)
        or input_shape[-2] != input_shape[-1]
    ):
        raise ValueError(
            "Layer 6A quantization requires a static 1x3xSxS ONNX input."
        )

    manifest_hash = file_sha256(args.manifest)
    expected_manifest_hash = input_manifest.get("dataset", {}).get(
        "manifestSha256"
    )
    if expected_manifest_hash != manifest_hash:
        raise ValueError(
            "The quantization manifest does not match the model's training "
            "manifest. Use the same corpus or export a new baseline."
        )

    reader = LightingCalibrationReader(
        args.manifest,
        args.split,
        input_shape[-1],
        model_input.name,
        args.calibration_rows,
    )
    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    weight_type = (
        QuantType.QUInt8 if args.weight_type == "uint8" else QuantType.QInt8
    )

    with tempfile.TemporaryDirectory(prefix="transpaency-6a-quant-") as temp:
        preprocessed = Path(temp) / "preprocessed.onnx"
        quant_pre_process(
            str(input_model),
            str(preprocessed),
            skip_optimization=False,
            skip_onnx_shape=False,
            skip_symbolic_shape=False,
            save_as_external_data=False,
        )
        quantize_static(
            str(preprocessed),
            str(output),
            reader,
            quant_format=QuantFormat.QDQ,
            activation_type=QuantType.QUInt8,
            weight_type=weight_type,
            per_channel=True,
            calibrate_method=CalibrationMethod.MinMax,
            extra_options={"ActivationSymmetric": False},
        )

    set_metadata(
        output,
        {
            "transpaency.model_version": args.model_version,
            "transpaency.precision": f"static-uint8-{args.weight_type}-qdq",
            "transpaency.parent_sha256": file_sha256(input_model),
            "transpaency.quantization_manifest_sha256": manifest_hash,
        },
    )
    smoke = smoke_inference(output)
    artifact = {
        "schemaVersion": 1,
        "artifactKind": "quantized_browser_candidate",
        "releaseEligible": False,
        "thresholdsValidated": False,
        "model": {
            **input_manifest["model"],
            "version": args.model_version,
            "precision": f"static-uint8-{args.weight_type}-qdq",
        },
        "dataset": input_manifest["dataset"],
        "quantization": {
            "format": "QDQ",
            "activationType": "uint8",
            "weightType": args.weight_type,
            "perChannel": True,
            "calibrationMethod": "MinMax",
            "calibrationSplit": args.split,
            "calibrationBaseRows": min(
                args.calibration_rows,
                len(reader.samples) // len(BRANCH_NAMES),
            ),
            "calibrationTensorCount": len(reader.samples),
            "manifestSha256": manifest_hash,
        },
        "parentArtifact": {
            "sha256": file_sha256(input_model),
            "byteSize": input_model.stat().st_size,
        },
        "artifact": {
            "fileName": output.name,
            "sha256": file_sha256(output),
            "byteSize": output.stat().st_size,
            "sizeReductionRatio": output.stat().st_size / input_model.stat().st_size,
        },
        "smokeInference": smoke,
        "toolchain": {
            "onnx": onnx.__version__,
            "onnxruntime": ort.__version__,
        },
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "warning": (
            "Candidate only. Recalibrate from this artifact's outputs, run the "
            "held-out evaluation, verify ONNX Runtime Web parity, and benchmark "
            "Chrome before release."
        ),
    }
    manifest_output = output.with_suffix(".manifest.json")
    manifest_output.write_text(
        json.dumps(artifact, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(artifact, indent=2))
    print(f"Quantized {output}")
    print(f"Manifest {manifest_output}")


if __name__ == "__main__":
    main()
