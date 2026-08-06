const { CLAIMS, createEvidence } = require('../../../contracts');
const {
  COMPOSITE_BOUNDARY_STATUS,
  normalizeCompositeBoundaryModelResult,
} = require('./model-result');

const RESULT_FRESHNESS_MS = 10_000;

const BASE_LIMITATIONS = Object.freeze([
  'Compression, low resolution, and screen recapture remove the high-frequency band this layer reads; missing detail is not evidence of manipulation.',
  'Ordinary editing joins content too — cropping, compositing, stickers, virtual backgrounds, and beauty filters all produce real boundaries in unmanipulated media.',
  'Fully synthetic imagery has no join, so a clean boundary is especially weak evidence against whole-cloth generation.',
  'A consistent boundary does not establish authenticity, natural origin, or identity.',
  'This provider measures continuity across a boundary and does not classify the subject, their features, or any demographic attribute.',
]);

function classificationFor(status) {
  if (status === COMPOSITE_BOUNDARY_STATUS.BOUNDARY_INCONSISTENCY_DETECTED) {
    return {
      result: 'possible_composite_boundary_detected',
      evidenceClass: 'probabilistic_positive',
    };
  }
  if (
    status === COMPOSITE_BOUNDARY_STATUS.NO_BOUNDARY_INCONSISTENCY_DETECTED
  ) {
    return {
      result: 'no_composite_boundary_detected',
      evidenceClass: 'probabilistic_negative',
    };
  }
  if (status === COMPOSITE_BOUNDARY_STATUS.OUT_OF_SCOPE) {
    return {
      result: 'composite_boundary_analysis_out_of_scope',
      evidenceClass: 'out_of_scope',
    };
  }
  return {
    result: 'insufficient_composite_boundary_evidence',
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
    method: 'composite_boundary_consistency_analysis',
    result,
    evidenceClass: 'insufficient',
    confidence: null,
    scope: analysis?.testedScope || 'Current rendered screen observation',
    timestamp: analysis?.sampledAt || observation.observedAt,
    limitations: [...BASE_LIMITATIONS, limitation],
    verifierVersion: analysis?.model?.version || '0.1.0',
    details: {
      modelName: analysis?.model?.name || null,
      providerStatus,
    },
  });
}

const APPLICABLE_STATUSES = [
  COMPOSITE_BOUNDARY_STATUS.BOUNDARY_INCONSISTENCY_DETECTED,
  COMPOSITE_BOUNDARY_STATUS.NO_BOUNDARY_INCONSISTENCY_DETECTED,
];

async function evaluate({ observation, normalized }) {
  const analysis = normalizeCompositeBoundaryModelResult(
    normalized?.compositeBoundaryAnalysis
  );

  if (!analysis) {
    return insufficientEvidence({
      observation,
      analysis: null,
      result: 'composite_boundary_model_not_connected',
      limitation:
        'No composite-boundary analysis result was provided for this observation.',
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
      result: 'composite_boundary_analysis_binding_failed',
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
      result: 'composite_boundary_analysis_stale',
      limitation:
        'The composite-boundary result is outside the allowed freshness window.',
      providerStatus: 'stale',
    });
  }

  const statusIsApplicable = APPLICABLE_STATUSES.includes(analysis.status);
  if (statusIsApplicable && analysis.confidence === null) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'composite_boundary_analysis_invalid',
      limitation:
        'The applicable model result did not include a finite confidence value.',
      providerStatus: 'invalid_result',
    });
  }

  // This layer works by checking known join sites, so a result is only as
  // strong as how much of those sites it reached and how much of the readable
  // band survived. Both quantities are therefore mandatory rather than
  // optional: without detail the band may never have been present, and without
  // coverage a clean result may have examined almost none of the join.
  // Threshold gating belongs to a calibrated runtime; this rejects only a
  // result that never measured the quantity at all.
  if (statusIsApplicable && analysis.metrics.boundaryDetail === null) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'composite_boundary_analysis_incoherent',
      limitation:
        'The applicable model result did not report boundary detail, so the tested band cannot be shown to have been present.',
      providerStatus: 'incoherent_result',
    });
  }

  if (statusIsApplicable && analysis.metrics.boundaryCoverage === null) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'composite_boundary_analysis_incoherent',
      limitation:
        'The applicable model result did not report boundary coverage, so how much of the join was examined is unknown.',
      providerStatus: 'incoherent_result',
    });
  }

  // A clean result that names no tested site says nothing about which joins
  // were cleared, which is the only useful form a negative takes here.
  if (
    analysis.status ===
      COMPOSITE_BOUNDARY_STATUS.NO_BOUNDARY_INCONSISTENCY_DETECTED &&
    analysis.testedBoundaryTypes.length === 0
  ) {
    return insufficientEvidence({
      observation,
      analysis,
      result: 'composite_boundary_analysis_incoherent',
      limitation:
        'A clean result named no tested boundary type, so no specific join can be reported as checked.',
      providerStatus: 'incoherent_result',
    });
  }

  const classification = classificationFor(analysis.status);
  return createEvidence({
    observationId: observation.observationId,
    layer: '6D',
    claim: CLAIMS.MANIPULATION,
    method: 'composite_boundary_consistency_analysis',
    result: classification.result,
    evidenceClass: classification.evidenceClass,
    confidence: analysis.confidence,
    scope: analysis.testedScope,
    source: 'local_model',
    timestamp: analysis.sampledAt,
    freshnessMs: RESULT_FRESHNESS_MS,
    independenceGroup: `composite_boundary_consistency:${analysis.model.name}`,
    limitations: [...BASE_LIMITATIONS, ...analysis.limitations],
    verifierVersion: analysis.model.version,
    details: {
      modelName: analysis.model.name,
      calibrationVersion: analysis.model.calibrationVersion,
      contentType: analysis.contentType,
      testedBoundaryTypes: analysis.testedBoundaryTypes,
      findings: analysis.findings,
      boundaries: analysis.boundaries,
      metrics: analysis.metrics,
      subjectAttributesClassified: false,
      rawPixelsRetained: false,
    },
  });
}

module.exports = { evaluate };
