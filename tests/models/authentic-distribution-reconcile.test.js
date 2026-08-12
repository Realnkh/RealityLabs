const test = require('node:test');
const assert = require('node:assert/strict');

const {
  CONSISTENCY,
  reconcile,
} = require('../../src/models/authentic-distribution/reconcile');

function advisor(overrides = {}) {
  return {
    distance: 40,
    threshold: 6,
    drivers: [
      { feature: 'blockiness', share: 0.6 },
      { feature: 'noise_ratio', share: 0.2 },
    ],
    thresholdsValidated: true,
    ...overrides,
  };
}

function record(overrides = {}) {
  return {
    layer: 'layer-06e',
    method: 'composite_boundary_consistency',
    evidenceClass: 'probabilistic_positive',
    result: 'possible_composite_boundary',
    confidence: 0.8,
    ...overrides,
  };
}

function typesOf(result) {
  return result.findings.map((finding) => finding.type);
}

test('agreement through a shared cause is one voice, not two', () => {
  // 6E reads blockiness; the advisor is far away because of blockiness.
  const result = reconcile(advisor(), [record()]);

  assert.deepEqual(typesOf(result), [CONSISTENCY.SHARED_CAUSE]);
  // Both drivers clear the share floor and both are things 6E reads.
  assert.deepEqual(result.sharedCauseGroups, [
    { provider: 'layer-06e', features: ['blockiness', 'noise_ratio'] },
  ]);
  assert.match(result.limitations.join(' '), /not be counted as independent/i);
});

test('agreement with a provider that reads nothing the advisor reads is support', () => {
  // 6C is a learned appearance model with no capture-statistic overlap.
  const result = reconcile(advisor(), [record({ layer: 'layer-06c' })]);

  assert.deepEqual(typesOf(result), [CONSISTENCY.INDEPENDENT_SUPPORT]);
  assert.equal(result.sharedCauseGroups.length, 0);
});

// The direction that protects specificity rather than costing it.
test('a finding on statistically ordinary content is reported as atypical', () => {
  const result = reconcile(advisor({ distance: 2 }), [record()]);

  assert.deepEqual(typesOf(result), [CONSISTENCY.ATYPICAL_FLAG]);
  assert.match(result.limitations.join(' '), /statistically ordinary/i);
});

test('silence outside the training distribution is not evidence of absence', () => {
  const result = reconcile(advisor(), [
    record({ evidenceClass: 'probabilistic_negative', layer: 'layer-06a' }),
    record({ evidenceClass: 'insufficient', layer: 'layer-06b' }),
  ]);

  assert.deepEqual(typesOf(result), [
    CONSISTENCY.UNSCOPED_SILENCE,
    CONSISTENCY.UNSCOPED_SILENCE,
  ]);
  assert.match(result.limitations.join(' '), /do not narrow the question/i);
});

test('silence inside the distribution is concordant and adds nothing', () => {
  const result = reconcile(advisor({ distance: 2 }), [
    record({ evidenceClass: 'probabilistic_negative', layer: 'layer-06a' }),
  ]);

  assert.deepEqual(typesOf(result), [CONSISTENCY.CONCORDANT]);
  assert.deepEqual(result.limitations, []);
});

// The safety property the whole design rests on.
test('reconciliation never produces a flag or a confidence', () => {
  const result = reconcile(advisor(), [
    record(),
    record({ layer: 'layer-06a', evidenceClass: 'probabilistic_negative' }),
    record({ layer: 'layer-06c' }),
  ]);

  for (const finding of result.findings) {
    assert.equal('confidence' in finding, false);
    assert.equal('evidenceClass' in finding, false);
    assert.equal('result' in finding, false);
    assert.equal(finding.type in
      Object.fromEntries(Object.values(CONSISTENCY).map((value) => [value, true])),
      true);
  }
});

test('a weak driver cannot explain away an agreement', () => {
  // blockiness is present but carries too little of the distance to claim the
  // two are responding to the same thing.
  const result = reconcile(
    advisor({
      drivers: [
        { feature: 'luma_mean', share: 0.9 },
        { feature: 'blockiness', share: 0.05 },
      ],
    }),
    [record()]
  );

  assert.deepEqual(typesOf(result), [CONSISTENCY.INDEPENDENT_SUPPORT]);
});

test('an unvalidated advisor threshold is declared, not hidden', () => {
  const result = reconcile(advisor({ thresholdsValidated: false }), [record()]);

  assert.match(result.limitations.join(' '), /unvalidated/i);
});

test('an unusable advisor result performs no check rather than guessing', () => {
  for (const broken of [null, {}, { distance: 'far', threshold: 6 }]) {
    const result = reconcile(broken, [record()]);
    assert.deepEqual(result.findings, []);
    assert.match(result.limitations.join(' '), /did not return a usable result/i);
  }
});

test('malformed records are skipped rather than throwing', () => {
  const result = reconcile(advisor(), [null, 'nope', record()]);

  assert.equal(result.findings.length, 1);
});
