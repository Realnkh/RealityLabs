const test = require('node:test');
const assert = require('node:assert/strict');

const facialMappingConsistency = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency'
);
const {
  normalizeFacialMappingModelResult,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/model-result'
);

function observation() {
  return {
    observationId: 'observation-face-1',
    observedAt: 1_784_832_000_000,
    fingerprint: 'f'.repeat(64),
  };
}

function boundAnalysis(overrides = {}) {
  const current = observation();
  return {
    status: 'anomaly_detected',
    observationId: current.observationId,
    frameFingerprint: current.fingerprint,
    sequenceFingerprint: 's'.repeat(64),
    sampledAt: current.observedAt,
    confidence: 0.86,
    testedScope: 'Primary face track in visible video',
    model: {
      name: 'test-facial-mapping-model',
      version: '0.2.0',
    },
    findings: [
      {
        type: 'landmark_topology_break',
        faceTrackId: 'face-1',
        confidence: 0.9,
        bounds: { x: 0.25, y: 0.15, width: 0.3, height: 0.5 },
        explanation: 'Jaw contour changes abruptly after pose compensation.',
      },
    ],
    faces: [
      {
        faceTrackId: 'face-1',
        bounds: { x: 0.25, y: 0.15, width: 0.3, height: 0.5 },
        frameCount: 18,
        landmarkCount: 468,
        visibleFraction: 0.92,
        confidence: 0.94,
        landmarks: [{ x: 0.1, y: 0.2 }],
      },
    ],
    temporalWindow: {
      startedAt: current.observedAt - 900,
      endedAt: current.observedAt,
      frameCount: 18,
      durationMs: 900,
    },
    metrics: {
      landmarkTopologyConsistency: 0.28,
      temporalGeometryConsistency: 0.31,
      contourContinuity: 0.24,
      faceTrackContinuity: 0.89,
      poseCompensationQuality: 0.82,
      modelAnomalyProbability: 0.86,
      evidenceSufficiency: 0.91,
    },
    ...overrides,
  };
}

test('returns insufficient evidence until a facial mapping model is connected', async () => {
  const evidence = await facialMappingConsistency.evaluate({
    observation: observation(),
    normalized: {},
  });

  assert.equal(evidence.layer, '6B');
  assert.equal(evidence.claim, 'manipulation');
  assert.equal(evidence.result, 'facial_mapping_model_not_connected');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('normalizes summaries without retaining raw facial landmarks', () => {
  const result = normalizeFacialMappingModelResult(boundAnalysis());

  assert.equal(result.faces.length, 1);
  assert.equal(result.faces[0].landmarkCount, 468);
  assert.equal('landmarks' in result.faces[0], false);
  assert.equal(result.metrics.landmarkTopologyConsistency, 0.28);
});

test('maps a fresh fingerprint-bound geometry anomaly to probabilistic evidence', async () => {
  const current = observation();
  const evidence = await facialMappingConsistency.evaluate({
    observation: current,
    normalized: {
      facialMappingAnalysis: boundAnalysis(),
    },
  });

  assert.equal(evidence.observationId, current.observationId);
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.result, 'possible_facial_mapping_inconsistency');
  assert.equal(evidence.confidence, 0.86);
  assert.equal(evidence.verifierVersion, '0.2.0');
  assert.equal(evidence.details.faces.length, 1);
  assert.equal(evidence.details.rawLandmarksRetained, false);
  assert.equal(evidence.details.identityInferencePerformed, false);
});

// 6B had binding and freshness checks but no confidence check, so an applicable
// status with null confidence was emitted as probabilistic_positive.
test('rejects an applicable facial mapping result with no confidence', async () => {
  for (const status of ['anomaly_detected', 'no_anomaly_detected']) {
    const analysis = boundAnalysis({ status });
    delete analysis.confidence;

    const evidence = await facialMappingConsistency.evaluate({
      observation: observation(),
      normalized: { facialMappingAnalysis: analysis },
    });

    assert.equal(
      evidence.result,
      'facial_mapping_analysis_invalid',
      `status ${status} without confidence must be rejected`
    );
    assert.equal(evidence.evidenceClass, 'insufficient');
    assert.equal(evidence.confidence, null);
  }
});

test('rejects a facial mapping result bound to another frame', async () => {
  const evidence = await facialMappingConsistency.evaluate({
    observation: observation(),
    normalized: {
      facialMappingAnalysis: boundAnalysis({
        frameFingerprint: 'x'.repeat(64),
      }),
    },
  });

  assert.equal(evidence.result, 'facial_mapping_analysis_binding_failed');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('rejects stale facial mapping results', async () => {
  const current = observation();
  const evidence = await facialMappingConsistency.evaluate({
    observation: current,
    normalized: {
      facialMappingAnalysis: boundAnalysis({
        sampledAt: current.observedAt - 10_001,
      }),
    },
  });

  assert.equal(evidence.result, 'facial_mapping_analysis_stale');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

function closedEnvelope() {
  return {
    evaluable: false,
    profileStatus: 'out_of_envelope',
    blockingSignatures: [{ type: 'geometric_warp', magnitude: 0.55 }],
    reason: 'Facial geometry reshaping was detected.',
  };
}

test('a beauty-filter envelope downgrades a mapping anomaly to insufficient', async () => {
  const evidence = await facialMappingConsistency.evaluate({
    observation: observation(),
    normalized: { facialMappingAnalysis: boundAnalysis() },
    processingEnvelope: closedEnvelope(),
  });

  assert.equal(
    evidence.result,
    'facial_mapping_analysis_out_of_processing_envelope'
  );
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
  assert.equal(evidence.details.rawLandmarksRetained, false);
  assert.equal(evidence.details.identityInferencePerformed, false);
});

test('the envelope applies symmetrically to a negative mapping result', async () => {
  const evidence = await facialMappingConsistency.evaluate({
    observation: observation(),
    normalized: {
      facialMappingAnalysis: boundAnalysis({
        status: 'no_anomaly_detected',
        confidence: 0.77,
      }),
    },
    processingEnvelope: closedEnvelope(),
  });

  assert.equal(
    evidence.result,
    'facial_mapping_analysis_out_of_processing_envelope'
  );
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('an open envelope leaves the facial mapping result untouched', async () => {
  const evidence = await facialMappingConsistency.evaluate({
    observation: observation(),
    normalized: { facialMappingAnalysis: boundAnalysis() },
    processingEnvelope: {
      evaluable: true,
      profileStatus: 'within_envelope',
      blockingSignatures: [],
      reason: null,
    },
  });

  assert.equal(evidence.result, 'possible_facial_mapping_inconsistency');
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.details.processingEnvelopeStatus, 'within_envelope');
});


const { FACIAL_REGIONS } = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
);

const metricsWith = (regions) =>
  normalizeFacialMappingModelResult({
    status: 'no_anomaly_detected',
    confidence: 0.5,
    metrics: { regions },
  }).metrics;

test('an unknown region id is dropped rather than coerced', () => {
  const metrics = metricsWith({ lip_vermilion: 0.8, not_a_region: 0.2 });
  assert.equal(metrics.regions.lip_vermilion, 0.8);
  assert.ok(!('not_a_region' in metrics.regions));
});

test('an out-of-range region value is clamped', () => {
  assert.equal(metricsWith({ lip_vermilion: 4 }).regions.lip_vermilion, 1);
  assert.equal(metricsWith({ lip_vermilion: -4 }).regions.lip_vermilion, 0);
});

// The important one. Clamping a non-finite value to an endpoint would turn a
// measurement that could not be made into 0, which reads downstream as a
// measurement that was made and came back at the worst possible score.
test('a non-finite region value drops its key instead of clamping to zero', () => {
  const metrics = metricsWith({
    lip_vermilion: 'x',
    cheek_malar: null,
    brow_ridge: '',
    nasal_ala: Number.NaN,
  });
  for (const id of ['lip_vermilion', 'cheek_malar', 'brow_ridge', 'nasal_ala']) {
    assert.ok(!(id in metrics.regions), `${id} should have been dropped`);
  }
});

test('the regions map is capped at the taxonomy size', () => {
  const oversized = {};
  for (let i = 0; i < 200; i += 1) oversized[`r${i}`] = 0.5;
  for (const region of FACIAL_REGIONS) oversized[region.id] = 0.5;
  const metrics = metricsWith(oversized);
  assert.ok(Object.keys(metrics.regions).length <= FACIAL_REGIONS.length);
});

test('a non-object regions value becomes an empty map', () => {
  assert.deepEqual(metricsWith('nope').regions, {});
  assert.deepEqual(metricsWith(null).regions, {});
  assert.deepEqual(metricsWith(undefined).regions, {});
  assert.deepEqual(metricsWith([0.5, 0.5]).regions, {});
});

test('alignmentQuality is clamped into range', () => {
  const alignment = (value) =>
    normalizeFacialMappingModelResult({
      status: 'no_anomaly_detected',
      confidence: 0.5,
      metrics: { alignmentQuality: value },
    }).metrics.alignmentQuality;

  assert.equal(alignment(0.7), 0.7);
  assert.equal(alignment(9), 1);
  assert.equal(alignment(-9), 0);
  assert.equal(alignment('x'), null);
});
