const {
  CLAIMS,
  createEvidence,
  resolvePointOfInterestId,
} = require('../../../contracts');
const {
  SYNTHETIC_MEDIA_STATUS,
  normalizeSyntheticMediaModelResult,
} = require('./model-result');

const RESULT_FRESHNESS_MS = 10_000;

const BASE_LIMITATIONS = Object.freeze([
  'Synthetic-media detectors can learn generator, dataset, watermark, or compression shortcuts that do not generalize.',
  'Ordinary editing, filters, CGI, screenshots, and screen recapture can resemble learned synthetic-media artifacts.',
  'New or well-laundered generation methods can evade this detector.',
  'Absence of a detected synthetic signal does not establish natural origin or authenticity.',
  'This provider does not inspect provenance metadata or watermarks; those signals belong to Layer 3.',
]);

function classificationFor(status) {
  if (status === SYNTHETIC_MEDIA_STATUS.SYNTHETIC_SIGNAL_DETECTED) {
    return {
      result: 'possible_synthetic_media_detected',
      evidenceClass: 'probabilistic_positive',
    };
  }
  if (status === SYNTHETIC_MEDIA_STATUS.NO_SYNTHETIC_SIGNAL_DETECTED) {
    return {
      result: 'no_synthetic_media_signal_detected',
      evidenceClass: 'probabilistic_negative',
    };
  }
  if (status === SYNTHETIC_MEDIA_STATUS.OUT_OF_SCOPE) {
    return {
      result: 'synthetic_media_analysis_out_of_scope',
      evidenceClass: 'out_of_scope',
    };
  }
  return {
    result: 'insufficient_synthetic_media_evidence',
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
    layer: '6C',
    claim: CLAIMS.MANIPULATION,
    method: 'synthetic_media_detection_model',
    result,
    evidenceClass: 'insufficient',
    confidence: null,
    scope:
      analysis?.testedScope ||
      'Current rendered screen frame',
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
  const analysis = normalizeSyntheticMediaModelResult(
    normalized?.syntheticMediaAnalysis
  );

  if (!analysis) {
    return insufficientEvidence({
      observation,
      analysis: null,
      result: 'synthetic_media_model_not_connected',
      limitation:
        'No synthetic-media detection model result was provided for this observation.',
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
      result: 'synthetic_media_analysis_binding_failed',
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
      result: 'synthetic_media_analysis_stale',
      limitation:
        'The synthetic-media result is outside the allowed freshness window.',
      providerStatus: 'stale',
    });
  }

  const statusNeedsConfidence = [
    SYNTHETIC_MEDIA_STATUS.SYNTHETIC_SIGNAL_DETECTED,
    SYNTHETIC_MEDIA_STATUS.NO_SYNTHETIC_SIGNAL_DETECTED,
  ].includes(analysis.status);
  if (statusNeedsConfidence && analysis.confidence === null) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'synthetic_media_analysis_invalid',
      limitation:
        'The applicable model result did not include a finite confidence value.',
      providerStatus: 'invalid_result',
    });
  }

  const classification = classificationFor(analysis.status);
  return createEvidence({
    observationId: observation.observationId,
    layer: '6C',
    claim: CLAIMS.MANIPULATION,
    method: 'synthetic_media_detection_model',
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
    independenceGroup:
      `synthetic_media_detection:${analysis.model.trainingDatasetVersion}`,
    limitations: [...BASE_LIMITATIONS, ...analysis.limitations],
    verifierVersion: analysis.model.version,
    details: {
      modelName: analysis.model.name,
      trainingDatasetVersion: analysis.model.trainingDatasetVersion,
      calibrationVersion: analysis.model.calibrationVersion,
      contentType: analysis.contentType,
      testedManipulationTypes: analysis.testedManipulationTypes,
      findings: analysis.findings,
      metrics: analysis.metrics,
      explicitProvenanceSignalsAccepted: false,
      rawPixelsRetained: false,
    },
  });
}

module.exports = { evaluate };
