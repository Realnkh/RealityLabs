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

function createEvidence({
  observationId,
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

function createAssessment({
  claim,
  status,
  explanation,
  evidenceIds = [],
  assuranceLevel = 'A0',
}) {
  return {
    claim,
    status,
    explanation,
    evidenceIds,
    assuranceLevel,
  };
}

module.exports = {
  ASSESSMENT_STATUS,
  CLAIMS,
  createAssessment,
  createEvidence,
};

