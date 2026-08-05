const test = require('node:test');
const assert = require('node:assert/strict');

const syntheticMediaDetection = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection'
);
const {
  normalizeSyntheticMediaModelResult,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/model-result'
);

function observation() {
  return {
    observationId: 'observation-synthetic-1',
    observedAt: 1_784_832_000_000,
    fingerprint: 'c'.repeat(64),
  };
}

function boundAnalysis(overrides = {}) {
  const current = observation();
  return {
    status: 'synthetic_signal_detected',
    observationId: current.observationId,
    frameFingerprint: current.fingerprint,
    sampledAt: current.observedAt,
    confidence: 0.87,
    testedScope: 'Visible image in POI 1',
    contentType: 'still_image',
    model: {
      name: 'test-synthetic-detector',
      version: '0.3.0',
      trainingDatasetVersion: 'pilot-2026-01',
      calibrationVersion: 'calibration-1',
    },
    testedManipulationTypes: [
      'fully_synthetic',
      'face_swap',
      'unsupported_type',
    ],
    findings: [
      {
        type: 'fully_synthetic',
        confidence: 0.9,
        bounds: { x: 0.1, y: 0.2, width: 0.6, height: 0.5 },
        explanation: 'Multiple patches contain a learned synthetic signal.',
        rawPatch: [1, 2, 3],
      },
    ],
    metrics: {
      syntheticProbability: 0.87,
      evidenceSufficiency: 0.91,
      distributionShiftScore: 0.12,
      patchCoverage: 0.76,
      classProbabilities: {
        authentic: 0.13,
        fullySynthetic: 0.79,
        faceSwap: 0.08,
      },
      embeddings: [0.1, 0.2],
    },
    rawPixels: [0, 1, 2],
    limitations: ['Pilot model; held-out-generator evaluation is incomplete.'],
    ...overrides,
  };
}

test('returns insufficient evidence until a synthetic-media model is connected', async () => {
  const evidence = await syntheticMediaDetection.evaluate({
    observation: observation(),
    normalized: {},
  });

  assert.equal(evidence.layer, '6C');
  assert.equal(evidence.claim, 'manipulation');
  assert.equal(evidence.result, 'synthetic_media_model_not_connected');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('normalizes bounded findings without retaining pixels, patches, or embeddings', () => {
  const result = normalizeSyntheticMediaModelResult(boundAnalysis());

  assert.deepEqual(result.testedManipulationTypes, [
    'fully_synthetic',
    'face_swap',
  ]);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].type, 'fully_synthetic');
  assert.equal('rawPatch' in result.findings[0], false);
  assert.equal('embeddings' in result.metrics, false);
  assert.equal('rawPixels' in result, false);
});

test('maps a fresh fingerprint-bound synthetic signal to probabilistic evidence', async () => {
  const current = observation();
  const evidence = await syntheticMediaDetection.evaluate({
    observation: current,
    normalized: {
      syntheticMediaAnalysis: boundAnalysis(),
    },
  });

  assert.equal(evidence.observationId, current.observationId);
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.result, 'possible_synthetic_media_detected');
  assert.equal(evidence.confidence, 0.87);
  assert.equal(evidence.verifierVersion, '0.3.0');
  assert.equal(evidence.details.trainingDatasetVersion, 'pilot-2026-01');
  assert.equal(evidence.details.explicitProvenanceSignalsAccepted, false);
  assert.equal(evidence.details.rawPixelsRetained, false);
});

test('maps no detected signal to probabilistic negative rather than authenticity', async () => {
  const evidence = await syntheticMediaDetection.evaluate({
    observation: observation(),
    normalized: {
      syntheticMediaAnalysis: boundAnalysis({
        status: 'no_synthetic_signal_detected',
        confidence: 0.72,
        findings: [],
        metrics: {
          syntheticProbability: 0.28,
          evidenceSufficiency: 0.9,
        },
      }),
    },
  });

  assert.equal(evidence.result, 'no_synthetic_media_signal_detected');
  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.doesNotMatch(evidence.result, /authentic/);
});

test('rejects a synthetic-media result bound to another frame', async () => {
  const evidence = await syntheticMediaDetection.evaluate({
    observation: observation(),
    normalized: {
      syntheticMediaAnalysis: boundAnalysis({
        frameFingerprint: 'x'.repeat(64),
      }),
    },
  });

  assert.equal(evidence.result, 'synthetic_media_analysis_binding_failed');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('rejects stale synthetic-media results', async () => {
  const current = observation();
  const evidence = await syntheticMediaDetection.evaluate({
    observation: current,
    normalized: {
      syntheticMediaAnalysis: boundAnalysis({
        sampledAt: current.observedAt - 10_001,
      }),
    },
  });

  assert.equal(evidence.result, 'synthetic_media_analysis_stale');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects an applicable result without confidence', async () => {
  const evidence = await syntheticMediaDetection.evaluate({
    observation: observation(),
    normalized: {
      syntheticMediaAnalysis: boundAnalysis({ confidence: null }),
    },
  });

  assert.equal(evidence.result, 'synthetic_media_analysis_invalid');
  assert.equal(evidence.evidenceClass, 'insufficient');
});
