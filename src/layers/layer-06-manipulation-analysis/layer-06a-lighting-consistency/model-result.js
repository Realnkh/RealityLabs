const LIGHTING_ANALYSIS_STATUS = Object.freeze({
  ANOMALY_DETECTED: 'anomaly_detected',
  NO_ANOMALY_DETECTED: 'no_anomaly_detected',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

const VALID_STATUSES = new Set(Object.values(LIGHTING_ANALYSIS_STATUS));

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
    type: boundedText(finding.type, 80, 'unspecified_lighting_anomaly'),
    confidence: boundedNumber(finding.confidence, 0, 1),
    bounds,
    explanation: boundedText(finding.explanation, 240),
  };
}

function normalizeMetrics(metrics = {}) {
  return {
    lightDirectionAgreement: boundedNumber(
      metrics.lightDirectionAgreement,
      0,
      1
    ),
    shadowConsistency: boundedNumber(metrics.shadowConsistency, 0, 1),
    colorTemperatureAgreement: boundedNumber(
      metrics.colorTemperatureAgreement,
      0,
      1
    ),
    reflectionConsistency: boundedNumber(
      metrics.reflectionConsistency,
      0,
      1
    ),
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

function normalizeLightingModelResult(value) {
  if (!value || typeof value !== 'object') return null;

  return {
    status: VALID_STATUSES.has(value.status)
      ? value.status
      : LIGHTING_ANALYSIS_STATUS.INSUFFICIENT,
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
    model: {
      name: boundedText(value.model?.name, 120, 'lighting-model'),
      version: boundedText(value.model?.version, 80, 'unversioned'),
    },
    findings: Array.isArray(value.findings)
      ? value.findings.slice(0, 16).map(normalizeFinding).filter(Boolean)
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
  LIGHTING_ANALYSIS_STATUS,
  normalizeLightingModelResult,
};
