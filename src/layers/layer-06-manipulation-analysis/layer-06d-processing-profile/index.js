const {
  CLAIMS,
  createEvidence,
  resolvePointOfInterestId,
} = require('../../../contracts');
const {
  PROCESSING_PROFILE_STATUS,
  PROFILE_FRESHNESS_MS,
  normalizeProcessingProfileResult,
} = require('./model-result');

const BASE_LIMITATIONS = Object.freeze([
  'A detected processing signature is not evidence of deception; ordinary camera pipelines, editing, and creative filters produce the same signatures.',
  'Uniform global processing is not evidence of authenticity and does not resolve whether the underlying content was generated or edited.',
  'This provider samples rendered screen pixels, so display scaling, colour management, and night-shift processing are present in every observation.',
  'Localized processing differences can result from legitimate compositing such as stickers, captions, or picture-in-picture.',
  'This provider does not inspect provenance metadata, EXIF, editor labels, or watermarks; those signals belong to Layer 3.',
]);

const UNSEPARABLE_DISPLAY_PATH_LIMITATION =
  'Content-path processing could not be separated from the display path, so the reported signatures include processing the operating system applied after the content was produced.';

function classificationFor(status) {
  if (status === PROCESSING_PROFILE_STATUS.LOCALIZED_PROCESSING_DETECTED) {
    return {
      result: 'localized_processing_inconsistency_detected',
      evidenceClass: 'probabilistic_positive',
    };
  }
  if (status === PROCESSING_PROFILE_STATUS.UNIFORM_PROCESSING_DETECTED) {
    return {
      result: 'uniform_global_processing_detected',
      evidenceClass: 'probabilistic_negative',
    };
  }
  if (
    status === PROCESSING_PROFILE_STATUS.NO_PROCESSING_SIGNATURE_DETECTED
  ) {
    return {
      result: 'no_processing_signature_detected',
      evidenceClass: 'probabilistic_negative',
    };
  }
  if (status === PROCESSING_PROFILE_STATUS.OUT_OF_SCOPE) {
    return {
      result: 'processing_profile_out_of_scope',
      evidenceClass: 'out_of_scope',
    };
  }
  return {
    result: 'insufficient_processing_profile_evidence',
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
    layer: '6D',
    claim: CLAIMS.MANIPULATION,
    method: 'processing_profile_analyzer',
    result,
    evidenceClass: 'insufficient',
    confidence: null,
    scope: analysis?.testedScope || 'Current rendered screen frame',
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
  const analysis = normalizeProcessingProfileResult(
    normalized?.processingProfileAnalysis
  );

  if (!analysis) {
    return insufficientEvidence({
      observation,
      analysis: null,
      result: 'processing_profile_analyzer_not_connected',
      limitation:
        'No processing-profile result was provided for this observation.',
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
      result: 'processing_profile_binding_failed',
      limitation:
        'The analyzer result was not bound to the current observation and frame fingerprint.',
      providerStatus: 'binding_failed',
    });
  }

  const resultAgeMs = analysis.sampledAt
    ? Math.abs(observation.observedAt - analysis.sampledAt)
    : Number.POSITIVE_INFINITY;
  if (resultAgeMs > PROFILE_FRESHNESS_MS) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'processing_profile_stale',
      limitation:
        'The processing-profile result is outside the allowed freshness window.',
      providerStatus: 'stale',
    });
  }

  const statusNeedsConfidence = [
    PROCESSING_PROFILE_STATUS.LOCALIZED_PROCESSING_DETECTED,
    PROCESSING_PROFILE_STATUS.UNIFORM_PROCESSING_DETECTED,
    PROCESSING_PROFILE_STATUS.NO_PROCESSING_SIGNATURE_DETECTED,
  ].includes(analysis.status);
  if (statusNeedsConfidence && analysis.confidence === null) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'processing_profile_invalid',
      limitation:
        'The applicable analyzer result did not include a finite confidence value.',
      providerStatus: 'invalid_result',
    });
  }

  const classification = classificationFor(analysis.status);
  const displayPathLimitations = analysis.metrics.displayPathBaselineSeparable
    ? []
    : [UNSEPARABLE_DISPLAY_PATH_LIMITATION];

  return createEvidence({
    observationId: observation.observationId,
    layer: '6D',
    claim: CLAIMS.MANIPULATION,
    method: 'processing_profile_analyzer',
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
    freshnessMs: PROFILE_FRESHNESS_MS,
    independenceGroup: `processing_profile:${analysis.model.name}`,
    limitations: [
      ...BASE_LIMITATIONS,
      ...displayPathLimitations,
      ...analysis.limitations,
    ],
    verifierVersion: analysis.model.version,
    details: {
      modelName: analysis.model.name,
      calibrationVersion: analysis.model.calibrationVersion,
      signatures: analysis.signatures,
      metrics: analysis.metrics,
      explicitProvenanceSignalsAccepted: false,
      rawPixelsRetained: false,
    },
  });
}

module.exports = { evaluate };
