from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class TrainingConfig:
    input_size: int = 384
    batch_size: int = 8
    epochs: int = 30
    learning_rate: float = 3e-4
    weight_decay: float = 1e-4
    num_workers: int = 2
    seed: int = 1337
    anomaly_loss_weight: float = 1.0
    mask_loss_weight: float = 1.5
    sufficiency_loss_weight: float = 0.5

    def to_dict(self):
        return asdict(self)

    @classmethod
    def from_dict(cls, values):
        allowed = cls.__dataclass_fields__.keys()
        return cls(**{key: value for key, value in values.items() if key in allowed})
