const { issueReceipt } = require('./receipt');

const VERIFIER_VERSION = '0.1.0';

// Policy may block on missing evidence, but it must not restate the evidence.
// A claim recorded as "tested, not detected" stays that; it never becomes
// "content is authentic", and "provenance absent" never becomes "content fake".
function messageFor({ action, assessments }) {
  if (action === 'pause_and_inspect') {
    return 'A determinate check conflicts with a claim. Pause and inspect the evidence.';
  }
  if (action === 'inspect') {
    return 'One or more probabilistic risk signals need inspection.';
  }
  if (action === 'continue') {
    return 'The evidence required by the current local policy is satisfied.';
  }

  const tested = assessments.filter(
    (assessment) => assessment.basis === 'tested_not_detected'
  );
  if (tested.length > 0) {
    const claims = tested.map((assessment) => assessment.claim).join(', ');
    return `Screen scope is bound locally. Tested without detecting a signal: ${claims}. That does not establish authenticity. Other claims remain unresolved.`;
  }
  return 'Screen scope is bound locally. Provenance, source, manipulation, and context remain unresolved.';
}

async function evaluate({
  assessments,
  observation,
  policy,
  now = Date.now(),
}) {
  const disputed = assessments.filter(
    (assessment) => assessment.status === 'disputed'
  );
  const suspicious = assessments.filter(
    (assessment) => assessment.status === 'suspicious'
  );
  const unresolvedRequired = assessments.filter(
    (assessment) =>
      policy.requiredClaims.includes(assessment.claim) &&
      assessment.status !== 'supported'
  );
  const unresolvedMaterial = assessments.filter(
    (assessment) => assessment.status === 'unresolved'
  );

  let action = 'continue_with_caution';
  let tone = 'unresolved';

  if (disputed.length > 0) {
    action = 'pause_and_inspect';
  } else if (suspicious.length > 0) {
    action = 'inspect';
  } else if (
    unresolvedRequired.length === 0 &&
    unresolvedMaterial.length === 0
  ) {
    action = 'continue';
    tone = 'supported';
  }

  return {
    action,
    tone,
    message: messageFor({ action, assessments }),
    receipt: issueReceipt({
      observation,
      assessments,
      policy,
      verifierVersion: VERIFIER_VERSION,
      actionDigest: policy.actionDigest ?? null,
      signingKey: policy.receiptSigningKey ?? null,
      keyId: policy.receiptKeyId ?? null,
      now,
    }),
  };
}

module.exports = { evaluate };
