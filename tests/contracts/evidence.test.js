const test = require('node:test');
const assert = require('node:assert/strict');

const { CLAIMS, createEvidence } = require('../../src/contracts');

test('creates a scoped and versioned evidence record', () => {
  const record = createEvidence({
    observationId: 'observation-1',
    layer: 3,
    claim: CLAIMS.PROVENANCE,
    method: 'test',
    result: 'valid',
    evidenceClass: 'determinate_positive',
    scope: 'test asset',
  });

  assert.ok(record.evidenceId);
  assert.equal(record.observationId, 'observation-1');
  assert.equal(record.claim, 'provenance');
  assert.equal(record.verifierVersion, '0.1.0');
  assert.deepEqual(record.limitations, []);
});

