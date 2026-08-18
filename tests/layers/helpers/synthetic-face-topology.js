const { FACIAL_REGIONS, CONTOUR_RUNS } = require(
  '../../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
);

// Six per region so that a region owning two runs still gives each run three
// indices -- above the two-index minimum, and enough for a run to contain more
// than a single spacing distance.
const PER_REGION = 6;

// A topology with no anatomy in it. Every region gets a disjoint contiguous
// block of indices, and each run takes a share of the block belonging to the
// region that names it. Tests needing geometry supply their own coordinates;
// this only supplies the index structure.
function buildSyntheticTopology() {
  const regions = {};
  FACIAL_REGIONS.forEach((region, n) => {
    regions[region.id] = Array.from({ length: PER_REGION }, (_, k) => n * PER_REGION + k);
  });

  const runs = {};
  for (const region of FACIAL_REGIONS) {
    const owned = region.contourRuns;
    if (owned.length === 0) continue;
    const share = Math.floor(PER_REGION / owned.length);
    owned.forEach((run, n) => {
      runs[run] = regions[region.id].slice(n * share, n * share + share);
    });
  }

  return {
    topologyId: 'synthetic',
    landmarkCount: FACIAL_REGIONS.length * PER_REGION,
    regions,
    runs,
  };
}

// The index block belonging to one region, for tests that perturb a single
// region and leave the rest alone.
function indicesFor(topology, regionId) {
  return topology.regions[regionId];
}

// Every index the taxonomy marks rigid. This is the alignment basis, so tests
// that need a trustworthy or an untrustworthy anchor both start here.
function rigidIndices(topology) {
  const { RIGIDITY_CLASS } = require(
    '../../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
  );
  return FACIAL_REGIONS.filter((region) => region.rigidity === RIGIDITY_CLASS.RIGID).flatMap(
    (region) => topology.regions[region.id]
  );
}

module.exports = { buildSyntheticTopology, indicesFor, rigidIndices, PER_REGION, CONTOUR_RUNS };
