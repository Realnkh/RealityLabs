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

const fs = require('node:fs');
const path = require('node:path');

const { FACIAL_REGIONS, CONTOUR_RUNS } = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
);
const mediapipe468 = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/topologies/mediapipe-468'
);

const CANONICAL = path.join(
  __dirname,
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/topologies/canonical/canonical_face_model.obj'
);

function canonicalVertices() {
  return fs
    .readFileSync(CANONICAL, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('v '))
    .map((line) => {
      const [, x, y, z] = line.split(/\s+/);
      return { x: Number(x), y: Number(y), z: Number(z) };
    });
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

test('the derived map is structurally valid', () => {
  assert.deepEqual(validateTopology(mediapipe468), []);
});

test('the canonical model still matches the shape the derivation assumed', () => {
  const V = canonicalVertices();
  assert.equal(V.length, 468);
  assert.equal(mediapipe468.landmarkCount, 468);
  assert.equal(mediapipe468.topologyId, 'mediapipe-468');
});

// Thresholds are applied without reference to which side of the midline a
// vertex falls on, so a rule catching arbitrary vertices would almost certainly
// produce unequal counts. This cannot live in validateTopology: the adapter
// carries indices and no coordinates, so only the derivation can check it.
test('every bilateral region derives symmetrically', () => {
  const V = canonicalVertices();
  for (const region of FACIAL_REGIONS) {
    if (!region.bilateral) continue;
    const indices = mediapipe468.regions[region.id];
    const left = indices.filter((index) => V[index].x > 0.35).length;
    const right = indices.filter((index) => V[index].x < -0.35).length;
    assert.equal(left, right, `${region.id} is skewed: ${left} left, ${right} right`);
  }
});

// nasal_ala claimed 86 of 468 on the first derivation -- the whole lower third
// of the nose. This forces the bounds to stay tightened rather than letting a
// too-greedy region be inherited because the structural checks pass.
test('no region claims an implausible share of the mesh', () => {
  for (const [id, indices] of Object.entries(mediapipe468.regions)) {
    const share = indices.length / mediapipe468.landmarkCount;
    assert.ok(share < 0.12, `${id} claims ${indices.length} of 468 (${(share * 100).toFixed(1)}%)`);
  }
});

// Ordering is what makes a run a contour. A run ordered wrongly -- sorted along
// an axis, say -- would put non-adjacent landmarks next to each other and
// reintroduce the very defect runs exist to remove, while still passing every
// structural check. Consecutive entries must actually be close together.
test('consecutive entries within a run are genuinely adjacent', () => {
  const V = canonicalVertices();

  const all = [];
  for (let i = 0; i < V.length; i += 1) {
    for (let j = i + 1; j < V.length; j += 1) all.push(distance(V[i], V[j]));
  }
  all.sort((a, b) => a - b);
  const median = all[Math.floor(all.length / 2)];

  for (const run of CONTOUR_RUNS) {
    const indices = mediapipe468.runs[run];
    let worst = 0;
    for (let k = 1; k < indices.length; k += 1) {
      worst = Math.max(worst, distance(V[indices[k]], V[indices[k - 1]]));
    }
    assert.ok(
      worst < median / 2,
      `run ${run} has a ${worst.toFixed(2)} gap against a median vertex distance of ${median.toFixed(2)}`
    );
  }
});

test('every rigid region is populated, since the alignment basis depends on it', () => {
  const { RIGIDITY_CLASS } = require(
    '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
  );
  const rigid = FACIAL_REGIONS.filter((region) => region.rigidity === RIGIDITY_CLASS.RIGID);
  for (const region of rigid) {
    assert.ok(
      mediapipe468.regions[region.id].length >= MIN_REGION_LANDMARKS,
      `${region.id} is the alignment anchor and must be populated`
    );
  }
});
