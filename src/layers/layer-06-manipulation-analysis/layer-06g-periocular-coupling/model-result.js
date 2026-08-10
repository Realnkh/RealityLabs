// Normalizer for Layer 6G periocular-coupling model results.
//
// Untrusted input crosses here. The renderer-side worker derives the series
// from facial landmarks; only the derived scalars are accepted. Landmark
// coordinates and any eye-region template are biometric -- iris and periocular
// patterns are used for identification -- so coordinate-bearing fields are not
// read at all rather than clamped.

const PERIOCULAR_COUPLING_STATUS = Object.freeze({
  DECOUPLING_DETECTED: 'decoupling_detected',
  NO_DECOUPLING_DETECTED: 'no_decoupling_detected',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

const VALID_STATUSES = new Set(Object.values(PERIOCULAR_COUPLING_STATUS));

const MAX_SERIES_LENGTH = 900;

function boundedNumber(value, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(minimum, Math.min(maximum, number));
}

function boundedText(value, maximumLength, fallback = '') {
  return typeof value === 'string' ? value.slice(0, maximumLength) : fallback;
}

// Only real numbers are admitted. Number(null), Number(''), and Number([]) are
// all 0, and 0 in a displacement series means "did not move" -- so a frame
// where the tracker lost a landmark would be recorded as a still forehead,
// which is the precise signature this layer treats as evidence. A tracking
// dropout must not be able to manufacture a positive.
function normalizeSeries(value, minimum = -4, maximum = 4) {
  if (!Array.isArray(value)) return null;
  const series = value
    .slice(0, MAX_SERIES_LENGTH)
    .filter((sample) => typeof sample === 'number' && Number.isFinite(sample))
    .map((sample) => boundedNumber(sample, minimum, maximum))
    .filter((sample) => sample !== null);
  return series.length > 0 ? series : null;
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
    type: boundedText(finding.type, 80, 'unspecified_coupling_anomaly'),
    confidence: boundedNumber(finding.confidence, 0, 1),
    bounds,
    explanation: boundedText(finding.explanation, 240),
  };
}

function normalizeMetrics(metrics = {}) {
  return {
    frontalisCorrelation: boundedNumber(metrics.frontalisCorrelation, -1, 1),
    frontalisBestLag: boundedNumber(metrics.frontalisBestLag, -60, 60),
    browRaiseExcursion: boundedNumber(metrics.browRaiseExcursion, 0, 4),
    raisedFraction: boundedNumber(metrics.raisedFraction, 0, 1),
    foreheadVariability: boundedNumber(metrics.foreheadVariability, 0, 4),
    blinkOffsetFrames: boundedNumber(metrics.blinkOffsetFrames, 0, 240),
    blinkCountMismatch: boundedNumber(metrics.blinkCountMismatch, 0, 1000),
    evidenceSufficiency: boundedNumber(metrics.evidenceSufficiency, 0, 1),
    modelAnomalyProbability: boundedNumber(metrics.modelAnomalyProbability, 0, 1),
  };
}

function normalizePeriocularCouplingResult(value) {
  if (!value || typeof value !== 'object') return null;

  return {
    status: VALID_STATUSES.has(value.status)
      ? value.status
      : PERIOCULAR_COUPLING_STATUS.INSUFFICIENT,
    observationId: boundedText(value.observationId, 128),
    frameFingerprint: boundedText(value.frameFingerprint, 128),
    sequenceFingerprint: boundedText(value.sequenceFingerprint, 128),
    sampledAt: Number.isFinite(Number(value.sampledAt)) ? Number(value.sampledAt) : 0,
    frameRate:
      typeof value.frameRate === 'number'
        ? boundedNumber(value.frameRate, 1, 240)
        : null,
    confidence: boundedNumber(value.confidence, 0, 1),
    testedScope: boundedText(
      value.testedScope,
      240,
      'Primary face track in the current rendered screen observation'
    ),
    model: {
      name: boundedText(value.model?.name, 120, 'periocular-coupling-model'),
      version: boundedText(value.model?.version, 80, 'unversioned'),
    },
    series: {
      // Signed: positive is raised, negative is lowered by the depressors.
      browElevation: normalizeSeries(value.series?.browElevation),
      foreheadFurrow: normalizeSeries(value.series?.foreheadFurrow, 0, 4),
      // Eyelid opening, 1 fully open and 0 fully closed.
      leftAperture: normalizeSeries(value.series?.leftAperture, 0, 1),
      rightAperture: normalizeSeries(value.series?.rightAperture, 0, 1),
    },
    findings: Array.isArray(value.findings)
      ? value.findings.slice(0, 16).map(normalizeFinding).filter(Boolean)
      : [],
    temporalWindow: {
      frameCount: boundedNumber(value.temporalWindow?.frameCount, 0, 10_000),
      durationMs: boundedNumber(value.temporalWindow?.durationMs, 0, 300_000),
    },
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
  PERIOCULAR_COUPLING_STATUS,
  normalizePeriocularCouplingResult,
  MAX_SERIES_LENGTH,
};
