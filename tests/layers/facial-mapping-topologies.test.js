const test = require('node:test');
const assert = require('node:assert/strict');

const { validateTopology, regionForIndex, MIN_REGION_LANDMARKS } = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/topologies'
);
const { buildSyntheticTopology } = require('./helpers/synthetic-face-topology');

test('a well-formed topology produces no errors', () => {
  assert.deepEqual(validateTopology(buildSyntheticTopology()), []);
});

test('an under-populated region is rejected', () => {
  const topology = buildSyntheticTopology();
  topology.regions.cheek_malar = [0, 1];
  assert.ok(validateTopology(topology).some((error) => error.includes('cheek_malar')));
});

test('a missing region is rejected', () => {
  const topology = buildSyntheticTopology();
  delete topology.regions.nasion_bridge;
  assert.ok(validateTopology(topology).some((error) => error.includes('nasion_bridge')));
});

test('an out-of-range index is rejected', () => {
  const topology = buildSyntheticTopology();
  topology.regions.chin_mentum = [0, 1, 9999];
  assert.ok(validateTopology(topology).some((error) => error.includes('9999')));
});

test('a negative index is rejected', () => {
  const topology = buildSyntheticTopology();
  topology.regions.chin_mentum = [0, 1, -3];
  assert.ok(validateTopology(topology).some((error) => error.includes('-3')));
});

// A Map would make this structurally impossible and therefore untested. The
// adapter uses a plain object of arrays so a double claim can happen and be
// caught.
test('one index claimed by two regions is rejected', () => {
  const topology = buildSyntheticTopology();
  const stolen = topology.regions.cheek_malar[0];
  topology.regions.chin_mentum = [...topology.regions.chin_mentum, stolen];
  assert.ok(validateTopology(topology).some((error) => error.includes(String(stolen))));
});

test('a run with fewer than two indices is rejected', () => {
  const topology = buildSyntheticTopology();
  topology.runs.jaw_contour = [0];
  assert.ok(validateTopology(topology).some((error) => error.includes('jaw_contour')));
});

test('a missing run is rejected', () => {
  const topology = buildSyntheticTopology();
  delete topology.runs.lip_inner;
  assert.ok(validateTopology(topology).some((error) => error.includes('lip_inner')));
});

// Matching verifyReceipt: one run surfaces every problem rather than making the
// caller fix them one at a time.
test('every failure is reported, not just the first', () => {
  const topology = buildSyntheticTopology();
  topology.regions.cheek_malar = [0];
  topology.runs.lip_inner = [];
  assert.ok(validateTopology(topology).length >= 2);
});

test('a malformed topology is rejected without throwing', () => {
  assert.deepEqual(validateTopology(null), ['topology is not an object']);
  assert.deepEqual(validateTopology('nope'), ['topology is not an object']);
});

test('a missing topologyId or landmarkCount is rejected', () => {
  const topology = buildSyntheticTopology();
  delete topology.topologyId;
  topology.landmarkCount = 0;
  const errors = validateTopology(topology);
  assert.ok(errors.some((error) => error.includes('topologyId')));
  assert.ok(errors.some((error) => error.includes('landmarkCount')));
});

test('regionForIndex maps each claimed index to its region', () => {
  const topology = buildSyntheticTopology();
  const map = regionForIndex(topology);
  for (const [id, indices] of Object.entries(topology.regions)) {
    for (const index of indices) assert.equal(map.get(index), id);
  }
});

test('the minimum is three landmarks, matching MIN_LANDMARKS in postprocess', () => {
  assert.equal(MIN_REGION_LANDMARKS, 3);
});
