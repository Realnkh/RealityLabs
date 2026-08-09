const test = require('node:test');
const assert = require('node:assert/strict');

const {
  COLUMN,
  COLUMN_NAMES,
  createLayerResult,
  abstain,
  ABSTAIN,
  createTrustVector,
  exclude,
  EXCLUSION,
  createClip,
  LayerRegistry,
  runLayer,
  skipReasonFor,
  assertSemanticName,
  DURATION_TIERS,
} = require('../../src/passive-authenticity');

function stubLayer(overrides = {}) {
  return {
    layerName: 'stub_layer',
    column: COLUMN.TEMPORAL,
    minDurationS: 0,
    minBitrateKbps: 0,
    runsClientSide: false,
    needsAudio: false,
    selfCheck() {},
    run() {
      return createLayerResult({
        layerName: this.layerName,
        column: this.column,
        anomaly: 0.1,
        confidence: 0.9,
        evidence: { ran: true },
      });
    },
    ...overrides,
  };
}

function clip(overrides = {}) {
  return createClip({
    durationS: 60,
    bitrateKbps: 4000,
    resolution: { width: 1920, height: 1080 },
    hasAudio: true,
    ...overrides,
  });
}

test('an abstaining result carries no anomaly, so a misread crashes', () => {
  const result = abstain({
    layerName: 'viseme_sync',
    column: COLUMN.AUDIOVISUAL,
    reason: ABSTAIN.NO_SPEECH,
  });

  assert.equal(result.abstained, true);
  assert.equal(result.anomaly, null, 'must be null, never 0, so it cannot read as "nothing unusual"');
  assert.equal(result.confidence, null);
  assert.equal(result.abstainReason, ABSTAIN.NO_SPEECH);
});

test('a layer cannot return nothing without abstaining', () => {
  assert.throws(
    () => createLayerResult({ layerName: 'x', column: COLUMN.TEMPORAL, evidence: {} }),
    /did not abstain/
  );
  assert.throws(
    () =>
      createLayerResult({
        layerName: 'x',
        column: COLUMN.TEMPORAL,
        anomaly: 0.5,
        evidence: {},
      }),
    /no confidence/
  );
});

test('a layer cannot abstain without saying why', () => {
  assert.throws(
    () =>
      createLayerResult({
        layerName: 'x',
        column: COLUMN.TEMPORAL,
        abstained: true,
        evidence: {},
      }),
    /without a reason/
  );
});

test('evidence is mandatory, because a bare number is unfalsifiable', () => {
  assert.throws(
    () =>
      createLayerResult({
        layerName: 'x',
        column: COLUMN.TEMPORAL,
        anomaly: 0.5,
        confidence: 0.5,
        evidence: null,
      }),
    /no evidence/
  );
});

test('anomaly and confidence are clamped to [0, 1]', () => {
  const high = createLayerResult({
    layerName: 'x',
    column: COLUMN.TEMPORAL,
    anomaly: 5,
    confidence: 9,
    evidence: {},
  });
  assert.equal(high.anomaly, 1);
  assert.equal(high.confidence, 1);
});

test('a layer name may not carry a numeric identifier', () => {
  // Rejected: names that encode a position in an ordering.
  for (const bad of ['layer6a', 'layer7', 'l6_lighting', 'lighting_6a', 'check_3']) {
    assert.throws(() => assertSemanticName(bad), /numeric identifier/, `should reject ${bad}`);
  }

  // Rejected: not snake_case at all.
  for (const bad of ['Spectral', 'spectral-upsampling', '_leading', '9leading']) {
    assert.throws(() => assertSemanticName(bad), /snake_case/, `should reject ${bad}`);
  }

  // Accepted: every one of the nineteen specified names. c2pa_manifest carries
  // a digit because C2PA is the name of the standard, not an index.
  for (const good of [
    'spectral_upsampling', 'lighting_consistency', 'anatomy_plausibility', 'scene_physics',
    'recapture', 'region_inconsistency', 'noise_coherence',
    'viseme_sync', 'acoustic_scene', 'voice_artifacts',
    'identity_drift', 'blink_statistics', 'occlusion_response', 'geometry_drift',
    'c2pa_manifest', 'perceptual_lineage', 'earliest_appearance',
    'account_signals', 'cross_account_spread',
    'confounder_gate',
  ]) {
    assert.doesNotThrow(() => assertSemanticName(good), `should accept ${good}`);
  }

  const registry = new LayerRegistry();
  assert.throws(() => registry.register(stubLayer({ layerName: 'layer6a' })), /numeric identifier/);
  assert.doesNotThrow(() => registry.register(stubLayer({ layerName: 'c2pa_manifest' })));
});

test('registration rejects an incomplete layer', () => {
  const registry = new LayerRegistry();

  assert.throws(() => registry.register({ layerName: 'x' }), /missing required property/);
  assert.throws(
    () => registry.register(stubLayer({ column: 'nonsense' })),
    /unknown column/
  );
  assert.throws(() => registry.register(stubLayer({ run: undefined })), /no run/);
  assert.throws(() => registry.register(stubLayer({ selfCheck: undefined })), /no selfCheck/);
});

test('registration rejects a duplicate name', () => {
  const registry = new LayerRegistry().register(stubLayer());
  assert.throws(() => registry.register(stubLayer()), /already registered/);
});

test('selfCheckAll surfaces a missing dependency loudly at startup', () => {
  const registry = new LayerRegistry().register(
    stubLayer({
      layerName: 'needs_model',
      selfCheck() {
        throw new Error('reference spectrum file not found');
      },
    })
  );

  const failures = registry.selfCheckAll();
  assert.equal(failures.length, 1);
  assert.equal(failures[0].layerName, 'needs_model');
  assert.match(failures[0].error, /reference spectrum/);
});

test('a layer below its duration minimum abstains rather than guessing', () => {
  const layer = stubLayer({ layerName: 'blink_statistics', minDurationS: 300 });
  const result = runLayer(layer, clip({ durationS: 60 }), null);

  assert.equal(result.abstained, true);
  assert.equal(result.abstainReason, ABSTAIN.TOO_SHORT);
  assert.equal(result.anomaly, null);
});

test('a layer below its bitrate minimum abstains', () => {
  const layer = stubLayer({ layerName: 'spectral_upsampling', minBitrateKbps: 2000 });
  const result = runLayer(layer, clip({ bitrateKbps: 300 }), null);

  assert.equal(result.abstainReason, ABSTAIN.BITRATE_TOO_LOW);
});

test('an audio layer abstains on a clip with no audio', () => {
  const layer = stubLayer({ layerName: 'voice_artifacts', needsAudio: true });
  const result = runLayer(layer, clip({ hasAudio: false }), null);

  assert.equal(result.abstainReason, ABSTAIN.NO_AUDIO);
});

test('a layer in an inadmissible column never runs', () => {
  let ran = false;
  const layer = stubLayer({
    column: COLUMN.ARTIFACTS,
    run() {
      ran = true;
      throw new Error('should not have run');
    },
  });
  const trust = exclude(createTrustVector(), [COLUMN.ARTIFACTS], EXCLUSION.FILTER);

  const result = runLayer(layer, clip(), trust);

  assert.equal(ran, false);
  assert.equal(result.abstainReason, ABSTAIN.COLUMN_INADMISSIBLE);
});

test('a layer that throws abstains rather than reading as "nothing unusual"', () => {
  const layer = stubLayer({
    run() {
      throw new Error('FFT backend unavailable');
    },
  });

  const result = runLayer(layer, clip(), null);

  assert.equal(result.abstained, true);
  assert.match(result.abstainReason, /layer_threw: FFT backend unavailable/);
  assert.equal(result.anomaly, null);
});

test('a trust vector must give every column an explicit verdict', () => {
  assert.throws(
    () => createTrustVector({ admissible: { artifacts: true } }),
    /missing a verdict/
  );
});

test('an excluded column must record why', () => {
  const admissible = {};
  for (const name of COLUMN_NAMES) admissible[name] = true;
  admissible.artifacts = false;

  assert.throws(() => createTrustVector({ admissible }), /without a reason/);
});

test('the gate narrows admissibility and records the reason', () => {
  const trust = exclude(
    createTrustVector(),
    [COLUMN.ARTIFACTS, COLUMN.COMPOSITE],
    EXCLUSION.FILTER
  );

  assert.equal(trust.isAdmissible(COLUMN.ARTIFACTS), false);
  assert.equal(trust.isAdmissible(COLUMN.COMPOSITE), false);
  // Filters warp texture and geometry, but leave audio and long-horizon
  // behaviour measurable.
  assert.equal(trust.isAdmissible(COLUMN.TEMPORAL), true);
  assert.equal(trust.isAdmissible(COLUMN.AUDIOVISUAL), true);
  assert.equal(trust.reasons.artifacts, EXCLUSION.FILTER);
});

test('a clip must declare the fields the gate depends on', () => {
  assert.throws(() => createClip({ durationS: 10 }), /missing required field/);
  assert.throws(
    () => createClip({ durationS: -1, bitrateKbps: 1, resolution: { width: 1, height: 1 }, hasAudio: false }),
    /non-negative/
  );
  assert.throws(
    () => createClip({ durationS: 1, bitrateKbps: 1, resolution: {}, hasAudio: false }),
    /resolution/
  );
});

test('duration tiers match the specification', () => {
  const tierFor = (seconds) => DURATION_TIERS.find((tier) => seconds < tier.maxS);

  assert.ok(!tierFor(3).availableColumns.includes('audiovisual'));
  assert.ok(!tierFor(3).availableColumns.includes('temporal'));
  assert.ok(tierFor(20).availableColumns.includes('audiovisual'));
  assert.ok(!tierFor(20).availableColumns.includes('temporal'));
  assert.ok(tierFor(120).availableColumns.includes('temporal'));
});

test('registry run order is deterministic regardless of registration order', () => {
  const forward = new LayerRegistry()
    .register(stubLayer({ layerName: 'alpha_check' }))
    .register(stubLayer({ layerName: 'beta_check' }));
  const backward = new LayerRegistry()
    .register(stubLayer({ layerName: 'beta_check' }))
    .register(stubLayer({ layerName: 'alpha_check' }));

  assert.deepEqual(
    forward.all().map((l) => l.layerName),
    backward.all().map((l) => l.layerName)
  );
});
