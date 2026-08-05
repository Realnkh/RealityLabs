const { CLAIMS, createEvidence } = require('../../../contracts');
const {
  FACIAL_MAPPING_STATUS,
  normalizeFacialMappingModelResult,
} = require('./model-result');

const RESULT_FRESHNESS_MS = 10_000;

const BASE_LIMITATIONS = Object.freeze([
  'Natural expression, pose, occlusion, motion blur, compression, and screen recapture can disturb facial landmarks.',
  'A well-generated face can preserve consistent facial geometry and evade this check.',
  'No detected mapping anomaly establishes natural origin, identity, or liveness.',
  'This provider evaluates aggregate geometry consistency and must not retain raw facial landmarks or biometric templates.',
]);

function classificationFor(status) {
  if (status === FACIAL_MAPPING_STATUS.ANOMALY_DETECTED) {
    return {
      result: 'possible_facial_mapping_inconsistency',
      evidenceClass: 'probabilistic_positive',
    };
  }
  if (status === FACIAL_MAPPING_STATUS.NO_ANOMALY_DETECTED) {
    return {
      result: 'no_facial_mapping_inconsistency_detected',
      evidenceClass: 'probabilistic_negative',
    };
  }
  if (status === FACIAL_MAPPING_STATUS.OUT_OF_SCOPE) {
    return {
      result: 'facial_mapping_analysis_out_of_scope',
      evidenceClass: 'out_of_scope',
    };
  }
  return {
    result: 'insufficient_facial_mapping_evidence',
    evidenceClass: 'insufficient',
  };
}

function insufficientEvidence({
  observation,
  analysis,
  result,
  limitation,
  providerStatus,
}) {
  return createEvidence({
    observationId: observation.observationId,
    layer: '6B',
    claim: CLAIMS.MANIPULATION,
    method: 'facial_mapping_consistency_model',
    result,
    evidenceClass: 'insufficient',
    confidence: null,
    scope:
      analysis?.testedScope ||
      'Visible faces in the current rendered screen observation',
    timestamp: analysis?.sampledAt || observation.observedAt,
    limitations: [...BASE_LIMITATIONS, limitation],
    verifierVersion: analysis?.model?.version || '0.1.0',
    details: {
      modelName: analysis?.model?.name || null,
      providerStatus,
    },
  });
}

async function evaluate({ observation, normalized }) {
  const analysis = normalizeFacialMappingModelResult(
    normalized?.facialMappingAnalysis
  );

  if (!analysis) {
    return insufficientEvidence({
      observation,
      analysis: null,
      result: 'facial_mapping_model_not_connected',
      limitation:
        'No facial-mapping consistency model result was provided for this observation.',
      providerStatus: 'not_connected',
    });
  }

  const bindingValid =
    analysis.observationId === observation.observationId &&
    analysis.frameFingerprint === observation.fingerprint;

  if (!bindingValid) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'facial_mapping_analysis_binding_failed',
      limitation:
        'The model result was not bound to the current observation and frame fingerprint.',
      providerStatus: 'binding_failed',
    });
  }

  const resultAgeMs = analysis.sampledAt
    ? Math.abs(observation.observedAt - analysis.sampledAt)
    : Number.POSITIVE_INFINITY;
  if (resultAgeMs > RESULT_FRESHNESS_MS) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'facial_mapping_analysis_stale',
      limitation:
        'The facial-mapping result is outside the allowed freshness window.',
      providerStatus: 'stale',
    });
  }

  const statusNeedsConfidence = [
    FACIAL_MAPPING_STATUS.ANOMALY_DETECTED,
    FACIAL_MAPPING_STATUS.NO_ANOMALY_DETECTED,
  ].includes(analysis.status);
  if (statusNeedsConfidence && analysis.confidence === null) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'facial_mapping_analysis_invalid',
      limitation:
        'The applicable model result did not include a finite confidence value.',
      providerStatus: 'invalid_result',
    });
  }

  const classification = classificationFor(analysis.status);
  return createEvidence({
    observationId: observation.observationId,
    layer: '6B',
    claim: CLAIMS.MANIPULATION,
    method: 'facial_mapping_consistency_model',
    result: classification.result,
    evidenceClass: classification.evidenceClass,
    confidence: analysis.confidence,
    scope: analysis.testedScope,
    source: 'local_model',
    timestamp: analysis.sampledAt,
    freshnessMs: RESULT_FRESHNESS_MS,
    independenceGroup: `facial_mapping_consistency:${analysis.model.name}`,
    limitations: [...BASE_LIMITATIONS, ...analysis.limitations],
    verifierVersion: analysis.model.version,
    details: {
      modelName: analysis.model.name,
      sequenceFingerprint: analysis.sequenceFingerprint || null,
      findings: analysis.findings,
      faces: analysis.faces,
      temporalWindow: analysis.temporalWindow,
      metrics: analysis.metrics,
      rawLandmarksRetained: false,
      identityInferencePerformed: false,
    },
  });
}

module.exports = { evaluate };
