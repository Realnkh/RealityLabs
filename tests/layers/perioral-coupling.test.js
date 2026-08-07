const test = require('node:test');
const assert = require('node:assert/strict');

const perioralCoupling = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06f-perioral-coupling'
);
const {
  normalizePerioralCouplingResult,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06f-perioral-coupling/model-result'
);
const { measureCoupling } = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06f-perioral-coupling/coupling'
);
// The generic statistics moved to shared infrastructure so 6F and 6G do not
// each carry their own correlation implementation.
const {
  correlation,
  correlationAtLag,
  bestLag,
  standardDeviation,
  framesForMilliseconds,
} = require('../../src/shared/series-statistics');

function observation() {
  return {
    observationId: 'observation-perioral-1',
    observedAt: 1_784_832_000_000,
    fingerprint: 'p'.repeat(64),
  };
}

const FRAMES = 60;

// A smile cycle: corners rise and fall smoothly.
function smileCurve(amplitude = 0.06, phase = 0) {
  return Array.from(
    { length: FRAMES },
    (_, i) => amplitude * Math.sin((i / FRAMES) * Math.PI * 4 + phase)
  );
}

// Speech jaw motion: fast, unrelated to the smile cycle.
function jawCurve(amplitude = 0.12) {
  return Array.from(
    { length: FRAMES },
    (_, i) => amplitude * Math.abs(Math.sin((i / FRAMES) * Math.PI * 18))
  );
}

// Authentic: one muscle drives corner and cheek together, so the cheek follows
// at a smaller amplitude with a little independent tissue noise.
function authenticSeries() {
  const cornerElevation = smileCurve();
  return {
    cornerElevation,
    cheekElevation: cornerElevation.map(
      (v, i) => v * 0.6 + Math.sin(i * 1.7) * 0.0015
    ),
    nasolabialDepth: cornerElevation.map(
      (v, i) => v * 0.8 + Math.cos(i * 2.1) * 0.0015
    ),
    mouthOpening: jawCurve(),
  };
}

// Lip-sync manipulation: the mouth is regenerated from audio while the cheeks
// are untouched source pixels, so the cheek carries the original clip's own
// slow motion, unrelated to the new mouth.
function lipSyncSeries() {
  return {
    cornerElevation: smileCurve(),
    cheekElevation: Array.from(
      { length: FRAMES },
      (_, i) => 0.03 * Math.sin((i / FRAMES) * Math.PI * 1.3 + 2.2)
    ),
    nasolabialDepth: Array.from(
      { length: FRAMES },
      (_, i) => 0.02 * Math.sin((i / FRAMES) * Math.PI * 1.1 + 1.4)
    ),
    mouthOpening: jawCurve(),
  };
}

// Region-limited edit at its most blatant: cheeks completely static.
function frozenCheekSeries() {
  return {
    cornerElevation: smileCurve(),
    cheekElevation: Array.from({ length: FRAMES }, () => 0.01),
    nasolabialDepth: Array.from({ length: FRAMES }, () => 0.02),
    mouthOpening: jawCurve(),
  };
}

// Calm speech: the jaw works, the corners barely move. Authentic, and the
// cheek is legitimately still.
function calmSpeechSeries() {
  return {
    cornerElevation: Array.from(
      { length: FRAMES },
      (_, i) => 0.002 * Math.sin(i * 0.4)
    ),
    cheekElevation: Array.from({ length: FRAMES }, (_, i) => 0.001 * Math.sin(i * 0.3)),
    nasolabialDepth: Array.from({ length: FRAMES }, () => 0.01),
    mouthOpening: jawCurve(),
  };
}

function analysisFor(series, overrides = {}) {
  const current = observation();
  return {
    status: 'decoupling_detected',
    observationId: current.observationId,
    frameFingerprint: current.fingerprint,
    sequenceFingerprint: 's'.repeat(64),
    sampledAt: current.observedAt,
    confidence: 0.78,
    testedScope: 'Primary face track',
    model: { name: 'test-perioral-model', version: '0.1.0' },
    series,
    temporalWindow: { frameCount: FRAMES, durationMs: 2000 },
    metrics: {},
    ...overrides,
  };
}

function evaluate(analysis, processingEnvelope) {
  return perioralCoupling.evaluate({
    observation: observation(),
    normalized: { perioralCouplingAnalysis: analysis },
    processingEnvelope,
  });
}

// ---------------------------------------------------------------------------
// The physical discrimination this layer exists for.
// ---------------------------------------------------------------------------

test('authentic coupling is strong, at zero lag, on both channels', () => {
  const measured = measureCoupling(authenticSeries());

  assert.ok(
    measured.zygomaticCorrelation > 0.9,
    `cheek should track corners, got ${measured.zygomaticCorrelation}`
  );
  assert.ok(
    measured.nasolabialCorrelation > 0.9,
    `fold should deepen with corners, got ${measured.nasolabialCorrelation}`
  );
  // One contraction drives both, so agreement peaks with no delay.
  assert.equal(measured.zygomaticBestLag, 0);
});

test('a lip-synced mouth decouples from the untouched cheeks', () => {
  const measured = measureCoupling(lipSyncSeries());

  assert.ok(
    measured.zygomaticCorrelation < 0.35,
    `expected weak coupling, got ${measured.zygomaticCorrelation}`
  );
  // The cheek is not frozen -- it moves, just to its own unrelated rhythm.
  // That distinction matters: it is what separates a composited mouth from a
  // still face.
  assert.ok(measured.cheekVariability > 0.004, 'cheek still moves, just independently');
  assert.ok(measured.cornerExcursion > 0.02, 'corners moved enough to test');
});

test('a frozen cheek under moving corners is the strongest signature', () => {
  const measured = measureCoupling(frozenCheekSeries());

  assert.ok(measured.cheekVariability < 0.004, 'cheek is static');
  assert.ok(measured.cornerExcursion > 0.02, 'corners moved');
  // A constant series has no direction to agree with, so correlation is null
  // rather than zero -- a distinct, reportable finding.
  assert.equal(measured.zygomaticCorrelation, null);
});

// ---------------------------------------------------------------------------
// The false-positive guard that decides whether this layer is usable at all.
// ---------------------------------------------------------------------------

test('calm speech abstains instead of flagging, because opening is jaw-driven', async () => {
  const evidence = await evaluate(analysisFor(calmSpeechSeries()));

  assert.equal(evidence.result, 'insufficient_perioral_coupling_evidence');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
  assert.equal(evidence.details.providerStatus, 'no_corner_excursion');
  // The jaw was clearly working; the layer still declines, because mouth
  // opening does not require zygomaticus and so does not require cheek motion.
  assert.ok(evidence.details.metrics.openingExcursion > 0.1);
});

test('mouth opening is never treated as a coupling channel', async () => {
  // Large jaw motion, no corner motion, static cheek: an authentic monotone
  // speaker. Flagging this would be the layer misreading its own physiology.
  const evidence = await evaluate(
    analysisFor({
      cornerElevation: Array.from({ length: FRAMES }, () => 0.001),
      cheekElevation: Array.from({ length: FRAMES }, () => 0.0),
      nasolabialDepth: Array.from({ length: FRAMES }, () => 0.01),
      mouthOpening: jawCurve(0.3),
    })
  );

  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.notEqual(evidence.result, 'possible_perioral_decoupling');
});

test('too few tracked frames abstains', async () => {
  const short = {
    cornerElevation: smileCurve().slice(0, 10),
    cheekElevation: smileCurve().slice(0, 10),
    nasolabialDepth: smileCurve().slice(0, 10),
    mouthOpening: jawCurve().slice(0, 10),
  };
  const evidence = await evaluate(analysisFor(short));

  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.details.providerStatus, 'too_few_frames');
});

// ---------------------------------------------------------------------------
// Provider contract, matching 6A/6B/6C/6E.
// ---------------------------------------------------------------------------

test('returns insufficient until a coupling model is connected', async () => {
  const evidence = await perioralCoupling.evaluate({
    observation: observation(),
    normalized: {},
  });

  assert.equal(evidence.layer, '6F');
  assert.equal(evidence.claim, 'manipulation');
  assert.equal(evidence.result, 'perioral_coupling_model_not_connected');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('rejects a result bound to another frame', async () => {
  const evidence = await evaluate(
    analysisFor(lipSyncSeries(), { frameFingerprint: 'x'.repeat(64) })
  );

  assert.equal(evidence.result, 'perioral_coupling_analysis_binding_failed');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects a stale result and one with no sample time', async () => {
  const stale = await evaluate(
    analysisFor(lipSyncSeries(), { sampledAt: observation().observedAt - 60_000 })
  );
  assert.equal(stale.result, 'perioral_coupling_analysis_stale');

  const undated = analysisFor(lipSyncSeries());
  delete undated.sampledAt;
  assert.equal(
    (await evaluate(undated)).result,
    'perioral_coupling_analysis_stale'
  );
});

test('rejects an applicable status with no confidence', async () => {
  for (const status of ['decoupling_detected', 'no_decoupling_detected']) {
    const analysis = analysisFor(lipSyncSeries(), { status });
    delete analysis.confidence;

    const evidence = await evaluate(analysis);
    assert.equal(
      evidence.result,
      'perioral_coupling_analysis_invalid',
      `${status} without confidence must be rejected`
    );
  }
});

test('a verdict without the series to verify it is refused', async () => {
  const analysis = analysisFor(lipSyncSeries());
  delete analysis.series.cheekElevation;

  const evidence = await evaluate(analysis);

  assert.equal(evidence.result, 'perioral_coupling_analysis_invalid');
  assert.equal(evidence.details.providerStatus, 'unverifiable_result');
});

test('the provider re-derives metrics rather than trusting the model', async () => {
  // The worker claims perfect coupling while supplying decoupled series.
  const analysis = analysisFor(lipSyncSeries(), {
    metrics: { zygomaticCorrelation: 0.99, modelAnomalyProbability: 0.01 },
  });

  const evidence = await evaluate(analysis);

  assert.equal(evidence.details.metricsSource, 'provider_derived');
  assert.ok(
    evidence.details.metrics.zygomaticCorrelation < 0.35,
    'the supplied series must win over the model self-report'
  );
});

test('a beauty-filter envelope downgrades a coupling verdict symmetrically', async () => {
  const closed = {
    evaluable: false,
    profileStatus: 'out_of_envelope',
    blockingSignatures: [{ type: 'geometric_warp', magnitude: 0.4 }],
    reason: 'Facial geometry reshaping was detected.',
  };

  for (const status of ['decoupling_detected', 'no_decoupling_detected']) {
    const evidence = await evaluate(analysisFor(lipSyncSeries(), { status }), closed);
    assert.equal(
      evidence.result,
      'perioral_coupling_analysis_out_of_processing_envelope'
    );
    assert.equal(evidence.evidenceClass, 'insufficient');
    assert.equal(evidence.confidence, null);
  }
});

test('an admitted result carries model sample time and never claims calibration', async () => {
  const current = observation();
  const sampledAt = current.observedAt - 2000;
  const evidence = await evaluate(
    analysisFor(lipSyncSeries(), { sampledAt, confidence: 0.72 })
  );

  assert.equal(evidence.result, 'possible_perioral_decoupling');
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.timestamp, sampledAt);
  assert.equal(evidence.details.thresholdsCalibrated, false);
  assert.ok(
    evidence.limitations.some((l) => /uncalibrated/i.test(l)),
    'must state that thresholds are uncalibrated'
  );
  assert.ok(
    evidence.limitations.some((l) => /jaw-driven/i.test(l)),
    'must state that opening is excluded'
  );
  // Authentic medical confounders must be named, not discovered later.
  assert.ok(evidence.limitations.some((l) => /paralys|nerve|toxin/i.test(l)));
});

test('a negative result never implies authenticity', async () => {
  const evidence = await evaluate(
    analysisFor(authenticSeries(), {
      status: 'no_decoupling_detected',
      confidence: 0.6,
    })
  );

  assert.equal(evidence.result, 'no_perioral_decoupling_detected');
  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.ok(!/authentic|genuine|real/i.test(evidence.result));
  assert.ok(
    evidence.limitations.some((l) => /does not establish natural origin/i.test(l))
  );
});

// ---------------------------------------------------------------------------
// Privacy: this provider must never receive or retain landmark coordinates.
// ---------------------------------------------------------------------------

test('coordinate-bearing fields are dropped by the normalizer', () => {
  const normalized = normalizePerioralCouplingResult({
    status: 'decoupling_detected',
    series: {
      cornerElevation: [0.1, 0.2],
      cheekElevation: [0.1, 0.2],
      // A hostile or careless worker attaching biometrics.
      landmarks: [{ x: 0.1, y: 0.2 }],
      points: [{ x: 0.3, y: 0.4 }],
    },
    landmarks: [{ x: 0.5, y: 0.6 }],
    faceTemplate: [0.1, 0.2, 0.3],
  });

  const serialized = JSON.stringify(normalized);
  assert.ok(!serialized.includes('landmarks'), 'landmarks must not survive');
  assert.ok(!serialized.includes('faceTemplate'), 'templates must not survive');
  assert.ok(!/"x":/.test(serialized), 'no coordinate pairs may survive');
  assert.deepEqual(normalized.series.cornerElevation, [0.1, 0.2]);
});

test('emitted evidence declares no landmarks or identity inference', async () => {
  const evidence = await evaluate(analysisFor(lipSyncSeries()));

  assert.equal(evidence.details.rawLandmarksRetained, false);
  assert.equal(evidence.details.identityInferencePerformed, false);
  assert.ok(!/"x":/.test(JSON.stringify(evidence)));
});

test('the normalizer drops non-finite samples rather than zeroing them', () => {
  const normalized = normalizePerioralCouplingResult({
    status: 'insufficient',
    series: { cornerElevation: [0.1, Number.NaN, 'x', 0.3, null] },
  });

  // Zero would mean "did not move", which is a false measurement.
  assert.deepEqual(normalized.series.cornerElevation, [0.1, 0.3]);
  assert.equal(normalized.series.cheekElevation, null);
});

// ---------------------------------------------------------------------------
// Statistics.
// ---------------------------------------------------------------------------

test('correlation handles flat series, lag, and perfect agreement', () => {
  const rising = [1, 2, 3, 4, 5, 6];
  assert.ok(Math.abs(correlation(rising, rising) - 1) < 1e-9);
  assert.ok(Math.abs(correlation(rising, [6, 5, 4, 3, 2, 1]) + 1) < 1e-9);
  // A constant has no direction, so this is null, not zero.
  assert.equal(correlation(rising, [2, 2, 2, 2, 2, 2]), null);
  assert.equal(correlation(rising, [1, 2]), null);

  const wave = Array.from({ length: 40 }, (_, i) => Math.sin(i / 3));
  const delayed = Array.from({ length: 40 }, (_, i) => Math.sin((i - 2) / 3));
  assert.equal(bestLag(wave, delayed, 4).lag, 2, 'should recover a known delay');
  assert.ok(correlationAtLag(wave, delayed, 2) > 0.99);
});

test('standard deviation is zero for a constant series', () => {
  assert.equal(standardDeviation([3, 3, 3, 3]), 0);
  assert.ok(standardDeviation([1, 2, 3, 4]) > 1);
});

test('mismatched series lengths are rejected loudly', () => {
  assert.throws(
    () => measureCoupling({ cornerElevation: [1, 2, 3], cheekElevation: [1, 2] }),
    /same length/
  );
});

test('measurement is deterministic', () => {
  const a = measureCoupling(lipSyncSeries());
  const b = measureCoupling(lipSyncSeries());
  assert.deepEqual(a, b);
});

// A tolerance written in frames silently means different things at different
// capture rates, so it is stated in time and converted.
test('lag tolerance is derived from frame rate, not assumed in frames', () => {
  assert.equal(framesForMilliseconds(70, 30, 2), 2);
  assert.equal(framesForMilliseconds(70, 60, 2), 4);
  assert.equal(framesForMilliseconds(70, 120, 2), 8);
  // Unknown frame rate falls back rather than guessing.
  assert.equal(framesForMilliseconds(70, null, 2), 2);
  assert.equal(framesForMilliseconds(70, 0, 2), 2);
  // Never rounds down to zero, which would demand exact sample alignment.
  assert.equal(framesForMilliseconds(5, 24, 2), 1);
});

test('the record states whether the lag tolerance was assumed', async () => {
  const withRate = await evaluate(
    analysisFor(lipSyncSeries(), { frameRate: 60, confidence: 0.7 })
  );
  assert.equal(withRate.details.lagToleranceAssumed, false);
  assert.equal(withRate.details.lagToleranceFrames, 4);

  const withoutRate = await evaluate(analysisFor(lipSyncSeries()));
  assert.equal(withoutRate.details.lagToleranceAssumed, true);
  assert.equal(withoutRate.details.lagToleranceFrames, 2);
});

// Re-deriving the metrics and then ignoring a flat contradiction would only be
// pretending to verify.
test('a verdict contradicted by its own series is refused', async () => {
  // Claims intact coupling while supplying decoupled series.
  const falseClean = await evaluate(
    analysisFor(lipSyncSeries(), {
      status: 'no_decoupling_detected',
      confidence: 0.9,
    })
  );
  assert.equal(falseClean.result, 'perioral_coupling_analysis_invalid');
  assert.equal(falseClean.details.providerStatus, 'contradicted_by_derived_metrics');
  assert.match(falseClean.details.contradiction, /intact coupling/);

  // Claims intact coupling while the cheek never moved at all.
  const frozenClean = await evaluate(
    analysisFor(frozenCheekSeries(), {
      status: 'no_decoupling_detected',
      confidence: 0.9,
    })
  );
  assert.equal(frozenClean.details.providerStatus, 'contradicted_by_derived_metrics');
  assert.match(frozenClean.details.contradiction, /never moved/);

  // Claims decoupling while the cheek plainly tracked the corners.
  const falseAlarm = await evaluate(
    analysisFor(authenticSeries(), {
      status: 'decoupling_detected',
      confidence: 0.9,
    })
  );
  assert.equal(falseAlarm.details.providerStatus, 'contradicted_by_derived_metrics');
  assert.match(falseAlarm.details.contradiction, /tracked the corners/);
});

test('a verdict consistent with its series passes the contradiction check', async () => {
  const genuine = await evaluate(
    analysisFor(authenticSeries(), {
      status: 'no_decoupling_detected',
      confidence: 0.7,
    })
  );
  assert.equal(genuine.result, 'no_perioral_decoupling_detected');

  const flagged = await evaluate(
    analysisFor(lipSyncSeries(), { status: 'decoupling_detected', confidence: 0.7 })
  );
  assert.equal(flagged.result, 'possible_perioral_decoupling');
});
