from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class TrainingConfig:
    input_size: int = 384
    batch_size: int = 16
    epochs: int = 30
    learning_rate: float = 3e-4
    weight_decay: float = 1e-4
    num_workers: int = 2
    seed: int = 2026
    embedding_size: int = 256
    binary_loss_weight: float = 1.0
    class_loss_weight: float = 0.75
    augmentation_version: str = "symmetric-laundering-v1"

    def to_dict(self):
        return asdict(self)

    @classmethod
    def from_dict(cls, values):
        allowed = cls.__dataclass_fields__.keys()
        return cls(
            **{
                key: value
                for key, value in values.items()
                if key in allowed
            }
        )
