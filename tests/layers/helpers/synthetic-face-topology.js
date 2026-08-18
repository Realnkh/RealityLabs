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

// Where each region's points sit, as [centreX, centreY, spreadX, spreadY]. The
// numbers are loosely anatomical but their real job is conditioning: the two
// rigid regions must span a decent 2D area or the similarity fit anchored on
// them is ill-posed. nasion_bridge is a tall narrow ellipse on the midline and
// orbital_rim a wide flat one, so together they cover both axes.
const LAYOUT = {
  nasion_bridge: [0.5, 0.44, 0.012, 0.075],
  orbital_rim: [0.5, 0.4, 0.17, 0.04],
  mandible_jawline: [0.5, 0.66, 0.15, 0.06],
  chin_mentum: [0.5, 0.74, 0.04, 0.02],
  forehead_frontalis: [0.5, 0.24, 0.11, 0.03],
  brow_ridge: [0.5, 0.33, 0.14, 0.02],
  eyelid_aperture: [0.5, 0.4, 0.12, 0.025],
  nasal_ala: [0.5, 0.52, 0.045, 0.018],
  cheek_malar: [0.5, 0.52, 0.165, 0.045],
  nasolabial_fold: [0.5, 0.56, 0.09, 0.035],
  lip_vermilion: [0.5, 0.62, 0.07, 0.025],
  oral_commissure: [0.5, 0.62, 0.095, 0.012],
};

// Deterministic in [-1, 1]. Tests must not use Math.random: a fixture that
// changes between runs turns a real regression into a flake.
function wobble(index, frame) {
  return Math.sin(index * 12.9898 + frame * 78.233);
}

// One frame of a synthetic face.
//
// `perturb` names a region whose points get non-rigid jitter of `amount`, which
// is what makes a region-limited change testable. The jitter is per-point and
// per-frame, so it is not a rigid transform and Procrustes cannot absorb it.
function facePoints(topology, { perturb = null, amount = 0, frame = 0 } = {}) {
  const points = new Array(topology.landmarkCount);
  const perturbed = perturb ? new Set(topology.regions[perturb]) : null;

  for (const [id, [cx, cy, spreadX, spreadY]] of Object.entries(LAYOUT)) {
    const indices = topology.regions[id];
    indices.forEach((index, k) => {
      const angle = (k / indices.length) * Math.PI * 2;
      let x = cx + spreadX * Math.cos(angle);
      let y = cy + spreadY * Math.sin(angle);
      if (perturbed && perturbed.has(index)) {
        x += wobble(index, frame) * amount;
        y += wobble(index + 7, frame) * amount;
      }
      points[index] = { x, y };
    });
  }

  return points;
}

// Jitters the rigid anchor itself, which must make the provider abstain rather
// than report every other region as anomalous.
function framesWithUnstableAnchor(topology, frameCount = 4, amount = 0.015) {
  return Array.from({ length: frameCount }, (_, frame) => {
    const points = facePoints(topology);
    for (const index of rigidIndices(topology)) {
      points[index] = {
        x: points[index].x + wobble(index, frame) * amount,
        y: points[index].y + wobble(index + 3, frame) * amount,
      };
    }
    return points;
  });
}

// A moving face.
//
// Every non-rigid region deforms smoothly, which is what natural muscle-driven
// motion looks like: bounded second derivative. The rigid anchor is left alone,
// because a moving anchor makes the provider abstain and there would be nothing
// to measure.
//
// `jerkyRegion` additionally gets sign-alternating motion of the same amplitude
// -- the same displacement with no mechanical smoothness, standing in for a
// generator that produces each frame independently.
//
// The per-point factor matters: a uniform shift would translate the region
// rather than deform it, and translation is removed with the centroid, so it
// would read as static and abstain.
// The amplitudes only need to clear the static floor. The roughness ratio is
// scale-free -- it depends on the shape of the trajectory, not its size -- so
// the scores below are set by the period and the sign pattern, not by these
// numbers. They are sized to be realistic for speech: a few percent of face
// width per frame.
function movingFrames(
  topology,
  { frameCount = 20, jerkyRegion = null, smoothAmount = 0.04, jerkyAmount = 0.02 } = {}
) {
  const anchored = new Set(rigidIndices(topology));
  const jerky = jerkyRegion ? new Set(topology.regions[jerkyRegion]) : null;

  return Array.from({ length: frameCount }, (_, frame) => {
    const smoothPhase = Math.sin((frame / frameCount) * Math.PI * 2);
    const jerkSign = frame % 2 === 0 ? 1 : -1;

    return facePoints(topology).map((point, index) => {
      if (anchored.has(index)) return point;

      const fx = wobble(index, 0);
      const fy = wobble(index + 11, 0);

      let x = point.x + smoothPhase * smoothAmount * fx;
      let y = point.y + smoothPhase * smoothAmount * fy;

      if (jerky && jerky.has(index)) {
        x += jerkSign * jerkyAmount * fx;
        y += jerkSign * jerkyAmount * fy;
      }

      return { x, y };
    });
  });
}

// Rotates whole regions about their own centroids -- a hinge, which is what a
// mandible does -- while adding a small sign-alternating shape jitter on top.
//
// This is the case local alignment exists for. The rotation is large and smooth,
// so it inflates the first-difference term; without removing it, the jerky
// shape change underneath is diluted in the ratio and reads as consistent. An
// articulated region gets its rotation fitted away, so the jitter dominates and
// is seen. The same signal in a deformable region stays masked.
function hingeFrames(
  topology,
  regionIds,
  { frameCount = 20, rotation = 0.25, jitter = 0.004 } = {}
) {
  return Array.from({ length: frameCount }, (_, frame) => {
    const angle = Math.sin((frame / frameCount) * Math.PI * 2) * rotation;
    const sign = frame % 2 === 0 ? 1 : -1;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    const base = facePoints(topology);
    const out = base.slice();

    for (const id of regionIds) {
      const indices = topology.regions[id];
      const points = indices.map((index) => base[index]);
      const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
      const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;

      for (const index of indices) {
        const dx = base[index].x - cx;
        const dy = base[index].y - cy;
        out[index] = {
          x: cx + dx * cos - dy * sin + sign * jitter * wobble(index, 0),
          y: cy + dx * sin + dy * cos + sign * jitter * wobble(index + 11, 0),
        };
      }
    }

    return out;
  });
}

module.exports = {
  buildSyntheticTopology,
  movingFrames,
  hingeFrames,
  indicesFor,
  rigidIndices,
  facePoints,
  framesWithUnstableAnchor,
  wobble,
  LAYOUT,
  PER_REGION,
  CONTOUR_RUNS,
};
