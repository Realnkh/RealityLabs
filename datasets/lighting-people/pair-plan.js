// Chooses which (base, donor) pairs to composite from a dataset manifest.
//
// Pairs are drawn within a single subject and pose, so the two frames differ in
// exactly one respect: the direction of the light. Identity, expression, head
// pose, camera, and framing are all held fixed, which is what makes the
// separation angle a clean label rather than a proxy for something else.

const { separationDeg } = require('./light-direction');

// Thresholds are a measured trade-off, not a guess. Only 20 of Yale B's 64
// directions have a neighbour within 15 degrees, because the rig clusters
// tightly near the frontal axis and thins out further away. At a 15 degree
// consistency threshold the near-donor and far-donor sets are therefore
// disjoint, and the donor's own light direction predicts the label 100% of the
// time. Measured donor leakage across the sweep:
//
//   consistentMax  15 -> 100%   25 -> 70%   35 -> 63%   45 -> 60%
//
// Widening the consistent band lowers leakage but narrows the semantic gap
// between the classes. 35/75 keeps a 40 degree gap while cutting leakage from
// 100% to 63%. Raise --consistent-max further to trade separation for
// independence; the achieved figure is recorded in labels.json either way.
const DEFAULTS = Object.freeze({
  consistentMaxDeg: 35,
  inconsistentMinDeg: 75,
  perGroup: 4,
  seed: 1,
});

// Deterministic PRNG so a given seed always yields the same plan.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function groupKey(image) {
  return `${image.subjectId}::${image.pose ?? 'none'}`;
}

// Only directional sources carry a usable angle; ambient frames have none.
function isDirectional(image) {
  return (
    Number.isFinite(image?.lighting?.azimuthDeg) &&
    Number.isFinite(image?.lighting?.elevationDeg)
  );
}

function groupImages(images) {
  const groups = new Map();
  for (const image of images) {
    if (!isDirectional(image)) continue;
    const key = groupKey(image);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(image);
  }
  return groups;
}

// Spreading `{ perGroup: undefined }` would overwrite the default with
// undefined rather than fall back to it, and every threshold comparison would
// silently become false -- yielding zero pairs with no error. Callers that
// build options from optional CLI flags hit this constantly, so drop unset
// keys before merging.
function withDefaults(options) {
  const provided = Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined)
  );
  return { ...DEFAULTS, ...provided };
}

function planPairs(manifest, options = {}) {
  const config = withDefaults(options);
  const random = mulberry32(config.seed);
  const groups = groupImages(manifest.images ?? []);
  const pairs = [];
  const skipped = [];

  for (const [key, images] of [...groups.entries()].sort()) {
    if (images.length < 2) {
      skipped.push({ group: key, reason: 'fewer than two directional frames' });
      continue;
    }

    const sorted = [...images].sort((a, b) =>
      a.relativePath.localeCompare(b.relativePath)
    );

    // Every base is emitted once per class, using a near donor and a far donor.
    //
    // Sampling the two classes independently looked reasonable but leaked
    // badly: because only certain light directions have close neighbours, the
    // base frames eligible for a consistent pair were a distinct subset. On a
    // 1008-sample corpus, the base frame's own illumination alone predicted the
    // label 88.9% of the time and the donor's 92.8%, so a model could score ~90%
    // by recognising absolute illumination and never comparing a region against
    // its surroundings -- precisely the reasoning the corpus exists to teach.
    //
    // Pairing both donors to a shared base drives that to chance: each base
    // carries one sample of each class, so base identity and base illumination
    // are uninformative by construction.
    const candidates = [];
    for (const base of sorted) {
      const near = [];
      const far = [];
      for (const donor of sorted) {
        if (donor === base) continue;
        const degrees = separationDeg(base.lighting, donor.lighting);
        if (degrees === null) continue;
        if (degrees <= config.consistentMaxDeg) near.push({ donor, degrees });
        else if (degrees >= config.inconsistentMinDeg) far.push({ donor, degrees });
      }
      if (near.length > 0 && far.length > 0) candidates.push({ base, near, far });
    }

    if (candidates.length === 0) {
      skipped.push({
        group: key,
        reason: 'no base frame has both a near and a far donor',
      });
      continue;
    }

    const pool = [...candidates];
    const take = Math.min(config.perGroup, pool.length);
    for (let n = 0; n < take; n += 1) {
      const chosen = pool.splice(Math.floor(random() * pool.length), 1)[0];
      const near = chosen.near[Math.floor(random() * chosen.near.length)];
      const far = chosen.far[Math.floor(random() * chosen.far.length)];

      for (const [pick, label] of [
        [near, 'lighting_consistent'],
        [far, 'lighting_inconsistent'],
      ]) {
        pairs.push({
          group: key,
          subjectId: chosen.base.subjectId,
          pose: chosen.base.pose,
          label,
          separationDeg: Number(pick.degrees.toFixed(3)),
          base: {
            relativePath: chosen.base.relativePath,
            lighting: chosen.base.lighting,
          },
          donor: {
            relativePath: pick.donor.relativePath,
            lighting: pick.donor.lighting,
          },
        });
      }
    }
  }

  return { pairs, skipped, config };
}

module.exports = { planPairs, groupImages, withDefaults, DEFAULTS };
