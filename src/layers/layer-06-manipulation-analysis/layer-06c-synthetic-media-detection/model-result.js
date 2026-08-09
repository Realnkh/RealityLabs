const SYNTHETIC_MEDIA_STATUS = Object.freeze({
  SYNTHETIC_SIGNAL_DETECTED: 'synthetic_signal_detected',
  NO_SYNTHETIC_SIGNAL_DETECTED: 'no_synthetic_signal_detected',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

const MANIPULATION_TYPES = Object.freeze([
  'fully_synthetic',
  'face_swap',
  'face_reenactment',
  'inpainting',
  'generative_edit',
  'synthetic_background',
  'unknown_synthetic_signal',
]);

const VALID_STATUSES = new Set(Object.values(SYNTHETIC_MEDIA_STATUS));
const VALID_MANIPULATION_TYPES = new Set(MANIPULATION_TYPES);

function boundedNumber(value, minimum, maximum) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(minimum, Math.min(maximum, number));
}

function boundedText(value, maximumLength, fallback = '') {
  return typeof value === 'string'
    ? value.slice(0, maximumLength)
    : fallback;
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

  const type = VALID_MANIPULATION_TYPES.has(finding.type)
    ? finding.type
    : 'unknown_synthetic_signal';

  return {
    type,
    confidence: boundedNumber(finding.confidence, 0, 1),
    bounds: normalizeBounds(finding.bounds),
    explanation: boundedText(finding.explanation, 240),
  };
}

function normalizeClassProbabilities(probabilities = {}) {
  return {
    authentic: boundedNumber(probabilities.authentic, 0, 1),
    fullySynthetic: boundedNumber(probabilities.fullySynthetic, 0, 1),
    faceSwap: boundedNumber(probabilities.faceSwap, 0, 1),
    faceReenactment: boundedNumber(probabilities.faceReenactment, 0, 1),
    inpainting: boundedNumber(probabilities.inpainting, 0, 1),
    generativeEdit: boundedNumber(probabilities.generativeEdit, 0, 1),
    syntheticBackground: boundedNumber(
      probabilities.syntheticBackground,
      0,
      1
    ),
  };
}

function normalizeMetrics(metrics = {}) {
  return {
    syntheticProbability: boundedNumber(
      metrics.syntheticProbability,
      0,
      1
    ),
    evidenceSufficiency: boundedNumber(
      metrics.evidenceSufficiency,
      0,
      1
    ),
    distributionShiftScore: boundedNumber(
      metrics.distributionShiftScore,
      0,
      1
    ),
    patchCoverage: boundedNumber(metrics.patchCoverage, 0, 1),
    classProbabilities: normalizeClassProbabilities(
      metrics.classProbabilities
    ),
  };
}

function normalizeManipulationTypes(types) {
  if (!Array.isArray(types)) return [];
  return [
    ...new Set(
      types
        .slice(0, 16)
        .filter((type) => VALID_MANIPULATION_TYPES.has(type))
    ),
  ];
}

function normalizeSyntheticMediaModelResult(value) {
  if (!value || typeof value !== 'object') return null;

  return {
    status: VALID_STATUSES.has(value.status)
      ? value.status
      : SYNTHETIC_MEDIA_STATUS.INSUFFICIENT,
    observationId: boundedText(value.observationId, 128),
    frameFingerprint: boundedText(value.frameFingerprint, 128),
    sampledAt: Number.isFinite(Number(value.sampledAt))
      ? Number(value.sampledAt)
      : 0,
    confidence: boundedNumber(value.confidence, 0, 1),
    testedScope: boundedText(
      value.testedScope,
      240,
      'Current rendered screen frame'
    ),
    // The region this result was computed over, as claimed by the renderer. The
    // provider validates it against the bound points of interest before using it.
    testedPointOfInterestId: boundedText(value.testedPointOfInterestId, 128) || null,
    contentType: boundedText(value.contentType, 80, 'unknown'),
    model: {
      name: boundedText(
        value.model?.name,
        120,
        'synthetic-media-detector'
      ),
      version: boundedText(value.model?.version, 80, 'unversioned'),
      trainingDatasetVersion: boundedText(
        value.model?.trainingDatasetVersion,
        120,
        'unreported'
      ),
      calibrationVersion: boundedText(
        value.model?.calibrationVersion,
        80,
        'uncalibrated'
      ),
    },
    testedManipulationTypes: normalizeManipulationTypes(
      value.testedManipulationTypes
    ),
    findings: Array.isArray(value.findings)
      ? value.findings.slice(0, 32).map(normalizeFinding).filter(Boolean)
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
  MANIPULATION_TYPES,
  SYNTHETIC_MEDIA_STATUS,
  normalizeSyntheticMediaModelResult,
};
