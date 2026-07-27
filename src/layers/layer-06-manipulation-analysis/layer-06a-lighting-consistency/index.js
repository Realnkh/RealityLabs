const { CLAIMS, createEvidence } = require('../../../contracts');
const {
  LIGHTING_ANALYSIS_STATUS,
  normalizeLightingModelResult,
} = require('./model-result');

const BASE_LIMITATIONS = Object.freeze([
  'Multiple real light sources can produce apparently inconsistent illumination.',
  'Compression, filters, exposure changes, and screen recapture can affect lighting estimates.',
  'A lack of detected lighting anomalies does not establish natural origin.',
]);

function classificationFor(status) {
  if (status === LIGHTING_ANALYSIS_STATUS.ANOMALY_DETECTED) {
    return {
      result: 'possible_illumination_inconsistency',
      evidenceClass: 'probabilistic_positive',
    };
  }
  if (status === LIGHTING_ANALYSIS_STATUS.NO_ANOMALY_DETECTED) {
    return {
      result: 'no_illumination_inconsistency_detected',
      evidenceClass: 'probabilistic_negative',
    };
  }
  if (status === LIGHTING_ANALYSIS_STATUS.OUT_OF_SCOPE) {
    return {
      result: 'lighting_analysis_out_of_scope',
      evidenceClass: 'out_of_scope',
    };
  }
  return {
    result: 'insufficient_lighting_evidence',
    evidenceClass: 'insufficient',
  };
}

async function evaluate({ observation, normalized }) {
  const analysis = normalizeLightingModelResult(
    normalized?.lightingConsistencyAnalysis
  );

  if (!analysis) {
    return createEvidence({
      observationId: observation.observationId,
      layer: '6A',
      claim: CLAIMS.MANIPULATION,
      method: 'lighting_consistency_model',
      result: 'lighting_model_not_connected',
      evidenceClass: 'insufficient',
      confidence: null,
      scope: 'Current rendered screen frame',
      limitations: [
        ...BASE_LIMITATIONS,
        'No lighting-consistency model result was provided for this observation.',
      ],
      details: {
        providerStatus: 'not_connected',
      },
    });
  }

  const bindingValid =
    analysis.observationId === observation.observationId &&
    analysis.frameFingerprint === observation.fingerprint;

  if (!bindingValid) {
    return createEvidence({
      observationId: observation.observationId,
      layer: '6A',
      claim: CLAIMS.MANIPULATION,
      method: 'lighting_consistency_model',
      result: 'lighting_analysis_binding_failed',
      evidenceClass: 'insufficient',
      confidence: null,
      scope: analysis.testedScope,
      timestamp: analysis.sampledAt || observation.observedAt,
      limitations: [
        ...BASE_LIMITATIONS,
        'The model result was not bound to the current observation and frame fingerprint.',
      ],
      verifierVersion: analysis.model.version,
      details: {
        modelName: analysis.model.name,
        providerStatus: 'binding_failed',
      },
    });
  }

  const classification = classificationFor(analysis.status);
  return createEvidence({
    observationId: observation.observationId,
    layer: '6A',
    claim: CLAIMS.MANIPULATION,
    method: 'lighting_consistency_model',
    result: classification.result,
    evidenceClass: classification.evidenceClass,
    confidence: analysis.confidence,
    scope: analysis.testedScope,
    source: 'local_model',
    timestamp: analysis.sampledAt || observation.observedAt,
    freshnessMs: 10_000,
    independenceGroup: `lighting_consistency:${analysis.model.name}`,
    limitations: [...BASE_LIMITATIONS, ...analysis.limitations],
    verifierVersion: analysis.model.version,
    details: {
      modelName: analysis.model.name,
      findings: analysis.findings,
      metrics: analysis.metrics,
    },
  });
}

module.exports = { evaluate };
