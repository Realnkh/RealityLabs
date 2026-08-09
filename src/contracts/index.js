const { randomUUID } = require('node:crypto');

const CLAIMS = Object.freeze({
  CONTENT_IDENTITY: 'content_identity',
  INTEGRITY: 'integrity',
  PROVENANCE: 'provenance',
  SOURCE_IDENTITY: 'source_identity',
  MANIPULATION: 'manipulation',
  CONTEXT: 'context',
  LIVE_PRESENCE: 'live_presence',
  INTENT_CONSENT: 'intent_consent',
});

const ASSESSMENT_STATUS = Object.freeze({
  SUPPORTED: 'supported',
  DISPUTED: 'disputed',
  SUSPICIOUS: 'suspicious',
  UNRESOLVED: 'unresolved',
  NOT_APPLICABLE: 'not_applicable',
});

// Attributes a record to one bound point of interest.
//
// A model result is produced in the renderer in the same pass that discovers the
// regions, before Layer 1 has minted anything, so it can only name its own
// `clientDetectionId`. That claim is resolved here against the regions Layer 1
// actually bound, and the authoritative child observation id is what lands on
// the evidence. A renderer therefore cannot attribute a result to a region that
// was never bound, and never invents an authoritative id.
function resolvePointOfInterestId(observation, claimedDetectionId) {
  if (typeof claimedDetectionId !== 'string' || claimedDetectionId.length === 0) {
    return null;
  }
  const bound = (observation?.pointsOfInterest || []).find(
    (point) => point.clientDetectionId === claimedDetectionId
  );
  return bound ? bound.observationId : null;
}

function createEvidence({
  observationId,
  pointOfInterestId = null,
  layer,
  claim,
  method,
  result,
  evidenceClass = 'insufficient',
  confidence = null,
  assuranceLevel = 'A0',
  scope,
  source = 'local',
  timestamp = Date.now(),
  freshnessMs = 0,
  independenceGroup = method,
  limitations = [],
  verifierVersion = '0.1.0',
  details = {},
}) {
  return {
    evidenceId: randomUUID(),
    observationId,
    pointOfInterestId,
    layer,
    claim,
    method,
    result,
    evidenceClass,
    confidence,
    assuranceLevel,
    scope,
    source,
    timestamp,
    freshnessMs,
    independenceGroup,
    limitations,
    verifierVersion,
    details,
  };
}

// An assessment carries the derivation, not just the outcome. `decidingEvidenceIds`
// names the records that actually moved the claim, and `decisionRule` names the
// rule that fired. When a claim is unresolved nothing moved it, so the deciding
// list is empty — the absence of evidence is the reason, and the interface must
// be able to say that rather than pointing at an arbitrary record.
function createAssessment({
  claim,
  status,
  explanation,
  evidenceIds = [],
  decidingEvidenceIds = [],
  decisionRule = null,
  evidenceClassCounts = {},
  assuranceLevel = 'A0',
}) {
  return {
    claim,
    status,
    explanation,
    evidenceIds,
    decidingEvidenceIds,
    decisionRule,
    evidenceClassCounts,
    assuranceLevel,
  };
}

module.exports = {
  ASSESSMENT_STATUS,
  CLAIMS,
  createAssessment,
  createEvidence,
  resolvePointOfInterestId,
};

