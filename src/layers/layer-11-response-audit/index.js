async function evaluate({ assessments, observation, policy }) {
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
  let message =
    'Screen scope is bound locally. Provenance, source, manipulation, and context remain unresolved.';

  if (disputed.length > 0) {
    action = 'pause_and_inspect';
    message = 'A determinate check conflicts with a claim. Pause and inspect the evidence.';
  } else if (suspicious.length > 0) {
    action = 'inspect';
    message = 'One or more probabilistic risk signals need inspection.';
  } else if (
    unresolvedRequired.length === 0 &&
    unresolvedMaterial.length === 0
  ) {
    action = 'continue';
    tone = 'supported';
    message = 'The evidence required by the current local policy is satisfied.';
  }

  return {
    action,
    tone,
    message,
    receipt: {
      observationId: observation.observationId,
      policyVersion: policy.policyVersion,
      verifierVersion: '0.1.0',
      issuedAt: Date.now(),
      expiresAt: Date.now() + 10_000,
      rawFramesRetained: false,
      signed: false,
    },
  };
}

module.exports = { evaluate };
