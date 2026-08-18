(function exposeFacialTopologies(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.FacialTopologies = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi(root) {
  // A topology adapter maps one tracker's landmark indices onto the taxonomy.
  // It exists so the taxonomy itself can stay free of indices: committing to a
  // specific tracker there would make this layer depend on a browser model, and
  // swapping trackers would mean editing the core rather than adding a file.
  //
  // Resolved by require under Node and off the global under a script tag,
  // matching how postprocess.js and frame-hash.js load.
  const regionsApi =
    typeof require === 'function' ? require('../../regions') : root.FacialRegions;

  const { FACIAL_REGIONS, CONTOUR_RUNS } = regionsApi;

  // A region needs enough points for a shape measure to mean anything. Matches
  // MIN_LANDMARKS in postprocess.js. This is a structural minimum, not a tuned
  // threshold.
  const MIN_REGION_LANDMARKS = 3;

  // Adapter shape:
  //   {
  //     topologyId: string,
  //     landmarkCount: number,
  //     regions: { [regionId]: number[] },
  //     runs:    { [runId]: number[] },   // ordered along the anatomical chain
  //   }
  //
  // `regions` is a plain object of arrays rather than a Map because a Map makes
  // a double assignment structurally impossible, and therefore impossible to
  // catch. Here a double claim can happen, so it is validated.
  //
  // Ordering of `runs` entries is load-bearing: consecutive entries must be
  // anatomically adjacent. An unordered set would not fix the spacing defect
  // this whole structure exists to address.

  // Returns every failure rather than the first, so one run surfaces all of
  // them. An empty array means valid.
  function validateTopology(adapter) {
    if (!adapter || typeof adapter !== 'object') return ['topology is not an object'];

    const errors = [];

    if (typeof adapter.topologyId !== 'string' || adapter.topologyId.length === 0) {
      errors.push('topologyId is missing');
    }

    const landmarkCount = adapter.landmarkCount;
    const countValid = Number.isInteger(landmarkCount) && landmarkCount > 0;
    if (!countValid) {
      errors.push('landmarkCount must be a positive integer');
    }

    const inRange = (index) =>
      Number.isInteger(index) && index >= 0 && (!countValid || index < landmarkCount);

    const regions = adapter.regions || {};
    const runs = adapter.runs || {};

    // Which region claimed each index, so a second claim can name both sides.
    const owner = new Map();

    for (const region of FACIAL_REGIONS) {
      const indices = regions[region.id];

      if (!Array.isArray(indices)) {
        errors.push(`region ${region.id} is missing`);
        continue;
      }

      if (indices.length < MIN_REGION_LANDMARKS) {
        errors.push(
          `region ${region.id} has ${indices.length} landmarks, needs ${MIN_REGION_LANDMARKS}`
        );
      }

      for (const index of indices) {
        if (!inRange(index)) {
          errors.push(`region ${region.id} has out-of-range index ${index}`);
          continue;
        }
        if (owner.has(index)) {
          errors.push(`index ${index} is claimed by both ${owner.get(index)} and ${region.id}`);
          continue;
        }
        owner.set(index, region.id);
      }
    }

    for (const run of CONTOUR_RUNS) {
      const indices = runs[run];

      if (!Array.isArray(indices)) {
        errors.push(`run ${run} is missing`);
        continue;
      }

      if (indices.length < 2) {
        errors.push(`run ${run} has ${indices.length} indices, needs at least 2`);
      }

      for (const index of indices) {
        if (!inRange(index)) {
          errors.push(`run ${run} has out-of-range index ${index}`);
        }
      }
    }

    return errors;
  }

  function regionForIndex(adapter) {
    const map = new Map();
    for (const [id, indices] of Object.entries(adapter?.regions || {})) {
      if (!Array.isArray(indices)) continue;
      for (const index of indices) map.set(index, id);
    }
    return map;
  }

  return { validateTopology, regionForIndex, MIN_REGION_LANDMARKS };
});
