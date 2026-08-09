const {
  ASSESSMENT_BASIS,
  ASSESSMENT_STATUS,
  CLAIMS,
  EVIDENCE_CLASS,
  EXCLUSION_REASON,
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

const ASSURANCE_ORDER = ['A0', 'A1', 'A2', 'A3', 'A4'];

function highestAssurance(items) {
  return items.reduce((best, item) => {
    const candidate = ASSURANCE_ORDER.indexOf(item.assuranceLevel);
    return candidate > ASSURANCE_ORDER.indexOf(best) ? item.assuranceLevel : best;
  }, ASSURANCE_ORDER[0]);
}

function isExpired(item, now) {
  return (
    Number.isFinite(item.freshnessMs) &&
    item.freshnessMs > 0 &&
    Number.isFinite(item.timestamp) &&
    item.timestamp + item.freshnessMs < now
  );
}

// A probabilistic claim without a confidence is not a weak result, it is an
// unreadable one. Status is existence-based, so admitting such a record would
// let it carry a claim to a verdict while saying nothing about how sure the
// model was. Determinate classes are exempt: a hash either matched or it did
// not, and no confidence is meaningful.
const PROBABILISTIC_CLASSES = new Set([
  EVIDENCE_CLASS.PROBABILISTIC_POSITIVE,
  EVIDENCE_CLASS.PROBABILISTIC_NEGATIVE,
]);

function hasIncoherentConfidence(item) {
  return (
    PROBABILISTIC_CLASSES.has(item.evidenceClass) &&
    !Number.isFinite(item.confidence)
  );
}

// Evidence must belong to the observation being assessed, must not have
// expired, and must be internally coherent. A record failing any check is
// withheld and recorded, never downweighted and never silently dropped.
function partitionEvidence(evidence, observation, now) {
  const usable = [];
  const excluded = [];

  for (const item of evidence) {
    if (observation && item.observationId !== observation.observationId) {
      excluded.push({
        evidenceId: item.evidenceId,
        claim: item.claim,
        reason: EXCLUSION_REASON.OBSERVATION_BINDING_MISMATCH,
      });
      continue;
    }
    if (isExpired(item, now)) {
      excluded.push({
        evidenceId: item.evidenceId,
        claim: item.claim,
        reason: EXCLUSION_REASON.EXPIRED,
      });
      continue;
    }
    if (hasIncoherentConfidence(item)) {
      excluded.push({
        evidenceId: item.evidenceId,
        claim: item.claim,
        reason: EXCLUSION_REASON.INCOHERENT_CONFIDENCE,
      });
      continue;
    }
    usable.push(item);
  }

  return { usable, excluded };
}

function idsWithClass(items, evidenceClass) {
  return items
    .filter((item) => item.evidenceClass === evidenceClass)
    .map((item) => item.evidenceId);
}

// Evidence sharing an independenceGroup derives from the same method, model,
// or training data and is not an independent confirmation.
function independentSourceCount(items) {
  return new Set(items.map((item) => item.independenceGroup)).size;
}

function contradictionsFor(items) {
  const contradictions = [];

  const determinatePositive = idsWithClass(
    items,
    EVIDENCE_CLASS.DETERMINATE_POSITIVE
  );
  const determinateNegative = idsWithClass(
    items,
    EVIDENCE_CLASS.DETERMINATE_NEGATIVE
  );
  if (determinatePositive.length > 0 && determinateNegative.length > 0) {
    contradictions.push({
      reason: 'determinate_results_disagree',
      evidenceIds: [...determinatePositive, ...determinateNegative],
    });
  }

  const probabilisticPositive = items.filter(
    (item) => item.evidenceClass === EVIDENCE_CLASS.PROBABILISTIC_POSITIVE
  );
  const probabilisticNegative = items.filter(
    (item) => item.evidenceClass === EVIDENCE_CLASS.PROBABILISTIC_NEGATIVE
  );
  const disagreeAcrossGroups =
    probabilisticPositive.length > 0 &&
    probabilisticNegative.length > 0 &&
    probabilisticPositive.some((positive) =>
      probabilisticNegative.some(
        (negative) => negative.independenceGroup !== positive.independenceGroup
      )
    );
  if (disagreeAcrossGroups) {
    contradictions.push({
      reason: 'probabilistic_results_disagree',
      evidenceIds: [
        ...probabilisticPositive.map((item) => item.evidenceId),
        ...probabilisticNegative.map((item) => item.evidenceId),
      ],
    });
  }

  return contradictions;
}

// Status uses the spec's verdict vocabulary. A negative test result is not
// support, so it resolves to `unresolved`; the basis records why.
function statusForEvidence(items) {
  if (
    items.some(
      (item) => item.evidenceClass === EVIDENCE_CLASS.DETERMINATE_NEGATIVE
    )
  ) {
    return ASSESSMENT_STATUS.DISPUTED;
  }
  if (
    items.some(
      (item) => item.evidenceClass === EVIDENCE_CLASS.PROBABILISTIC_POSITIVE
    )
  ) {
    return ASSESSMENT_STATUS.SUSPICIOUS;
  }
  if (
    items.some(
      (item) => item.evidenceClass === EVIDENCE_CLASS.DETERMINATE_POSITIVE
    )
  ) {
    return ASSESSMENT_STATUS.SUPPORTED;
  }
  if (
    items.every((item) => item.evidenceClass === EVIDENCE_CLASS.OUT_OF_SCOPE)
  ) {
    return ASSESSMENT_STATUS.NOT_APPLICABLE;
  }
  return ASSESSMENT_STATUS.UNRESOLVED;
}

function basisFor(items, contradictions) {
  if (contradictions.length > 0) return ASSESSMENT_BASIS.CONFLICTING_EVIDENCE;
  if (
    items.some(
      (item) =>
        item.evidenceClass === EVIDENCE_CLASS.DETERMINATE_POSITIVE ||
        item.evidenceClass === EVIDENCE_CLASS.DETERMINATE_NEGATIVE ||
        item.evidenceClass === EVIDENCE_CLASS.PROBABILISTIC_POSITIVE
    )
  ) {
    return ASSESSMENT_BASIS.POSITIVE_EVIDENCE;
  }
  if (
    items.some(
      (item) => item.evidenceClass === EVIDENCE_CLASS.PROBABILISTIC_NEGATIVE
    )
  ) {
    return ASSESSMENT_BASIS.TESTED_NOT_DETECTED;
  }
  if (
    items.every((item) => item.evidenceClass === EVIDENCE_CLASS.OUT_OF_SCOPE)
  ) {
    return ASSESSMENT_BASIS.OUT_OF_SCOPE;
  }
  return ASSESSMENT_BASIS.INSUFFICIENT_EVIDENCE;
}

function explanationFor(claim, status, basis) {
  if (basis === ASSESSMENT_BASIS.ALL_EVIDENCE_EXCLUDED) {
    return 'Evidence was returned for this claim but none of it was bound to this observation or still fresh.';
  }
  if (basis === ASSESSMENT_BASIS.TESTED_NOT_DETECTED) {
    return 'The tested signals were not detected. This does not establish authenticity, natural origin, or identity.';
  }
  if (claim === CLAIMS.CONTENT_IDENTITY && status === ASSESSMENT_STATUS.SUPPORTED) {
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

async function evaluate({ evidence, observation, now = Date.now() }) {
  const { usable, excluded } = partitionEvidence(evidence, observation, now);

  return CLAIM_ORDER.map((claim) => {
    const claimEvidence = usable.filter((item) => item.claim === claim);
    const claimExclusions = excluded.filter((item) => item.claim === claim);

    if (claimEvidence.length === 0) {
      const basis =
        claimExclusions.length > 0
          ? ASSESSMENT_BASIS.ALL_EVIDENCE_EXCLUDED
          : ASSESSMENT_BASIS.NO_EVIDENCE;
      return createAssessment({
        claim,
        status: ASSESSMENT_STATUS.UNRESOLVED,
        explanation:
          basis === ASSESSMENT_BASIS.ALL_EVIDENCE_EXCLUDED
            ? explanationFor(claim, ASSESSMENT_STATUS.UNRESOLVED, basis)
            : 'No evidence provider returned a result for this claim.',
        basis,
        excludedEvidence: claimExclusions,
      });
    }

    const contradictions = contradictionsFor(claimEvidence);
    const status = statusForEvidence(claimEvidence);
    const basis = basisFor(claimEvidence, contradictions);

    return createAssessment({
      claim,
      status,
      explanation: explanationFor(claim, status, basis),
      evidenceIds: claimEvidence.map((item) => item.evidenceId),
      assuranceLevel: highestAssurance(claimEvidence),
      basis,
      contradictions,
      excludedEvidence: claimExclusions,
      independentSourceCount: independentSourceCount(claimEvidence),
    });
  });
}

module.exports = { evaluate };
