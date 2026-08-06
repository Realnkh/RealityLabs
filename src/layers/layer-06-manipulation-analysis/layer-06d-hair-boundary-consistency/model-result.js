const HAIR_BOUNDARY_STATUS = Object.freeze({
  BOUNDARY_INCONSISTENCY_DETECTED: 'boundary_inconsistency_detected',
  NO_BOUNDARY_INCONSISTENCY_DETECTED: 'no_boundary_inconsistency_detected',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

const FINDING_TYPES = Object.freeze([
  'hairline_blend_seam',
  'matte_halo',
  'noise_discontinuity',
  'frequency_discontinuity',
  'hair_motion_incoherence',
  'unknown_boundary_signal',
]);

const VALID_STATUSES = new Set(Object.values(HAIR_BOUNDARY_STATUS));
const VALID_FINDING_TYPES = new Set(FINDING_TYPES);

function boundedNumber(value, minimum, maximum) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(minimum, Math.min(maximum, number));
}

function boundedText(value, maximumLength, fallback = '') {
  return typeof value === 'string' ? value.slice(0, maximumLength) : fallback;
}

function normalizeBounds(value) {
  if (!value || typeof value !== 'object') return null;

  const bounds = {
    x: Number(value.x),
    y: Number(value.y),
    width: Number(value.width),
    height: Number(value.height),
  };
  const valid =
    Object.values(bounds).every(Number.isFinite) &&
    bounds.x >= 0 &&
    bounds.y >= 0 &&
    bounds.width > 0 &&
    bounds.height > 0 &&
    bounds.x + bounds.width <= 1.001 &&
    bounds.y + bounds.height <= 1.001;

  return valid ? bounds : null;
}

function normalizeFinding(finding) {
  if (!finding || typeof finding !== 'object') return null;

  const bounds = normalizeBounds(finding.bounds);
  if (!bounds) return null;

  return {
    type: VALID_FINDING_TYPES.has(finding.type)
      ? finding.type
      : 'unknown_boundary_signal',
    confidence: boundedNumber(finding.confidence, 0, 1),
    bounds,
    explanation: boundedText(finding.explanation, 240),
  };
}

// Only the boundary's shape and extent cross the pipeline. A traced contour,
// alpha matte, or texture descriptor would carry the hair itself, and hair
// texture is a protected-characteristic proxy — see README.
function normalizeBoundarySegment(segment) {
  if (!segment || typeof segment !== 'object') return null;

  const bounds = normalizeBounds(segment.bounds);
  if (!bounds) return null;

  return {
    segmentId: boundedText(segment.segmentId, 80, 'unassigned'),
    bounds,
    lengthFraction: boundedNumber(segment.lengthFraction, 0, 1),
    sampledPairCount: Math.round(
      boundedNumber(segment.sampledPairCount, 0, 100_000) ?? 0
    ),
    confidence: boundedNumber(segment.confidence, 0, 1),
  };
}

function normalizeMetrics(metrics = {}) {
  return {
    boundarySeamScore: boundedNumber(metrics.boundarySeamScore, 0, 1),
    noiseDiscontinuity: boundedNumber(metrics.noiseDiscontinuity, 0, 1),
    frequencyDiscontinuity: boundedNumber(
      metrics.frequencyDiscontinuity,
      0,
      1
    ),
    matteConsistency: boundedNumber(metrics.matteConsistency, 0, 1),
    // Low detail means compression or resolution already destroyed the band
    // this layer reads. It is a reason to abstain, never a reason to flag.
    hairRegionDetail: boundedNumber(metrics.hairRegionDetail, 0, 1),
    // Null on stills. Absent temporal data must not read as zero coherence.
    temporalHairCoherence: boundedNumber(metrics.temporalHairCoherence, 0, 1),
    boundaryCoverage: boundedNumber(metrics.boundaryCoverage, 0, 1),
    modelAnomalyProbability: boundedNumber(
      metrics.modelAnomalyProbability,
      0,
      1
    ),
    evidenceSufficiency: boundedNumber(metrics.evidenceSufficiency, 0, 1),
  };
}

function normalizeHairBoundaryModelResult(value) {
  if (!value || typeof value !== 'object') return null;

  return {
    status: VALID_STATUSES.has(value.status)
      ? value.status
      : HAIR_BOUNDARY_STATUS.INSUFFICIENT,
    observationId: boundedText(value.observationId, 128),
    frameFingerprint: boundedText(value.frameFingerprint, 128),
    sequenceFingerprint: boundedText(value.sequenceFingerprint, 128),
    sampledAt: Number.isFinite(Number(value.sampledAt))
      ? Number(value.sampledAt)
      : 0,
    confidence: boundedNumber(value.confidence, 0, 1),
    testedScope: boundedText(
      value.testedScope,
      240,
      'Hair and background boundary in the current rendered observation'
    ),
    contentType: boundedText(value.contentType, 80, 'unknown'),
    model: {
      name: boundedText(value.model?.name, 120, 'hair-boundary-analyzer'),
      version: boundedText(value.model?.version, 80, 'unversioned'),
      calibrationVersion: boundedText(
        value.model?.calibrationVersion,
        80,
        'uncalibrated'
      ),
    },
    findings: Array.isArray(value.findings)
      ? value.findings.slice(0, 32).map(normalizeFinding).filter(Boolean)
      : [],
    boundarySegments: Array.isArray(value.boundarySegments)
      ? value.boundarySegments
          .slice(0, 16)
          .map(normalizeBoundarySegment)
          .filter(Boolean)
      : [],
    metrics: normalizeMetrics(value.metrics),
    limitations: Array.isArray(value.limitations)
      ? value.limitations
          .slice(0, 12)
          .map((limitation) => boundedText(limitation, 240))
          .filter(Boolean)
      : [],
  };
}

module.exports = {
  FINDING_TYPES,
  HAIR_BOUNDARY_STATUS,
  normalizeHairBoundaryModelResult,
};
