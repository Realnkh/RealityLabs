// The confounder gate's output: which columns are admissible for this clip.
//
// Not an anomaly score. The gate answers a prior question -- "can this column's
// layers measure anything trustworthy on this footage at all?" -- before any
// layer looks for a signal.
//
// This is the highest-leverage component in the system for the specificity
// target. A very large share of authentic social video runs a beauty or AR
// filter: edge-preserving skin smoothing, eye enlargement, jaw narrowing,
// colour grading. Those destroy exactly the statistics the artifacts and
// composite columns depend on, in ways that look like generation artifacts.
// Beauty filters are almost certainly the largest false-positive source in this
// problem, ahead of any actual attack.

const { COLUMN, COLUMN_NAMES, isColumn } = require('./columns');

// A clip nothing is known about yet: every column admissible, no reasons.
// The gate narrows this; it never widens it.
function allAdmissible() {
  const admissible = {};
  for (const name of COLUMN_NAMES) admissible[name] = true;
  return admissible;
}

function createTrustVector({
  admissible = allAdmissible(),
  reasons = {},
  filterDetected = null,
  quality = {},
} = {}) {
  for (const name of Object.keys(admissible)) {
    if (!isColumn(name)) throw new Error(`Unknown column in trust vector: ${name}`);
  }
  // Every column must have an explicit verdict; a missing key would read as
  // undefined and then as falsy, silently excluding a column by accident.
  for (const name of COLUMN_NAMES) {
    if (typeof admissible[name] !== 'boolean') {
      throw new Error(`Trust vector is missing a verdict for column: ${name}`);
    }
  }
  // An excluded column must say why, or the exclusion cannot be audited.
  for (const name of COLUMN_NAMES) {
    if (admissible[name] === false && !reasons[name]) {
      throw new Error(`Column ${name} excluded without a reason`);
    }
  }

  return Object.freeze({
    admissible: Object.freeze({ ...admissible }),
    reasons: Object.freeze({ ...reasons }),
    filterDetected,
    quality: Object.freeze({ ...quality }),
    isAdmissible(column) {
      return this.admissible[column] === true;
    },
  });
}

// Helper for gate implementations: mark columns inadmissible with one reason.
function exclude(vector, columns, reason) {
  const admissible = { ...vector.admissible };
  const reasons = { ...vector.reasons };
  for (const column of columns) {
    admissible[column] = false;
    reasons[column] = reason;
  }
  return createTrustVector({
    admissible,
    reasons,
    filterDetected: vector.filterDetected,
    quality: vector.quality,
  });
}

// Reasons the gate can give. Named so a report can group exclusions.
const EXCLUSION = Object.freeze({
  FILTER: 'beauty_or_ar_filter_detected',
  BITRATE: 'bitrate_below_threshold',
  FACE_TOO_SMALL: 'face_below_pixel_threshold',
  NO_AUDIO: 'clip_has_no_audio_track',
});

module.exports = {
  createTrustVector,
  allAdmissible,
  exclude,
  EXCLUSION,
  COLUMN,
};
