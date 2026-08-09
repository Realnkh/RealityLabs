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

// Naming the rule that fired is part of the output, not a debugging aid. The
// product's claim is that it explains itself, and "why is this unresolved" is
// the question users actually ask.
const DECISION_RULES = Object.freeze({
  NO_PROVIDER_RESULT: 'no_provider_returned_a_result',
  DETERMINATE_NEGATIVE: 'determinate_negative_present',
  PROBABILISTIC_POSITIVE: 'probabilistic_positive_present',
  DETERMINATE_POSITIVE: 'determinate_positive_present',
  ALL_OUT_OF_SCOPE: 'every_record_out_of_scope',
  NOTHING_MOVED_THE_CLAIM: 'nothing_moved_the_claim',
});

function countByClass(items) {
  const counts = {};
  for (const item of items) {
    counts[item.evidenceClass] = (counts[item.evidenceClass] || 0) + 1;
  }
  return counts;
}

// Precedence order is the fusion rule. A determinate failure outranks a
// probabilistic signal, which outranks a determinate pass, because a decisive
// contradiction is worth more than a supporting result within the same claim.
function decide(items) {
  const withClass = (evidenceClass) =>
    items.filter((item) => item.evidenceClass === evidenceClass);

  const determinateNegative = withClass('determinate_negative');
  if (determinateNegative.length > 0) {
    return {
      status: ASSESSMENT_STATUS.DISPUTED,
      rule: DECISION_RULES.DETERMINATE_NEGATIVE,
      deciding: determinateNegative,
    };
  }

  const probabilisticPositive = withClass('probabilistic_positive');
  if (probabilisticPositive.length > 0) {
    return {
      status: ASSESSMENT_STATUS.SUSPICIOUS,
      rule: DECISION_RULES.PROBABILISTIC_POSITIVE,
      deciding: probabilisticPositive,
    };
  }

  const determinatePositive = withClass('determinate_positive');
  if (determinatePositive.length > 0) {
    return {
      status: ASSESSMENT_STATUS.SUPPORTED,
      rule: DECISION_RULES.DETERMINATE_POSITIVE,
      deciding: determinatePositive,
    };
  }

  if (items.every((item) => item.evidenceClass === 'out_of_scope')) {
    return {
      status: ASSESSMENT_STATUS.NOT_APPLICABLE,
      rule: DECISION_RULES.ALL_OUT_OF_SCOPE,
      deciding: items,
    };
  }

  // Records arrived, but none of them moved the claim in either direction.
  // No record is responsible, so none is named — the shortfall is the reason.
  return {
    status: ASSESSMENT_STATUS.UNRESOLVED,
    rule: DECISION_RULES.NOTHING_MOVED_THE_CLAIM,
    deciding: [],
  };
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
        decisionRule: DECISION_RULES.NO_PROVIDER_RESULT,
      });
    }

    const { status, rule, deciding } = decide(claimEvidence);
    return createAssessment({
      claim,
      status,
      explanation: explanationFor(claim, status),
      evidenceIds: claimEvidence.map((item) => item.evidenceId),
      decidingEvidenceIds: deciding.map((item) => item.evidenceId),
      decisionRule: rule,
      evidenceClassCounts: countByClass(claimEvidence),
      assuranceLevel: claimEvidence.reduce(
        (level, item) => (item.assuranceLevel > level ? item.assuranceLevel : level),
        'A0'
      ),
    });
  });
}

module.exports = { DECISION_RULES, evaluate };
