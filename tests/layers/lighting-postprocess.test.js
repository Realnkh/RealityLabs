const test = require('node:test');
const assert = require('node:assert/strict');

const {
  postprocessLightingOutputs,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/runtime/postprocess'
);

function tensors({ anomaly = 3, sufficiency = 3, withRegion = true } = {}) {
  const mask = new Float32Array(16).fill(-5);
  if (withRegion) {
    mask[5] = 5;
    mask[6] = 5;
    mask[9] = 5;
    mask[10] = 5;
  }
  return {
    anomaly_logits: { data: new Float32Array([anomaly]), dims: [1, 1] },
    sufficiency_logits: {
      data: new Float32Array([sufficiency]),
      dims: [1, 1],
    },
    anomaly_mask_logits: { data: mask, dims: [1, 1, 4, 4] },
  };
}

const CALIBRATION = Object.freeze({
  version: 'test-calibration-1',
  thresholds: {
    anomaly: 0.8,
    sufficiency: 0.6,
    mask: 0.65,
    minimumFindingArea: 0.004,
  },
  confidenceCalibration: {
    anomalyTemperature: 1,
    sufficiencyTemperature: 1,
    applied: true,
  },
});

test('converts a localized high model score into a bound anomaly result', () => {
  const result = postprocessLightingOutputs({
    outputs: tensors(),
    frameFingerprint: 'a'.repeat(64),
    sampledAt: 123,
    model: { name: 'test-model', version: '1.0.0' },
    calibration: CALIBRATION,
  });

  assert.equal(result.status, 'anomaly_detected');
  assert.equal(result.frameFingerprint, 'a'.repeat(64));
  assert.equal(result.findings.length, 1);
  assert.deepEqual(result.findings[0].bounds, {
    x: 0.25,
    y: 0.25,
    width: 0.5,
    height: 0.5,
  });
});

test('abstains when visual evidence is insufficient', () => {
  const result = postprocessLightingOutputs({
    outputs: tensors({ sufficiency: -4 }),
    frameFingerprint: 'b'.repeat(64),
    calibration: CALIBRATION,
  });

  assert.equal(result.status, 'insufficient');
  assert.equal(result.confidence, null);
  assert.equal(result.findings.length, 0);
});

test('does not promote an unlocalized high score into an anomaly', () => {
  const result = postprocessLightingOutputs({
    outputs: tensors({ withRegion: false }),
    frameFingerprint: 'c'.repeat(64),
    calibration: CALIBRATION,
  });

  assert.equal(result.status, 'insufficient');
  assert.match(result.limitations.at(-1), /no stable region/i);
});

test('applies temperature scaling and reports confidence in the emitted result', () => {
  const positive = postprocessLightingOutputs({
    outputs: tensors({ anomaly: 2 }),
    frameFingerprint: 'd'.repeat(64),
    calibration: {
      ...CALIBRATION,
      thresholds: { ...CALIBRATION.thresholds, anomaly: 0.7 },
      confidenceCalibration: {
        anomalyTemperature: 2,
        sufficiencyTemperature: 1,
        applied: true,
      },
    },
  });
  const negative = postprocessLightingOutputs({
    outputs: tensors({ anomaly: -2 }),
    frameFingerprint: 'e'.repeat(64),
    calibration: CALIBRATION,
  });

  assert.equal(positive.status, 'anomaly_detected');
  assert.equal(positive.metrics.modelAnomalyProbability, 0.7311);
  assert.equal(positive.confidence, 0.7311);
  assert.equal(negative.status, 'no_anomaly_detected');
  assert.equal(negative.confidence, 0.8808);
});
