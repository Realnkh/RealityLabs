const test = require('node:test');
const assert = require('node:assert/strict');

const layer06 = require('../../src/layers/layer-06-manipulation-analysis');

// Layer 6's own contract, kept out of any single subprovider's test file so
// that adding a subprovider does not force an edit to a sibling's tests.
function observation() {
  return {
    observationId: 'observation-layer-06-1',
    observedAt: 1_784_832_000_000,
    fingerprint: 'a'.repeat(64),
  };
}

const EXPECTED_METHODS = [
  'local_visual_telemetry',
  'lighting_consistency_model',
  'facial_mapping_consistency_model',
  'synthetic_media_detection_model',
  'processing_profile_analyzer',
  'composite_boundary_consistency_analysis',
  'perioral_coupling_model',
  'periocular_coupling_model',
];

test('Layer 6 returns one evidence record per subprovider, in a stable order', async () => {
  const evidence = await layer06.evaluate({
    observation: observation(),
    normalized: {
      lumaMean: 110,
      lumaVariance: 400,
      edgeDensity: 0.2,
    },
  });

  assert.equal(evidence.length, EXPECTED_METHODS.length);
  assert.deepEqual(
    evidence.map((record) => record.method),
    EXPECTED_METHODS
  );
});

test('Layer 6 never merges subprovider confidences into a house opinion', async () => {
  const evidence = await layer06.evaluate({
    observation: observation(),
    normalized: {
      lumaMean: 110,
      lumaVariance: 400,
      edgeDensity: 0.2,
    },
  });

  // Every record keeps its own voice: no averaging, no shared aggregate.
  for (const record of evidence) {
    assert.equal(record.claim, 'manipulation');
    assert.ok(Object.hasOwn(record, 'confidence'));
    assert.ok(Object.hasOwn(record, 'evidenceClass'));
  }
  assert.equal(
    new Set(evidence.map((record) => record.evidenceId)).size,
    evidence.length
  );
});

test('subproviders declare distinct independence groups', async () => {
  const evidence = await layer06.evaluate({
    observation: observation(),
    normalized: {
      lumaMean: 110,
      lumaVariance: 400,
      edgeDensity: 0.2,
    },
  });

  // Two providers sharing a group are one voice at Layer 10. Distinctness is
  // the property that makes seating another member worth anything.
  const groups = evidence.map((record) => record.independenceGroup);
  assert.equal(new Set(groups).size, groups.length);
});

test('every subprovider abstains rather than guessing when no model is connected', async () => {
  const evidence = await layer06.evaluate({
    observation: observation(),
    normalized: {
      lumaMean: 110,
      lumaVariance: 400,
      edgeDensity: 0.2,
    },
  });

  for (const record of evidence) {
    assert.equal(record.evidenceClass, 'insufficient');
    assert.equal(record.confidence, null);
  }
});
