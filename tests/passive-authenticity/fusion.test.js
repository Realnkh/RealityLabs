const test = require('node:test');
const assert = require('node:assert/strict');

const {
  COLUMN,
  ORIGIN_OUTCOME,
  createLayerResult,
  abstain,
  createTrustVector,
  allAdmissible,
  exclude,
  EXCLUSION,
  createClip,
  LayerRegistry,
  runLayer,
  fuse,
  analyze,
  columnVerdictFor,
  VERDICT,
  COLUMN_VERDICT,
  DEFAULTS,
  createDefaultRegistry,
  reference_probe,
} = require('../../src/passive-authenticity');

function clip(overrides = {}) {
  return createClip({
    clipId: 'clip-1',
    durationS: 60,
    bitrateKbps: 4000,
    resolution: { width: 1920, height: 1080 },
    hasAudio: true,
    ...overrides,
  });
}

function anomalous(layerName, column, anomaly = 0.9, confidence = 0.9) {
  return createLayerResult({ layerName, column, anomaly, confidence, evidence: { t: 1 } });
}

function quiet(layerName, column) {
  return createLayerResult({
    layerName,
    column,
    anomaly: 0.05,
    confidence: 0.9,
    evidence: { t: 1 },
  });
}

const openTrust = () => createTrustVector();

// ---------------------------------------------------------------------------
// The four behaviours the specification forbids, each asserted directly.
// ---------------------------------------------------------------------------

test('FORBIDDEN: artifacts alone can never produce LIKELY_SYNTHETIC', () => {
  // All four artifacts layers maximally anomalous with full confidence.
  const results = [
    anomalous('spectral_upsampling', COLUMN.ARTIFACTS, 1, 1),
    anomalous('lighting_consistency', COLUMN.ARTIFACTS, 1, 1),
    anomalous('anatomy_plausibility', COLUMN.ARTIFACTS, 1, 1),
    anomalous('scene_physics', COLUMN.ARTIFACTS, 1, 1),
  ];

  const fused = fuse({ results, trust: openTrust() });

  assert.equal(fused.columnVerdicts.artifacts.verdict, COLUMN_VERDICT.STRONG);
  assert.notEqual(fused.verdict, VERDICT.LIKELY_SYNTHETIC);
  assert.equal(fused.verdict, VERDICT.NO_SIGNAL);
});

test('FORBIDDEN: an ABSENT manifest can never raise any anomaly', () => {
  const absent = createLayerResult({
    layerName: 'c2pa_manifest',
    column: COLUMN.ORIGIN,
    anomaly: 0,
    confidence: 1,
    evidence: { manifestPresent: false, validationResult: ORIGIN_OUTCOME.ABSENT },
  });

  // Absence alone.
  const alone = fuse({ results: [absent], trust: openTrust() });
  assert.equal(alone.verdict, VERDICT.NO_SIGNAL);
  assert.equal(alone.columnVerdicts.origin.verdict, COLUMN_VERDICT.NONE);

  // Absence must not push an otherwise-quiet clip anywhere, nor turn a
  // one-strong-column clip into a flag.
  const withComposite = fuse({
    results: [
      absent,
      anomalous('recapture', COLUMN.COMPOSITE),
      anomalous('noise_coherence', COLUMN.COMPOSITE),
    ],
    trust: openTrust(),
  });
  assert.equal(withComposite.verdict, VERDICT.NO_SIGNAL);
  assert.equal(withComposite.columnVerdicts.origin.verdict, COLUMN_VERDICT.NONE);
  assert.equal(withComposite.columnVerdicts.origin.anomalousLayers.length, 0);
});

test('an INVALID_OR_BROKEN manifest behaves differently from an ABSENT one', () => {
  const base = {
    layerName: 'c2pa_manifest',
    column: COLUMN.ORIGIN,
    confidence: 0.95,
    evidence: {},
  };

  const absent = createLayerResult({
    ...base,
    anomaly: 0,
    evidence: { validationResult: ORIGIN_OUTCOME.ABSENT },
  });
  const broken = createLayerResult({
    ...base,
    anomaly: 0.95,
    evidence: { validationResult: ORIGIN_OUTCOME.INVALID_OR_BROKEN },
  });

  const absentVerdict = columnVerdictFor([absent], DEFAULTS);
  const brokenVerdict = columnVerdictFor([broken], DEFAULTS);

  assert.equal(absentVerdict.verdict, COLUMN_VERDICT.NONE);
  assert.equal(brokenVerdict.verdict, COLUMN_VERDICT.WEAK);
  assert.notDeepEqual(absentVerdict, brokenVerdict);
});

test('FORBIDDEN: recapture alone can never produce LIKELY_SYNTHETIC', () => {
  // A real video filmed off a screen is recaptured but authentic. This layer
  // detects recapture, not synthesis.
  const results = [anomalous('recapture', COLUMN.COMPOSITE, 1, 1)];

  const fused = fuse({ results, trust: openTrust() });

  assert.equal(fused.columnVerdicts.composite.verdict, COLUMN_VERDICT.WEAK);
  assert.notEqual(fused.verdict, VERDICT.LIKELY_SYNTHETIC);
});

test('FORBIDDEN: an inadmissible column can never contribute to a verdict', () => {
  const trust = exclude(openTrust(), [COLUMN.ARTIFACTS, COLUMN.COMPOSITE], EXCLUSION.FILTER);

  const results = [
    anomalous('spectral_upsampling', COLUMN.ARTIFACTS, 1, 1),
    anomalous('noise_coherence', COLUMN.COMPOSITE, 1, 1),
    anomalous('region_inconsistency', COLUMN.COMPOSITE, 1, 1),
    anomalous('identity_drift', COLUMN.TEMPORAL, 1, 1),
    anomalous('geometry_drift', COLUMN.TEMPORAL, 1, 1),
  ];

  const fused = fuse({ results, trust });

  // composite had two strong layers but was excluded, so only temporal counts.
  assert.equal(fused.columnVerdicts.composite.verdict, COLUMN_VERDICT.UNAVAILABLE);
  assert.equal(fused.columnVerdicts.artifacts.verdict, COLUMN_VERDICT.UNAVAILABLE);
  assert.equal(fused.columnVerdicts.temporal.verdict, COLUMN_VERDICT.STRONG);
  assert.equal(fused.verdict, VERDICT.NO_SIGNAL);
  assert.equal(fused.excludedResults.length, 3);
});

// ---------------------------------------------------------------------------
// The positive paths, in specification order.
// ---------------------------------------------------------------------------

test('a valid manifest with unbroken coverage yields VERIFIED_AUTHENTIC and stops', () => {
  const results = [
    createLayerResult({
      layerName: 'c2pa_manifest',
      column: COLUMN.ORIGIN,
      anomaly: 0,
      confidence: 1,
      evidence: { validationResult: ORIGIN_OUTCOME.VALID, coverageCheck: true },
    }),
    // Even with two other columns screaming, the authenticity path wins.
    anomalous('identity_drift', COLUMN.TEMPORAL, 1, 1),
    anomalous('geometry_drift', COLUMN.TEMPORAL, 1, 1),
    anomalous('viseme_sync', COLUMN.AUDIOVISUAL, 1, 1),
    anomalous('voice_artifacts', COLUMN.AUDIOVISUAL, 1, 1),
  ];

  const fused = fuse({ results, trust: openTrust() });

  assert.equal(fused.verdict, VERDICT.VERIFIED_AUTHENTIC);
  assert.equal(fused.basis.layerName, 'c2pa_manifest');
});

test('a valid manifest with broken coverage does not yield VERIFIED_AUTHENTIC', () => {
  const results = [
    createLayerResult({
      layerName: 'c2pa_manifest',
      column: COLUMN.ORIGIN,
      anomaly: 0,
      confidence: 1,
      evidence: { validationResult: ORIGIN_OUTCOME.VALID, coverageCheck: false },
    }),
  ];

  assert.equal(fuse({ results, trust: openTrust() }).verdict, VERDICT.NO_SIGNAL);
});

test('a lineage match yields MANIPULATED with the difference attached', () => {
  const results = [
    createLayerResult({
      layerName: 'perceptual_lineage',
      column: COLUMN.ORIGIN,
      anomaly: 0.9,
      confidence: 0.95,
      evidence: {
        bestMatch: 'original-abc',
        differenceDescription: 'audio track differs; 118s shorter',
      },
    }),
  ];

  const fused = fuse({ results, trust: openTrust() });

  assert.equal(fused.verdict, VERDICT.MANIPULATED);
  assert.equal(fused.basis.difference, 'audio track differs; 118s shorter');
});

test('two strong non-artifacts columns yield LIKELY_SYNTHETIC', () => {
  const results = [
    anomalous('identity_drift', COLUMN.TEMPORAL),
    anomalous('geometry_drift', COLUMN.TEMPORAL),
    anomalous('viseme_sync', COLUMN.AUDIOVISUAL),
    anomalous('voice_artifacts', COLUMN.AUDIOVISUAL),
  ];

  const fused = fuse({ results, trust: openTrust() });

  assert.equal(fused.verdict, VERDICT.LIKELY_SYNTHETIC);
  assert.deepEqual(fused.basis.strongColumns.sort(), ['audiovisual', 'temporal']);
});

test('artifacts may support a flag when a second qualifying column is strong', () => {
  const results = [
    anomalous('spectral_upsampling', COLUMN.ARTIFACTS),
    anomalous('scene_physics', COLUMN.ARTIFACTS),
    anomalous('recapture', COLUMN.COMPOSITE),
    anomalous('region_inconsistency', COLUMN.COMPOSITE),
  ];

  const fused = fuse({ results, trust: openTrust() });

  assert.equal(fused.verdict, VERDICT.LIKELY_SYNTHETIC);
  assert.equal(fused.basis.supportingColumn, 'composite');
});

test('context never counts toward the two required columns', () => {
  const results = [
    anomalous('account_signals', COLUMN.CONTEXT, 1, 1),
    anomalous('cross_account_spread', COLUMN.CONTEXT, 1, 1),
    anomalous('identity_drift', COLUMN.TEMPORAL, 1, 1),
    anomalous('geometry_drift', COLUMN.TEMPORAL, 1, 1),
  ];

  const fused = fuse({ results, trust: openTrust() });

  assert.equal(fused.columnVerdicts.context.verdict, COLUMN_VERDICT.STRONG);
  assert.equal(fused.columnVerdicts.temporal.verdict, COLUMN_VERDICT.STRONG);
  // Only temporal counts, so one qualifying column: not enough.
  assert.equal(fused.verdict, VERDICT.NO_SIGNAL);
});

test('NO_SIGNAL is the default and abstentions do not create signal', () => {
  const results = [
    abstain({ layerName: 'viseme_sync', column: COLUMN.AUDIOVISUAL, reason: 'no_speech' }),
    abstain({ layerName: 'blink_statistics', column: COLUMN.TEMPORAL, reason: 'too_short' }),
    quiet('noise_coherence', COLUMN.COMPOSITE),
  ];

  const fused = fuse({ results, trust: openTrust() });

  assert.equal(fused.verdict, VERDICT.NO_SIGNAL);
  assert.equal(fused.columnVerdicts.audiovisual.verdict, COLUMN_VERDICT.UNAVAILABLE);
  assert.equal(fused.columnVerdicts.temporal.verdict, COLUMN_VERDICT.UNAVAILABLE);
  assert.equal(fused.columnVerdicts.composite.verdict, COLUMN_VERDICT.NONE);
});

test('one strong column is never enough', () => {
  const results = [
    anomalous('identity_drift', COLUMN.TEMPORAL, 1, 1),
    anomalous('geometry_drift', COLUMN.TEMPORAL, 1, 1),
    anomalous('blink_statistics', COLUMN.TEMPORAL, 1, 1),
  ];

  assert.equal(fuse({ results, trust: openTrust() }).verdict, VERDICT.NO_SIGNAL);
});

test('a low-confidence anomaly does not count toward a column', () => {
  const results = [
    anomalous('identity_drift', COLUMN.TEMPORAL, 0.95, 0.2),
    anomalous('geometry_drift', COLUMN.TEMPORAL, 0.95, 0.2),
    anomalous('viseme_sync', COLUMN.AUDIOVISUAL, 0.95, 0.2),
    anomalous('voice_artifacts', COLUMN.AUDIOVISUAL, 0.95, 0.2),
  ];

  const fused = fuse({ results, trust: openTrust() });

  assert.equal(fused.columnVerdicts.temporal.verdict, COLUMN_VERDICT.NONE);
  assert.equal(fused.verdict, VERDICT.NO_SIGNAL);
});

test('the full evidence bundle is returned with every verdict', () => {
  const results = [anomalous('recapture', COLUMN.COMPOSITE)];
  const fused = fuse({ results, trust: openTrust() });

  assert.ok(fused.columnVerdicts);
  assert.ok(Array.isArray(fused.results));
  assert.equal(fused.results[0].evidence.t, 1);
  assert.ok(fused.basis.reason);
});

// ---------------------------------------------------------------------------
// End-to-end wiring through the registry.
// ---------------------------------------------------------------------------

test('the default registry wires end to end and returns NO_SIGNAL', () => {
  const registry = createDefaultRegistry();
  assert.deepEqual(registry.selfCheckAll(), []);

  const fused = analyze({ registry, clip: clip(), trust: openTrust() });

  assert.equal(fused.verdict, VERDICT.NO_SIGNAL);
  assert.equal(fused.results.length, 1);
  assert.equal(fused.results[0].layerName, 'reference_probe');
  assert.equal(fused.results[0].abstained, true);
});

test('the probe abstains in production and only speaks when a test injects', () => {
  const registry = createDefaultRegistry();

  const silent = analyze({ registry, clip: clip(), trust: openTrust() });
  assert.equal(silent.results[0].abstained, true);

  const injected = analyze({
    registry,
    clip: clip({ uploadMetadata: { referenceProbe: { anomaly: 0.9, confidence: 0.9 } } }),
    trust: openTrust(),
  });
  assert.equal(injected.results[0].abstained, false);
  assert.equal(injected.results[0].anomaly, 0.9);
  // Still cannot flag: one anomalous artifacts layer is weak, and artifacts
  // cannot flag alone regardless.
  assert.equal(injected.verdict, VERDICT.NO_SIGNAL);
});

test('analysis is deterministic for identical input', () => {
  const registry = createDefaultRegistry();
  const strip = (fused) => ({
    verdict: fused.verdict,
    columns: fused.columnVerdicts,
    layers: fused.results.map((r) => ({ ...r, latencyMs: 0 })),
  });

  const a = strip(analyze({ registry, clip: clip(), trust: openTrust() }));
  const b = strip(analyze({ registry, clip: clip(), trust: openTrust() }));

  assert.deepEqual(a, b);
});
