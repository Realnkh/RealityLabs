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

const EVIDENCE_CLASS = Object.freeze({
  DETERMINATE_POSITIVE: 'determinate_positive',
  DETERMINATE_NEGATIVE: 'determinate_negative',
  PROBABILISTIC_POSITIVE: 'probabilistic_positive',
  PROBABILISTIC_NEGATIVE: 'probabilistic_negative',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

// Why an assessment landed where it did. `status` uses the spec's verdict
// vocabulary, which has no term for "tested and not found" — that collapses
// into `unresolved`. ASSESSMENT_BASIS keeps the distinction the pipeline
// depends on: absent evidence and a negative test result are not the same
// state, and a negative result must never be promoted into support.
const ASSESSMENT_BASIS = Object.freeze({
  NO_EVIDENCE: 'no_evidence',
  ALL_EVIDENCE_EXCLUDED: 'all_evidence_excluded',
  INSUFFICIENT_EVIDENCE: 'insufficient_evidence',
  TESTED_NOT_DETECTED: 'tested_not_detected',
  POSITIVE_EVIDENCE: 'positive_evidence',
  CONFLICTING_EVIDENCE: 'conflicting_evidence',
  OUT_OF_SCOPE: 'out_of_scope',
});

// Why a record was withheld from fusion. Exclusions are recorded rather than
// dropped so a reviewer can see what was not counted, and why.
//
// INCOHERENT_CONFIDENCE covers a probabilistic record carrying no finite
// confidence. Status is existence-based, so such a record would otherwise push
// a claim to a verdict while saying nothing about how sure the model was.
// Providers reject this themselves; fusion re-checks at the boundary because a
// provider may be new, third-party, or wrong.
const EXCLUSION_REASON = Object.freeze({
  OBSERVATION_BINDING_MISMATCH: 'observation_binding_mismatch',
  EXPIRED: 'expired',
  INCOHERENT_CONFIDENCE: 'incoherent_confidence',
});

function createAssessment({
  claim,
  status,
  explanation,
  evidenceIds = [],
  assuranceLevel = 'A0',
  basis = null,
  contradictions = [],
  excludedEvidence = [],
  independentSourceCount = 0,
}) {
  return {
    claim,
    status,
    explanation,
    evidenceIds,
    assuranceLevel,
    basis,
    contradictions,
    excludedEvidence,
    independentSourceCount,
  };
}

module.exports = {
  ASSESSMENT_BASIS,
  ASSESSMENT_STATUS,
  CLAIMS,
  EVIDENCE_CLASS,
  EXCLUSION_REASON,
  createAssessment,
  createEvidence,
  resolvePointOfInterestId,
};

