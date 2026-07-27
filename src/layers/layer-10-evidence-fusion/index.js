const {
  ASSESSMENT_STATUS,
  CLAIMS,
  createAssessment,
} = require('../../contracts');

const CLAIM_ORDER = [
  CLAIMS.CONTENT_IDENTITY,
  CLAIMS.INTEGRITY,
  CLAIMS.PROVENANCE,
  CLAIMS.SOURCE_IDENTITY,
  CLAIMS.MANIPULATION,
  CLAIMS.CONTEXT,
  CLAIMS.LIVE_PRESENCE,
  CLAIMS.INTENT_CONSENT,
];

function statusForEvidence(items) {
  if (items.some((item) => item.evidenceClass === 'determinate_negative')) {
    return ASSESSMENT_STATUS.DISPUTED;
  }
  if (items.some((item) => item.evidenceClass === 'probabilistic_positive')) {
    return ASSESSMENT_STATUS.SUSPICIOUS;
  }
  if (items.some((item) => item.evidenceClass === 'determinate_positive')) {
    return ASSESSMENT_STATUS.SUPPORTED;
  }
  if (items.every((item) => item.evidenceClass === 'out_of_scope')) {
    return ASSESSMENT_STATUS.NOT_APPLICABLE;
  }
  return ASSESSMENT_STATUS.UNRESOLVED;
}

function explanationFor(claim, status) {
  if (claim === CLAIMS.CONTENT_IDENTITY && status === 'supported') {
    return 'The sampled rendered frame is bound to this local observation.';
  }
  if (status === ASSESSMENT_STATUS.NOT_APPLICABLE) {
    return 'This claim was not requested for the current monitoring session.';
  }
  if (status === ASSESSMENT_STATUS.UNRESOLVED) {
    return 'The current local screen observation does not provide enough evidence.';
  }
  if (status === ASSESSMENT_STATUS.SUSPICIOUS) {
    return 'One or more probabilistic risk signals require inspection.';
  }
  if (status === ASSESSMENT_STATUS.DISPUTED) {
    return 'A determinate check conflicts with the claim.';
  }
  return 'Available evidence supports this claim within its stated scope.';
}

async function evaluate({ evidence }) {
  return CLAIM_ORDER.map((claim) => {
    const claimEvidence = evidence.filter((item) => item.claim === claim);
    if (claimEvidence.length === 0) {
      return createAssessment({
        claim,
        status: ASSESSMENT_STATUS.UNRESOLVED,
        explanation: 'No evidence provider returned a result for this claim.',
      });
    }

    const status = statusForEvidence(claimEvidence);
    return createAssessment({
      claim,
      status,
      explanation: explanationFor(claim, status),
      evidenceIds: claimEvidence.map((item) => item.evidenceId),
      assuranceLevel: claimEvidence.reduce(
        (level, item) => (item.assuranceLevel > level ? item.assuranceLevel : level),
        'A0'
      ),
    });
  });
}

module.exports = { evaluate };

