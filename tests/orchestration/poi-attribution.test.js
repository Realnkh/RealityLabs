const test = require('node:test');
const assert = require('node:assert/strict');

const {
  runValidationSession,
} = require('../../src/orchestration/validation-session');

const FINGERPRINT = 'a'.repeat(64);

function request(overrides = {}) {
  const sampledAt = Date.now();
  return {
    intent: 'monitor',
    source: { id: 'screen:1:0', name: 'Primary screen' },
    frame: {
      width: 1920,
      height: 1080,
      sampledAt,
      fingerprint: FINGERPRINT,
      previousFingerprint: '',
      lumaMean: 112.4,
      lumaVariance: 832.2,
      edgeDensity: 0.18,
    },
    pointsOfInterest: [
      {
        clientDetectionId: 'candidate-1',
        kind: 'candidate_content_region',
        label: 'Possible content region',
        confidence: 0.81,
        visibleFraction: 1,
        discoveryMethod: 'local_visual_layout_heuristic',
        bounds: { x: 0.1, y: 0.1, width: 0.4, height: 0.3 },
      },
      {
        clientDetectionId: 'candidate-2',
        kind: 'candidate_content_region',
        label: 'Possible content region',
        confidence: 0.72,
        visibleFraction: 1,
        discoveryMethod: 'local_visual_layout_heuristic',
        bounds: { x: 0.55, y: 0.1, width: 0.35, height: 0.3 },
      },
    ],
    ...overrides,
  };
}

function lightingResult(overrides = {}) {
  return {
    status: 'anomaly_detected',
    frameFingerprint: FINGERPRINT,
    sampledAt: Date.now(),
    confidence: 0.81,
    testedScope: 'Visible image in region 2',
    model: { name: 'test-lighting-model', version: '0.1.0' },
    findings: [],
    ...overrides,
  };
}

function lightingRecord(trace) {
  return trace.evidence.find(
    (record) => record.method === 'lighting_consistency_model'
  );
}

test('a bound region id is carried onto the evidence record', async () => {
  const result = await runValidationSession(
    request({
      lightingConsistencyAnalysis: lightingResult({
        testedPointOfInterestId: 'candidate-2',
      }),
    }),
    { trace: true }
  );

  const secondRegion = result.pointsOfInterest[1];
  assert.equal(secondRegion.clientDetectionId, 'candidate-2');
  // The authoritative child observation id lands on the evidence, not the
  // renderer's own handle.
  assert.equal(lightingRecord(result.trace).pointOfInterestId, secondRegion.observationId);
});

test('a region the renderer never bound is not attributed', async () => {
  const result = await runValidationSession(
    request({
      lightingConsistencyAnalysis: lightingResult({
        testedPointOfInterestId: 'candidate-99',
      }),
    }),
    { trace: true }
  );

  assert.equal(lightingRecord(result.trace).pointOfInterestId, null);
});

test('a result naming no region stays attributed to the whole observation', async () => {
  const result = await runValidationSession(
    request({ lightingConsistencyAnalysis: lightingResult() }),
    { trace: true }
  );

  assert.equal(lightingRecord(result.trace).pointOfInterestId, null);
});

// A rejected result must not carry a region claim through. The binding check is
// what makes attribution meaningful, so nothing is attributed before it passes.
test('a result bound to another frame is not attributed to a region', async () => {
  const result = await runValidationSession(
    request({
      lightingConsistencyAnalysis: lightingResult({
        frameFingerprint: 'b'.repeat(64),
        testedPointOfInterestId: 'candidate-1',
      }),
    }),
    { trace: true }
  );

  const record = lightingRecord(result.trace);
  assert.equal(record.evidenceClass, 'insufficient');
  assert.equal(record.pointOfInterestId, null);
});

test('records with no region reference group under the whole observation', async () => {
  const result = await runValidationSession(request(), { trace: true });
  const attributed = result.trace.evidence.filter(
    (record) => record.pointOfInterestId !== null
  );

  // With no model connected, nothing is region-scoped — which is the honest
  // current state and what the log must show.
  assert.equal(attributed.length, 0);
  assert.ok(result.trace.evidence.length > 0);
});

// Every assessment states why it landed where it did. `status` uses the spec's
// verdict vocabulary; `basis` carries the distinction that vocabulary lacks.
test('every assessment carries the basis that produced it', async () => {
  const result = await runValidationSession(request(), { trace: true });

  for (const assessment of result.assessments) {
    assert.ok(
      typeof assessment.basis === 'string' && assessment.basis,
      `${assessment.claim} has no basis`
    );
    assert.ok(Array.isArray(assessment.excludedEvidence));
  }

  const manipulation = result.assessments.find(
    (assessment) => assessment.claim === 'manipulation'
  );
  assert.equal(manipulation.status, 'unresolved');
  // With no model connected every Layer 6 record is insufficient, so the claim
  // is unresolved for want of evidence — not because a test came back clean.
  assert.equal(manipulation.basis, 'insufficient_evidence');
});
