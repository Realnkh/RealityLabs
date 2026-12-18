const test = require('node:test');
const assert = require('node:assert/strict');

const { RIGIDITY_CLASS, FACIAL_REGIONS, CONTOUR_RUNS } = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
);

// Pinned so a rename is a deliberate edit rather than a silent break. A topology
// adapter keys its index lists off these ids, so changing one without changing
// the adapter would leave a region silently unpopulated.
const EXPECTED_IDS = [
  'nasion_bridge',
  'orbital_rim',
  'mandible_jawline',
  'chin_mentum',
  'forehead_frontalis',
  'brow_ridge',
  'eyelid_aperture',
  'nasal_ala',
  'cheek_malar',
  'nasolabial_fold',
  'lip_vermilion',
  'oral_commissure',
];

test('region ids are unique and stable', () => {
  const ids = FACIAL_REGIONS.map((region) => region.id);
  assert.deepEqual([...ids].sort(), [...EXPECTED_IDS].sort());
  assert.equal(new Set(ids).size, ids.length);
});

test('every region carries a known rigidity class', () => {
  const valid = new Set(Object.values(RIGIDITY_CLASS));
  for (const region of FACIAL_REGIONS) {
    assert.ok(valid.has(region.rigidity), `${region.id} has rigidity ${region.rigidity}`);
  }
});

test('the alignment basis and the articulated path both have members', () => {
  const rigid = FACIAL_REGIONS.filter((r) => r.rigidity === RIGIDITY_CLASS.RIGID);
  const articulated = FACIAL_REGIONS.filter((r) => r.rigidity === RIGIDITY_CLASS.ARTICULATED);
  // A similarity fit needs more than one anchor region to be meaningful, and
  // the articulated path needs something to run on.
  assert.ok(rigid.length >= 2, 'need at least two rigid regions');
  assert.ok(articulated.length >= 1, 'need at least one articulated region');
});

test('every contourRuns entry names a real run', () => {
  const runs = new Set(CONTOUR_RUNS);
  for (const region of FACIAL_REGIONS) {
    assert.ok(Array.isArray(region.contourRuns), `${region.id} contourRuns must be an array`);
    for (const run of region.contourRuns) {
      assert.ok(runs.has(run), `${region.id} names unknown run ${run}`);
    }
  }
});

test('every contour run is claimed by at least one region', () => {
  const claimed = new Set(FACIAL_REGIONS.flatMap((region) => region.contourRuns));
  for (const run of CONTOUR_RUNS) {
    assert.ok(claimed.has(run), `run ${run} is never referenced`);
  }
});

test('the taxonomy is frozen', () => {
  assert.ok(Object.isFrozen(FACIAL_REGIONS));
  assert.ok(Object.isFrozen(CONTOUR_RUNS));
  assert.ok(Object.isFrozen(RIGIDITY_CLASS));
  assert.ok(FACIAL_REGIONS.every((region) => Object.isFrozen(region)));
  assert.ok(FACIAL_REGIONS.every((region) => Object.isFrozen(region.contourRuns)));
});
