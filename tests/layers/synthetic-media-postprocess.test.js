const test = require('node:test');
const assert = require('node:assert/strict');

const {
  postprocessSyntheticMediaOutputs,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/runtime/postprocess'
);

function tensors({ syntheticLogits = [3, 2.5], malformed = false } = {}) {
  const classRows = [
    -2, 4, 0, -1, -1, 0, -1,
    -2, 3, 0, -1, -1, 0, -1,
  ];
  return {
    synthetic_logits: {
      data: new Float32Array(syntheticLogits),
      dims: [syntheticLogits.length, 1],
    },
    class_logits: {
      data: new Float32Array(malformed ? classRows.slice(1) : classRows),
      dims: [syntheticLogits.length, 7],
    },
  };
}

function quality(overrides = {}) {
  return {
    evidenceSufficiency: 0.9,
    distributionShiftScore: 0.1,
    patchCoverage: 0.8,
    ...overrides,
  };
}

const patchBounds = [
  { x: 0, y: 0, width: 0.6, height: 0.6 },
  { x: 0.4, y: 0.4, width: 0.6, height: 0.6 },
];

test('converts calibrated patch scores into a bound synthetic-media result', () => {
  const result = postprocessSyntheticMediaOutputs({
    outputs: tensors(),
    frameFingerprint: 's'.repeat(64),
    sampledAt: 123,
    qualityMetrics: quality(),
    patchBounds,
    calibration: { warningThreshold: 0.8 },
  });

  assert.equal(result.status, 'synthetic_signal_detected');
  assert.equal(result.frameFingerprint, 's'.repeat(64));
  assert.ok(result.confidence >= 0.8);
  assert.equal(result.findings.length, 2);
  assert.equal(result.findings[0].type, 'fully_synthetic');
});

test('uses negative-class confidence without claiming authenticity', () => {
  const result = postprocessSyntheticMediaOutputs({
    outputs: tensors({ syntheticLogits: [-3, -2.5] }),
    frameFingerprint: 'n'.repeat(64),
    qualityMetrics: quality(),
    patchBounds,
  });

  assert.equal(result.status, 'no_synthetic_signal_detected');
  assert.ok(result.confidence > 0.8);
  assert.match(result.limitations[0], /does not establish authenticity/i);
});

test('abstains when quality metrics are missing', () => {
  const result = postprocessSyntheticMediaOutputs({
    outputs: tensors(),
    frameFingerprint: 'q'.repeat(64),
    qualityMetrics: {},
    patchBounds,
  });

  assert.equal(result.status, 'insufficient');
  assert.equal(result.confidence, null);
});

test('returns out of scope under excessive distribution shift', () => {
  const result = postprocessSyntheticMediaOutputs({
    outputs: tensors(),
    frameFingerprint: 'o'.repeat(64),
    qualityMetrics: quality({ distributionShiftScore: 0.91 }),
    patchBounds,
  });

  assert.equal(result.status, 'out_of_scope');
  assert.equal(result.confidence, null);
});

test('rejects malformed model outputs', () => {
  const result = postprocessSyntheticMediaOutputs({
    outputs: tensors({ malformed: true }),
    frameFingerprint: 'm'.repeat(64),
    qualityMetrics: quality(),
    patchBounds,
  });

  assert.equal(result.status, 'insufficient');
  assert.match(result.limitations[0], /malformed tensors/i);
});
