// The single record every passive-authenticity layer returns.
//
// The score is called `anomaly`, not `score` and not `fakeness`. Higher means
// "more unusual than the physical or statistical model expects", not "more
// fake". No layer in this system measures fakeness directly; each measures a
// departure from an expected property. Naming it honestly stops a reasoning
// error downstream, where a high number gets read as proof rather than as one
// input among several.

const { isColumn } = require('./columns');

// Reasons a layer could not measure its quantity. Abstaining is mandatory when
// the measurement is unavailable: given a 99.5% specificity target, a layer
// that guesses is strictly worse than a layer that stays silent.
const ABSTAIN = Object.freeze({
  TOO_SHORT: 'clip_shorter_than_layer_minimum',
  BITRATE_TOO_LOW: 'bitrate_below_layer_minimum',
  RESOLUTION_TOO_LOW: 'resolution_below_layer_minimum',
  NO_FACE: 'no_usable_face_region',
  FACE_TOO_SMALL: 'face_below_pixel_threshold',
  NO_AUDIO: 'clip_has_no_audio_track',
  NO_SPEECH: 'no_speech_detected',
  FILTER_DETECTED: 'beauty_or_ar_filter_detected',
  COLUMN_INADMISSIBLE: 'column_excluded_by_confounder_gate',
  NO_EVENTS: 'no_qualifying_events_in_clip',
  NO_CORPUS_MATCH: 'no_corpus_match_above_threshold',
  NOT_IMPLEMENTED: 'layer_not_implemented_yet',
});

function clamp01(value) {
  if (!Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

// An abstaining result carries no anomaly. Callers must never read `anomaly`
// when `abstained` is true, and setting it to null rather than 0 makes a
// mistake crash instead of silently reading as "nothing unusual".
function createLayerResult({
  layerName,
  column,
  anomaly = null,
  confidence = null,
  abstained = false,
  abstainReason = null,
  latencyMs = 0,
  evidence = {},
}) {
  if (typeof layerName !== 'string' || layerName.length === 0) {
    throw new Error('layerName is required');
  }
  if (!isColumn(column)) {
    throw new Error(`Unknown column: ${column}`);
  }
  if (abstained && !abstainReason) {
    throw new Error(`${layerName} abstained without a reason`);
  }
  if (!abstained && !Number.isFinite(anomaly)) {
    throw new Error(`${layerName} returned no anomaly and did not abstain`);
  }
  if (!abstained && !Number.isFinite(confidence)) {
    throw new Error(`${layerName} returned no confidence and did not abstain`);
  }
  // Every layer must expose the intermediate quantities it computed. A layer
  // returning only a number cannot be debugged, audited, or falsified.
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    throw new Error(`${layerName} returned no evidence object`);
  }

  return Object.freeze({
    layerName,
    column,
    anomaly: abstained ? null : clamp01(anomaly),
    confidence: abstained ? null : clamp01(confidence),
    abstained: Boolean(abstained),
    abstainReason: abstained ? abstainReason : null,
    latencyMs,
    evidence: Object.freeze({ ...evidence }),
  });
}

function abstain({ layerName, column, reason, latencyMs = 0, evidence = {} }) {
  return createLayerResult({
    layerName,
    column,
    abstained: true,
    abstainReason: reason,
    latencyMs,
    evidence,
  });
}

module.exports = { createLayerResult, abstain, ABSTAIN };
