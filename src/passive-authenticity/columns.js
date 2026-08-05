// Column names for the passive video authenticity subsystem.
//
// A "column" here groups layers by the single attacker capability that defeats
// them all at once. Adding a fifth layer to a column that already has four buys
// almost nothing, because one capability still defeats the whole column.
// Coverage *across* columns is what makes evasion expensive.
//
// Deliberately no numeric identifiers anywhere in this subsystem. The older
// evidence pipeline in src/layers/ numbers its layers; this one does not, so
// that a name always says what a thing measures.

const COLUMN = Object.freeze({
  // Defeated by retraining or re-architecting the generator. One-time cost,
  // fully amortised across every video that generator ever produces. Weakest
  // column, and the one with the worst false-positive behaviour.
  ARTIFACTS: 'artifacts',

  // Defeated by generating fully synthetic content with no real component and
  // no laundering step.
  COMPOSITE: 'composite',

  // Defeated by modelling audio and video as one shared physical scene.
  AUDIOVISUAL: 'audiovisual',

  // Defeated by generating coherently over long horizons rather than short
  // windows.
  TEMPORAL: 'temporal',

  // Defeated by compromising a signing key, or simply by existing outside any
  // provenance corpus. Asymmetric: see ORIGIN_OUTCOME below.
  ORIGIN: 'origin',

  // Defeated by attacker operational discipline: aged accounts, staggered
  // posting. Corroborating only; never counts toward a flag.
  CONTEXT: 'context',
});

const COLUMN_NAMES = Object.freeze(Object.values(COLUMN));

// Columns that may never, on their own, carry a clip to LIKELY_SYNTHETIC.
//
// ARTIFACTS is excluded because its economics are the worst in the system: a
// single generator change defeats every layer in it simultaneously, and it is
// the column most likely to fire on ordinary filtered or heavily compressed
// authentic video.
//
// CONTEXT is excluded because account age and posting velocity describe the
// poster, not the pixels. Plenty of authentic video is posted by new accounts.
const NEVER_FLAGS_ALONE = Object.freeze([COLUMN.ARTIFACTS, COLUMN.CONTEXT]);

// The three outcomes a provenance manifest check can produce. Kept separate
// because collapsing them is the single most common way a system like this
// destroys its own specificity:
//
//   VALID             - strong evidence of authenticity
//   INVALID_OR_BROKEN - a manifest exists but fails validation. A real signal.
//   ABSENT            - no manifest at all. ZERO information, because most
//                       authentic video has no manifest either.
//
// ABSENT must never raise an anomaly score anywhere. There is a test asserting
// exactly that.
const ORIGIN_OUTCOME = Object.freeze({
  VALID: 'valid',
  INVALID_OR_BROKEN: 'invalid_or_broken',
  ABSENT: 'absent',
});

function isColumn(value) {
  return COLUMN_NAMES.includes(value);
}

module.exports = {
  COLUMN,
  COLUMN_NAMES,
  NEVER_FLAGS_ALONE,
  ORIGIN_OUTCOME,
  isColumn,
};
