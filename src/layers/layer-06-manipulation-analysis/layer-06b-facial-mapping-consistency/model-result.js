const { FACIAL_REGIONS } = require('./regions');

const VALID_REGION_IDS = new Set(FACIAL_REGIONS.map((region) => region.id));

const FACIAL_MAPPING_STATUS = Object.freeze({
  ANOMALY_DETECTED: 'anomaly_detected',
  NO_ANOMALY_DETECTED: 'no_anomaly_detected',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

const VALID_STATUSES = new Set(Object.values(FACIAL_MAPPING_STATUS));

function boundedNumber(value, minimum, maximum) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(minimum, Math.min(maximum, number));
}

function boundedInteger(value, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(Math.max(minimum, Math.min(maximum, number)));
}

function boundedText(value, maximumLength, fallback = '') {
  return typeof value === 'string'
    ? value.slice(0, maximumLength)
    : fallback;
}

function normalizeBounds(value) {
  const bounds = {
    x: Number(value?.x),
    y: Number(value?.y),
    width: Number(value?.width),
    height: Number(value?.height),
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
  const bounds = normalizeBounds(finding?.bounds);
  if (!bounds) return null;

  return {
    type: boundedText(
      finding.type,
      80,
      'unspecified_facial_mapping_anomaly'
    ),
    faceTrackId: boundedText(finding.faceTrackId, 80, 'unassigned'),
    confidence: boundedNumber(finding.confidence, 0, 1),
    bounds,
    explanation: boundedText(finding.explanation, 240),
  };
}

function normalizeFaceSummary(face) {
  const bounds = normalizeBounds(face?.bounds);
  if (!bounds) return null;

  return {
    faceTrackId: boundedText(face.faceTrackId, 80, 'unassigned'),
    bounds,
    frameCount: boundedInteger(face.frameCount, 0, 10_000),
    landmarkCount: boundedInteger(face.landmarkCount, 0, 1_000),
    visibleFraction: boundedNumber(face.visibleFraction, 0, 1),
    confidence: boundedNumber(face.confidence, 0, 1),
  };
}

function normalizeTemporalWindow(window = {}) {
  return {
    startedAt: Number.isFinite(Number(window.startedAt))
      ? Number(window.startedAt)
      : 0,
    endedAt: Number.isFinite(Number(window.endedAt))
      ? Number(window.endedAt)
      : 0,
    frameCount: boundedInteger(window.frameCount, 0, 10_000),
    durationMs: boundedInteger(window.durationMs, 0, 300_000),
  };
}

// Untrusted input crosses here.
//
// A key not in the taxonomy is dropped rather than coerced, and a non-finite
// value drops its key rather than clamping to an endpoint. That second rule is
// the important one: clamping would turn a measurement that could not be made
// into 0, which reads downstream as a measurement that was made and came back
// at the worst possible score. Absent and zero are different statements.
function normalizeRegions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

  const regions = {};
  for (const [id, raw] of Object.entries(value)) {
    if (!VALID_REGION_IDS.has(id)) continue;
    if (Object.keys(regions).length >= VALID_REGION_IDS.size) break;
    if (raw === null || raw === '') continue;

    const number = Number(raw);
    if (!Number.isFinite(number)) continue;

    regions[id] = Math.max(0, Math.min(1, number));
  }
  return regions;
}

function normalizeMetrics(metrics = {}) {
  return {
    regions: normalizeRegions(metrics.regions),
    alignmentQuality: boundedNumber(metrics.alignmentQuality, 0, 1),
    landmarkTopologyConsistency: boundedNumber(
      metrics.landmarkTopologyConsistency,
      0,
      1
    ),
    temporalGeometryConsistency: boundedNumber(
      metrics.temporalGeometryConsistency,
      0,
      1
    ),
    contourContinuity: boundedNumber(metrics.contourContinuity, 0, 1),
    faceTrackContinuity: boundedNumber(metrics.faceTrackContinuity, 0, 1),
    poseCompensationQuality: boundedNumber(
      metrics.poseCompensationQuality,
      0,
      1
    ),
    occlusionRobustness: boundedNumber(metrics.occlusionRobustness, 0, 1),
    modelAnomalyProbability: boundedNumber(
      metrics.modelAnomalyProbability,
      0,
      1
    ),
    evidenceSufficiency: boundedNumber(
      metrics.evidenceSufficiency,
      0,
      1
    ),
  };
}

function normalizeFacialMappingModelResult(value) {
  if (!value || typeof value !== 'object') return null;

  return {
    status: VALID_STATUSES.has(value.status)
      ? value.status
      : FACIAL_MAPPING_STATUS.INSUFFICIENT,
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
      'Visible faces in the current rendered screen observation'
    ),
    // The region this result was computed over, as claimed by the renderer. The
    // provider validates it against the bound points of interest before using it.
    testedPointOfInterestId: boundedText(value.testedPointOfInterestId, 128) || null,
    model: {
      name: boundedText(value.model?.name, 120, 'facial-mapping-model'),
      version: boundedText(value.model?.version, 80, 'unversioned'),
    },
    findings: Array.isArray(value.findings)
      ? value.findings.slice(0, 32).map(normalizeFinding).filter(Boolean)
      : [],
    faces: Array.isArray(value.faces)
      ? value.faces.slice(0, 16).map(normalizeFaceSummary).filter(Boolean)
      : [],
    temporalWindow: normalizeTemporalWindow(value.temporalWindow),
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
  FACIAL_MAPPING_STATUS,
  normalizeFacialMappingModelResult,
};

