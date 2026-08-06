const test = require('node:test');
const assert = require('node:assert/strict');

const lightingConsistency = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency'
);
const {
  normalizeLightingModelResult,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/model-result'
);
const layer06 = require(
  '../../src/layers/layer-06-manipulation-analysis'
);

function observation() {
  return {
    observationId: 'observation-lighting-1',
    observedAt: 1_784_832_000_000,
    fingerprint: 'a'.repeat(64),
  };
}

test('returns insufficient evidence until a lighting model is connected', async () => {
  const evidence = await lightingConsistency.evaluate({
    observation: observation(),
    normalized: {},
  });

  assert.equal(evidence.layer, '6A');
  assert.equal(evidence.claim, 'manipulation');
  assert.equal(evidence.result, 'lighting_model_not_connected');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('preserves null confidence for an abstaining model result', () => {
  const result = normalizeLightingModelResult({
    status: 'insufficient',
    confidence: null,
    frameFingerprint: 'a'.repeat(64),
    metrics: {
      modelAnomalyProbability: 0.72,
      evidenceSufficiency: 0.2,
    },
  });

  assert.equal(result.confidence, null);
  assert.equal(result.metrics.modelAnomalyProbability, 0.72);
  assert.equal(result.metrics.evidenceSufficiency, 0.2);
});

test('maps a bound lighting anomaly to probabilistic evidence', async () => {
  const currentObservation = observation();
  const evidence = await lightingConsistency.evaluate({
    observation: currentObservation,
    normalized: {
      lightingConsistencyAnalysis: {
        status: 'anomaly_detected',
        observationId: currentObservation.observationId,
        frameFingerprint: currentObservation.fingerprint,
        sampledAt: currentObservation.observedAt,
        confidence: 0.84,
        testedScope: 'Possible post 2',
        model: {
          name: 'test-lighting-model',
          version: '1.2.0',
        },
        findings: [
          {
            type: 'light_direction_mismatch',
            confidence: 0.88,
            bounds: { x: 0.2, y: 0.1, width: 0.3, height: 0.5 },
            explanation: 'Subject illumination differs from the scene.',
          },
        ],
        metrics: {
          lightDirectionAgreement: 0.21,
          shadowConsistency: 0.32,
        },
      },
    },
  });

  assert.equal(evidence.observationId, currentObservation.observationId);
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.result, 'possible_illumination_inconsistency');
  assert.equal(evidence.confidence, 0.84);
  assert.equal(evidence.verifierVersion, '1.2.0');
  assert.equal(evidence.details.findings.length, 1);
});

// 6A declared freshnessMs on its evidence but never checked it, and its success
// path fell back to observation.observedAt when the model omitted sampledAt.
// Layer 10 admits on timestamp + freshnessMs, so an undated or expired result
// reached fusion as a verdict.
test('rejects a lighting result older than the freshness window', async () => {
  const currentObservation = observation();
  const evidence = await lightingConsistency.evaluate({
    observation: currentObservation,
    normalized: {
      lightingConsistencyAnalysis: {
        status: 'anomaly_detected',
        observationId: currentObservation.observationId,
        frameFingerprint: currentObservation.fingerprint,
        sampledAt: currentObservation.observedAt - 60_000,
        confidence: 0.97,
        model: { name: 'test-lighting-model', version: '1.2.0' },
      },
    },
  });

  assert.equal(evidence.result, 'lighting_analysis_stale');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('rejects a lighting result that carries no sample time', async () => {
  const currentObservation = observation();
  const evidence = await lightingConsistency.evaluate({
    observation: currentObservation,
    normalized: {
      lightingConsistencyAnalysis: {
        status: 'anomaly_detected',
        observationId: currentObservation.observationId,
        frameFingerprint: currentObservation.fingerprint,
        confidence: 0.97,
        model: { name: 'test-lighting-model', version: '1.2.0' },
      },
    },
  });

  assert.equal(evidence.result, 'lighting_analysis_stale');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects an applicable lighting result with no confidence', async () => {
  const currentObservation = observation();
  const evidence = await lightingConsistency.evaluate({
    observation: currentObservation,
    normalized: {
      lightingConsistencyAnalysis: {
        status: 'anomaly_detected',
        observationId: currentObservation.observationId,
        frameFingerprint: currentObservation.fingerprint,
        sampledAt: currentObservation.observedAt,
        model: { name: 'test-lighting-model', version: '1.2.0' },
      },
    },
  });

  assert.equal(evidence.result, 'lighting_analysis_invalid');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('an admitted lighting result carries the model sample time, not the observation time', async () => {
  const currentObservation = observation();
  const sampledAt = currentObservation.observedAt - 2_000;
  const evidence = await lightingConsistency.evaluate({
    observation: currentObservation,
    normalized: {
      lightingConsistencyAnalysis: {
        status: 'no_anomaly_detected',
        observationId: currentObservation.observationId,
        frameFingerprint: currentObservation.fingerprint,
        sampledAt,
        confidence: 0.4,
        model: { name: 'test-lighting-model', version: '1.2.0' },
      },
    },
  });

  assert.equal(evidence.timestamp, sampledAt);
  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.equal(evidence.freshnessMs, lightingConsistency.RESULT_FRESHNESS_MS);
});

test('rejects a lighting result bound to another frame', async () => {
  const currentObservation = observation();
  const evidence = await lightingConsistency.evaluate({
    observation: currentObservation,
    normalized: {
      lightingConsistencyAnalysis: {
        status: 'anomaly_detected',
        observationId: currentObservation.observationId,
        frameFingerprint: 'b'.repeat(64),
        confidence: 0.99,
        model: { name: 'test-lighting-model', version: '1.2.0' },
      },
    },
  });

  assert.equal(evidence.result, 'lighting_analysis_binding_failed');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('Layer 6 preserves telemetry, 6A, 6B, 6C, and 6D as separate evidence records', async () => {
  const evidence = await layer06.evaluate({
    observation: observation(),
    normalized: {
      lumaMean: 110,
      lumaVariance: 400,
      edgeDensity: 0.2,
    },
  });

  assert.equal(evidence.length, 5);
  assert.deepEqual(
    evidence.map((record) => record.method),
    [
      'local_visual_telemetry',
      'lighting_consistency_model',
      'facial_mapping_consistency_model',
      'synthetic_media_detection_model',
      'composite_boundary_consistency_analysis',
    ]
  );
});
