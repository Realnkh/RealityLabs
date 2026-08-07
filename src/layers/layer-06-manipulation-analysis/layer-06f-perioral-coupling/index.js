const { CLAIMS, createEvidence } = require('../../../contracts');
const {
  PERIORAL_COUPLING_STATUS,
  normalizePerioralCouplingResult,
} = require('./model-result');
const { measureCoupling } = require('./coupling');

const RESULT_FRESHNESS_MS = 10_000;

// Provisional and uncalibrated. No fixture corpus of authentic expressive
// speech has been measured, so these are reasoned starting points, not
// validated operating points. Every emitted record says so.
const THRESHOLDS = Object.freeze({
  // Corner elevation must vary by at least this fraction of interocular
  // distance before zygomaticus is doing anything worth checking. Below it the
  // subject is talking with a still face, and there is no coupling to test.
  minCornerExcursion: 0.02,
  // Below this the cheek is effectively frozen.
  frozenCheekVariability: 0.004,
  // Genuine coupling is strong. Real faces measured on this scale should sit
  // well above it; this is the line under which agreement is treated as absent.
  minZygomaticCorrelation: 0.35,
  // One muscle drives both, so agreement should peak at zero lag.
  maxPlausibleLagFrames: 2,
  minFrames: 24,
});

const BASE_LIMITATIONS = Object.freeze([
  'Mouth opening is jaw-driven and is not expected to move the cheeks; only corner elevation is tested.',
  'Restrained, tired, paralysed, or post-surgical faces can genuinely show reduced cheek coupling.',
  'Botulinum toxin, dermal fillers, and facial nerve conditions alter this coupling in authentic subjects.',
  'Beauty filters reshape the same geometry this provider measures.',
  'Decoupling indicates region-limited editing, not synthesis; a real face recorded and re-edited can show it.',
  'Coupling within normal range does not establish natural origin, identity, or liveness.',
  'Thresholds are uncalibrated placeholders; no authentic expression corpus has been measured.',
]);

function classificationFor(status) {
  if (status === PERIORAL_COUPLING_STATUS.DECOUPLING_DETECTED) {
    return {
      result: 'possible_perioral_decoupling',
      evidenceClass: 'probabilistic_positive',
    };
  }
  if (status === PERIORAL_COUPLING_STATUS.NO_DECOUPLING_DETECTED) {
    return {
      result: 'no_perioral_decoupling_detected',
      evidenceClass: 'probabilistic_negative',
    };
  }
  if (status === PERIORAL_COUPLING_STATUS.OUT_OF_SCOPE) {
    return {
      result: 'perioral_coupling_analysis_out_of_scope',
      evidenceClass: 'out_of_scope',
    };
  }
  return {
    result: 'insufficient_perioral_coupling_evidence',
    evidenceClass: 'insufficient',
  };
}

function insufficientEvidence({
  observation,
  analysis,
  result,
  limitation,
  providerStatus,
  details = {},
}) {
  return createEvidence({
    observationId: observation.observationId,
    layer: '6F',
    claim: CLAIMS.MANIPULATION,
    method: 'perioral_coupling_model',
    result,
    evidenceClass: 'insufficient',
    confidence: null,
    scope:
      analysis?.testedScope ||
      'Primary face track in the current rendered screen observation',
    timestamp: analysis?.sampledAt || observation.observedAt,
    limitations: [...BASE_LIMITATIONS, limitation],
    verifierVersion: analysis?.model?.version || '0.1.0',
    details: {
      modelName: analysis?.model?.name || null,
      providerStatus,
      rawLandmarksRetained: false,
      identityInferencePerformed: false,
      ...details,
    },
  });
}

// Recomputes the coupling from the supplied series when they are present.
// The worker may report its own metrics, but a provider that trusts a model's
// self-assessment cannot detect a broken or hostile worker, so the series are
// the authority whenever they exist.
function derivedMetrics(analysis) {
  const { cornerElevation, cheekElevation, nasolabialDepth, mouthOpening } =
    analysis.series;
  if (!cornerElevation || !cheekElevation) return null;
  if (cornerElevation.length !== cheekElevation.length) return null;
  if (nasolabialDepth && nasolabialDepth.length !== cornerElevation.length) {
    return null;
  }
  if (mouthOpening && mouthOpening.length !== cornerElevation.length) {
    return null;
  }

  return measureCoupling({
    cornerElevation,
    cheekElevation,
    nasolabialDepth,
    mouthOpening,
  });
}

async function evaluate({ observation, normalized, processingEnvelope }) {
  const analysis = normalizePerioralCouplingResult(
    normalized?.perioralCouplingAnalysis
  );

  if (!analysis) {
    return insufficientEvidence({
      observation,
      analysis: null,
      result: 'perioral_coupling_model_not_connected',
      limitation:
        'No perioral-coupling model result was provided for this observation.',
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
      result: 'perioral_coupling_analysis_binding_failed',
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
      result: 'perioral_coupling_analysis_stale',
      limitation:
        'The perioral-coupling result is outside the allowed freshness window.',
      providerStatus: 'stale',
    });
  }

  const statusNeedsConfidence = [
    PERIORAL_COUPLING_STATUS.DECOUPLING_DETECTED,
    PERIORAL_COUPLING_STATUS.NO_DECOUPLING_DETECTED,
  ].includes(analysis.status);
  if (statusNeedsConfidence && analysis.confidence === null) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'perioral_coupling_analysis_invalid',
      limitation:
        'The applicable model result did not include a finite confidence value.',
      providerStatus: 'invalid_result',
    });
  }

  // Beauty filters reshape cheeks and mouth corners directly, which is the
  // exact geometry this coupling is measured from. Read before classifying, so
  // it applies to positive and negative results alike.
  if (processingEnvelope && !processingEnvelope.evaluable && statusNeedsConfidence) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'perioral_coupling_analysis_out_of_processing_envelope',
      limitation: processingEnvelope.reason,
      providerStatus: 'out_of_processing_envelope',
      details: {
        blockingSignatures: processingEnvelope.blockingSignatures,
        note: 'The coupling test was not evaluated; this is not a negative result.',
      },
    });
  }

  const measured = derivedMetrics(analysis);

  // Without series the provider cannot verify the worker's claim, so it
  // declines rather than forwarding an unverifiable verdict.
  if (statusNeedsConfidence && !measured) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'perioral_coupling_analysis_invalid',
      limitation:
        'The model reported a coupling verdict without the displacement series needed to verify it.',
      providerStatus: 'unverifiable_result',
    });
  }

  if (measured) {
    if (measured.frameCount < THRESHOLDS.minFrames) {
      return insufficientEvidence({
        observation,
        analysis,
        result: 'insufficient_perioral_coupling_evidence',
        limitation: `Only ${measured.frameCount} frames were tracked; coupling needs at least ${THRESHOLDS.minFrames}.`,
        providerStatus: 'too_few_frames',
        details: { metrics: measured },
      });
    }

    // The single most important abstain in this layer. A subject speaking with
    // a still, unsmiling face produces no zygomaticus activity, so there is no
    // coupling to test and a still cheek means nothing. Treating that as
    // evidence would flag calm speech as manipulation.
    if (measured.cornerExcursion < THRESHOLDS.minCornerExcursion) {
      return insufficientEvidence({
        observation,
        analysis,
        result: 'insufficient_perioral_coupling_evidence',
        limitation:
          'The mouth corners barely moved, so no zygomaticus activity was available to test. A still cheek is expected here and is not evidence.',
        providerStatus: 'no_corner_excursion',
        details: { metrics: measured },
      });
    }
  }

  const classification = classificationFor(analysis.status);
  return createEvidence({
    observationId: observation.observationId,
    layer: '6F',
    claim: CLAIMS.MANIPULATION,
    method: 'perioral_coupling_model',
    result: classification.result,
    evidenceClass: classification.evidenceClass,
    confidence: analysis.confidence,
    scope: analysis.testedScope,
    source: 'local_model',
    timestamp: analysis.sampledAt,
    freshnessMs: RESULT_FRESHNESS_MS,
    independenceGroup: `perioral_coupling:${analysis.model.name}`,
    limitations: [...BASE_LIMITATIONS, ...analysis.limitations],
    verifierVersion: analysis.model.version,
    details: {
      modelName: analysis.model.name,
      sequenceFingerprint: analysis.sequenceFingerprint || null,
      findings: analysis.findings,
      temporalWindow: analysis.temporalWindow,
      // Provider-derived where series were supplied, model-reported otherwise.
      metrics: measured ?? analysis.metrics,
      metricsSource: measured ? 'provider_derived' : 'model_reported',
      thresholdsCalibrated: false,
      rawLandmarksRetained: false,
      identityInferencePerformed: false,
      processingEnvelopeStatus: processingEnvelope?.profileStatus || 'not_checked',
    },
  });
}

module.exports = { evaluate, RESULT_FRESHNESS_MS, THRESHOLDS };
