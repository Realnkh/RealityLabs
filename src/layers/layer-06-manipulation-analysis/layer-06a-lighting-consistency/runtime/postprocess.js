(function exposeLightingPostprocess(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.LightingPostprocess = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  function sigmoid(value) {
    return 1 / (1 + Math.exp(-Number(value)));
  }

  function calibratedProbability(logit, temperature) {
    const numericTemperature = Number(temperature);
    const safeTemperature =
      Number.isFinite(numericTemperature) && numericTemperature > 0
        ? numericTemperature
        : 1;
    return sigmoid(Number(logit) / safeTemperature);
  }

  function tensorData(tensor) {
    return tensor?.data || tensor;
  }

  function connectedFindings(data, width, height, threshold, minimumArea) {
    if (!data || data.length !== width * height) return [];
    const active = new Uint8Array(data.length);
    const visited = new Uint8Array(data.length);
    for (let index = 0; index < data.length; index++) {
      active[index] = sigmoid(data[index]) >= threshold ? 1 : 0;
    }

    const minimumPixels = Math.max(1, Math.ceil(data.length * minimumArea));
    const findings = [];
    const queue = [];

    for (let start = 0; start < active.length; start++) {
      if (!active[start] || visited[start]) continue;
      visited[start] = 1;
      queue.length = 0;
      queue.push(start);
      let cursor = 0;
      let count = 0;
      let confidenceSum = 0;
      let minX = width;
      let minY = height;
      let maxX = 0;
      let maxY = 0;

      while (cursor < queue.length) {
        const index = queue[cursor++];
        const x = index % width;
        const y = Math.floor(index / width);
        count++;
        confidenceSum += sigmoid(data[index]);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);

        const neighbors = [];
        if (x > 0) neighbors.push(index - 1);
        if (x + 1 < width) neighbors.push(index + 1);
        if (y > 0) neighbors.push(index - width);
        if (y + 1 < height) neighbors.push(index + width);
        for (const neighbor of neighbors) {
          if (active[neighbor] && !visited[neighbor]) {
            visited[neighbor] = 1;
            queue.push(neighbor);
          }
        }
      }

      if (count < minimumPixels) continue;
      findings.push({
        type: 'illumination_mismatch',
        confidence: Number((confidenceSum / count).toFixed(4)),
        bounds: {
          x: Number((minX / width).toFixed(4)),
          y: Number((minY / height).toFixed(4)),
          width: Number(((maxX - minX + 1) / width).toFixed(4)),
          height: Number(((maxY - minY + 1) / height).toFixed(4)),
        },
        explanation:
          'The model localized illumination features that differ from the surrounding context.',
      });
    }

    return findings.sort(
      (left, right) => right.confidence - left.confidence
    );
  }

  function postprocessLightingOutputs({
    outputs,
    frameFingerprint,
    sampledAt = Date.now(),
    testedScope = 'Current Layer 1 point of interest',
    model = { name: 'transpaency-lighting', version: 'unversioned' },
    calibration = null,
    thresholds = {},
  }) {
    const effectiveThresholds = calibration?.thresholds || thresholds;
    const anomalyThreshold = effectiveThresholds.anomaly ?? 0.8;
    const sufficiencyThreshold = effectiveThresholds.sufficiency ?? 0.6;
    const maskThreshold = effectiveThresholds.mask ?? 0.65;
    const minimumFindingArea =
      effectiveThresholds.minimumFindingArea ?? 0.004;
    const confidenceCalibration = calibration?.confidenceCalibration || {};
    const anomalyData = tensorData(outputs?.anomaly_logits);
    const sufficiencyData = tensorData(outputs?.sufficiency_logits);
    const maskTensor = outputs?.anomaly_mask_logits;
    const maskData = tensorData(maskTensor);
    const dimensions = maskTensor?.dims || [];
    const maskHeight = dimensions[dimensions.length - 2];
    const maskWidth = dimensions[dimensions.length - 1];

    if (
      !anomalyData?.length ||
      !sufficiencyData?.length ||
      !maskData?.length ||
      !Number.isInteger(maskWidth) ||
      !Number.isInteger(maskHeight)
    ) {
      return {
        status: 'insufficient',
        frameFingerprint,
        sampledAt,
        confidence: null,
        testedScope,
        model,
        findings: [],
        limitations: ['The model returned incomplete or malformed tensors.'],
      };
    }

    const anomalyProbability = calibratedProbability(
      anomalyData[0],
      confidenceCalibration.anomalyTemperature
    );
    const sufficiencyProbability = calibratedProbability(
      sufficiencyData[0],
      confidenceCalibration.sufficiencyTemperature
    );
    const findings = connectedFindings(
      maskData,
      maskWidth,
      maskHeight,
      maskThreshold,
      minimumFindingArea
    ).slice(0, 16);

    let status = 'no_anomaly_detected';
    const limitations = [
      'A negative result does not establish natural origin.',
      'Unusual legitimate lighting can resemble manipulation.',
    ];
    if (sufficiencyProbability < sufficiencyThreshold) {
      status = 'insufficient';
      limitations.push(
        'The model found too little usable lighting information.'
      );
    } else if (anomalyProbability >= anomalyThreshold && findings.length > 0) {
      status = 'anomaly_detected';
    } else if (anomalyProbability >= anomalyThreshold) {
      status = 'insufficient';
      limitations.push(
        'The global anomaly score was high but no stable region was localized.'
      );
    }

    return {
      status,
      frameFingerprint,
      sampledAt,
      confidence:
        status === 'insufficient'
          ? null
          : Number(
              (status === 'anomaly_detected'
                ? anomalyProbability
                : 1 - anomalyProbability
              ).toFixed(4)
            ),
      testedScope,
      model,
      findings: status === 'anomaly_detected' ? findings : [],
      metrics: {
        modelAnomalyProbability: Number(anomalyProbability.toFixed(4)),
        evidenceSufficiency: Number(sufficiencyProbability.toFixed(4)),
      },
      limitations,
    };
  }

  return {
    calibratedProbability,
    connectedFindings,
    postprocessLightingOutputs,
  };
});
