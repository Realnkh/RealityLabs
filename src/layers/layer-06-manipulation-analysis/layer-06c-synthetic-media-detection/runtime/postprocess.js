(function exposeSyntheticMediaPostprocess(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.SyntheticMediaPostprocess = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  const CLASS_NAMES = Object.freeze([
    'authentic',
    'fully_synthetic',
    'face_swap',
    'face_reenactment',
    'inpainting',
    'generative_edit',
    'synthetic_background',
  ]);

  function sigmoid(value) {
    return 1 / (1 + Math.exp(-Number(value)));
  }

  function tensorData(tensor) {
    return tensor?.data || tensor;
  }

  function boundedProbability(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return null;
    return Math.max(0, Math.min(1, number));
  }

  function softmax(values) {
    const finite = values.map(Number);
    if (!finite.every(Number.isFinite)) return null;
    const maximum = Math.max(...finite);
    const exponentials = finite.map((value) => Math.exp(value - maximum));
    const total = exponentials.reduce((sum, value) => sum + value, 0);
    return exponentials.map((value) => value / total);
  }

  function calibratedProbability(logit, temperature) {
    const safeTemperature =
      Number.isFinite(Number(temperature)) && Number(temperature) > 0
        ? Number(temperature)
        : 1;
    return sigmoid(Number(logit) / safeTemperature);
  }

  function aggregateTopK(probabilities, maximumPatches = 3) {
    if (!probabilities.length) return null;
    const selected = [...probabilities]
      .sort((left, right) => right - left)
      .slice(0, Math.max(1, Math.min(maximumPatches, probabilities.length)));
    return selected.reduce((sum, value) => sum + value, 0) / selected.length;
  }

  function normalizeBounds(value) {
    const bounds = {
      x: Number(value?.x),
      y: Number(value?.y),
      width: Number(value?.width),
      height: Number(value?.height),
    };
    const valid =
      Object.values(bounds).every(Number.isFinite) &&
      bounds.x >= 0 &&
      bounds.y >= 0 &&
      bounds.width > 0 &&
      bounds.height > 0 &&
      bounds.x + bounds.width <= 1.001 &&
      bounds.y + bounds.height <= 1.001;
    return valid ? bounds : null;
  }

  function classProbabilities(classData, patchCount) {
    if (
      !classData ||
      classData.length !== patchCount * CLASS_NAMES.length
    ) {
      return null;
    }

    const totals = new Array(CLASS_NAMES.length).fill(0);
    for (let patch = 0; patch < patchCount; patch++) {
      const offset = patch * CLASS_NAMES.length;
      const probabilities = softmax(
        Array.from(
          classData.slice(offset, offset + CLASS_NAMES.length)
        )
      );
      if (!probabilities) return null;
      for (let index = 0; index < probabilities.length; index++) {
        totals[index] += probabilities[index] / patchCount;
      }
    }
    return Object.fromEntries(
      CLASS_NAMES.map((name, index) => [name, totals[index]])
    );
  }

  function postprocessSyntheticMediaOutputs({
    outputs,
    frameFingerprint,
    sampledAt = Date.now(),
    testedScope = 'Current Layer 1 point of interest',
    contentType = 'still_image',
    model = {
      name: 'reality-lens-synthetic-media',
      version: 'unversioned',
      trainingDatasetVersion: 'unreported',
      calibrationVersion: 'uncalibrated',
    },
    calibration = {},
    qualityMetrics = {},
    patchBounds = [],
  }) {
    const syntheticData = tensorData(outputs?.synthetic_logits);
    const classData = tensorData(outputs?.class_logits);
    const patchCount = syntheticData?.length || 0;
    const classes = classProbabilities(classData, patchCount);

    if (!patchCount || !classes) {
      return {
        status: 'insufficient',
        frameFingerprint,
        sampledAt,
        confidence: null,
        testedScope,
        contentType,
        model,
        findings: [],
        limitations: ['The model returned incomplete or malformed tensors.'],
      };
    }

    const temperature = calibration.temperature ?? 1;
    const warningThreshold = calibration.warningThreshold ?? 0.8;
    const findingThreshold =
      calibration.findingThreshold ?? warningThreshold;
    const maximumTopPatches = calibration.maximumTopPatches ?? 3;
    const probabilities = Array.from(syntheticData).map((logit) =>
      calibratedProbability(logit, temperature)
    );
    const syntheticProbability = aggregateTopK(
      probabilities,
      maximumTopPatches
    );
    const evidenceSufficiency = boundedProbability(
      qualityMetrics.evidenceSufficiency
    );
    const distributionShiftScore = boundedProbability(
      qualityMetrics.distributionShiftScore
    );
    const patchCoverage = boundedProbability(qualityMetrics.patchCoverage);
    const minimumSufficiency = calibration.minimumSufficiency ?? 0.6;
    const maximumDistributionShift =
      calibration.maximumDistributionShift ?? 0.7;
    const minimumPatchCoverage = calibration.minimumPatchCoverage ?? 0.5;

    const limitations = [
      'A negative result does not establish authenticity or natural origin.',
      'Unseen generators and ordinary editing can evade or confuse this detector.',
      'Explicit provenance metadata and watermark checks are excluded from this result.',
    ];
    let status = 'no_synthetic_signal_detected';
    if (
      evidenceSufficiency === null ||
      distributionShiftScore === null ||
      patchCoverage === null
    ) {
      status = 'insufficient';
      limitations.push(
        'The worker did not provide all required quality and distribution metrics.'
      );
    } else if (
      evidenceSufficiency < minimumSufficiency ||
      patchCoverage < minimumPatchCoverage
    ) {
      status = 'insufficient';
      limitations.push(
        'The tested region did not provide enough usable visual evidence.'
      );
    } else if (distributionShiftScore > maximumDistributionShift) {
      status = 'out_of_scope';
      limitations.push(
        'The input is too far outside the model calibration population.'
      );
    } else if (syntheticProbability >= warningThreshold) {
      status = 'synthetic_signal_detected';
    }

    const rankedClasses = Object.entries(classes)
      .filter(([name]) => name !== 'authentic')
      .sort((left, right) => right[1] - left[1]);
    const primaryType = rankedClasses[0]?.[0] || 'unknown_synthetic_signal';
    const findings =
      status === 'synthetic_signal_detected'
        ? probabilities
            .map((probability, index) => ({
              probability,
              bounds: normalizeBounds(patchBounds[index]),
            }))
            .filter(
              (finding) =>
                finding.probability >= findingThreshold && finding.bounds
            )
            .slice(0, 32)
            .map((finding) => ({
              type: primaryType,
              confidence: Number(finding.probability.toFixed(4)),
              bounds: finding.bounds,
              explanation:
                'This region contributed a calibrated learned synthetic-media signal.',
            }))
        : [];

    const confidence =
      status === 'synthetic_signal_detected'
        ? syntheticProbability
        : status === 'no_synthetic_signal_detected'
          ? 1 - syntheticProbability
          : null;

    return {
      status,
      frameFingerprint,
      sampledAt,
      confidence:
        confidence === null ? null : Number(confidence.toFixed(4)),
      testedScope,
      contentType,
      model,
      testedManipulationTypes: CLASS_NAMES.filter(
        (name) => name !== 'authentic'
      ),
      findings,
      metrics: {
        syntheticProbability: Number(syntheticProbability.toFixed(4)),
        evidenceSufficiency,
        distributionShiftScore,
        patchCoverage,
        classProbabilities: {
          authentic: Number(classes.authentic.toFixed(4)),
          fullySynthetic: Number(classes.fully_synthetic.toFixed(4)),
          faceSwap: Number(classes.face_swap.toFixed(4)),
          faceReenactment: Number(classes.face_reenactment.toFixed(4)),
          inpainting: Number(classes.inpainting.toFixed(4)),
          generativeEdit: Number(classes.generative_edit.toFixed(4)),
          syntheticBackground: Number(
            classes.synthetic_background.toFixed(4)
          ),
        },
      },
      limitations,
    };
  }

  return {
    aggregateTopK,
    postprocessSyntheticMediaOutputs,
  };
});
