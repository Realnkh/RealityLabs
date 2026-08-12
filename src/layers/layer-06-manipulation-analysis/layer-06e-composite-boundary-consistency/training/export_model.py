"""Emit the runtime model: a JSON file plain JS can evaluate.

There is deliberately no ONNX here. The model is a standardizer, a dot product,
and an isotonic lookup — roughly forty floats. Exporting it as JSON means the
first connected model in this project needs no inference runtime, no new
dependency, and no exception to the "raw pixels stay in the renderer" invariant,
because the whole thing runs in the renderer beside the pixels it reads.

A model without a calibration block is refused rather than exported. An
uncalibrated score would satisfy the evidence contract's finite-confidence check
while carrying no information about how sure the model is, and Layer 10 would
admit it as though it did.

    python export_model.py --model ./runs/v1/model.json --out ../runtime/boundary-model.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

RUNTIME_KEYS = (
    "modelVersion",
    "createdAt",
    "featureNames",
    "standardizer",
    "coefficients",
    "intercept",
    "patchSize",
    "stride",
    "detailFloor",
)


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument(
        "--allow-unvalidated",
        action="store_true",
        help="Export despite thresholdsValidated=false. The flag travels with the "
        "model and every record must still declare it.",
    )
    return parser.parse_args()


def main():
    arguments = parse_arguments()
    payload = json.loads(arguments.model.read_text(encoding="utf-8"))

    calibration = payload.get("calibration")
    if not calibration:
        raise SystemExit(
            "Refusing to export an uncalibrated model. Run calibrate.py: an "
            "uncalibrated score is not a confidence, and Layer 10 would treat it "
            "as one."
        )

    if not calibration["thresholdsValidated"] and not arguments.allow_unvalidated:
        raise SystemExit(
            f"thresholdsValidated=false — measured specificity "
            f"{calibration['measuredSpecificity']:.4f} on "
            f"{calibration['authenticJoinsMeasured']} authentic joins, target "
            f"{calibration['targetSpecificity']:.4f}.\n"
            "Annotate more authentic joins, or pass --allow-unvalidated to export "
            "a model that must declare its thresholds unvalidated in every record."
        )

    runtime = {key: payload[key] for key in RUNTIME_KEYS}
    runtime["calibration"] = calibration
    runtime["limitations"] = [
        "Trained on hand-annotated boundary boxes; coverage is limited to the join "
        "kinds present in that corpus.",
        "Measures statistical continuity across a join, not whether content is "
        "generated. A continuous join does not establish natural origin.",
        "A box whose high-frequency band did not survive compression abstains "
        "rather than reporting continuity.",
    ]
    if not calibration["thresholdsValidated"]:
        runtime["limitations"].append(
            "Thresholds are not validated: the calibration corpus was too small or "
            "too impure to demonstrate the target specificity."
        )

    arguments.out.parent.mkdir(parents=True, exist_ok=True)
    arguments.out.write_text(json.dumps(runtime, indent=2), encoding="utf-8")

    print(f"Wrote {arguments.out}")
    print(f"  model       {runtime['modelVersion']}")
    print(f"  calibration {calibration['version']}")
    print(f"  validated   {calibration['thresholdsValidated']}")


if __name__ == "__main__":
    main()
