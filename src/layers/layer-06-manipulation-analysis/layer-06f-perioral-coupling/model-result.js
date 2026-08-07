// Normalizer for Layer 6F perioral-coupling model results.
//
// Untrusted input crosses here. The renderer-side worker derives the series
// from facial landmarks; this module accepts only the derived scalars. Raw
// landmark coordinates are biometric and must never reach the main process, so
// anything that looks like a coordinate is dropped rather than clamped.

const PERIORAL_COUPLING_STATUS = Object.freeze({
  DECOUPLING_DETECTED: 'decoupling_detected',
  NO_DECOUPLING_DETECTED: 'no_decoupling_detected',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

const VALID_STATUSES = new Set(Object.values(PERIORAL_COUPLING_STATUS));

// Series are normalized displacements: a fraction of interocular distance, so
// they are scale invariant and carry no absolute facial measurement.
const MAX_SERIES_LENGTH = 900;

function boundedNumber(value, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(minimum, Math.min(maximum, number));
}

function boundedText(value, maximumLength, fallback = '') {
  return typeof value === 'string' ? value.slice(0, maximumLength) : fallback;
}

// A displacement series. Samples that are not already numbers are dropped, not
// coerced.
//
// This is stricter than boundedNumber deliberately. Number(null), Number(''),
// Number(false) and Number([]) are all 0, and 0 in a displacement series means
// "did not move" -- so a frame where the tracker lost the landmark would be
// silently recorded as a still cheek. That is the precise signature this layer
// treats as evidence of a region-limited edit, so a tracking dropout could
// manufacture a false positive. Only real numbers are admitted.
function normalizeSeries(value) {
  if (!Array.isArray(value)) return null;
  const series = value
    .slice(0, MAX_SERIES_LENGTH)
    .filter((sample) => typeof sample === 'number' && Number.isFinite(sample))
    .map((sample) => boundedNumber(sample, -4, 4))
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
    // Correlations run -1..1; everything else is a non-negative magnitude.
    zygomaticCorrelation: boundedNumber(metrics.zygomaticCorrelation, -1, 1),
    nasolabialCorrelation: boundedNumber(metrics.nasolabialCorrelation, -1, 1),
    zygomaticBestLag: boundedNumber(metrics.zygomaticBestLag, -60, 60),
    cornerExcursion: boundedNumber(metrics.cornerExcursion, 0, 4),
    cheekVariability: boundedNumber(metrics.cheekVariability, 0, 4),
    cornerVariability: boundedNumber(metrics.cornerVariability, 0, 4),
    openingExcursion: boundedNumber(metrics.openingExcursion, 0, 4),
    evidenceSufficiency: boundedNumber(metrics.evidenceSufficiency, 0, 1),
    modelAnomalyProbability: boundedNumber(metrics.modelAnomalyProbability, 0, 1),
  };
}

function normalizePerioralCouplingResult(value) {
  if (!value || typeof value !== 'object') return null;

  return {
    status: VALID_STATUSES.has(value.status)
      ? value.status
      : PERIORAL_COUPLING_STATUS.INSUFFICIENT,
    observationId: boundedText(value.observationId, 128),
    frameFingerprint: boundedText(value.frameFingerprint, 128),
    sequenceFingerprint: boundedText(value.sequenceFingerprint, 128),
    sampledAt: Number.isFinite(Number(value.sampledAt)) ? Number(value.sampledAt) : 0,
    // Needed to convert the physiological lag tolerance from milliseconds into
    // frames. Absent is legal; the provider then falls back and records that
    // the tolerance was assumed.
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
      name: boundedText(value.model?.name, 120, 'perioral-coupling-model'),
      version: boundedText(value.model?.version, 80, 'unversioned'),
    },
    // Aggregate displacement series only. `landmarks`, `points`, and any other
    // coordinate-bearing field on the input is simply not read.
    series: {
      cornerElevation: normalizeSeries(value.series?.cornerElevation),
      cheekElevation: normalizeSeries(value.series?.cheekElevation),
      nasolabialDepth: normalizeSeries(value.series?.nasolabialDepth),
      mouthOpening: normalizeSeries(value.series?.mouthOpening),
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
  PERIORAL_COUPLING_STATUS,
  normalizePerioralCouplingResult,
  MAX_SERIES_LENGTH,
};
