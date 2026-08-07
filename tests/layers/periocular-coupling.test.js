const test = require('node:test');
const assert = require('node:assert/strict');

const periocularCoupling = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06g-periocular-coupling'
);
const {
  normalizePeriocularCouplingResult,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06g-periocular-coupling/model-result'
);
const {
  measureCoupling,
  blinkSynchrony,
  elevationComponent,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06g-periocular-coupling/coupling'
);

function observation() {
  return {
    observationId: 'observation-periocular-1',
    observedAt: 1_784_832_000_000,
    fingerprint: 'e'.repeat(64),
  };
}

const FRAMES = 60;

function browRaiseCurve(amplitude = 0.05) {
  return Array.from(
    { length: FRAMES },
    (_, i) => amplitude * Math.max(0, Math.sin((i / FRAMES) * Math.PI * 4))
  );
}

// Authentic: one frontalis contraction raises the brows and corrugates the
// forehead at the same moment.
function authenticSeries() {
  const browElevation = browRaiseCurve();
  return {
    browElevation,
    foreheadFurrow: browElevation.map((v, i) => v * 0.7 + Math.sin(i * 1.9) * 0.0008),
    leftAperture: apertureWithBlinks([10, 30, 50]),
    rightAperture: apertureWithBlinks([10, 30, 50]),
  };
}

// Face swap whose mask stopped at the eyebrows: brows come from the swapped
// inner face, the forehead is untouched original footage.
function swapSeries() {
  return {
    browElevation: browRaiseCurve(),
    foreheadFurrow: Array.from(
      { length: FRAMES },
      (_, i) => 0.02 + 0.01 * Math.sin((i / FRAMES) * Math.PI * 1.2 + 2.5)
    ),
    leftAperture: apertureWithBlinks([10, 30, 50]),
    rightAperture: apertureWithBlinks([10, 30, 50]),
  };
}

// Forehead completely static under rising brows.
function staticForeheadSeries() {
  return {
    browElevation: browRaiseCurve(),
    foreheadFurrow: Array.from({ length: FRAMES }, () => 0.02),
    leftAperture: apertureWithBlinks([10, 30]),
    rightAperture: apertureWithBlinks([10, 30]),
  };
}

// A frown: brows go DOWN via the depressors, forehead stays smooth. Authentic,
// and the layer must not read it as decoupling.
function frownSeries() {
  return {
    browElevation: Array.from(
      { length: FRAMES },
      (_, i) => -0.04 * Math.max(0, Math.sin((i / FRAMES) * Math.PI * 3))
    ),
    foreheadFurrow: Array.from({ length: FRAMES }, () => 0.01),
    leftAperture: apertureWithBlinks([15, 40]),
    rightAperture: apertureWithBlinks([15, 40]),
  };
}

function apertureWithBlinks(centres, width = 2) {
  return Array.from({ length: FRAMES }, (_, i) => {
    const blinking = centres.some((c) => Math.abs(i - c) <= width);
    return blinking ? 0.05 : 1;
  });
}

function analysisFor(series, overrides = {}) {
  const current = observation();
  return {
    status: 'decoupling_detected',
    observationId: current.observationId,
    frameFingerprint: current.fingerprint,
    sampledAt: current.observedAt,
    frameRate: 30,
    confidence: 0.76,
    model: { name: 'test-periocular-model', version: '0.1.0' },
    series,
    temporalWindow: { frameCount: FRAMES, durationMs: 2000 },
    metrics: {},
    ...overrides,
  };
}

function evaluate(analysis, processingEnvelope) {
  return periocularCoupling.evaluate({
    observation: observation(),
    normalized: { periocularCouplingAnalysis: analysis },
    processingEnvelope,
  });
}

// ---------------------------------------------------------------------------
// The physical discrimination.
// ---------------------------------------------------------------------------

test('authentic brow raise corrugates the forehead at zero lag', () => {
  const measured = measureCoupling(authenticSeries());

  assert.ok(
    measured.frontalisCorrelation > 0.9,
    `forehead should track the brows, got ${measured.frontalisCorrelation}`
  );
  assert.equal(measured.frontalisBestLag, 0);
});

test('a swap masked at the eyebrows leaves the forehead uncoupled', () => {
  const measured = measureCoupling(swapSeries());

  assert.ok(
    measured.frontalisCorrelation < 0.35,
    `expected weak coupling, got ${measured.frontalisCorrelation}`
  );
  assert.ok(measured.browRaiseExcursion > 0.015, 'brows moved enough to test');
});

test('a static forehead under rising brows is the strongest signature', () => {
  const measured = measureCoupling(staticForeheadSeries());

  assert.ok(measured.foreheadVariability < 0.003, 'forehead is static');
  assert.ok(measured.browRaiseExcursion > 0.015);
  // A constant series has no direction to agree with.
  assert.equal(measured.frontalisCorrelation, null);
});

// ---------------------------------------------------------------------------
// The false-positive guard that decides whether this layer is usable.
// ---------------------------------------------------------------------------

test('a frown abstains, because depressors lower brows without corrugating', async () => {
  const evidence = await evaluate(analysisFor(frownSeries()));

  assert.equal(evidence.result, 'insufficient_periocular_coupling_evidence');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
  assert.equal(evidence.details.providerStatus, 'no_brow_raise');
});

test('brow lowering is excluded from the correlation entirely', () => {
  // Clamping at the baseline keeps the series sample-aligned with the forehead.
  assert.deepEqual(elevationComponent([-0.3, 0, 0.2, -0.1]), [0, 0, 0.2, 0]);

  const measured = measureCoupling(frownSeries());
  assert.ok(
    measured.browRaiseExcursion < 0.015,
    'a pure frown must register almost no raising'
  );
  assert.ok(measured.browExcursion > 0.03, 'though the brows plainly moved');
});

test('a resting face abstains rather than flagging', async () => {
  const evidence = await evaluate(
    analysisFor({
      browElevation: Array.from({ length: FRAMES }, () => 0.001),
      foreheadFurrow: Array.from({ length: FRAMES }, () => 0.01),
      leftAperture: apertureWithBlinks([20]),
      rightAperture: apertureWithBlinks([20]),
    })
  );

  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.details.providerStatus, 'no_brow_raise');
});

// ---------------------------------------------------------------------------
// Blink synchrony: a second, independent channel.
// ---------------------------------------------------------------------------

test('bilateral blinks are synchronous', () => {
  const sync = blinkSynchrony({
    leftAperture: apertureWithBlinks([10, 30, 50]),
    rightAperture: apertureWithBlinks([10, 30, 50]),
  });

  assert.equal(sync.leftBlinkCount, 3);
  assert.equal(sync.rightBlinkCount, 3);
  assert.equal(sync.blinkCountMismatch, 0);
  assert.equal(sync.maxOffsetFrames, 0);
});

test('desynchronised and unequal lids are both caught', () => {
  const offset = blinkSynchrony({
    leftAperture: apertureWithBlinks([10, 30, 50]),
    rightAperture: apertureWithBlinks([16, 36, 56]),
  });
  assert.ok(offset.meanOffsetFrames >= 5, `offset ${offset.meanOffsetFrames}`);

  // One lid blinks more often than the other -- counting alone would miss a
  // pure offset, and pairing alone would miss a missing blink.
  const mismatch = blinkSynchrony({
    leftAperture: apertureWithBlinks([10, 30, 50]),
    rightAperture: apertureWithBlinks([10]),
  });
  assert.equal(mismatch.blinkCountMismatch, 2);
});

test('blink synchrony declines on mismatched or absent series', () => {
  assert.equal(blinkSynchrony({ leftAperture: null, rightAperture: [1, 1] }), null);
  assert.equal(
    blinkSynchrony({ leftAperture: [1, 1, 1], rightAperture: [1, 1] }),
    null
  );
});

// ---------------------------------------------------------------------------
// Provider contract.
// ---------------------------------------------------------------------------

test('returns insufficient until a coupling model is connected', async () => {
  const evidence = await periocularCoupling.evaluate({
    observation: observation(),
    normalized: {},
  });

  assert.equal(evidence.layer, '6G');
  assert.equal(evidence.claim, 'manipulation');
  assert.equal(evidence.result, 'periocular_coupling_model_not_connected');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects unbound, stale, and unconfident results', async () => {
  const unbound = await evaluate(
    analysisFor(swapSeries(), { frameFingerprint: 'z'.repeat(64) })
  );
  assert.equal(unbound.result, 'periocular_coupling_analysis_binding_failed');

  const stale = await evaluate(
    analysisFor(swapSeries(), { sampledAt: observation().observedAt - 60_000 })
  );
  assert.equal(stale.result, 'periocular_coupling_analysis_stale');

  const noConfidence = analysisFor(swapSeries());
  delete noConfidence.confidence;
  assert.equal(
    (await evaluate(noConfidence)).result,
    'periocular_coupling_analysis_invalid'
  );
});

test('a verdict contradicted by its own series is refused', async () => {
  const falseClean = await evaluate(
    analysisFor(swapSeries(), { status: 'no_decoupling_detected', confidence: 0.9 })
  );
  assert.equal(falseClean.details.providerStatus, 'contradicted_by_derived_metrics');

  const falseAlarm = await evaluate(
    analysisFor(authenticSeries(), {
      status: 'decoupling_detected',
      confidence: 0.9,
    })
  );
  assert.equal(falseAlarm.details.providerStatus, 'contradicted_by_derived_metrics');
});

test('a forehead-smoothing envelope downgrades symmetrically', async () => {
  const closed = {
    evaluable: false,
    profileStatus: 'out_of_envelope',
    blockingSignatures: [{ type: 'local_smoothing', magnitude: 0.3 }],
    reason: 'Skin smoothing was detected.',
  };

  for (const status of ['decoupling_detected', 'no_decoupling_detected']) {
    const evidence = await evaluate(analysisFor(swapSeries(), { status }), closed);
    assert.equal(
      evidence.result,
      'periocular_coupling_analysis_out_of_processing_envelope'
    );
    assert.equal(evidence.evidenceClass, 'insufficient');
  }
});

test('lag tolerance follows the reported frame rate', async () => {
  const at60 = await evaluate(analysisFor(swapSeries(), { frameRate: 60 }));
  assert.equal(at60.details.lagToleranceFrames, 4);
  assert.equal(at60.details.lagToleranceAssumed, false);

  const noRate = analysisFor(swapSeries());
  delete noRate.frameRate;
  const assumed = await evaluate(noRate);
  assert.equal(assumed.details.lagToleranceAssumed, true);
});

test('an admitted result names its confounders and claims no calibration', async () => {
  const evidence = await evaluate(analysisFor(swapSeries(), { confidence: 0.7 }));

  assert.equal(evidence.result, 'possible_periocular_decoupling');
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.details.thresholdsCalibrated, false);
  assert.ok(evidence.limitations.some((l) => /toxin/i.test(l)));
  assert.ok(evidence.limitations.some((l) => /depressors/i.test(l)));
  assert.ok(evidence.limitations.some((l) => /hairline|fringe|hat/i.test(l)));
});

test('a negative result never implies authenticity', async () => {
  const evidence = await evaluate(
    analysisFor(authenticSeries(), {
      status: 'no_decoupling_detected',
      confidence: 0.6,
    })
  );

  assert.equal(evidence.result, 'no_periocular_decoupling_detected');
  assert.ok(!/authentic|genuine|real/i.test(evidence.result));
  assert.ok(
    evidence.limitations.some((l) => /does not establish natural origin/i.test(l))
  );
});

// ---------------------------------------------------------------------------
// Privacy. Periocular and iris patterns are used for identification.
// ---------------------------------------------------------------------------

test('coordinate and template fields are dropped by the normalizer', () => {
  const normalized = normalizePeriocularCouplingResult({
    status: 'decoupling_detected',
    series: {
      browElevation: [0.1, 0.2],
      foreheadFurrow: [0.1, 0.2],
      landmarks: [{ x: 0.1, y: 0.2 }],
      irisTemplate: [0.4, 0.5],
    },
    eyeCrop: 'base64...',
  });

  const serialized = JSON.stringify(normalized);
  assert.ok(!serialized.includes('landmarks'));
  assert.ok(!serialized.includes('irisTemplate'));
  assert.ok(!serialized.includes('eyeCrop'));
  assert.ok(!/"x":/.test(serialized));
});

test('emitted evidence declares no landmarks, iris template, or identity work', async () => {
  const evidence = await evaluate(analysisFor(swapSeries()));

  assert.equal(evidence.details.rawLandmarksRetained, false);
  assert.equal(evidence.details.irisTemplateRetained, false);
  assert.equal(evidence.details.identityInferencePerformed, false);
});

test('non-finite samples are dropped rather than read as no movement', () => {
  const normalized = normalizePeriocularCouplingResult({
    status: 'insufficient',
    series: { browElevation: [0.1, null, 'x', 0.3, Number.NaN] },
  });

  assert.deepEqual(normalized.series.browElevation, [0.1, 0.3]);
  assert.equal(normalized.series.foreheadFurrow, null);
});

test('mismatched series lengths are rejected loudly', () => {
  assert.throws(
    () => measureCoupling({ browElevation: [1, 2, 3], foreheadFurrow: [1, 2] }),
    /same length/
  );
});

test('measurement is deterministic', () => {
  assert.deepEqual(measureCoupling(swapSeries()), measureCoupling(swapSeries()));
});
