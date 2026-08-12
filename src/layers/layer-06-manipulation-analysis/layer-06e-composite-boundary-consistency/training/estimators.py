"""The two estimators this pipeline needs, in numpy.

Ridge-penalised logistic regression and isotonic calibration are both short and
standard, and implementing them here keeps the training environment to numpy and
Pillow — which are the only things a fresh machine needs before it can train.
It also means the fitted object is a list of floats rather than a pickled class,
which is what makes the JSON export to the JS runtime possible at all.
"""

from __future__ import annotations

import numpy as np


def balanced_weights(labels: np.ndarray) -> np.ndarray:
    """Weight classes to parity. Authentic joins should outnumber composites in
    any honest corpus, and unweighted fitting would buy accuracy by ignoring the
    minority class."""
    weights = np.ones(labels.shape[0], dtype=np.float64)
    for value in np.unique(labels):
        mask = labels == value
        weights[mask] = labels.shape[0] / (2.0 * np.sum(mask))
    return weights


def fit_logistic(
    features: np.ndarray,
    labels: np.ndarray,
    l2: float = 1.0,
    iterations: int = 100,
    tolerance: float = 1e-8,
):
    """Newton-Raphson (IRLS) with an L2 penalty. Returns (coefficients, intercept).

    The ridge term is never zero, so perfectly separable data — which small
    hand-labelled corpora produce easily — converges to finite coefficients
    instead of diverging.
    """
    samples, dimensions = features.shape
    design = np.hstack([features, np.ones((samples, 1))])
    weights = balanced_weights(labels)
    beta = np.zeros(dimensions + 1)

    # The intercept is not penalised; shrinking it biases the base rate.
    penalty = np.eye(dimensions + 1) / max(l2, 1e-9)
    penalty[-1, -1] = 0.0

    for _ in range(iterations):
        logits = np.clip(design @ beta, -30.0, 30.0)
        probabilities = 1.0 / (1.0 + np.exp(-logits))
        variance = np.clip(probabilities * (1.0 - probabilities), 1e-9, None) * weights

        gradient = design.T @ (weights * (labels - probabilities)) - penalty @ beta
        hessian = (design * variance[:, None]).T @ design + penalty

        try:
            step = np.linalg.solve(hessian, gradient)
        except np.linalg.LinAlgError:
            step = np.linalg.lstsq(hessian, gradient, rcond=None)[0]

        beta = beta + step
        if np.max(np.abs(step)) < tolerance:
            break

    return beta[:-1], float(beta[-1])


def predict_logistic(features, coefficients, intercept):
    logits = np.clip(features @ coefficients + intercept, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-logits))


def fit_isotonic(scores: np.ndarray, labels: np.ndarray):
    """Pool-adjacent-violators. Returns (x_thresholds, y_thresholds) for interp.

    Isotonic rather than Platt because the score-to-probability mapping on a
    small forensic-feature model is rarely a clean sigmoid, and a monotone step
    function makes no shape assumption beyond "a higher score is not less likely
    to be a seam".
    """
    order = np.argsort(scores, kind="stable")
    x = scores[order].astype(np.float64)
    y = labels[order].astype(np.float64)

    # Each block holds a pooled mean and the count behind it.
    values = list(y)
    counts = [1.0] * len(y)
    index = 0
    while index < len(values) - 1:
        if values[index] <= values[index + 1] + 1e-12:
            index += 1
            continue
        total = counts[index] + counts[index + 1]
        pooled = (values[index] * counts[index] + values[index + 1] * counts[index + 1]) / total
        values[index] = pooled
        counts[index] = total
        del values[index + 1]
        del counts[index + 1]
        if index > 0:
            index -= 1

    fitted = np.empty(x.shape[0], dtype=np.float64)
    position = 0
    for value, count in zip(values, counts):
        span = int(round(count))
        fitted[position : position + span] = value
        position += span

    # Collapse duplicate x so np.interp sees a strictly increasing grid.
    unique_x, first = np.unique(x, return_index=True)
    unique_y = fitted[first]
    if unique_x.size == 1:
        unique_x = np.array([unique_x[0], unique_x[0] + 1e-9])
        unique_y = np.array([unique_y[0], unique_y[0]])

    return unique_x, np.clip(unique_y, 0.0, 1.0)


def apply_isotonic(x_thresholds, y_thresholds, scores):
    return np.interp(
        scores,
        np.asarray(x_thresholds),
        np.asarray(y_thresholds),
        left=float(y_thresholds[0]),
        right=float(y_thresholds[-1]),
    )
