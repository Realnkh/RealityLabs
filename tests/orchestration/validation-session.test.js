const test = require('node:test');
const assert = require('node:assert/strict');

const {
  runValidationSession,
} = require('../../src/orchestration/validation-session');

function request(overrides = {}) {
  return {
    intent: 'monitor',
    source: {
      id: 'screen:1:0',
      name: 'Primary screen',
    },
    frame: {
      width: 1920,
      height: 1080,
      sampledAt: Date.now(),
      fingerprint: 'a'.repeat(64),
      previousFingerprint: '',
      lumaMean: 112.4,
      lumaVariance: 832.2,
      edgeDensity: 0.18,
    },
    ...overrides,
  };
}

test('binds a local observation without overstating deeper claims', async () => {
  const result = await runValidationSession(request());
  const assessments = Object.fromEntries(
    result.assessments.map((assessment) => [
      assessment.claim,
      assessment.status,
    ])
  );

  assert.equal(assessments.content_identity, 'supported');
  assert.equal(assessments.provenance, 'unresolved');
  assert.equal(assessments.source_identity, 'unresolved');
  assert.equal(assessments.manipulation, 'unresolved');
  assert.equal(assessments.context, 'unresolved');
  assert.equal(assessments.live_presence, 'not_applicable');
  assert.equal(assessments.intent_consent, 'not_applicable');
  const manipulation = result.assessments.find(
    (assessment) => assessment.claim === 'manipulation'
  );
  assert.equal(manipulation.evidenceIds.length, 5);
  assert.equal(result.response.action, 'continue_with_caution');
  assert.equal(result.response.receipt.rawFramesRetained, false);
});

test('reports visual continuity as unresolved integrity evidence', async () => {
  const result = await runValidationSession(
    request({
      frame: {
        ...request().frame,
        previousFingerprint: 'b'.repeat(64),
      },
    })
  );
  const integrity = result.assessments.find(
    (assessment) => assessment.claim === 'integrity'
  );

  assert.equal(integrity.status, 'unresolved');
});

test('guard mode requires unimplemented action binding and does not allow', async () => {
  const result = await runValidationSession(request({ intent: 'guard' }));
  const intent = result.assessments.find(
    (assessment) => assessment.claim === 'intent_consent'
  );

  assert.equal(intent.status, 'unresolved');
  assert.equal(result.response.action, 'continue_with_caution');
});

test('binds valid POIs as child observations and rejects invalid bounds', async () => {
  const result = await runValidationSession(
    request({
      pointsOfInterest: [
        {
          kind: 'candidate_content_region',
          label: 'Possible post',
          confidence: 0.82,
          visibleFraction: 0.75,
          discoveryMethod: 'local_visual_layout_heuristic',
          bounds: { x: 0.1, y: 0.2, width: 0.6, height: 0.4 },
        },
        {
          kind: 'candidate_content_region',
          label: 'Escapes viewport',
          bounds: { x: 0.8, y: 0.2, width: 0.4, height: 0.4 },
        },
      ],
    })
  );

  assert.equal(result.pointsOfInterest.length, 1);
  const [point] = result.pointsOfInterest;
  assert.equal(point.parentObservationId, result.sessionId);
  assert.equal(point.frameFingerprint, 'a'.repeat(64));
  assert.deepEqual(point.bounds, {
    x: 0.1,
    y: 0.2,
    width: 0.6,
    height: 0.4,
  });
  assert.match(point.limitations[1], /not proof/i);
});

test('flags a confusable brand window label as suspicious source identity', async () => {
  const result = await runValidationSession(
    request({
      source: {
        id: 'window:42:0',
        name: 'PayPаl · Log in - Google Chrome',
      },
    })
  );
  const sourceIdentity = result.assessments.find(
    (assessment) => assessment.claim === 'source_identity'
  );

  assert.equal(sourceIdentity.status, 'suspicious');
  assert.equal(result.response.action, 'inspect');
});

test('routes a fingerprint-bound lighting result through Layer 6A', async () => {
  const frameFingerprint = 'a'.repeat(64);
  const result = await runValidationSession(
    request({
      lightingConsistencyAnalysis: {
        status: 'anomaly_detected',
        frameFingerprint,
        sampledAt: Date.now(),
        confidence: 0.81,
        testedScope: 'Visible image in POI 1',
        model: { name: 'test-lighting-model', version: '0.1.0' },
        findings: [],
      },
    })
  );
  const manipulation = result.assessments.find(
    (assessment) => assessment.claim === 'manipulation'
  );

  assert.equal(manipulation.status, 'suspicious');
});

test('routes a fresh fingerprint-bound facial mapping result through Layer 6B', async () => {
  const frameFingerprint = 'a'.repeat(64);
  const sampledAt = Date.now();
  const result = await runValidationSession(
    request({
      frame: {
        ...request().frame,
        fingerprint: frameFingerprint,
        sampledAt,
      },
      facialMappingAnalysis: {
        status: 'anomaly_detected',
        frameFingerprint,
        sampledAt,
        confidence: 0.83,
        testedScope: 'Primary face track in POI 1',
        model: { name: 'test-face-map-model', version: '0.1.0' },
        findings: [],
        faces: [],
        temporalWindow: { frameCount: 12, durationMs: 800 },
        metrics: {
          landmarkTopologyConsistency: 0.25,
          temporalGeometryConsistency: 0.29,
          modelAnomalyProbability: 0.83,
          evidenceSufficiency: 0.88,
        },
      },
    })
  );
  const manipulation = result.assessments.find(
    (assessment) => assessment.claim === 'manipulation'
  );

  assert.equal(manipulation.status, 'suspicious');
  assert.equal(manipulation.evidenceIds.length, 5);
});

test('routes a fresh fingerprint-bound synthetic-media result through Layer 6C', async () => {
  const frameFingerprint = 'a'.repeat(64);
  const sampledAt = Date.now();
  const result = await runValidationSession(
    request({
      frame: {
        ...request().frame,
        fingerprint: frameFingerprint,
        sampledAt,
      },
      syntheticMediaAnalysis: {
        status: 'synthetic_signal_detected',
        frameFingerprint,
        sampledAt,
        confidence: 0.88,
        testedScope: 'Visible image in POI 1',
        contentType: 'still_image',
        model: {
          name: 'test-synthetic-detector',
          version: '0.1.0',
          trainingDatasetVersion: 'pilot-1',
          calibrationVersion: 'calibration-1',
        },
        testedManipulationTypes: ['fully_synthetic', 'face_swap'],
        findings: [],
        metrics: {
          syntheticProbability: 0.88,
          evidenceSufficiency: 0.92,
          distributionShiftScore: 0.1,
          patchCoverage: 0.8,
        },
      },
    })
  );
  const manipulation = result.assessments.find(
    (assessment) => assessment.claim === 'manipulation'
  );

  assert.equal(manipulation.status, 'suspicious');
  assert.equal(manipulation.evidenceIds.length, 5);
});

test('binds and routes authoritative context contradiction through Layer 7', async () => {
  const frameFingerprint = 'a'.repeat(64);
  const sampledAt = Date.now();
  const result = await runValidationSession(
    request({
      frame: {
        ...request().frame,
        fingerprint: frameFingerprint,
        sampledAt,
      },
      contextAnalysis: {
        status: 'completed',
        frameFingerprint,
        sampledAt,
        testedScope: 'Caption in visible post',
        provider: {
          name: 'test-context-provider',
          version: '0.1.0',
          datasetVersion: 'test-index-1',
        },
        claims: [
          {
            claimId: 'caption-location-1',
            claimDigest: 'c'.repeat(64),
            claimSummary: 'The caption says the event occurred in Toronto.',
            claimType: 'location',
            status: 'contradicted',
            confidence: 0.91,
            verificationLevel: 'authoritative_record',
            searchedSourceCount: 4,
            citations: [
              {
                sourceId: 'official-record-1',
                sourceChainId: 'official-chain-1',
                sourceType: 'primary_record',
                relation: 'contradicts',
                publisher: 'Official Records Office',
                canonicalUrl: 'https://example.gov/record/1',
              },
            ],
          },
        ],
      },
    })
  );
  const context = result.assessments.find(
    (assessment) => assessment.claim === 'context'
  );

  assert.equal(context.status, 'disputed');
  assert.equal(context.evidenceIds.length, 1);
});
