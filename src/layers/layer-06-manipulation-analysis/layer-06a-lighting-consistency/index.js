const {
  CLAIMS,
  createEvidence,
  resolvePointOfInterestId,
} = require('../../../contracts');
const {
  LIGHTING_ANALYSIS_STATUS,
  normalizeLightingModelResult,
} = require('./model-result');

const RESULT_FRESHNESS_MS = 10_000;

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

function insufficientEvidence({
  observation,
  analysis,
  result,
  limitation,
  providerStatus,
}) {
  return createEvidence({
    observationId: observation.observationId,
    layer: '6A',
    claim: CLAIMS.MANIPULATION,
    method: 'lighting_consistency_model',
    result,
    evidenceClass: 'insufficient',
    confidence: null,
    scope: analysis?.testedScope || 'Current rendered screen frame',
    timestamp: analysis?.sampledAt || observation.observedAt,
    limitations: [...BASE_LIMITATIONS, limitation],
    verifierVersion: analysis?.model?.version,
    details: {
      modelName: analysis?.model?.name || null,
      providerStatus,
    },
  });
}

async function evaluate({ observation, normalized, processingEnvelope }) {
  const analysis = normalizeLightingModelResult(
    normalized?.lightingConsistencyAnalysis
  );

  if (!analysis) {
    return insufficientEvidence({
      observation,
      analysis: null,
      result: 'lighting_model_not_connected',
      limitation:
        'No lighting-consistency model result was provided for this observation.',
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
      result: 'lighting_analysis_binding_failed',
      limitation:
        'The model result was not bound to the current observation and frame fingerprint.',
      providerStatus: 'binding_failed',
    });
  }

  // A result with no sample time is treated as infinitely old rather than
  // inheriting the observation's timestamp. Layer 10 admits evidence on
  // `timestamp + freshnessMs`, so borrowing the observation time here would
  // manufacture freshness the model never claimed and let an undated result
  // reach fusion as a verdict.
  const resultAgeMs = analysis.sampledAt
    ? Math.abs(observation.observedAt - analysis.sampledAt)
    : Number.POSITIVE_INFINITY;
  if (resultAgeMs > RESULT_FRESHNESS_MS) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'lighting_analysis_stale',
      limitation:
        'The lighting-consistency result is outside the allowed freshness window.',
      providerStatus: 'stale',
    });
  }

  const statusNeedsConfidence = [
    LIGHTING_ANALYSIS_STATUS.ANOMALY_DETECTED,
    LIGHTING_ANALYSIS_STATUS.NO_ANOMALY_DETECTED,
  ].includes(analysis.status);
  if (statusNeedsConfidence && analysis.confidence === null) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'lighting_analysis_invalid',
      limitation:
        'The applicable model result did not include a finite confidence value.',
      providerStatus: 'invalid_result',
    });
  }

  // Layer 6 derives the envelope from the processing profile alone. It is read
  // before the model status is classified and applies to positive and negative
  // results alike, so it narrows scope rather than explaining a finding away.
  if (
    processingEnvelope &&
    !processingEnvelope.evaluable &&
    statusNeedsConfidence
  ) {
    return createEvidence({
      observationId: observation.observationId,
      layer: '6A',
      claim: CLAIMS.MANIPULATION,
      method: 'lighting_consistency_model',
      result: 'lighting_analysis_out_of_processing_envelope',
      evidenceClass: 'insufficient',
      confidence: null,
      scope: analysis.testedScope,
      timestamp: analysis.sampledAt || observation.observedAt,
      limitations: [
        ...BASE_LIMITATIONS,
        processingEnvelope.reason,
        'The lighting test was not evaluated on this observation; this is not a negative result.',
        'Envelope thresholds are uncalibrated placeholders.',
      ],
      verifierVersion: analysis.model.version,
      details: {
        modelName: analysis.model.name,
        providerStatus: 'out_of_processing_envelope',
        blockingSignatures: processingEnvelope.blockingSignatures,
      },
    });
  }

  // Layer 6 derives the envelope from the processing profile alone. It is read
  // before the model status is classified and applies to positive and negative
  // results alike, so it narrows scope rather than explaining a finding away.
  const statusIsApplicable = [
    LIGHTING_ANALYSIS_STATUS.ANOMALY_DETECTED,
    LIGHTING_ANALYSIS_STATUS.NO_ANOMALY_DETECTED,
  ].includes(analysis.status);

  if (processingEnvelope && !processingEnvelope.evaluable && statusIsApplicable) {
    return createEvidence({
      observationId: observation.observationId,
      layer: '6A',
      claim: CLAIMS.MANIPULATION,
      method: 'lighting_consistency_model',
      result: 'lighting_analysis_out_of_processing_envelope',
      evidenceClass: 'insufficient',
      confidence: null,
      scope: analysis.testedScope,
      timestamp: analysis.sampledAt || observation.observedAt,
      limitations: [
        ...BASE_LIMITATIONS,
        processingEnvelope.reason,
        'The lighting test was not evaluated on this observation; this is not a negative result.',
        'Envelope thresholds are uncalibrated placeholders.',
      ],
      verifierVersion: analysis.model.version,
      details: {
        modelName: analysis.model.name,
        providerStatus: 'out_of_processing_envelope',
        blockingSignatures: processingEnvelope.blockingSignatures,
      },
    });
  }

  const classification = classificationFor(analysis.status);
  return createEvidence({
    observationId: observation.observationId,
    layer: '6A',
    claim: CLAIMS.MANIPULATION,
    method: 'lighting_consistency_model',
    // Attributed only after binding passed; a claimed region on a rejected
    // result is not trusted.
    pointOfInterestId: resolvePointOfInterestId(
      observation,
      analysis.testedPointOfInterestId
    ),
    result: classification.result,
    evidenceClass: classification.evidenceClass,
    confidence: analysis.confidence,
    scope: analysis.testedScope,
    source: 'local_model',
    timestamp: analysis.sampledAt,
    freshnessMs: RESULT_FRESHNESS_MS,
    independenceGroup: `lighting_consistency:${analysis.model.name}`,
    limitations: [...BASE_LIMITATIONS, ...analysis.limitations],
    verifierVersion: analysis.model.version,
    details: {
      modelName: analysis.model.name,
      findings: analysis.findings,
      metrics: analysis.metrics,
      rawPixelsRetained: false,
      processingEnvelopeStatus:
        processingEnvelope?.profileStatus || 'not_checked',
    },
  });
}

module.exports = { evaluate, RESULT_FRESHNESS_MS };
