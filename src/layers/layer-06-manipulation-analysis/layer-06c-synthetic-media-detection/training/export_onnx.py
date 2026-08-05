import argparse
from pathlib import Path

import torch

from config import TrainingConfig
from model import load_checkpoint


def parse_args():
    parser = argparse.ArgumentParser(
        description="Export a trained Layer 6C checkpoint to ONNX."
    )
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument(
        "--output",
        default="synthetic-media-detection.onnx",
    )
    return parser.parse_args()


def main():
    args = parse_args()
    model, checkpoint = load_checkpoint(args.checkpoint)
    model.eval()
    config = TrainingConfig.from_dict(checkpoint.get("config", {}))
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
        output_names=[
            "synthetic_logits",
            "class_logits",
            "embeddings",
        ],
        dynamic_axes={
            "image": {0: "batch"},
            "synthetic_logits": {0: "batch"},
            "class_logits": {0: "batch"},
            "embeddings": {0: "batch"},
        },
        opset_version=18,
        external_data=False,
    )
    print(f"Exported {output}")


if __name__ == "__main__":
    main()
