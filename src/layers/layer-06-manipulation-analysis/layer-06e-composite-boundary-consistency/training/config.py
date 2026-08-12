from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class BoundaryTrainingConfig:
    # Patch geometry. 32px at stride 16 gives overlapping patches, so a seam
    # falling between two grid lines still lands inside several of them.
    patch_size: int = 32
    stride: int = 16

    # A box below this much surviving high-frequency content is unreadable:
    # compression has destroyed the band 6E measures. Such a box abstains and is
    # never fitted on, mirroring the runtime contract's rejection of a result
    # that cannot report `boundaryDetail`.
    detail_floor: float = 0.02
    min_patches: int = 4

    # The product's binding constraint. Thresholds are chosen to hold this on
    # held-out authentic joins, and sensitivity is whatever that permits.
    target_specificity: float = 0.995

    seed: int = 1337
    test_fraction: float = 0.25
    calibration_fraction: float = 0.25

    # Logistic regression by default: with a few hundred hand-labelled boxes it
    # is better calibrated than a deeper model, its coefficients are readable,
    # and it exports to a JSON file that plain JS can evaluate — so a first model
    # needs no inference runtime in the app at all.
    regularization: float = 1.0
    max_iterations: int = 2000

    def to_dict(self):
        return asdict(self)

    @classmethod
    def from_dict(cls, values):
        allowed = cls.__dataclass_fields__.keys()
        return cls(**{key: value for key, value in values.items() if key in allowed})
