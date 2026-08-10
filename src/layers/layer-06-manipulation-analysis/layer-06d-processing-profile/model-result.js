const PROCESSING_PROFILE_STATUS = Object.freeze({
  LOCALIZED_PROCESSING_DETECTED: 'localized_processing_detected',
  UNIFORM_PROCESSING_DETECTED: 'uniform_processing_detected',
  NO_PROCESSING_SIGNATURE_DETECTED: 'no_processing_signature_detected',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

const PROCESSING_SIGNATURES = Object.freeze([
  'tone_mapping',
  'color_grading',
  'vignetting',
  'local_smoothing',
  'sharpening_halos',
  'geometric_warp',
  'recompression',
  'overlay_composite',
  'unknown_processing_signature',
]);

const PROFILE_FRESHNESS_MS = 10_000;

// Thresholds are placeholders. They have not been calibrated against a labelled
// filter corpus, and every consumer records that in its limitations.
const CONSUMER_ENVELOPES = Object.freeze({
  lighting_consistency: Object.freeze({
    blockingSignatures: Object.freeze([
      'tone_mapping',
      'color_grading',
      'vignetting',
    ]),
    threshold: 0.4,
    reason:
      'Global tone mapping, colour grading, or vignetting was detected at a strength that prevents illumination direction and colour temperature from being separated from the applied processing.',
  }),
  facial_mapping: Object.freeze({
    blockingSignatures: Object.freeze(['geometric_warp', 'local_smoothing']),
    threshold: 0.35,
    reason:
      'Facial geometry reshaping or skin smoothing was detected at a strength that alters the same landmark topology this provider measures.',
  }),
  // Cheek slimming and mouth reshaping are the two most common beauty-filter
  // operations, and they act directly on the corner and cheek displacements
  // 6F derives its coupling from. The threshold is tighter than facial
  // mapping's because a filter does not merely add noise here: it drives the
  // cheek independently of the mouth, which is the exact signature 6F reads as
  // decoupling.
  perioral_coupling: Object.freeze({
    blockingSignatures: Object.freeze(['geometric_warp', 'local_smoothing']),
    threshold: 0.25,
    reason:
      'Facial geometry reshaping or skin smoothing was detected at a strength that displaces cheeks and mouth corners independently of the underlying musculature, which this provider would otherwise read as decoupling.',
  }),
  // Forehead smoothing is the most common beauty-filter operation of all, and
  // it does not merely degrade this measurement -- it erases the forehead
  // corrugation the provider reads, leaving brows that rise above a
  // permanently smooth forehead. That is indistinguishable from the swap
  // signature, so the threshold is the tightest of any consumer.
  periocular_coupling: Object.freeze({
    blockingSignatures: Object.freeze(['local_smoothing', 'geometric_warp']),
    threshold: 0.2,
    reason:
      'Skin smoothing or geometry reshaping was detected at a strength that suppresses forehead corrugation, which this provider would otherwise read as brow motion decoupled from the forehead.',
  }),
});

const VALID_STATUSES = new Set(Object.values(PROCESSING_PROFILE_STATUS));
const VALID_SIGNATURES = new Set(PROCESSING_SIGNATURES);

function boundedNumber(value, minimum, maximum) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(minimum, Math.min(maximum, number));
}

function boundedInteger(value, minimum, maximum) {
  const number = boundedNumber(value, minimum, maximum);
  return number === null ? null : Math.round(number);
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

function normalizeSignature(signature) {
  if (!signature || typeof signature !== 'object') return null;

  const type = VALID_SIGNATURES.has(signature.type)
    ? signature.type
    : 'unknown_processing_signature';

  return {
    type,
    magnitude: boundedNumber(signature.magnitude, 0, 1),
    uniformity: boundedNumber(signature.uniformity, 0, 1),
    bounds: normalizeBounds(signature.bounds),
    explanation: boundedText(signature.explanation, 240),
  };
}

function normalizeMetrics(metrics = {}) {
  return {
    globalUniformity: boundedNumber(metrics.globalUniformity, 0, 1),
    processingStrength: boundedNumber(metrics.processingStrength, 0, 1),
    recompressionGenerations: boundedInteger(
      metrics.recompressionGenerations,
      0,
      32
    ),
    // Default false: assume the display path cannot be separated from content
    // processing unless the analyzer explicitly reports that it can.
    displayPathBaselineSeparable:
      metrics.displayPathBaselineSeparable === true,
    evidenceSufficiency: boundedNumber(metrics.evidenceSufficiency, 0, 1),
  };
}

function normalizeProcessingProfileResult(value) {
  if (!value || typeof value !== 'object') return null;

  return {
    status: VALID_STATUSES.has(value.status)
      ? value.status
      : PROCESSING_PROFILE_STATUS.INSUFFICIENT,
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
      name: boundedText(value.model?.name, 120, 'processing-profile-analyzer'),
      version: boundedText(value.model?.version, 80, 'unversioned'),
      calibrationVersion: boundedText(
        value.model?.calibrationVersion,
        80,
        'uncalibrated'
      ),
    },
    signatures: Array.isArray(value.signatures)
      ? value.signatures.slice(0, 32).map(normalizeSignature).filter(Boolean)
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

function signatureMagnitude(analysis, type) {
  return analysis.signatures.reduce(
    (highest, signature) =>
      signature.type === type && signature.magnitude !== null
        ? Math.max(highest, signature.magnitude)
        : highest,
    0
  );
}

function openEnvelope(profileStatus) {
  return {
    evaluable: true,
    profileStatus,
    blockingSignatures: [],
    reason: null,
  };
}

/**
 * Decides whether a consumer's test is evaluable on this observation.
 *
 * The decision is derived from the processing profile alone. It never reads the
 * consumer model's status or confidence, so a verdict cannot influence whether
 * the gate opens, and the gate applies symmetrically to positive and negative
 * results.
 *
 * The gate fails open. An absent, unbound, or stale profile leaves the consumer
 * evaluable, so the profile channel cannot be used to mute a provider.
 */
function processingEnvelopeFor({ profile, observation, consumer }) {
  const envelope = CONSUMER_ENVELOPES[consumer];
  if (!envelope) return openEnvelope('unknown_consumer');

  const analysis = normalizeProcessingProfileResult(profile);
  if (!analysis) return openEnvelope('not_connected');

  const bindingValid =
    analysis.observationId === observation.observationId &&
    analysis.frameFingerprint === observation.fingerprint;
  if (!bindingValid) return openEnvelope('binding_failed');

  const profileAgeMs = analysis.sampledAt
    ? Math.abs(observation.observedAt - analysis.sampledAt)
    : Number.POSITIVE_INFINITY;
  if (profileAgeMs > PROFILE_FRESHNESS_MS) return openEnvelope('stale');

  const blockingSignatures = envelope.blockingSignatures
    .map((type) => ({ type, magnitude: signatureMagnitude(analysis, type) }))
    .filter((signature) => signature.magnitude >= envelope.threshold);

  if (blockingSignatures.length === 0) {
    return openEnvelope('within_envelope');
  }

  return {
    evaluable: false,
    profileStatus: 'out_of_envelope',
    blockingSignatures,
    reason: envelope.reason,
  };
}

module.exports = {
  CONSUMER_ENVELOPES,
  PROCESSING_PROFILE_STATUS,
  PROCESSING_SIGNATURES,
  PROFILE_FRESHNESS_MS,
  normalizeProcessingProfileResult,
  processingEnvelopeFor,
  signatureMagnitude,
};
