const test = require('node:test');
const assert = require('node:assert/strict');

const layer11 = require('../../src/layers/layer-11-response-audit');
const {
  RECEIPT_FORMAT,
  canonicalize,
  issueReceipt,
  verifyReceipt,
} = require('../../src/layers/layer-11-response-audit/receipt');

const NOW = 1_784_832_000_000;
const CONTENT_DIGEST = 'a'.repeat(64);
const SIGNING_KEY = 'test-signing-key';

function observation(overrides = {}) {
  return {
    observationId: 'observation-receipt-1',
    observedAt: NOW,
    fingerprint: CONTENT_DIGEST,
    ...overrides,
  };
}

function assessments() {
  return [
    {
      claim: 'content_identity',
      status: 'supported',
      basis: 'positive_evidence',
      assuranceLevel: 'A0',
      evidenceIds: ['evidence-1'],
    },
    {
      claim: 'provenance',
      status: 'unresolved',
      basis: 'no_evidence',
      assuranceLevel: 'A0',
      evidenceIds: [],
    },
  ];
}

function receipt(overrides = {}) {
  return issueReceipt({
    observation: observation(),
    assessments: assessments(),
    policy: { policyVersion: 'policy-1' },
    now: NOW,
    ...overrides,
  });
}

test('binds every field the architecture requires', () => {
  const issued = receipt();

  assert.equal(RECEIPT_FORMAT, 'transpaency-receipt/1');
  assert.equal(issued.format, RECEIPT_FORMAT);
  assert.equal(issued.observationId, 'observation-receipt-1');
  assert.equal(issued.contentDigest, CONTENT_DIGEST);
  assert.equal(issued.policyVersion, 'policy-1');
  assert.equal(issued.verifierVersion, '0.1.0');
  assert.equal(issued.issuedAt, NOW);
  assert.ok(issued.expiresAt > issued.issuedAt);
  assert.equal(issued.assuranceLevel, 'A0');
  assert.deepEqual(issued.evidenceIds, ['evidence-1']);
  assert.match(issued.claimResultsDigest, /^[a-f0-9]{64}$/);
  assert.match(issued.bindingDigest, /^[a-f0-9]{64}$/);
  assert.equal(issued.singleUse, true);
  assert.equal(issued.rawFramesRetained, false);
});

test('a valid receipt verifies against the content it was issued for', () => {
  const issued = receipt();

  const result = verifyReceipt(issued, {
    now: NOW,
    expectedContentDigest: CONTENT_DIGEST,
    expectedObservationId: 'observation-receipt-1',
  });

  assert.deepEqual(result, { valid: true, failures: [] });
});

test('a receipt is not reusable for different content', () => {
  const issued = receipt();

  const result = verifyReceipt(issued, {
    now: NOW,
    expectedContentDigest: 'b'.repeat(64),
  });

  assert.equal(result.valid, false);
  assert.ok(result.failures.includes('content_mismatch'));
});

test('a receipt is not reusable for a different action', () => {
  const issued = receipt({ actionDigest: 'action-transfer-1' });

  const result = verifyReceipt(issued, {
    now: NOW,
    expectedActionDigest: 'action-transfer-2',
  });

  assert.equal(result.valid, false);
  assert.ok(result.failures.includes('action_mismatch'));
});

test('a receipt is not reusable for a different observation', () => {
  const issued = receipt();

  const result = verifyReceipt(issued, {
    now: NOW,
    expectedObservationId: 'observation-receipt-2',
  });

  assert.equal(result.valid, false);
  assert.ok(result.failures.includes('observation_mismatch'));
});

test('an expired receipt fails verification', () => {
  const issued = receipt();

  const result = verifyReceipt(issued, { now: issued.expiresAt + 1 });

  assert.equal(result.valid, false);
  assert.ok(result.failures.includes('expired'));
});

test('editing a bound field breaks the binding digest', () => {
  const issued = receipt();
  const tampered = { ...issued, contentDigest: 'b'.repeat(64) };

  const result = verifyReceipt(tampered, { now: NOW });

  assert.equal(result.valid, false);
  assert.ok(result.failures.includes('binding_digest_mismatch'));
});

test('swapping in different claim results breaks the binding digest', () => {
  const issued = receipt();
  const optimistic = issueReceipt({
    observation: observation(),
    assessments: assessments().map((assessment) => ({
      ...assessment,
      status: 'supported',
    })),
    policy: { policyVersion: 'policy-1' },
    now: NOW,
  });

  assert.notEqual(issued.claimResultsDigest, optimistic.claimResultsDigest);

  const forged = { ...issued, claimResultsDigest: optimistic.claimResultsDigest };
  const result = verifyReceipt(forged, { now: NOW });

  assert.equal(result.valid, false);
  assert.ok(result.failures.includes('binding_digest_mismatch'));
});

test('reports itself unsigned when no key is supplied', () => {
  const issued = receipt();

  assert.equal(issued.signed, false);
  assert.equal(issued.signature, null);
  assert.ok(
    issued.limitations.some((limitation) => /not tamper-evident/i.test(limitation))
  );
});

test('signs and verifies when key material is supplied', () => {
  const issued = receipt({ signingKey: SIGNING_KEY, keyId: 'local-1' });

  assert.equal(issued.signed, true);
  assert.equal(issued.signatureAlgorithm, 'HMAC-SHA256');
  assert.equal(issued.keyId, 'local-1');
  assert.equal(issued.limitations.length, 0);

  const result = verifyReceipt(issued, { now: NOW, signingKey: SIGNING_KEY });
  assert.equal(result.valid, true);
});

test('rejects a signature made with a different key', () => {
  const issued = receipt({ signingKey: SIGNING_KEY });

  const result = verifyReceipt(issued, {
    now: NOW,
    signingKey: 'a-different-key',
  });

  assert.equal(result.valid, false);
  assert.ok(result.failures.includes('signature_mismatch'));
});

test('reports an unsigned receipt when a signature is required', () => {
  const issued = receipt();

  const result = verifyReceipt(issued, { now: NOW, signingKey: SIGNING_KEY });

  assert.equal(result.valid, false);
  assert.ok(result.failures.includes('unsigned_receipt'));
});

test('records a limitation when no content digest is available', () => {
  const issued = receipt({ observation: observation({ fingerprint: '' }) });

  assert.equal(issued.contentDigest, null);
  assert.ok(
    issued.limitations.some((limitation) => /not bound to specific content/i.test(limitation))
  );
});

test('canonicalization does not depend on key insertion order', () => {
  assert.equal(
    canonicalize({ b: 1, a: [2, { d: 4, c: 3 }] }),
    canonicalize({ a: [2, { c: 3, d: 4 }], b: 1 })
  );
});

test('reports every failure rather than only the first', () => {
  const issued = receipt();

  const result = verifyReceipt(issued, {
    now: issued.expiresAt + 1,
    expectedContentDigest: 'b'.repeat(64),
    expectedObservationId: 'observation-receipt-2',
  });

  assert.equal(result.valid, false);
  assert.ok(result.failures.includes('expired'));
  assert.ok(result.failures.includes('content_mismatch'));
  assert.ok(result.failures.includes('observation_mismatch'));
});

test('Layer 11 issues a receipt bound to the current observation', async () => {
  const response = await layer11.evaluate({
    assessments: assessments(),
    observation: observation(),
    policy: { policyVersion: 'policy-1', requiredClaims: [] },
    now: NOW,
  });

  assert.equal(response.receipt.contentDigest, CONTENT_DIGEST);
  assert.equal(response.receipt.observationId, 'observation-receipt-1');
  assert.equal(response.receipt.rawFramesRetained, false);
  assert.equal(
    verifyReceipt(response.receipt, {
      now: NOW,
      expectedContentDigest: CONTENT_DIGEST,
    }).valid,
    true
  );
});

test('a tested-not-detected basis is reported without implying authenticity', async () => {
  const response = await layer11.evaluate({
    assessments: [
      {
        claim: 'manipulation',
        status: 'unresolved',
        basis: 'tested_not_detected',
        assuranceLevel: 'A0',
        evidenceIds: ['evidence-9'],
      },
    ],
    observation: observation(),
    policy: { policyVersion: 'policy-1', requiredClaims: [] },
    now: NOW,
  });

  assert.match(response.message, /does not establish authenticity/i);
  assert.match(response.message, /manipulation/);
});
