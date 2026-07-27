import argparse
from pathlib import Path

import torch

from config import TrainingConfig
from model import load_checkpoint


def parse_args():
    parser = argparse.ArgumentParser(
        description="Export a trained Layer 6A checkpoint to ONNX."
    )
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--output", default="lighting-consistency.onnx")
    return parser.parse_args()


def main():
    args = parse_args()
    model, checkpoint = load_checkpoint(args.checkpoint)
    model.eval()
    config = TrainingConfig.from_dict(checkpoint.get("config", {}))
    sample = torch.zeros(
        1, 3, config.input_size, config.input_size, dtype=torch.float32
    )
    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)

    torch.onnx.export(
        model,
        (sample,),
        str(output),
        input_names=["image"],
        output_names=[
            "anomaly_logits",
            "sufficiency_logits",
            "anomaly_mask_logits",
        ],
        opset_version=18,
        dynamo=True,
        verify=True,
        external_data=False,
    )
    print(f"Exported {output}")


if __name__ == "__main__":
    main()
