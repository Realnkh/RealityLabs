const { CLAIMS, createEvidence } = require('../../../contracts');
const {
  PERIOCULAR_COUPLING_STATUS,
  normalizePeriocularCouplingResult,
} = require('./model-result');
const { measureCoupling } = require('./coupling');
const { framesForMilliseconds } = require('../../../shared/series-statistics');

const RESULT_FRESHNESS_MS = 10_000;

// Provisional and uncalibrated. No corpus of authentic expressive video has
// been measured, so these are reasoned starting points. Every record says so.
const THRESHOLDS = Object.freeze({
  // Brow raise, as a fraction of interocular distance, before frontalis is
  // doing anything worth checking.
  minBrowRaiseExcursion: 0.015,
  // Fraction of frames with the brows actively raised.
  minRaisedFraction: 0.08,
  // Below this the forehead is effectively static.
  staticForeheadVariability: 0.003,
  minFrontalisCorrelation: 0.35,
  // One contraction raises the brows and corrugates the forehead at once.
  maxPlausibleLagMs: 70,
  defaultMaxLagFrames: 2,
  // Both lids are driven by one bilateral command; a few tens of ms is the
  // physiological ceiling.
  maxBlinkOffsetMs: 60,
  defaultMaxBlinkOffsetFrames: 2,
  minFrames: 24,
});

const BASE_LIMITATIONS = Object.freeze([
  'Brow lowering is driven by the depressors and does not corrugate the forehead; only raising is tested.',
  'Botulinum toxin in the forehead is common and abolishes this coupling in authentic subjects.',
  'Brow lifts, deep static wrinkles, a high hairline, fringes, hats, and heavy makeup all alter or hide the measurement.',
  'Facial nerve conditions and unilateral weakness change blink symmetry authentically.',
  'Beauty filters smooth the forehead directly, removing the signal this provider reads.',
  'Decoupling indicates region-limited editing, not synthesis; re-edited real footage can show it.',
  'Coupling within normal range does not establish natural origin, identity, or liveness.',
  'Thresholds are uncalibrated placeholders; no authentic expression corpus has been measured.',
]);

function classificationFor(status) {
  if (status === PERIOCULAR_COUPLING_STATUS.DECOUPLING_DETECTED) {
    return {
      result: 'possible_periocular_decoupling',
      evidenceClass: 'probabilistic_positive',
    };
  }
  if (status === PERIOCULAR_COUPLING_STATUS.NO_DECOUPLING_DETECTED) {
    return {
      result: 'no_periocular_decoupling_detected',
      evidenceClass: 'probabilistic_negative',
    };
  }
  if (status === PERIOCULAR_COUPLING_STATUS.OUT_OF_SCOPE) {
    return {
      result: 'periocular_coupling_analysis_out_of_scope',
      evidenceClass: 'out_of_scope',
    };
  }
  return {
    result: 'insufficient_periocular_coupling_evidence',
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
    layer: '6G',
    claim: CLAIMS.MANIPULATION,
    method: 'periocular_coupling_model',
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
      irisTemplateRetained: false,
      identityInferencePerformed: false,
      ...details,
    },
  });
}

function derivedMetrics(analysis, maxLag) {
  const { browElevation, foreheadFurrow, leftAperture, rightAperture } =
    analysis.series;
  if (!browElevation || !foreheadFurrow) return null;
  // Sample-for-sample comparison requires equal lengths; truncating would
  // silently align the wrong frames.
  if (browElevation.length !== foreheadFurrow.length) return null;

  return measureCoupling({
    browElevation,
    foreheadFurrow,
    leftAperture,
    rightAperture,
    maxLag,
  });
}

// A verdict that its own series contradict cannot be forwarded. Re-deriving
// the metrics and then ignoring a flat disagreement would only be pretending
// to verify.
function contradiction(status, measured, maxLagFrames) {
  if (!measured) return null;

  const correlated =
    Number.isFinite(measured.frontalisCorrelation) &&
    measured.frontalisCorrelation >= THRESHOLDS.minFrontalisCorrelation;
  const onTime =
    Number.isFinite(measured.frontalisBestLag) &&
    Math.abs(measured.frontalisBestLag) <= maxLagFrames;
  const foreheadStatic =
    measured.foreheadVariability < THRESHOLDS.staticForeheadVariability;

  if (status === PERIOCULAR_COUPLING_STATUS.NO_DECOUPLING_DETECTED) {
    if (foreheadStatic) {
      return 'reported intact coupling while the forehead never moved';
    }
    if (!correlated) {
      return `reported intact coupling while frontalis correlation was ${measured.frontalisCorrelation}`;
    }
    if (!onTime) {
      return `reported intact coupling while agreement peaked ${measured.frontalisBestLag} frames off zero`;
    }
  }

  if (status === PERIOCULAR_COUPLING_STATUS.DECOUPLING_DETECTED) {
    if (correlated && onTime && !foreheadStatic) {
      return `reported decoupling while the forehead tracked the brows at ${measured.frontalisCorrelation}`;
    }
  }

  return null;
}

async function evaluate({ observation, normalized, processingEnvelope }) {
  const analysis = normalizePeriocularCouplingResult(
    normalized?.periocularCouplingAnalysis
  );

  if (!analysis) {
    return insufficientEvidence({
      observation,
      analysis: null,
      result: 'periocular_coupling_model_not_connected',
      limitation:
        'No periocular-coupling model result was provided for this observation.',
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
      result: 'periocular_coupling_analysis_binding_failed',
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
      result: 'periocular_coupling_analysis_stale',
      limitation:
        'The periocular-coupling result is outside the allowed freshness window.',
      providerStatus: 'stale',
    });
  }

  const statusNeedsConfidence = [
    PERIOCULAR_COUPLING_STATUS.DECOUPLING_DETECTED,
    PERIOCULAR_COUPLING_STATUS.NO_DECOUPLING_DETECTED,
  ].includes(analysis.status);
  if (statusNeedsConfidence && analysis.confidence === null) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'periocular_coupling_analysis_invalid',
      limitation:
        'The applicable model result did not include a finite confidence value.',
      providerStatus: 'invalid_result',
    });
  }

  // Forehead smoothing is the single most common beauty-filter operation and
  // erases this measurement outright. Read before classifying, so it applies to
  // positive and negative results alike.
  if (processingEnvelope && !processingEnvelope.evaluable && statusNeedsConfidence) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'periocular_coupling_analysis_out_of_processing_envelope',
      limitation: processingEnvelope.reason,
      providerStatus: 'out_of_processing_envelope',
      details: {
        blockingSignatures: processingEnvelope.blockingSignatures,
        note: 'The coupling test was not evaluated; this is not a negative result.',
      },
    });
  }

  const frameRate = analysis.frameRate;
  const maxLagFrames = framesForMilliseconds(
    THRESHOLDS.maxPlausibleLagMs,
    frameRate,
    THRESHOLDS.defaultMaxLagFrames
  );
  const maxBlinkOffsetFrames = framesForMilliseconds(
    THRESHOLDS.maxBlinkOffsetMs,
    frameRate,
    THRESHOLDS.defaultMaxBlinkOffsetFrames
  );

  const measured = derivedMetrics(analysis, maxLagFrames);

  if (statusNeedsConfidence && !measured) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'periocular_coupling_analysis_invalid',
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
        result: 'insufficient_periocular_coupling_evidence',
        limitation: `Only ${measured.frameCount} frames were tracked; coupling needs at least ${THRESHOLDS.minFrames}.`,
        providerStatus: 'too_few_frames',
        details: { metrics: measured },
      });
    }

    // The most important abstain in this layer. A face at rest, or one that
    // only frowns, produces no frontalis activity. The depressors lower the
    // brows without corrugating the forehead, so a smooth forehead is expected
    // and is not evidence. Flagging it would catch ordinary concentration.
    if (
      measured.browRaiseExcursion < THRESHOLDS.minBrowRaiseExcursion ||
      measured.raisedFraction < THRESHOLDS.minRaisedFraction
    ) {
      return insufficientEvidence({
        observation,
        analysis,
        result: 'insufficient_periocular_coupling_evidence',
        limitation:
          'The brows were not raised enough to engage frontalis, so no coupling was available to test. A smooth forehead is expected here and is not evidence.',
        providerStatus: 'no_brow_raise',
        details: { metrics: measured },
      });
    }

    const disagreement = contradiction(analysis.status, measured, maxLagFrames);
    if (disagreement) {
      return insufficientEvidence({
        observation,
        analysis,
        result: 'periocular_coupling_analysis_invalid',
        limitation: `The model's verdict contradicts its own series: ${disagreement}.`,
        providerStatus: 'contradicted_by_derived_metrics',
        details: { metrics: measured, contradiction: disagreement },
      });
    }
  }

  const classification = classificationFor(analysis.status);
  return createEvidence({
    observationId: observation.observationId,
    layer: '6G',
    claim: CLAIMS.MANIPULATION,
    method: 'periocular_coupling_model',
    result: classification.result,
    evidenceClass: classification.evidenceClass,
    confidence: analysis.confidence,
    scope: analysis.testedScope,
    source: 'local_model',
    timestamp: analysis.sampledAt,
    freshnessMs: RESULT_FRESHNESS_MS,
    independenceGroup: `periocular_coupling:${analysis.model.name}`,
    limitations: [...BASE_LIMITATIONS, ...analysis.limitations],
    verifierVersion: analysis.model.version,
    details: {
      modelName: analysis.model.name,
      sequenceFingerprint: analysis.sequenceFingerprint || null,
      findings: analysis.findings,
      temporalWindow: analysis.temporalWindow,
      metrics: measured ?? analysis.metrics,
      metricsSource: measured ? 'provider_derived' : 'model_reported',
      lagToleranceFrames: maxLagFrames,
      blinkOffsetToleranceFrames: maxBlinkOffsetFrames,
      lagToleranceAssumed: !Number.isFinite(frameRate),
      thresholdsCalibrated: false,
      rawLandmarksRetained: false,
      irisTemplateRetained: false,
      identityInferencePerformed: false,
      processingEnvelopeStatus: processingEnvelope?.profileStatus || 'not_checked',
    },
  });
}

module.exports = { evaluate, RESULT_FRESHNESS_MS, THRESHOLDS };
