const test = require('node:test');
const assert = require('node:assert/strict');

const compositeBoundary = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06e-composite-boundary-consistency'
);
const {
  normalizeCompositeBoundaryModelResult,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06e-composite-boundary-consistency/model-result'
);

function observation() {
  return {
    observationId: 'observation-boundary-1',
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
    testedScope: 'Composite boundaries of the primary subject in POI 1',
    contentType: 'still_image',
    model: {
      name: 'test-composite-boundary',
      version: '0.2.0',
      calibrationVersion: 'calibration-1',
    },
    testedBoundaryTypes: [
      'face_perimeter',
      'hairline',
      'mouth_region',
      'not_a_boundary_type',
    ],
    findings: [
      {
        type: 'blend_seam',
        boundaryType: 'face_perimeter',
        confidence: 0.81,
        bounds: { x: 0.3, y: 0.1, width: 0.3, height: 0.2 },
        explanation: 'Noise statistics change abruptly across the perimeter.',
        patchTensor: [0.4, 0.7, 0.1],
      },
    ],
    boundaries: [
      {
        boundaryId: 'b-1',
        boundaryType: 'face_perimeter',
        bounds: { x: 0.3, y: 0.1, width: 0.3, height: 0.2 },
        lengthFraction: 0.4,
        sampledPairCount: 512,
        seamScore: 0.77,
        confidence: 0.8,
        alphaMatte: [0, 1, 0, 1],
        contour: [[0.3, 0.1], [0.31, 0.11]],
        landmarks: [[0.32, 0.12]],
      },
    ],
    metrics: {
      seamScore: 0.78,
      noiseDiscontinuity: 0.74,
      frequencyDiscontinuity: 0.66,
      quantizationDiscontinuity: 0.71,
      matteConsistency: 0.31,
      boundaryDetail: 0.62,
      temporalBoundaryStability: null,
      boundaryCoverage: 0.55,
      modelAnomalyProbability: 0.79,
      evidenceSufficiency: 0.68,
      subjectEmbedding: [0.2, 0.9],
    },
    rawPixels: [1, 2, 3],
    ...overrides,
  };
}

test('returns insufficient evidence until a boundary model is connected', async () => {
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: {},
  });

  assert.equal(evidence.layer, '6E');
  assert.equal(evidence.claim, 'manipulation');
  assert.equal(evidence.result, 'composite_boundary_model_not_connected');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('strips tensors, mattes, contours, landmarks, and raw pixels', () => {
  const result = normalizeCompositeBoundaryModelResult(boundAnalysis());

  assert.equal('rawPixels' in result, false);
  assert.equal('patchTensor' in result.findings[0], false);
  assert.equal('alphaMatte' in result.boundaries[0], false);
  assert.equal('contour' in result.boundaries[0], false);
  assert.equal('landmarks' in result.boundaries[0], false);
  assert.equal('subjectEmbedding' in result.metrics, false);
  // What survives is where the join is and how strong the seam looked.
  assert.deepEqual(result.boundaries[0].bounds, {
    x: 0.3,
    y: 0.1,
    width: 0.3,
    height: 0.2,
  });
  assert.equal(result.boundaries[0].seamScore, 0.77);
});

test('covers the join types deepfakes actually produce', () => {
  const result = normalizeCompositeBoundaryModelResult(boundAnalysis());

  // A face swap joins at the perimeter, a lip-sync edit at the mouth.
  assert.deepEqual(result.testedBoundaryTypes, [
    'face_perimeter',
    'hairline',
    'mouth_region',
  ]);
});

test('drops unknown boundary and finding types rather than passing them through', () => {
  const result = normalizeCompositeBoundaryModelResult(
    boundAnalysis({
      findings: [
        {
          type: 'subject_ethnicity_estimated',
          boundaryType: 'inferred_demographic_region',
          confidence: 0.9,
          bounds: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        },
      ],
    })
  );

  assert.equal(result.findings[0].type, 'unknown_boundary_signal');
  assert.equal(result.findings[0].boundaryType, 'unknown_boundary');
});

test('keeps absent temporal stability null rather than zero', () => {
  const result = normalizeCompositeBoundaryModelResult(boundAnalysis());

  assert.equal(result.metrics.temporalBoundaryStability, null);
  assert.notEqual(result.metrics.temporalBoundaryStability, 0);
});

test('maps a bound seam detection to probabilistic evidence', async () => {
  const current = observation();
  const evidence = await compositeBoundary.evaluate({
    observation: current,
    normalized: { compositeBoundaryAnalysis: boundAnalysis() },
  });

  assert.equal(evidence.observationId, current.observationId);
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.result, 'possible_composite_boundary_detected');
  assert.equal(evidence.confidence, 0.79);
  assert.equal(evidence.verifierVersion, '0.2.0');
  assert.equal(evidence.details.subjectAttributesClassified, false);
  assert.equal(evidence.details.rawPixelsRetained, false);
});

test('is independent of the synthetic-media and lighting providers', async () => {
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: { compositeBoundaryAnalysis: boundAnalysis() },
  });

  assert.match(evidence.independenceGroup, /^composite_boundary_consistency:/);
  assert.doesNotMatch(evidence.independenceGroup, /synthetic_media|lighting/);
});

test('maps a clean boundary to probabilistic negative, not authenticity', async () => {
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: {
      compositeBoundaryAnalysis: boundAnalysis({
        status: 'no_boundary_inconsistency_detected',
        confidence: 0.7,
        findings: [],
      }),
    },
  });

  assert.equal(evidence.result, 'no_composite_boundary_detected');
  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.doesNotMatch(evidence.result, /authentic/);
  // Whole-cloth generation has no join at all, so this is where the layer is
  // weakest and the limitation has to say so.
  assert.ok(
    evidence.limitations.some((limitation) =>
      /no join|whole-cloth/i.test(limitation)
    )
  );
});

test('warns that ordinary editing also produces real boundaries', async () => {
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: { compositeBoundaryAnalysis: boundAnalysis() },
  });

  assert.ok(
    evidence.limitations.some((limitation) =>
      /virtual background|cropping|stickers/i.test(limitation)
    )
  );
});

test('rejects a result bound to another frame', async () => {
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: {
      compositeBoundaryAnalysis: boundAnalysis({
        frameFingerprint: 'e'.repeat(64),
      }),
    },
  });

  assert.equal(evidence.result, 'composite_boundary_analysis_binding_failed');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('rejects stale results', async () => {
  const current = observation();
  const evidence = await compositeBoundary.evaluate({
    observation: current,
    normalized: {
      compositeBoundaryAnalysis: boundAnalysis({
        sampledAt: current.observedAt - 10_001,
      }),
    },
  });

  assert.equal(evidence.result, 'composite_boundary_analysis_stale');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects an applicable result without confidence', async () => {
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: {
      compositeBoundaryAnalysis: boundAnalysis({ confidence: null }),
    },
  });

  assert.equal(evidence.result, 'composite_boundary_analysis_invalid');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects an applicable result that never measured boundary detail', async () => {
  const analysis = boundAnalysis();
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: {
      compositeBoundaryAnalysis: {
        ...analysis,
        metrics: { ...analysis.metrics, boundaryDetail: null },
      },
    },
  });

  // Compression destroys the only band this layer reads, so a result that
  // cannot say the band was present has not measured anything.
  assert.equal(evidence.result, 'composite_boundary_analysis_incoherent');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('rejects an applicable result that never measured how much of the join it reached', async () => {
  const analysis = boundAnalysis();
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: {
      compositeBoundaryAnalysis: {
        ...analysis,
        metrics: { ...analysis.metrics, boundaryCoverage: null },
      },
    },
  });

  assert.equal(evidence.result, 'composite_boundary_analysis_incoherent');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects a clean result that names no tested join', async () => {
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: {
      compositeBoundaryAnalysis: boundAnalysis({
        status: 'no_boundary_inconsistency_detected',
        confidence: 0.8,
        findings: [],
        testedBoundaryTypes: [],
      }),
    },
  });

  // "Nothing found" is only meaningful when it names where it looked.
  assert.equal(evidence.result, 'composite_boundary_analysis_incoherent');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('a clean result reports which joins were cleared', async () => {
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: {
      compositeBoundaryAnalysis: boundAnalysis({
        status: 'no_boundary_inconsistency_detected',
        confidence: 0.8,
        findings: [],
      }),
    },
  });

  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.deepEqual(evidence.details.testedBoundaryTypes, [
    'face_perimeter',
    'hairline',
    'mouth_region',
  ]);
  assert.equal(evidence.details.metrics.boundaryCoverage, 0.55);
});

test('an out-of-scope result is not treated as a negative finding', async () => {
  const evidence = await compositeBoundary.evaluate({
    observation: observation(),
    normalized: {
      compositeBoundaryAnalysis: boundAnalysis({
        status: 'out_of_scope',
        confidence: null,
      }),
    },
  });

  assert.equal(evidence.result, 'composite_boundary_analysis_out_of_scope');
  assert.equal(evidence.evidenceClass, 'out_of_scope');
});
