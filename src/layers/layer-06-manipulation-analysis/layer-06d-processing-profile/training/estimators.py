"""Ridge logistic regression, one-vs-rest, in numpy.

Duplicated from 6E's training rather than shared. Each training pipeline in this
repository is self-contained — 6A and 6C each carry their own `model.py` and
`config.py` — and a shared estimator module would couple two pipelines that must
be able to diverge without breaking each other.
"""

from __future__ import annotations

import numpy as np


def balanced_weights(labels: np.ndarray) -> np.ndarray:
    weights = np.ones(labels.shape[0], dtype=np.float64)
    for value in np.unique(labels):
        mask = labels == value
        weights[mask] = labels.shape[0] / (2.0 * np.sum(mask))
    return weights


def fit_logistic(features, labels, l2=1.0, iterations=100, tolerance=1e-8):
    """Newton-Raphson with an L2 penalty. The ridge term is never zero, so the
    separable case — which small corpora produce easily — stays finite."""
    samples, dimensions = features.shape
    design = np.hstack([features, np.ones((samples, 1))])
    weights = balanced_weights(labels)
    beta = np.zeros(dimensions + 1)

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


def fit_one_vs_rest(features, labels, classes, l2=1.0, iterations=100):
    """One binary fit per signature.

    One-vs-rest rather than a softmax because the signatures are not mutually
    exclusive in reality — a region can be both smoothed and recompressed — and
    a softmax would force them to compete for a single unit of probability. The
    generated corpus applies one at a time, but the model should not be built
    around a limitation of the corpus.
    """
    coefficients, intercepts = [], []
    for name in classes:
        binary = (labels == name).astype(np.float64)
        weight, intercept = fit_logistic(features, binary, l2=l2, iterations=iterations)
        coefficients.append(weight)
        intercepts.append(intercept)
    return np.vstack(coefficients), np.asarray(intercepts)


def predict_one_vs_rest(features, coefficients, intercepts):
    logits = np.clip(features @ coefficients.T + intercepts, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-logits))
