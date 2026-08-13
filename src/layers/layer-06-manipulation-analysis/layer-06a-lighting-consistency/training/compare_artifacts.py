"""Compare FP32 and compressed Layer 6A evaluation artifacts."""

import argparse
import json
from pathlib import Path


def parse_args():
    parser = argparse.ArgumentParser(
        description=(
            "Apply the Layer 6A compression release gate to baseline and "
            "candidate artifact manifests plus their held-out evaluations."
        )
    )
    parser.add_argument("--baseline-manifest", required=True)
    parser.add_argument("--baseline-evaluation", required=True)
    parser.add_argument("--candidate-manifest", required=True)
    parser.add_argument("--candidate-evaluation", required=True)
    parser.add_argument("--output")
    parser.add_argument("--minimum-specificity", type=float, default=0.995)
    parser.add_argument(
        "--maximum-specificity-regression", type=float, default=0.0
    )
    parser.add_argument(
        "--maximum-sensitivity-regression", type=float, default=0.02
    )
    parser.add_argument(
        "--maximum-mask-iou-regression", type=float, default=0.02
    )
    parser.add_argument(
        "--maximum-insufficient-admit-regression", type=float, default=0.005
    )
    return parser.parse_args()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def metric(evaluation, name):
    value = evaluation.get("metrics", {}).get(name)
    if not isinstance(value, (int, float)):
        raise ValueError(f"Evaluation is missing numeric metric {name!r}.")
    return float(value)


def build_comparison(
    baseline_manifest,
    baseline_evaluation,
    candidate_manifest,
    candidate_evaluation,
    *,
    minimum_specificity=0.995,
    maximum_specificity_regression=0.0,
    maximum_sensitivity_regression=0.02,
    maximum_mask_iou_regression=0.02,
    maximum_insufficient_admit_regression=0.005,
):
    baseline_sha = baseline_manifest.get("artifact", {}).get("sha256")
    candidate_sha = candidate_manifest.get("artifact", {}).get("sha256")
    if baseline_evaluation.get("model", {}).get("sha256") != baseline_sha:
        raise ValueError("Baseline evaluation does not match its model artifact.")
    if candidate_evaluation.get("model", {}).get("sha256") != candidate_sha:
        raise ValueError("Candidate evaluation does not match its model artifact.")
    if candidate_manifest.get("parentArtifact", {}).get("sha256") != baseline_sha:
        raise ValueError("Candidate artifact is not derived from the baseline.")

    baseline_dataset = baseline_evaluation.get("dataset", {})
    candidate_dataset = candidate_evaluation.get("dataset", {})
    if baseline_dataset.get("manifestSha256") != candidate_dataset.get(
        "manifestSha256"
    ):
        raise ValueError("Evaluations did not use the same held-out manifest.")
    if baseline_evaluation.get("split") != candidate_evaluation.get("split"):
        raise ValueError("Evaluations did not use the same split.")

    metric_names = (
        "specificity",
        "falsePositiveRate",
        "sensitivity",
        "sufficientViewRetention",
        "insufficientViewAdmitRate",
        "maskIouOnLocalRelighting",
        "unlocalizedHighScoreRate",
    )
    metrics = {}
    for name in metric_names:
        baseline_value = metric(baseline_evaluation, name)
        candidate_value = metric(candidate_evaluation, name)
        metrics[name] = {
            "baseline": baseline_value,
            "candidate": candidate_value,
            "delta": candidate_value - baseline_value,
        }

    baseline_size = baseline_manifest["artifact"]["byteSize"]
    candidate_size = candidate_manifest["artifact"]["byteSize"]
    checks = {
        "baselineThresholdsValidated": baseline_evaluation.get(
            "thresholdsValidated"
        )
        is True,
        "candidateThresholdsValidated": candidate_evaluation.get(
            "thresholdsValidated"
        )
        is True,
        "candidateSpecificityMeetsTarget": (
            metrics["specificity"]["candidate"] >= minimum_specificity
        ),
        "specificityRegressionWithinLimit": (
            metrics["specificity"]["delta"]
            >= -maximum_specificity_regression
        ),
        "sensitivityRegressionWithinLimit": (
            metrics["sensitivity"]["delta"]
            >= -maximum_sensitivity_regression
        ),
        "maskIouRegressionWithinLimit": (
            metrics["maskIouOnLocalRelighting"]["delta"]
            >= -maximum_mask_iou_regression
        ),
        "insufficientAdmitRegressionWithinLimit": (
            metrics["insufficientViewAdmitRate"]["delta"]
            <= maximum_insufficient_admit_regression
        ),
        "artifactIsSmaller": candidate_size < baseline_size,
    }
    return {
        "schemaVersion": 1,
        "baselineSha256": baseline_sha,
        "candidateSha256": candidate_sha,
        "evaluationSplit": baseline_evaluation.get("split"),
        "evaluationDomain": baseline_evaluation.get("evaluationDomain"),
        "metrics": metrics,
        "size": {
            "baselineBytes": baseline_size,
            "candidateBytes": candidate_size,
            "reductionBytes": baseline_size - candidate_size,
            "candidateToBaselineRatio": candidate_size / baseline_size,
        },
        "limits": {
            "minimumSpecificity": minimum_specificity,
            "maximumSpecificityRegression": maximum_specificity_regression,
            "maximumSensitivityRegression": maximum_sensitivity_regression,
            "maximumMaskIouRegression": maximum_mask_iou_regression,
            "maximumInsufficientAdmitRegression": (
                maximum_insufficient_admit_regression
            ),
        },
        "checks": checks,
        "passed": all(checks.values()),
        "warning": (
            "A passing offline comparison is necessary but not sufficient. "
            "ONNX Runtime Web WASM/WebGPU parity and Chrome benchmarks remain "
            "separate release gates."
        ),
    }


def main():
    args = parse_args()
    comparison = build_comparison(
        read_json(args.baseline_manifest),
        read_json(args.baseline_evaluation),
        read_json(args.candidate_manifest),
        read_json(args.candidate_evaluation),
        minimum_specificity=args.minimum_specificity,
        maximum_specificity_regression=args.maximum_specificity_regression,
        maximum_sensitivity_regression=args.maximum_sensitivity_regression,
        maximum_mask_iou_regression=args.maximum_mask_iou_regression,
        maximum_insufficient_admit_regression=(
            args.maximum_insufficient_admit_regression
        ),
    )
    serialized = json.dumps(comparison, indent=2)
    print(serialized)
    if args.output:
        output = Path(args.output).resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(serialized + "\n", encoding="utf-8")
    if not comparison["passed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
