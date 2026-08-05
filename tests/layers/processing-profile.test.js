const test = require('node:test');
const assert = require('node:assert/strict');

const processingProfile = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06d-processing-profile'
);
const {
  normalizeProcessingProfileResult,
  processingEnvelopeFor,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06d-processing-profile/model-result'
);

function observation() {
  return {
    observationId: 'observation-processing-1',
    observedAt: 1_784_832_000_000,
    fingerprint: 'd'.repeat(64),
  };
}

function boundProfile(overrides = {}) {
  const current = observation();
  return {
    status: 'uniform_processing_detected',
    observationId: current.observationId,
    frameFingerprint: current.fingerprint,
    sampledAt: current.observedAt,
    confidence: 0.79,
    testedScope: 'Visible image in POI 1',
    model: {
      name: 'test-processing-analyzer',
      version: '0.2.0',
      calibrationVersion: 'calibration-1',
    },
    signatures: [
      {
        type: 'color_grading',
        magnitude: 0.62,
        uniformity: 0.95,
        bounds: { x: 0, y: 0, width: 1, height: 1 },
        explanation: 'Channel remapping consistent with a global look-up table.',
        rawHistogram: [1, 2, 3],
      },
    ],
    metrics: {
      globalUniformity: 0.95,
      processingStrength: 0.62,
      recompressionGenerations: 2,
      displayPathBaselineSeparable: true,
      evidenceSufficiency: 0.88,
      embeddings: [0.4, 0.5],
    },
    rawPixels: [0, 1, 2],
    exifSoftware: 'Instagram 300.1',
    c2paManifest: { claim: 'signed' },
    limitations: ['Pilot analyzer; thresholds are uncalibrated.'],
    ...overrides,
  };
}

test('returns insufficient evidence until a processing analyzer is connected', async () => {
  const evidence = await processingProfile.evaluate({
    observation: observation(),
    normalized: {},
  });

  assert.equal(evidence.layer, '6D');
  assert.equal(evidence.claim, 'manipulation');
  assert.equal(evidence.result, 'processing_profile_analyzer_not_connected');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('drops raw pixels, histograms, embeddings, and provenance fields', () => {
  const result = normalizeProcessingProfileResult(boundProfile());

  assert.equal('rawPixels' in result, false);
  assert.equal('exifSoftware' in result, false);
  assert.equal('c2paManifest' in result, false);
  assert.equal('embeddings' in result.metrics, false);
  assert.equal('rawHistogram' in result.signatures[0], false);
  assert.equal(result.signatures[0].type, 'color_grading');
});

test('replaces unknown signature types rather than trusting them', () => {
  const result = normalizeProcessingProfileResult(
    boundProfile({
      signatures: [{ type: 'definitely_fake_filter', magnitude: 0.9 }],
    })
  );

  assert.equal(result.signatures[0].type, 'unknown_processing_signature');
  assert.equal(result.signatures[0].magnitude, 0.9);
});

test('treats localized processing as a positive manipulation signal', async () => {
  const evidence = await processingProfile.evaluate({
    observation: observation(),
    normalized: {
      processingProfileAnalysis: boundProfile({
        status: 'localized_processing_detected',
        confidence: 0.84,
        signatures: [
          {
            type: 'local_smoothing',
            magnitude: 0.71,
            uniformity: 0.12,
            bounds: { x: 0.3, y: 0.2, width: 0.25, height: 0.3 },
            explanation:
              'Skin-region smoothing is absent from the surrounding scene.',
          },
        ],
        metrics: {
          globalUniformity: 0.14,
          processingStrength: 0.71,
          displayPathBaselineSeparable: true,
          evidenceSufficiency: 0.86,
        },
      }),
    },
  });

  assert.equal(evidence.result, 'localized_processing_inconsistency_detected');
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.confidence, 0.84);
  assert.equal(evidence.details.signatures[0].bounds.width, 0.25);
});

test('treats uniform global processing as negative, never as authenticity', async () => {
  const evidence = await processingProfile.evaluate({
    observation: observation(),
    normalized: { processingProfileAnalysis: boundProfile() },
  });

  assert.equal(evidence.result, 'uniform_global_processing_detected');
  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.doesNotMatch(evidence.result, /authentic|clean|real/);
  assert.equal(evidence.details.explicitProvenanceSignalsAccepted, false);
  assert.equal(evidence.details.rawPixelsRetained, false);
});

test('records a limitation when the display path cannot be separated', async () => {
  const evidence = await processingProfile.evaluate({
    observation: observation(),
    normalized: {
      processingProfileAnalysis: boundProfile({
        metrics: {
          globalUniformity: 0.95,
          processingStrength: 0.62,
          displayPathBaselineSeparable: false,
          evidenceSufficiency: 0.88,
        },
      }),
    },
  });

  assert.equal(evidence.details.metrics.displayPathBaselineSeparable, false);
  assert.ok(
    evidence.limitations.some((limitation) =>
      /could not be separated from the display path/i.test(limitation)
    )
  );
});

test('rejects a profile bound to another frame', async () => {
  const evidence = await processingProfile.evaluate({
    observation: observation(),
    normalized: {
      processingProfileAnalysis: boundProfile({
        frameFingerprint: 'x'.repeat(64),
      }),
    },
  });

  assert.equal(evidence.result, 'processing_profile_binding_failed');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('rejects a stale profile', async () => {
  const current = observation();
  const evidence = await processingProfile.evaluate({
    observation: current,
    normalized: {
      processingProfileAnalysis: boundProfile({
        sampledAt: current.observedAt - 10_001,
      }),
    },
  });

  assert.equal(evidence.result, 'processing_profile_stale');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects an applicable profile without confidence', async () => {
  const evidence = await processingProfile.evaluate({
    observation: observation(),
    normalized: {
      processingProfileAnalysis: boundProfile({ confidence: null }),
    },
  });

  assert.equal(evidence.result, 'processing_profile_invalid');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('envelope fails open when no profile is connected', () => {
  const envelope = processingEnvelopeFor({
    profile: null,
    observation: observation(),
    consumer: 'lighting_consistency',
  });

  assert.equal(envelope.evaluable, true);
  assert.equal(envelope.profileStatus, 'not_connected');
});

test('an unbound profile cannot mute a consumer', () => {
  const envelope = processingEnvelopeFor({
    profile: boundProfile({
      frameFingerprint: 'x'.repeat(64),
      signatures: [{ type: 'color_grading', magnitude: 1 }],
    }),
    observation: observation(),
    consumer: 'lighting_consistency',
  });

  assert.equal(envelope.evaluable, true);
  assert.equal(envelope.profileStatus, 'binding_failed');
});

test('a stale profile cannot mute a consumer', () => {
  const current = observation();
  const envelope = processingEnvelopeFor({
    profile: boundProfile({
      sampledAt: current.observedAt - 10_001,
      signatures: [{ type: 'color_grading', magnitude: 1 }],
    }),
    observation: current,
    consumer: 'lighting_consistency',
  });

  assert.equal(envelope.evaluable, true);
  assert.equal(envelope.profileStatus, 'stale');
});

test('strong colour grading closes the lighting envelope but not the facial one', () => {
  const profile = boundProfile({
    signatures: [{ type: 'color_grading', magnitude: 0.62, uniformity: 0.95 }],
  });

  const lighting = processingEnvelopeFor({
    profile,
    observation: observation(),
    consumer: 'lighting_consistency',
  });
  const facial = processingEnvelopeFor({
    profile,
    observation: observation(),
    consumer: 'facial_mapping',
  });

  assert.equal(lighting.evaluable, false);
  assert.equal(lighting.profileStatus, 'out_of_envelope');
  assert.deepEqual(lighting.blockingSignatures, [
    { type: 'color_grading', magnitude: 0.62 },
  ]);
  assert.equal(facial.evaluable, true);
});

test('geometric warp closes the facial envelope but not the lighting one', () => {
  const profile = boundProfile({
    signatures: [{ type: 'geometric_warp', magnitude: 0.55, uniformity: 0.4 }],
  });

  const facial = processingEnvelopeFor({
    profile,
    observation: observation(),
    consumer: 'facial_mapping',
  });
  const lighting = processingEnvelopeFor({
    profile,
    observation: observation(),
    consumer: 'lighting_consistency',
  });

  assert.equal(facial.evaluable, false);
  assert.equal(lighting.evaluable, true);
});

test('processing below the threshold leaves the envelope open', () => {
  const envelope = processingEnvelopeFor({
    profile: boundProfile({
      signatures: [{ type: 'color_grading', magnitude: 0.2, uniformity: 0.98 }],
    }),
    observation: observation(),
    consumer: 'lighting_consistency',
  });

  assert.equal(envelope.evaluable, true);
  assert.equal(envelope.profileStatus, 'within_envelope');
});
