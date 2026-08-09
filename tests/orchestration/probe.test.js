const test = require('node:test');
const assert = require('node:assert/strict');

const {
  PROBE_SCENARIOS,
  SCENARIO_IDS,
  buildProbeRequest,
} = require('../../src/orchestration/probe');
const {
  runValidationSession,
} = require('../../src/orchestration/validation-session');

async function runProbe(scenario) {
  const { request } = buildProbeRequest({ scenario });
  const result = await runValidationSession(request, { trace: true });

  return {
    result,
    manipulation: result.assessments.find(
      (assessment) => assessment.claim === 'manipulation'
    ),
    evidenceByLayer: Object.fromEntries(
      result.trace.evidence.map((item) => [String(item.layer), item])
    ),
  };
}

test('every advertised scenario is buildable and self-describing', () => {
  assert.equal(PROBE_SCENARIOS.length, SCENARIO_IDS.length);
  for (const scenario of PROBE_SCENARIOS) {
    assert.ok(scenario.name.length > 0);
    assert.ok(scenario.summary.length > 0);
    assert.equal(buildProbeRequest({ scenario: scenario.id }).scenario, scenario.id);
  }
});

test('an unknown scenario falls back to baseline instead of throwing', () => {
  assert.equal(buildProbeRequest({ scenario: 'not-a-scenario' }).scenario, 'baseline');
});

test('a probe never claims to be a screen capture', () => {
  const { request } = buildProbeRequest({ scenario: 'lighting_anomaly' });

  assert.match(request.source.id, /^probe:/);
  assert.match(request.source.name, /probe/i);
  assert.match(request.source.name, /no capture/i);
});

test('baseline probe leaves manipulation unresolved with no connected provider', async () => {
  const { manipulation, result } = await runProbe('baseline');

  assert.equal(manipulation.status, 'unresolved');
  assert.deepEqual(result.trace.connectedProviders, {
    lighting: false,
    facialMapping: false,
    syntheticMedia: false,
    processingProfile: false,
  });
});

test('negative results from every provider still do not support the claim', async () => {
  const { manipulation, evidenceByLayer } = await runProbe('clean_negatives');

  assert.equal(evidenceByLayer['6A'].evidenceClass, 'probabilistic_negative');
  assert.equal(evidenceByLayer['6B'].evidenceClass, 'probabilistic_negative');
  assert.equal(evidenceByLayer['6C'].evidenceClass, 'probabilistic_negative');
  // The ceiling for "we tested and found nothing" is unresolved, never supported.
  assert.equal(manipulation.status, 'unresolved');
});

test('a bound fresh lighting anomaly moves manipulation to suspicious', async () => {
  const { manipulation, evidenceByLayer } = await runProbe('lighting_anomaly');

  assert.equal(evidenceByLayer['6A'].evidenceClass, 'probabilistic_positive');
  assert.equal(manipulation.status, 'suspicious');
});

test('a bound fresh synthetic-media signal moves manipulation to suspicious', async () => {
  const { manipulation, evidenceByLayer } = await runProbe('synthetic_detected');

  assert.equal(evidenceByLayer['6C'].result, 'possible_synthetic_media_detected');
  assert.equal(evidenceByLayer['6C'].evidenceClass, 'probabilistic_positive');
  assert.equal(manipulation.status, 'suspicious');
});

test('a result bound to another frame is rejected, not downweighted', async () => {
  const { manipulation, evidenceByLayer } = await runProbe('binding_failed');

  assert.equal(evidenceByLayer['6C'].result, 'synthetic_media_analysis_binding_failed');
  assert.equal(evidenceByLayer['6C'].evidenceClass, 'insufficient');
  assert.equal(evidenceByLayer['6C'].confidence, null);
  assert.equal(manipulation.status, 'unresolved');
});

test('a result outside the freshness window is rejected with no confidence', async () => {
  const { manipulation, evidenceByLayer } = await runProbe('stale_result');

  assert.equal(evidenceByLayer['6C'].result, 'synthetic_media_analysis_stale');
  assert.equal(evidenceByLayer['6C'].evidenceClass, 'insufficient');
  assert.equal(evidenceByLayer['6C'].confidence, null);
  assert.equal(manipulation.status, 'unresolved');
});

test('heavy processing narrows the 6A test instead of producing a negative', async () => {
  const { evidenceByLayer } = await runProbe('envelope_blocked');

  assert.equal(
    evidenceByLayer['6A'].result,
    'lighting_analysis_out_of_processing_envelope'
  );
  assert.equal(evidenceByLayer['6A'].evidenceClass, 'insufficient');
  assert.equal(evidenceByLayer['6A'].confidence, null);
  assert.equal(evidenceByLayer['6D'].evidenceClass, 'probabilistic_positive');
});
