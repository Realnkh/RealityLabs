// Fusion: the strictly ordered path from layer results to one verdict.
//
// The binding constraint on every decision here is specificity, not accuracy.
// Accuracy is a misleading statistic on a problem this imbalanced and is
// deliberately never computed. Work the arithmetic at 2% synthetic prevalence:
//
//   sensitivity 0.95, specificity 0.95  -> 28% of flags correct
//   sensitivity 0.90, specificity 0.99  -> 65%
//   sensitivity 0.80, specificity 0.999 -> 94%
//
// Sensitivity barely moves the number. A missed synthetic video costs one
// silent failure; a false flag costs user trust across every future flag.
// Everything below follows from that.

const { COLUMN, COLUMN_NAMES, NEVER_FLAGS_ALONE, ORIGIN_OUTCOME } = require('./columns');
const { runLayer } = require('./registry');

const VERDICT = Object.freeze({
  VERIFIED_AUTHENTIC: 'VERIFIED_AUTHENTIC',
  MANIPULATED: 'MANIPULATED',
  LIKELY_SYNTHETIC: 'LIKELY_SYNTHETIC',
  NO_SIGNAL: 'NO_SIGNAL',
});

// Per-column strength. `strong` requires two agreeing layers, so no single
// measurement can carry a column on its own.
const COLUMN_VERDICT = Object.freeze({
  STRONG: 'strong',
  WEAK: 'weak',
  NONE: 'none',
  UNAVAILABLE: 'unavailable',
});

const DEFAULTS = Object.freeze({
  anomalyThreshold: 0.7,
  confidenceThreshold: 0.6,
});

function columnVerdictFor(results, config) {
  const usable = results.filter((result) => !result.abstained);
  if (usable.length === 0) return { verdict: COLUMN_VERDICT.UNAVAILABLE, anomalousLayers: [] };

  const anomalous = usable.filter(
    (result) =>
      result.anomaly >= config.anomalyThreshold &&
      result.confidence >= config.confidenceThreshold
  );

  let verdict = COLUMN_VERDICT.NONE;
  if (anomalous.length >= 2) verdict = COLUMN_VERDICT.STRONG;
  else if (anomalous.length === 1) verdict = COLUMN_VERDICT.WEAK;

  return { verdict, anomalousLayers: anomalous.map((r) => r.layerName) };
}

// Step 2. The only route to a positive assertion of authenticity.
function authenticityPath(results) {
  for (const result of results) {
    if (result.column !== COLUMN.ORIGIN) continue;
    const outcome = result.evidence?.validationResult;
    if (outcome === ORIGIN_OUTCOME.VALID && result.evidence?.coverageCheck === true) {
      return {
        verdict: VERDICT.VERIFIED_AUTHENTIC,
        reason: 'valid_manifest_with_unbroken_coverage',
        layerName: result.layerName,
      };
    }
  }
  return null;
}

// Step 3. A lineage match is a factual claim with a specific difference
// attached -- "this is the same clip as X but two minutes shorter with
// different audio" -- not a probability. It should be surfaced differently in
// any UI from a probabilistic flag.
function lineagePath(results) {
  for (const result of results) {
    if (result.column !== COLUMN.ORIGIN) continue;
    const match = result.evidence?.bestMatch;
    if (match && result.evidence?.differenceDescription) {
      return {
        verdict: VERDICT.MANIPULATED,
        reason: 'matched_known_original_with_material_difference',
        layerName: result.layerName,
        difference: result.evidence.differenceDescription,
      };
    }
  }
  return null;
}

function fuse({ results, trust, config = {} }) {
  const settings = { ...DEFAULTS, ...config };

  // Step 1 already happened: the gate produced `trust`, and inadmissible
  // columns' layers were never run. Filter defensively anyway, because a
  // result from an inadmissible column must never reach a verdict even if a
  // caller assembles the list by hand.
  const admitted = [];
  const excluded = [];
  for (const result of results) {
    if (trust && !trust.isAdmissible(result.column)) {
      excluded.push({
        layerName: result.layerName,
        column: result.column,
        reason: trust.reasons[result.column] ?? 'column_inadmissible',
      });
      continue;
    }
    admitted.push(result);
  }

  const byColumn = {};
  for (const name of COLUMN_NAMES) {
    byColumn[name] = columnVerdictFor(
      admitted.filter((result) => result.column === name),
      settings
    );
  }

  const bundle = {
    columnVerdicts: byColumn,
    excludedResults: excluded,
    results: admitted,
    trust: trust ?? null,
  };

  // Step 2.
  const authentic = authenticityPath(admitted);
  if (authentic) return { verdict: authentic.verdict, basis: authentic, ...bundle };

  // Step 3.
  const lineage = lineagePath(admitted);
  if (lineage) return { verdict: lineage.verdict, basis: lineage, ...bundle };

  // Step 4. Two independent columns must reach `strong`, and at least one of
  // them must be a column allowed to flag on its own terms.
  const strongColumns = COLUMN_NAMES.filter(
    (name) => byColumn[name].verdict === COLUMN_VERDICT.STRONG
  );

  // context never counts toward the required two, whatever it found.
  const countableColumns = strongColumns.filter((name) => name !== COLUMN.CONTEXT);
  const nonWeakColumns = countableColumns.filter(
    (name) => !NEVER_FLAGS_ALONE.includes(name)
  );

  if (countableColumns.length >= 2 && nonWeakColumns.length >= 1) {
    return {
      verdict: VERDICT.LIKELY_SYNTHETIC,
      basis: {
        reason: 'multiple_independent_columns_strong',
        strongColumns: countableColumns,
        supportingColumn: nonWeakColumns[0],
      },
      ...bundle,
    };
  }

  // Step 5. The correct answer for the overwhelming majority of content.
  return {
    verdict: VERDICT.NO_SIGNAL,
    basis: {
      reason: 'insufficient_independent_evidence',
      strongColumns: countableColumns,
    },
    ...bundle,
  };
}

// Convenience: gate, run, fuse. The gate is passed in rather than imported so
// this module has no opinion about how admissibility was decided.
function analyze({ registry, clip, trust, config = {} }) {
  const results = [];
  for (const layer of registry.all()) {
    results.push(runLayer(layer, clip, trust));
  }
  return fuse({ results, trust, config });
}

module.exports = {
  fuse,
  analyze,
  columnVerdictFor,
  VERDICT,
  COLUMN_VERDICT,
  DEFAULTS,
};
