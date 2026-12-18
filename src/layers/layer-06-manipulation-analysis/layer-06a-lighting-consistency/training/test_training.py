import csv
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image
import torch

from calibrate import select_positive_threshold, select_sufficiency_threshold
from compare_artifacts import build_comparison
from dataset import BRANCH_NAMES, LightingConsistencyDataset
from evaluate import largest_component_fraction


class DatasetTests(unittest.TestCase):
    def make_manifest(self, root):
        root = Path(root)
        rows = []
        for split_index, split in enumerate(("train", "validation", "test")):
            image = np.full((80, 96, 3), 90 + split_index * 20, dtype=np.uint8)
            mask = np.zeros((80, 96), dtype=np.uint8)
            mask[15:70, 25:75] = 255
            image_path = root / f"{split}.png"
            mask_path = root / f"{split}-mask.png"
            Image.fromarray(image).save(image_path)
            Image.fromarray(mask).save(mask_path)
            rows.append(
                {
                    "image_path": image_path.name,
                    "mask_path": mask_path.name,
                    "split": split,
                    "person_id": f"person-{split}",
                    "scene_id": f"scene-{split}",
                    "source_id": "unit-test",
                    "license": "test",
                    "terms_snapshot": "test-code",
                    "permitted_use": "training_and_evaluation",
                    "training_permission": "confirmed",
                }
            )
        manifest = root / "manifest.csv"
        with manifest.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
        return manifest

    def test_validation_transforms_are_repeatable(self):
        with tempfile.TemporaryDirectory() as temp:
            dataset = LightingConsistencyDataset(
                self.make_manifest(temp),
                "validation",
                input_size=96,
                training=False,
                seed=42,
            )
            first = dataset[0]
            second = dataset[0]
            for branch in BRANCH_NAMES:
                self.assertTrue(
                    torch.equal(first[branch]["image"], second[branch]["image"]),
                    branch,
                )
                self.assertTrue(
                    torch.equal(
                        first[branch]["mask_target"],
                        second[branch]["mask_target"],
                    ),
                    branch,
                )

    def test_dataset_refuses_unconfirmed_training_rights(self):
        with tempfile.TemporaryDirectory() as temp:
            manifest = self.make_manifest(temp)
            with manifest.open(encoding="utf-8", newline="") as handle:
                rows = list(csv.DictReader(handle))
            rows[0]["training_permission"] = "unconfirmed"
            with manifest.open("w", encoding="utf-8", newline="") as handle:
                writer = csv.DictWriter(handle, fieldnames=rows[0].keys())
                writer.writeheader()
                writer.writerows(rows)
            with self.assertRaisesRegex(ValueError, "confirmed training"):
                LightingConsistencyDataset(manifest, "train", input_size=96)


class CalibrationTests(unittest.TestCase):
    def test_positive_threshold_respects_false_positive_cap(self):
        probabilities = torch.tensor([0.95, 0.85, 0.2, 0.1])
        positives = torch.tensor([True, True, False, False])
        negatives = ~positives
        threshold = select_positive_threshold(
            probabilities,
            positives,
            negatives,
            maximum_fpr=0,
        )
        predictions = probabilities >= threshold
        self.assertEqual(int(predictions[negatives].sum()), 0)
        self.assertEqual(int(predictions[positives].sum()), 2)

    def test_sufficiency_threshold_caps_unsafe_admission(self):
        probabilities = torch.tensor([0.9, 0.8, 0.3, 0.1])
        sufficient = torch.tensor([True, True, False, False])
        threshold = select_sufficiency_threshold(
            probabilities,
            sufficient,
            maximum_admit_rate=0,
        )
        admitted = probabilities >= threshold
        self.assertEqual(int(admitted[~sufficient].sum()), 0)
        self.assertEqual(int(admitted[sufficient].sum()), 2)


class RuntimeParityTests(unittest.TestCase):
    def test_largest_component_uses_four_way_connectivity(self):
        mask = np.zeros((4, 4), dtype=bool)
        mask[0, 0] = True
        mask[1, 1] = True
        mask[2, 1:3] = True
        self.assertEqual(largest_component_fraction(mask), 3 / 16)

    def test_compression_gate_refuses_unvalidated_smoke_artifacts(self):
        baseline_manifest = {
            "artifact": {"sha256": "a", "byteSize": 100},
        }
        candidate_manifest = {
            "artifact": {"sha256": "b", "byteSize": 30},
            "parentArtifact": {"sha256": "a"},
        }
        metrics = {
            "specificity": 1,
            "falsePositiveRate": 0,
            "sensitivity": 1,
            "sufficientViewRetention": 1,
            "insufficientViewAdmitRate": 0,
            "maskIouOnLocalRelighting": 1,
            "unlocalizedHighScoreRate": 0,
        }
        baseline_evaluation = {
            "model": {"sha256": "a"},
            "dataset": {"manifestSha256": "dataset"},
            "split": "test",
            "evaluationDomain": "smoke",
            "thresholdsValidated": False,
            "metrics": metrics,
        }
        candidate_evaluation = {
            **baseline_evaluation,
            "model": {"sha256": "b"},
        }
        comparison = build_comparison(
            baseline_manifest,
            baseline_evaluation,
            candidate_manifest,
            candidate_evaluation,
        )
        self.assertFalse(comparison["passed"])
        self.assertFalse(
            comparison["checks"]["candidateThresholdsValidated"]
        )


if __name__ == "__main__":
    unittest.main()
