const {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} = require('node:crypto');

const RECEIPT_FORMAT = 'reality-lens-receipt/1';
const DEFAULT_TTL_MS = 10_000;

// Deterministic serialization. Two receipts binding the same facts must digest
// identically regardless of key insertion order, or verification is unreliable.
function canonicalize(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`;
  }
  const entries = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`);
  return `{${entries.join(',')}}`;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// Binds the conclusions themselves, so a receipt cannot be re-presented
// alongside a different set of claim results.
function digestClaimResults(assessments) {
  const normalized = assessments
    .map((assessment) => ({
      claim: assessment.claim,
      status: assessment.status,
      basis: assessment.basis ?? null,
      assuranceLevel: assessment.assuranceLevel,
      evidenceIds: [...(assessment.evidenceIds ?? [])].sort(),
    }))
    .sort((left, right) => (left.claim < right.claim ? -1 : 1));
  return sha256Hex(canonicalize(normalized));
}

function referencedEvidenceIds(assessments) {
  const ids = new Set();
  for (const assessment of assessments) {
    for (const id of assessment.evidenceIds ?? []) ids.add(id);
  }
  return [...ids].sort();
}

const ASSURANCE_ORDER = ['A0', 'A1', 'A2', 'A3', 'A4'];

function highestAssurance(assessments) {
  return assessments.reduce((best, assessment) => {
    const candidate = ASSURANCE_ORDER.indexOf(assessment.assuranceLevel);
    return candidate > ASSURANCE_ORDER.indexOf(best)
      ? assessment.assuranceLevel
      : best;
  }, ASSURANCE_ORDER[0]);
}

function signBindingDigest(bindingDigest, signingKey) {
  return createHmac('sha256', signingKey).update(bindingDigest, 'utf8').digest('hex');
}

function signaturesMatch(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
}

/**
 * Issues a receipt bound to exactly one observation, one content digest, one
 * action digest, and one set of claim results. Binding is unconditional;
 * signing happens only when key material is supplied, and the receipt says
 * plainly which of the two it got.
 */
function issueReceipt({
  observation,
  assessments = [],
  policy = {},
  verifierVersion = '0.1.0',
  actionDigest = null,
  signingKey = null,
  keyId = null,
  now = Date.now(),
  ttlMs = DEFAULT_TTL_MS,
}) {
  const contentDigest = observation?.fingerprint || null;
  const limitations = [];
  if (!contentDigest) {
    limitations.push(
      'No content digest was available, so this receipt is not bound to specific content.'
    );
  }

  const bound = {
    format: RECEIPT_FORMAT,
    receiptId: randomUUID(),
    nonce: randomUUID(),
    observationId: observation?.observationId ?? null,
    contentDigest,
    actionDigest,
    claimResultsDigest: digestClaimResults(assessments),
    evidenceIds: referencedEvidenceIds(assessments),
    assuranceLevel: highestAssurance(assessments),
    policyVersion: policy.policyVersion ?? null,
    verifierVersion,
    issuedAt: now,
    expiresAt: now + ttlMs,
    singleUse: true,
  };

  const bindingDigest = sha256Hex(canonicalize(bound));

  if (!signingKey) {
    limitations.push(
      'No signing key was supplied, so this receipt is bound but not tamper-evident.'
    );
  }

  return {
    ...bound,
    bindingDigest,
    signature: signingKey ? signBindingDigest(bindingDigest, signingKey) : null,
    signatureAlgorithm: signingKey ? 'HMAC-SHA256' : null,
    keyId: signingKey ? keyId : null,
    signed: Boolean(signingKey),
    rawFramesRetained: false,
    limitations,
  };
}

/**
 * Verifies a receipt against the content and action it is being presented for.
 * Returns every failure rather than the first, so a caller can report exactly
 * why a receipt was rejected.
 */
function verifyReceipt(
  receipt,
  {
    signingKey = null,
    now = Date.now(),
    expectedContentDigest = undefined,
    expectedActionDigest = undefined,
    expectedObservationId = undefined,
  } = {}
) {
  const failures = [];

  if (!receipt || typeof receipt !== 'object') {
    return { valid: false, failures: ['malformed_receipt'] };
  }
  if (receipt.format !== RECEIPT_FORMAT) {
    failures.push('unsupported_receipt_format');
  }

  const {
    bindingDigest,
    signature,
    signatureAlgorithm,
    keyId,
    signed,
    rawFramesRetained,
    limitations,
    ...bound
  } = receipt;

  if (sha256Hex(canonicalize(bound)) !== bindingDigest) {
    failures.push('binding_digest_mismatch');
  }
  if (!Number.isFinite(receipt.expiresAt) || now > receipt.expiresAt) {
    failures.push('expired');
  }
  if (
    expectedObservationId !== undefined &&
    receipt.observationId !== expectedObservationId
  ) {
    failures.push('observation_mismatch');
  }
  if (
    expectedContentDigest !== undefined &&
    receipt.contentDigest !== expectedContentDigest
  ) {
    failures.push('content_mismatch');
  }
  if (
    expectedActionDigest !== undefined &&
    receipt.actionDigest !== expectedActionDigest
  ) {
    failures.push('action_mismatch');
  }

  if (signingKey) {
    if (!signed || !signature) {
      failures.push('unsigned_receipt');
    } else if (
      !signaturesMatch(signature, signBindingDigest(bindingDigest, signingKey))
    ) {
      failures.push('signature_mismatch');
    }
  }

  return { valid: failures.length === 0, failures };
}

module.exports = {
  DEFAULT_TTL_MS,
  RECEIPT_FORMAT,
  canonicalize,
  digestClaimResults,
  issueReceipt,
  verifyReceipt,
};
