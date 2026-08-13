"""Common PyTorch and ONNX inference adapters for Layer 6A tooling."""

import hashlib
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

from config import TrainingConfig
from model import load_checkpoint


OUTPUT_NAMES = (
    "anomaly_logits",
    "sufficiency_logits",
    "anomaly_mask_logits",
)


def file_sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


class TorchInference:
    def __init__(self, checkpoint_path, device):
        self.path = Path(checkpoint_path).resolve()
        self.device = device
        self.model, self.checkpoint = load_checkpoint(self.path, device)
        self.model = self.model.to(device).eval()
        self.config = TrainingConfig.from_dict(
            self.checkpoint.get("config", {})
        )
        self.input_size = self.config.input_size
        self.dataset = self.checkpoint.get("dataset", {})
        self.sha256 = file_sha256(self.path)
        self.kind = "pytorch_checkpoint"

    def run(self, images):
        outputs = self.model(images.to(self.device))
        return tuple(output.detach().cpu() for output in outputs)


class OnnxInference:
    def __init__(self, model_path):
        self.path = Path(model_path).resolve()
        self.device = torch.device("cpu")
        self.session = ort.InferenceSession(
            str(self.path),
            providers=["CPUExecutionProvider"],
        )
        inputs = self.session.get_inputs()
        if len(inputs) != 1:
            raise ValueError("Layer 6A ONNX model must have exactly one input.")
        self.input_name = inputs[0].name
        self.input_shape = inputs[0].shape
        if len(self.input_shape) != 4:
            raise ValueError("Layer 6A ONNX input must be rank-4 NCHW.")
        height, width = self.input_shape[-2:]
        if not isinstance(height, int) or height != width:
            raise ValueError("Layer 6A ONNX input must have a static square size.")
        self.input_size = height
        self.static_batch = self.input_shape[0] == 1
        metadata = self.session.get_modelmeta().custom_metadata_map
        self.dataset = {
            "version": metadata.get("transpaency.dataset_version", ""),
            "manifestSha256": metadata.get(
                "transpaency.manifest_sha256", ""
            ),
            "transformationVersion": metadata.get(
                "transpaency.transformation_version", ""
            ),
        }
        self.model_version = metadata.get("transpaency.model_version", "")
        self.precision = metadata.get("transpaency.precision", "unknown")
        self.sha256 = file_sha256(self.path)
        self.kind = "onnx_model"

        actual_outputs = {output.name for output in self.session.get_outputs()}
        missing = set(OUTPUT_NAMES).difference(actual_outputs)
        if missing:
            raise ValueError(
                f"Layer 6A ONNX model is missing outputs: {sorted(missing)}"
            )

    def _run_array(self, array):
        values = self.session.run(
            list(OUTPUT_NAMES),
            {self.input_name: np.ascontiguousarray(array, dtype=np.float32)},
        )
        return tuple(torch.from_numpy(value) for value in values)

    def run(self, images):
        array = images.detach().cpu().numpy()
        if not self.static_batch or len(array) == 1:
            return self._run_array(array)

        per_sample = [self._run_array(array[index : index + 1]) for index in range(len(array))]
        return tuple(
            torch.cat([sample[output_index] for sample in per_sample], dim=0)
            for output_index in range(len(OUTPUT_NAMES))
        )


def create_inference_source(*, checkpoint=None, onnx_model=None, device=None):
    if bool(checkpoint) == bool(onnx_model):
        raise ValueError("Specify exactly one of checkpoint or onnx_model.")
    if checkpoint:
        return TorchInference(
            checkpoint,
            device or torch.device("cpu"),
        )
    return OnnxInference(onnx_model)
