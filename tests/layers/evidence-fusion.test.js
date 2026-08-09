const test = require('node:test');
const assert = require('node:assert/strict');

const layer10 = require('../../src/layers/layer-10-evidence-fusion');
const { CLAIMS, createEvidence } = require('../../src/contracts');

function record(evidenceClass, overrides = {}) {
  return createEvidence({
    observationId: 'obs-1',
    layer: 6,
    claim: CLAIMS.MANIPULATION,
    method: 'test_method',
    result: 'test_result',
    evidenceClass,
    scope: 'test',
    ...overrides,
  });
}

async function fuse(evidence) {
  const assessments = await layer10.evaluate({ evidence });
  return Object.fromEntries(
    assessments.map((assessment) => [assessment.claim, assessment])
  );
}

test('a claim with no records names the absent provider as the reason', async () => {
  const { manipulation } = await fuse([]);

  assert.equal(manipulation.status, 'unresolved');
  assert.equal(manipulation.decisionRule, 'no_provider_returned_a_result');
  assert.deepEqual(manipulation.decidingEvidenceIds, []);
  assert.deepEqual(manipulation.evidenceClassCounts, {});
});

// The case that matters most today: records arrived and none of them moved the
// claim. No record is responsible, so none may be named as deciding.
test('records that move nothing leave the deciding list empty', async () => {
  const evidence = [record('insufficient'), record('insufficient')];
  const { manipulation } = await fuse(evidence);

  assert.equal(manipulation.status, 'unresolved');
  assert.equal(manipulation.decisionRule, 'nothing_moved_the_claim');
  assert.deepEqual(manipulation.decidingEvidenceIds, []);
  assert.equal(manipulation.evidenceIds.length, 2);
  assert.deepEqual(manipulation.evidenceClassCounts, { insufficient: 2 });
});

test('a probabilistic negative still moves nothing', async () => {
  const { manipulation } = await fuse([
    record('insufficient'),
    record('probabilistic_negative'),
  ]);

  assert.equal(manipulation.status, 'unresolved');
  assert.equal(manipulation.decisionRule, 'nothing_moved_the_claim');
  assert.deepEqual(manipulation.decidingEvidenceIds, []);
  assert.deepEqual(manipulation.evidenceClassCounts, {
    insufficient: 1,
    probabilistic_negative: 1,
  });
});

test('a determinate negative disputes the claim and is named', async () => {
  const failing = record('determinate_negative');
  const { manipulation } = await fuse([record('insufficient'), failing]);

  assert.equal(manipulation.status, 'disputed');
  assert.equal(manipulation.decisionRule, 'determinate_negative_present');
  assert.deepEqual(manipulation.decidingEvidenceIds, [failing.evidenceId]);
});

test('a probabilistic positive makes the claim suspicious and is named', async () => {
  const signal = record('probabilistic_positive');
  const { manipulation } = await fuse([record('insufficient'), signal]);

  assert.equal(manipulation.status, 'suspicious');
  assert.equal(manipulation.decisionRule, 'probabilistic_positive_present');
  assert.deepEqual(manipulation.decidingEvidenceIds, [signal.evidenceId]);
});

test('a determinate positive supports the claim and is named', async () => {
  const passing = record('determinate_positive');
  const { manipulation } = await fuse([record('insufficient'), passing]);

  assert.equal(manipulation.status, 'supported');
  assert.equal(manipulation.decisionRule, 'determinate_positive_present');
  assert.deepEqual(manipulation.decidingEvidenceIds, [passing.evidenceId]);
});

// Precedence is the fusion rule, and the log has to be able to show it: a
// decisive failure outranks a passing check within the same claim.
test('a determinate negative outranks a determinate positive', async () => {
  const failing = record('determinate_negative');
  const { manipulation } = await fuse([record('determinate_positive'), failing]);

  assert.equal(manipulation.status, 'disputed');
  assert.deepEqual(manipulation.decidingEvidenceIds, [failing.evidenceId]);
});

test('an all-out-of-scope claim is not applicable and names every record', async () => {
  const first = record('out_of_scope', { claim: CLAIMS.LIVE_PRESENCE });
  const second = record('out_of_scope', { claim: CLAIMS.LIVE_PRESENCE });
  const { live_presence: livePresence } = await fuse([first, second]);

  assert.equal(livePresence.status, 'not_applicable');
  assert.equal(livePresence.decisionRule, 'every_record_out_of_scope');
  assert.deepEqual(livePresence.decidingEvidenceIds, [
    first.evidenceId,
    second.evidenceId,
  ]);
});

test('one out-of-scope record among others does not make the claim not applicable', async () => {
  const { manipulation } = await fuse([
    record('out_of_scope'),
    record('insufficient'),
  ]);

  assert.equal(manipulation.status, 'unresolved');
  assert.equal(manipulation.decisionRule, 'nothing_moved_the_claim');
});

test('every deciding id resolves against the claim evidence list', async () => {
  const { manipulation } = await fuse([
    record('insufficient'),
    record('probabilistic_positive'),
  ]);

  for (const id of manipulation.decidingEvidenceIds) {
    assert.ok(manipulation.evidenceIds.includes(id));
  }
});
