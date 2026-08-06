const test = require('node:test');
const assert = require('node:assert/strict');

const hairBoundary = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06d-hair-boundary-consistency'
);
const {
  normalizeHairBoundaryModelResult,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06d-hair-boundary-consistency/model-result'
);

function observation() {
  return {
    observationId: 'observation-hair-1',
    observedAt: 1_784_832_000_000,
    fingerprint: 'd'.repeat(64),
  };
}

function boundAnalysis(overrides = {}) {
  const current = observation();
  return {
    status: 'boundary_inconsistency_detected',
    observationId: current.observationId,
    frameFingerprint: current.fingerprint,
    sampledAt: current.observedAt,
    confidence: 0.79,
    testedScope: 'Hair boundary of the primary subject in POI 1',
    contentType: 'still_image',
    model: {
      name: 'test-hair-boundary',
      version: '0.2.0',
      calibrationVersion: 'calibration-1',
    },
    findings: [
      {
        type: 'hairline_blend_seam',
        confidence: 0.81,
        bounds: { x: 0.3, y: 0.1, width: 0.3, height: 0.2 },
        explanation: 'Noise statistics change abruptly across the hairline.',
        strandTexture: [0.4, 0.7, 0.1],
      },
    ],
    boundarySegments: [
      {
        segmentId: 'seg-1',
        bounds: { x: 0.3, y: 0.1, width: 0.3, height: 0.2 },
        lengthFraction: 0.4,
        sampledPairCount: 512,
        confidence: 0.8,
        alphaMatte: [0, 1, 0, 1],
        contour: [[0.3, 0.1], [0.31, 0.11]],
      },
    ],
    metrics: {
      boundarySeamScore: 0.78,
      noiseDiscontinuity: 0.74,
      frequencyDiscontinuity: 0.66,
      matteConsistency: 0.31,
      hairRegionDetail: 0.62,
      temporalHairCoherence: null,
      boundaryCoverage: 0.55,
      modelAnomalyProbability: 0.79,
      evidenceSufficiency: 0.68,
      hairTypeEmbedding: [0.2, 0.9],
    },
    rawPixels: [1, 2, 3],
    ...overrides,
  };
}

test('returns insufficient evidence until a hair-boundary model is connected', async () => {
  const evidence = await hairBoundary.evaluate({
    observation: observation(),
    normalized: {},
  });

  assert.equal(evidence.layer, '6D');
  assert.equal(evidence.claim, 'manipulation');
  assert.equal(evidence.result, 'hair_boundary_model_not_connected');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('strips textures, mattes, contours, and raw pixels during normalization', () => {
  const result = normalizeHairBoundaryModelResult(boundAnalysis());

  assert.equal('rawPixels' in result, false);
  assert.equal('strandTexture' in result.findings[0], false);
  assert.equal('alphaMatte' in result.boundarySegments[0], false);
  assert.equal('contour' in result.boundarySegments[0], false);
  assert.equal('hairTypeEmbedding' in result.metrics, false);
  // What remains is shape and extent, not the hair itself.
  assert.deepEqual(result.boundarySegments[0].bounds, {
    x: 0.3,
    y: 0.1,
    width: 0.3,
    height: 0.2,
  });
});

test('drops unknown finding types rather than passing them through', () => {
  const result = normalizeHairBoundaryModelResult(
    boundAnalysis({
      findings: [
        {
          type: 'hair_type_classified',
          confidence: 0.9,
          bounds: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        },
      ],
    })
  );

  assert.equal(result.findings[0].type, 'unknown_boundary_signal');
});

test('keeps absent temporal coherence null rather than zero', () => {
  const result = normalizeHairBoundaryModelResult(boundAnalysis());

  assert.equal(result.metrics.temporalHairCoherence, null);
  assert.notEqual(result.metrics.temporalHairCoherence, 0);
});

test('maps a bound seam detection to probabilistic evidence', async () => {
  const current = observation();
  const evidence = await hairBoundary.evaluate({
    observation: current,
    normalized: { hairBoundaryAnalysis: boundAnalysis() },
  });

  assert.equal(evidence.observationId, current.observationId);
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.result, 'possible_hair_boundary_inconsistency');
  assert.equal(evidence.confidence, 0.79);
  assert.equal(evidence.verifierVersion, '0.2.0');
  assert.equal(evidence.details.hairTypeClassified, false);
  assert.equal(evidence.details.rawPixelsRetained, false);
});

test('is independent of the synthetic-media provider', async () => {
  const evidence = await hairBoundary.evaluate({
    observation: observation(),
    normalized: { hairBoundaryAnalysis: boundAnalysis() },
  });

  assert.match(evidence.independenceGroup, /^hair_boundary_consistency:/);
  assert.doesNotMatch(evidence.independenceGroup, /synthetic_media/);
});

test('maps a clean boundary to probabilistic negative, not authenticity', async () => {
  const evidence = await hairBoundary.evaluate({
    observation: observation(),
    normalized: {
      hairBoundaryAnalysis: boundAnalysis({
        status: 'no_boundary_inconsistency_detected',
        confidence: 0.7,
        findings: [],
      }),
    },
  });

  assert.equal(evidence.result, 'no_hair_boundary_inconsistency_detected');
  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.doesNotMatch(evidence.result, /authentic/);
  // A clean boundary is weakest exactly where nothing was composited.
  assert.ok(
    evidence.limitations.some((limitation) =>
      /nothing was composited/i.test(limitation)
    )
  );
});

test('rejects a result bound to another frame', async () => {
  const evidence = await hairBoundary.evaluate({
    observation: observation(),
    normalized: {
      hairBoundaryAnalysis: boundAnalysis({
        frameFingerprint: 'e'.repeat(64),
      }),
    },
  });

  assert.equal(evidence.result, 'hair_boundary_analysis_binding_failed');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('rejects stale results', async () => {
  const current = observation();
  const evidence = await hairBoundary.evaluate({
    observation: current,
    normalized: {
      hairBoundaryAnalysis: boundAnalysis({
        sampledAt: current.observedAt - 10_001,
      }),
    },
  });

  assert.equal(evidence.result, 'hair_boundary_analysis_stale');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects an applicable result without confidence', async () => {
  const evidence = await hairBoundary.evaluate({
    observation: observation(),
    normalized: {
      hairBoundaryAnalysis: boundAnalysis({ confidence: null }),
    },
  });

  assert.equal(evidence.result, 'hair_boundary_analysis_invalid');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects an applicable result that never measured hair-region detail', async () => {
  const analysis = boundAnalysis();
  const evidence = await hairBoundary.evaluate({
    observation: observation(),
    normalized: {
      hairBoundaryAnalysis: {
        ...analysis,
        metrics: { ...analysis.metrics, hairRegionDetail: null },
      },
    },
  });

  // Compression destroys the only band this layer reads, so a result that
  // cannot say whether the band was present has not measured anything.
  assert.equal(evidence.result, 'hair_boundary_analysis_incoherent');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('an out-of-scope result is not treated as a negative finding', async () => {
  const evidence = await hairBoundary.evaluate({
    observation: observation(),
    normalized: {
      hairBoundaryAnalysis: boundAnalysis({
        status: 'out_of_scope',
        confidence: null,
      }),
    },
  });

  assert.equal(evidence.result, 'hair_boundary_analysis_out_of_scope');
  assert.equal(evidence.evidenceClass, 'out_of_scope');
});
