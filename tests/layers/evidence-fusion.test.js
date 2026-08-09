const test = require('node:test');
const assert = require('node:assert/strict');

const layer10 = require('../../src/layers/layer-10-evidence-fusion');
const { CLAIMS, createEvidence } = require('../../src/contracts');

const NOW = 1_784_832_000_000;
const OBSERVATION_ID = 'observation-fusion-1';

function observation() {
  return { observationId: OBSERVATION_ID, observedAt: NOW };
}

function evidence(overrides = {}) {
  return createEvidence({
    observationId: OBSERVATION_ID,
    layer: 6,
    claim: CLAIMS.MANIPULATION,
    method: 'test_method',
    result: 'test_result',
    evidenceClass: 'insufficient',
    // Fusion withholds a probabilistic record that carries no confidence, so
    // the baseline record supplies one. Tests exercising that exclusion pass
    // `confidence: null` explicitly.
    confidence: 0.5,
    scope: 'test scope',
    timestamp: NOW,
    freshnessMs: 10_000,
    ...overrides,
  });
}

function assessmentFor(assessments, claim) {
  return assessments.find((assessment) => assessment.claim === claim);
}

async function fuse(items, options = {}) {
  return layer10.evaluate({
    evidence: items,
    observation: observation(),
    now: NOW,
    ...options,
  });
}

test('withholds evidence bound to a different observation', async () => {
  const foreign = evidence({
    observationId: 'observation-from-another-frame',
    evidenceClass: 'probabilistic_positive',
    confidence: 0.9,
  });

  const manipulation = assessmentFor(await fuse([foreign]), CLAIMS.MANIPULATION);

  assert.equal(manipulation.status, 'unresolved');
  assert.equal(manipulation.basis, 'all_evidence_excluded');
  assert.equal(manipulation.evidenceIds.length, 0);
  assert.deepEqual(manipulation.excludedEvidence, [
    {
      evidenceId: foreign.evidenceId,
      claim: CLAIMS.MANIPULATION,
      reason: 'observation_binding_mismatch',
    },
  ]);
});

test('a foreign probabilistic positive cannot make a claim suspicious', async () => {
  const foreign = evidence({
    observationId: 'observation-from-another-frame',
    evidenceClass: 'probabilistic_positive',
    confidence: 0.99,
  });

  const manipulation = assessmentFor(await fuse([foreign]), CLAIMS.MANIPULATION);

  assert.notEqual(manipulation.status, 'suspicious');
});

test('withholds evidence that has expired', async () => {
  const stale = evidence({
    evidenceClass: 'probabilistic_positive',
    confidence: 0.88,
    timestamp: NOW - 10_001,
    freshnessMs: 10_000,
  });

  const manipulation = assessmentFor(await fuse([stale]), CLAIMS.MANIPULATION);

  assert.equal(manipulation.basis, 'all_evidence_excluded');
  assert.equal(manipulation.excludedEvidence[0].reason, 'expired');
});

test('keeps evidence inside its freshness window', async () => {
  const fresh = evidence({
    evidenceClass: 'probabilistic_positive',
    confidence: 0.88,
    timestamp: NOW - 9_999,
    freshnessMs: 10_000,
  });

  const manipulation = assessmentFor(await fuse([fresh]), CLAIMS.MANIPULATION);

  assert.equal(manipulation.status, 'suspicious');
  assert.equal(manipulation.excludedEvidence.length, 0);
});

test('evidence without a freshness window does not expire', async () => {
  const undated = evidence({
    evidenceClass: 'probabilistic_positive',
    confidence: 0.5,
    timestamp: NOW - 10_000_000,
    freshnessMs: 0,
  });

  const manipulation = assessmentFor(await fuse([undated]), CLAIMS.MANIPULATION);

  assert.equal(manipulation.excludedEvidence.length, 0);
  assert.equal(manipulation.status, 'suspicious');
});

test('a negative test result is distinguished from absent evidence', async () => {
  const tested = evidence({
    evidenceClass: 'probabilistic_negative',
    result: 'no_synthetic_media_signal_detected',
    confidence: 0.72,
  });

  const [assessments, empty] = [
    await fuse([tested]),
    await fuse([]),
  ];
  const testedClaim = assessmentFor(assessments, CLAIMS.MANIPULATION);
  const absentClaim = assessmentFor(empty, CLAIMS.MANIPULATION);

  // Both remain unresolved — a negative result is never support ...
  assert.equal(testedClaim.status, 'unresolved');
  assert.equal(absentClaim.status, 'unresolved');
  // ... but the two states stay distinguishable.
  assert.equal(testedClaim.basis, 'tested_not_detected');
  assert.equal(absentClaim.basis, 'no_evidence');
  assert.notEqual(testedClaim.explanation, absentClaim.explanation);
});

test('a negative test result never implies authenticity', async () => {
  const tested = evidence({
    evidenceClass: 'probabilistic_negative',
    confidence: 0.9,
  });

  const manipulation = assessmentFor(await fuse([tested]), CLAIMS.MANIPULATION);

  assert.notEqual(manipulation.status, 'supported');
  // The explanation must actively disclaim authenticity rather than merely
  // avoid the word — "not detected" is the ceiling this claim can reach.
  assert.match(manipulation.explanation, /does not establish/i);
  assert.match(manipulation.explanation, /not detected/i);
});

test('counts correlated evidence as one independent source', async () => {
  const sharedGroup = 'synthetic_media_detection:pilot-2026-01';
  const items = [
    evidence({
      evidenceClass: 'probabilistic_positive',
      confidence: 0.8,
      independenceGroup: sharedGroup,
    }),
    evidence({
      evidenceClass: 'probabilistic_positive',
      confidence: 0.82,
      independenceGroup: sharedGroup,
    }),
    evidence({
      evidenceClass: 'probabilistic_positive',
      confidence: 0.79,
      independenceGroup: 'lighting_consistency:other-model',
    }),
  ];

  const manipulation = assessmentFor(await fuse(items), CLAIMS.MANIPULATION);

  assert.equal(manipulation.evidenceIds.length, 3);
  assert.equal(manipulation.independentSourceCount, 2);
});

test('records contradicting determinate results', async () => {
  const items = [
    evidence({
      claim: CLAIMS.INTEGRITY,
      evidenceClass: 'determinate_positive',
      independenceGroup: 'hash_match',
    }),
    evidence({
      claim: CLAIMS.INTEGRITY,
      evidenceClass: 'determinate_negative',
      independenceGroup: 'signature_check',
    }),
  ];

  const integrity = assessmentFor(await fuse(items), CLAIMS.INTEGRITY);

  assert.equal(integrity.status, 'disputed');
  assert.equal(integrity.basis, 'conflicting_evidence');
  assert.equal(integrity.contradictions.length, 1);
  assert.equal(
    integrity.contradictions[0].reason,
    'determinate_results_disagree'
  );
  assert.equal(integrity.contradictions[0].evidenceIds.length, 2);
});

test('records probabilistic disagreement only across independent sources', async () => {
  const across = [
    evidence({ evidenceClass: 'probabilistic_positive', independenceGroup: 'model_a' }),
    evidence({ evidenceClass: 'probabilistic_negative', independenceGroup: 'model_b' }),
  ];
  const within = [
    evidence({ evidenceClass: 'probabilistic_positive', independenceGroup: 'model_a' }),
    evidence({ evidenceClass: 'probabilistic_negative', independenceGroup: 'model_a' }),
  ];

  const disagreeing = assessmentFor(await fuse(across), CLAIMS.MANIPULATION);
  const sameSource = assessmentFor(await fuse(within), CLAIMS.MANIPULATION);

  assert.equal(disagreeing.contradictions.length, 1);
  assert.equal(
    disagreeing.contradictions[0].reason,
    'probabilistic_results_disagree'
  );
  assert.equal(sameSource.contradictions.length, 0);
});

// Status is existence-based, so a probabilistic record with no confidence would
// otherwise carry a claim to a verdict while saying nothing about how sure the
// model was.
test('withholds probabilistic evidence that carries no confidence', async () => {
  const items = [
    evidence({ evidenceClass: 'probabilistic_positive', confidence: null }),
  ];

  const manipulation = assessmentFor(await fuse(items), CLAIMS.MANIPULATION);

  assert.equal(manipulation.evidenceIds.length, 0);
  assert.equal(manipulation.excludedEvidence.length, 1);
  assert.equal(
    manipulation.excludedEvidence[0].reason,
    'incoherent_confidence'
  );
  assert.equal(manipulation.status, 'unresolved');
  assert.equal(manipulation.basis, 'all_evidence_excluded');
});

test('withholds a probabilistic negative with a non-finite confidence', async () => {
  for (const confidence of [null, undefined, Number.NaN]) {
    const items = [
      evidence({ evidenceClass: 'probabilistic_negative', confidence }),
    ];
    const manipulation = assessmentFor(await fuse(items), CLAIMS.MANIPULATION);

    assert.equal(
      manipulation.excludedEvidence[0]?.reason,
      'incoherent_confidence',
      `confidence ${String(confidence)} should be withheld`
    );
  }
});

// A hash either matched or it did not; no confidence is meaningful there.
test('determinate evidence is admitted without a confidence', async () => {
  const items = [
    evidence({
      claim: CLAIMS.INTEGRITY,
      evidenceClass: 'determinate_positive',
      confidence: null,
    }),
  ];

  const integrity = assessmentFor(await fuse(items), CLAIMS.INTEGRITY);

  assert.equal(integrity.excludedEvidence.length, 0);
  assert.equal(integrity.evidenceIds.length, 1);
});

test('insufficient and out_of_scope evidence is admitted without a confidence', async () => {
  for (const evidenceClass of ['insufficient', 'out_of_scope']) {
    const items = [evidence({ evidenceClass, confidence: null })];
    const manipulation = assessmentFor(await fuse(items), CLAIMS.MANIPULATION);

    assert.equal(
      manipulation.excludedEvidence.length,
      0,
      `${evidenceClass} should not be withheld for lacking confidence`
    );
  }
});

test('a confidence of zero is a real value and stays admitted', async () => {
  const items = [
    evidence({ evidenceClass: 'probabilistic_negative', confidence: 0 }),
  ];

  const manipulation = assessmentFor(await fuse(items), CLAIMS.MANIPULATION);

  assert.equal(manipulation.excludedEvidence.length, 0);
  assert.equal(manipulation.evidenceIds.length, 1);
});

test('reports the highest assurance level among contributing evidence', async () => {
  const items = [
    evidence({ claim: CLAIMS.PROVENANCE, assuranceLevel: 'A2' }),
    evidence({ claim: CLAIMS.PROVENANCE, assuranceLevel: 'A0' }),
    evidence({ claim: CLAIMS.PROVENANCE, assuranceLevel: 'A1' }),
  ];

  const provenance = assessmentFor(await fuse(items), CLAIMS.PROVENANCE);

  assert.equal(provenance.assuranceLevel, 'A2');
});

test('excluded evidence does not raise the reported assurance level', async () => {
  const items = [
    evidence({ claim: CLAIMS.PROVENANCE, assuranceLevel: 'A0' }),
    evidence({
      claim: CLAIMS.PROVENANCE,
      assuranceLevel: 'A4',
      observationId: 'observation-from-another-frame',
    }),
  ];

  const provenance = assessmentFor(await fuse(items), CLAIMS.PROVENANCE);

  assert.equal(provenance.assuranceLevel, 'A0');
  assert.equal(provenance.excludedEvidence.length, 1);
});

test('claims with no provider result stay unresolved with no evidence', async () => {
  const assessments = await fuse([]);

  for (const assessment of assessments) {
    assert.equal(assessment.status, 'unresolved');
    assert.equal(assessment.basis, 'no_evidence');
    assert.equal(assessment.evidenceIds.length, 0);
    assert.equal(assessment.independentSourceCount, 0);
  }
});
