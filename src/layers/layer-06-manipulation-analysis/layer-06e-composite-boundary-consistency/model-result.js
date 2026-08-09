const COMPOSITE_BOUNDARY_STATUS = Object.freeze({
  BOUNDARY_INCONSISTENCY_DETECTED: 'boundary_inconsistency_detected',
  NO_BOUNDARY_INCONSISTENCY_DETECTED: 'no_boundary_inconsistency_detected',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

// Where generated content is joined back onto an original. A face swap blends
// along a face perimeter; a lip-sync edit along a mouth region; a background
// replacement along the subject silhouette.
const BOUNDARY_TYPES = Object.freeze([
  'face_perimeter',
  'hairline',
  'jawline',
  'mouth_region',
  'eye_region',
  'subject_background',
  'arbitrary_region',
  'unknown_boundary',
]);

const FINDING_TYPES = Object.freeze([
  'blend_seam',
  'noise_discontinuity',
  'frequency_discontinuity',
  'quantization_discontinuity',
  'matte_halo',
  'boundary_instability',
  'unknown_boundary_signal',
]);

const VALID_STATUSES = new Set(Object.values(COMPOSITE_BOUNDARY_STATUS));
const VALID_BOUNDARY_TYPES = new Set(BOUNDARY_TYPES);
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

function normalizeBoundaryType(value) {
  return VALID_BOUNDARY_TYPES.has(value) ? value : 'unknown_boundary';
}

function normalizeFinding(finding) {
  if (!finding || typeof finding !== 'object') return null;

  const bounds = normalizeBounds(finding.bounds);
  if (!bounds) return null;

  return {
    type: VALID_FINDING_TYPES.has(finding.type)
      ? finding.type
      : 'unknown_boundary_signal',
    boundaryType: normalizeBoundaryType(finding.boundaryType),
    confidence: boundedNumber(finding.confidence, 0, 1),
    bounds,
    explanation: boundedText(finding.explanation, 240),
  };
}

// Only a boundary's location and extent cross the contract. A traced contour,
// alpha matte, landmark set, or texture descriptor would carry the subject
// itself rather than the seam statistics — see the README on why that matters.
function normalizeBoundary(boundary) {
  if (!boundary || typeof boundary !== 'object') return null;

  const bounds = normalizeBounds(boundary.bounds);
  if (!bounds) return null;

  return {
    boundaryId: boundedText(boundary.boundaryId, 80, 'unassigned'),
    boundaryType: normalizeBoundaryType(boundary.boundaryType),
    bounds,
    lengthFraction: boundedNumber(boundary.lengthFraction, 0, 1),
    sampledPairCount: Math.round(
      boundedNumber(boundary.sampledPairCount, 0, 100_000) ?? 0
    ),
    seamScore: boundedNumber(boundary.seamScore, 0, 1),
    confidence: boundedNumber(boundary.confidence, 0, 1),
  };
}

function normalizeMetrics(metrics = {}) {
  return {
    seamScore: boundedNumber(metrics.seamScore, 0, 1),
    // Within one capture these should be continuous across any boundary.
    noiseDiscontinuity: boundedNumber(metrics.noiseDiscontinuity, 0, 1),
    frequencyDiscontinuity: boundedNumber(
      metrics.frequencyDiscontinuity,
      0,
      1
    ),
    quantizationDiscontinuity: boundedNumber(
      metrics.quantizationDiscontinuity,
      0,
      1
    ),
    matteConsistency: boundedNumber(metrics.matteConsistency, 0, 1),
    // How much of the band this layer reads survived compression at all. Low
    // detail is a reason to abstain, never a reason to flag.
    boundaryDetail: boundedNumber(metrics.boundaryDetail, 0, 1),
    // Null on stills. Absent temporal data must not read as zero stability.
    temporalBoundaryStability: boundedNumber(
      metrics.temporalBoundaryStability,
      0,
      1
    ),
    boundaryCoverage: boundedNumber(metrics.boundaryCoverage, 0, 1),
    modelAnomalyProbability: boundedNumber(
      metrics.modelAnomalyProbability,
      0,
      1
    ),
    evidenceSufficiency: boundedNumber(metrics.evidenceSufficiency, 0, 1),
  };
}

function normalizeTestedBoundaryTypes(types) {
  if (!Array.isArray(types)) return [];
  return [
    ...new Set(
      types.slice(0, 16).filter((type) => VALID_BOUNDARY_TYPES.has(type))
    ),
  ];
}

function normalizeCompositeBoundaryModelResult(value) {
  if (!value || typeof value !== 'object') return null;

  return {
    status: VALID_STATUSES.has(value.status)
      ? value.status
      : COMPOSITE_BOUNDARY_STATUS.INSUFFICIENT,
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
      'Composite boundaries in the current rendered observation'
    ),
    contentType: boundedText(value.contentType, 80, 'unknown'),
    model: {
      name: boundedText(value.model?.name, 120, 'composite-boundary-analyzer'),
      version: boundedText(value.model?.version, 80, 'unversioned'),
      calibrationVersion: boundedText(
        value.model?.calibrationVersion,
        80,
        'uncalibrated'
      ),
    },
    testedBoundaryTypes: normalizeTestedBoundaryTypes(
      value.testedBoundaryTypes
    ),
    findings: Array.isArray(value.findings)
      ? value.findings.slice(0, 32).map(normalizeFinding).filter(Boolean)
      : [],
    boundaries: Array.isArray(value.boundaries)
      ? value.boundaries.slice(0, 16).map(normalizeBoundary).filter(Boolean)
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
  BOUNDARY_TYPES,
  COMPOSITE_BOUNDARY_STATUS,
  FINDING_TYPES,
  normalizeCompositeBoundaryModelResult,
};
