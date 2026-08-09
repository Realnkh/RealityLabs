const test = require('node:test');
const assert = require('node:assert/strict');

const layer04 = require('../../src/layers/layer-04-integrity-freshness');

const OBSERVATION = Object.freeze({
  observationId: 'obs-1',
  sourceName: 'Primary screen',
  observedAt: Date.now(),
});

// Hashes chosen so the distances are exact and obvious.
const A = '0000000000000000';
const A_NOISY = '0000000000000001'; // distance 1
const A_NEAR = '000000000000000f'; // distance 4
const MID = '00000000000000ff'; // distance 8
const B = 'ffffffffffffffff'; // distance 64

function normalized(overrides = {}) {
  return {
    modality: 'screen_frame_summary',
    fingerprint: 'f'.repeat(64),
    previousFingerprint: '',
    perceptualHash: A,
    recentPerceptualHashes: [],
    ...overrides,
  };
}

async function evaluate(overrides) {
  return layer04.evaluate({
    observation: OBSERVATION,
    normalized: normalized(overrides),
  });
}

test('the first sample of a session is insufficient, not a pass', async () => {
  const evidence = await evaluate({ recentPerceptualHashes: [] });

  assert.equal(evidence.result, 'baseline_established');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

// The distinction the old exact-digest comparison could not express: a test
// that ran and found nothing is not the same as a test that could not run.
test('a comparison that ran reports probabilistic_negative, not insufficient', async () => {
  const evidence = await evaluate({ recentPerceptualHashes: [A_NOISY] });

  assert.equal(evidence.result, 'no_change_between_samples');
  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.equal(evidence.details.hammingDistance, 1);
});

test('a missing hash cannot be compared and stays insufficient', async () => {
  const evidence = await evaluate({
    perceptualHash: null,
    recentPerceptualHashes: [A],
  });

  assert.equal(evidence.result, 'perceptual_hash_unavailable');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('a malformed stored hash is dropped rather than compared', async () => {
  const evidence = await evaluate({ recentPerceptualHashes: ['nonsense'] });

  // The bad entry is filtered out, leaving no previous sample at all.
  assert.equal(evidence.result, 'baseline_established');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('small noise reads as no change; a different screen reads as changed', async () => {
  const stable = await evaluate({ recentPerceptualHashes: [A_NEAR] });
  const changed = await evaluate({ recentPerceptualHashes: [B] });
  const minor = await evaluate({ recentPerceptualHashes: [MID] });

  assert.equal(stable.result, 'no_change_between_samples');
  assert.equal(changed.result, 'content_changed_between_samples');
  assert.equal(minor.result, 'minor_variation_between_samples');
  // All three are negative results for the tested signal. Ordinary screen
  // activity is not evidence of tampering.
  for (const evidence of [stable, changed, minor]) {
    assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  }
});

// Ordinary change must never become a manipulation signal.
test('no screen-path result is ever a positive or determinate finding', async () => {
  for (const history of [[A_NOISY], [B], [MID], [A, B, A, B]]) {
    const evidence = await evaluate({ recentPerceptualHashes: history });
    assert.ok(
      ['insufficient', 'probabilistic_negative'].includes(evidence.evidenceClass),
      `${evidence.result} produced ${evidence.evidenceClass}`
    );
  }
});

test('a recurring frame after material change is recorded but not promoted', async () => {
  const evidence = await evaluate({
    perceptualHash: A,
    // most recent first: content moved away and came back
    recentPerceptualHashes: [B, B, A_NOISY, B],
  });

  assert.equal(evidence.details.recurrenceTested, true);
  assert.equal(evidence.details.recurrenceDetected, true);
  assert.equal(evidence.details.recurrenceGapSamples, 2);
  // Recorded as an observation, never as suspicion.
  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.match(
    evidence.limitations.join(' '),
    /ordinary — a returning window or a looping video/i
  );
});

test('a run of still samples is not a recurrence', async () => {
  const evidence = await evaluate({
    perceptualHash: A,
    recentPerceptualHashes: [A_NOISY, A_NEAR, A_NOISY],
  });

  assert.equal(evidence.details.recurrenceDetected, false);
});

test('recurrence is not tested until there is enough history', async () => {
  const evidence = await evaluate({ recentPerceptualHashes: [B, A_NOISY] });

  assert.equal(evidence.details.recurrenceTested, false);
  assert.equal(evidence.details.recurrenceDetected, false);
});

test('the exact digest is still recorded alongside the perceptual result', async () => {
  const evidence = await evaluate({
    previousFingerprint: 'a'.repeat(64),
    recentPerceptualHashes: [A_NOISY],
  });

  // The digest moved but the perceptual hash did not — exactly the case the
  // old comparison reported as a change.
  assert.equal(evidence.details.exactDigestChanged, true);
  assert.equal(evidence.result, 'no_change_between_samples');
});

test('every screen-path record states its uncalibrated thresholds', async () => {
  const evidence = await evaluate({ recentPerceptualHashes: [A_NOISY] });

  assert.match(evidence.limitations.join(' '), /uncalibrated/i);
  assert.match(evidence.limitations.join(' '), /does not establish source-file integrity/i);
  assert.equal(evidence.details.stableThreshold, 4);
  assert.equal(evidence.details.changedThreshold, 12);
});
