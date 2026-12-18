# Facial Region Taxonomy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Layer 6B's facial geometry check region-aware — aligning on rigid landmarks, measuring each anatomical region separately, and fixing the contour-continuity defect that measures spacing across unrelated landmarks.

**Architecture:** A frozen semantic taxonomy (`regions.js`) carrying zero landmark indices, consumed by a renderer-side postprocess that receives a topology adapter by injection. The adapter maps one tracker's indices onto regions and contour runs. Alignment happens on the rigid set only; every other region is measured against that frame by trajectory smoothness rather than displacement magnitude.

**Tech Stack:** Plain CommonJS, no build step, no runtime dependencies. `node --test` for tests. Windows-first harness — use `npm.cmd`.

**Spec:** [docs/superpowers/specs/2026-08-17-facial-region-taxonomy-design.md](../specs/2026-08-17-facial-region-taxonomy-design.md)

## Global Constraints

- Node 22+. Plain CommonJS (`require`/`module.exports`). No build step, no new dependencies.
- Use `npm.cmd` on this harness, not `npm`.
- **Renderer modules use the UMD wrapper.** `postprocess.js` and `regions.js` may load by `require` *or* by script tag. No postprocess module currently requires a sibling — preserve that. The topology adapter is **injected as an option**, never imported.
- **Raw pixels, patch tensors, embeddings, face crops, and landmark coordinates stay inside the renderer.** Only scalars, counts, and normalized bounds cross the boundary.
- **Never promote a negative or consistent result into proof of authenticity.** Result strings must not imply authenticity.
- **Absent is never zero.** A region that cannot be measured is omitted from the map, never emitted as `0` or `1`.
- **6B emits exactly one evidence record.** Region scalars live in `details.metrics.regions`. Never create per-region evidence records.
- `MIN_LANDMARKS = 3`, `MIN_FRAMES = 2` already exist in `postprocess.js`. Reuse them.
- New constants, all provisional and each requiring a comment saying so: `MIN_REGION_LANDMARKS = 3`, `MIN_ALIGNMENT_QUALITY = 0.5`, `RIGID_RESIDUAL_SCALE = 0.04`, `SHAPE_ROUGHNESS_SCALE = 0.5`, `MIN_REGION_MOTION = residualScale / 4`.
- Existing `residualScale` default is `0.08`. `consistencyFrom(residual, scale)` is `1 / (1 + residual / scale)`.
- **Backward compatibility is required.** All 486 existing tests must stay green. When no `topology` is supplied, behaviour is unchanged and no `regions` map is emitted.

---

## File Structure

```
src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/
  regions.js                              CREATE  frozen taxonomy, zero indices
  model-result.js                         MODIFY  validate regions map + alignmentQuality
  runtime/postprocess.js                  MODIFY  rigid alignment, region scalars, run-aware contour
  runtime/topologies/index.js             CREATE  validateTopology, regionForIndex
  runtime/topologies/mediapipe-468.js     CREATE  derived index map (generated, committed)
  runtime/topologies/canonical/
    canonical_face_model.obj              EXISTS  source geometry, committed
    PROVENANCE.md                         EXISTS  origin, hash, licence, frame
    derive.js                             CREATE  reproducible derivation script

tests/layers/
  facial-regions.test.js                  CREATE  taxonomy well-formedness
  facial-mapping-topologies.test.js       CREATE  validateTopology + derived map
  facial-mapping-postprocess.test.js      MODIFY  region behaviour + privacy walk
  facial-mapping-consistency.test.js      MODIFY  model-result validation
  helpers/synthetic-face-topology.js      CREATE  test fixture used by tasks 3-6
```

**Responsibilities.** `regions.js` is pure frozen data — no logic, no indices, no thresholds. `topologies/index.js` holds only structural validation. `derive.js` is offline tooling that reads the canonical model and emits `mediapipe-468.js`; it never runs at runtime. `postprocess.js` keeps all measurement logic and remains the privacy boundary.

---

### Task 1: The region taxonomy

**Files:**
- Create: `src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions.js`
- Test: `tests/layers/facial-regions.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `RIGIDITY_CLASS` (`{ RIGID: 'rigid', ARTICULATED: 'articulated', DEFORMABLE: 'deformable' }`), `FACIAL_REGIONS` (frozen array of `{ id, rigidity, bilateral, muscleDrive, contourRuns }`), `CONTOUR_RUNS` (frozen array of 9 run id strings).

- [ ] **Step 1: Write the failing test**

Create `tests/layers/facial-regions.test.js`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');

const { RIGIDITY_CLASS, FACIAL_REGIONS, CONTOUR_RUNS } = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
);

// Pinned so a rename is a deliberate edit rather than a silent break.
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
  const ids = FACIAL_REGIONS.map((r) => r.id);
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
  // A similarity fit needs more than one anchor region to be meaningful.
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
  const claimed = new Set(FACIAL_REGIONS.flatMap((r) => r.contourRuns));
  for (const run of CONTOUR_RUNS) {
    assert.ok(claimed.has(run), `run ${run} is never referenced`);
  }
});

test('the taxonomy is frozen', () => {
  assert.ok(Object.isFrozen(FACIAL_REGIONS));
  assert.ok(Object.isFrozen(CONTOUR_RUNS));
  assert.ok(Object.isFrozen(RIGIDITY_CLASS));
  assert.ok(FACIAL_REGIONS.every((r) => Object.isFrozen(r)));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/layers/facial-regions.test.js`
Expected: FAIL — `Cannot find module '.../regions'`

- [ ] **Step 3: Write the implementation**

Create `regions.js`. Note the UMD wrapper — it matches `postprocess.js` and `frame-hash.js` so the file loads under both `require` and a script tag:

```js
(function exposeFacialRegions(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.FacialRegions = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  // The taxonomy is organised by how tissue moves, not by how it looks.
  //
  // RIGID sits on bone and barely moves with expression, so it is the
  // alignment reference and never a measurement target. ARTICULATED is bone on
  // a hinge: its pose varies but its shape must not, so it gets its own local
  // alignment. DEFORMABLE is soft tissue over muscle and is what gets measured.
  //
  // Deformable regions are separated by shared muscle drive rather than by
  // appearance, so that regions which must co-contract stay distinct and their
  // coupling stays observable. Merging cheek into commissure, or brow into
  // forehead, would destroy the relationship that carries the signal.
  //
  // This module holds no landmark indices and no thresholds. Indices belong to
  // a topology adapter; thresholds are forensic judgement and stay in the layer.

  const RIGIDITY_CLASS = Object.freeze({
    RIGID: 'rigid',
    ARTICULATED: 'articulated',
    DEFORMABLE: 'deformable',
  });

  // Anatomically contiguous chains. Membership is what makes adjacent-landmark
  // spacing meaningful: consecutive entries within a run are neighbours, and
  // consecutive entries across two runs are not.
  const CONTOUR_RUNS = Object.freeze([
    'jaw_contour',
    'brow_left',
    'brow_right',
    'eye_ring_left',
    'eye_ring_right',
    'nose_bridge',
    'nose_base',
    'lip_outer',
    'lip_inner',
  ]);

  // `muscleDrive` and `bilateral` are documentation only and are read by
  // nothing. They record the anatomical basis so a later reader can tell
  // whether a proposed change respects it. `bilateral` is not a left/right
  // asymmetry check; that would be a different measurement.
  const region = (id, rigidity, bilateral, muscleDrive, contourRuns) =>
    Object.freeze({
      id,
      rigidity,
      bilateral,
      muscleDrive,
      contourRuns: Object.freeze(contourRuns),
    });

  const { RIGID, ARTICULATED, DEFORMABLE } = RIGIDITY_CLASS;

  const FACIAL_REGIONS = Object.freeze([
    region('nasion_bridge', RIGID, false, 'none (nasal bone)', ['nose_bridge']),
    region('orbital_rim', RIGID, true, 'none (orbital margin)', []),
    region('mandible_jawline', ARTICULATED, true, 'masseter, pterygoid', ['jaw_contour']),
    region('chin_mentum', ARTICULATED, false, 'mentalis', []),
    region('forehead_frontalis', DEFORMABLE, false, 'frontalis', []),
    region('brow_ridge', DEFORMABLE, true, 'frontalis, corrugator, procerus', [
      'brow_left',
      'brow_right',
    ]),
    region('eyelid_aperture', DEFORMABLE, true, 'orbicularis oculi palpebral, levator palpebrae', [
      'eye_ring_left',
      'eye_ring_right',
    ]),
    region('nasal_ala', DEFORMABLE, true, 'nasalis, levator labii superioris alaeque nasi', [
      'nose_base',
    ]),
    region('cheek_malar', DEFORMABLE, true, 'zygomaticus major and minor', []),
    region('nasolabial_fold', DEFORMABLE, true, 'zygomaticus, levator labii', []),
    region('lip_vermilion', DEFORMABLE, true, 'orbicularis oris', ['lip_outer', 'lip_inner']),
    region('oral_commissure', DEFORMABLE, true, 'modiolus convergence', []),
  ]);

  return { RIGIDITY_CLASS, FACIAL_REGIONS, CONTOUR_RUNS };
});
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/layers/facial-regions.test.js`
Expected: PASS, 6 tests

- [ ] **Step 5: Commit**

```bash
git add src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions.js tests/layers/facial-regions.test.js
git commit -m "Add the facial region taxonomy organised by rigidity class"
```

---

### Task 2: Topology adapter contract and validation

**Files:**
- Create: `src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/topologies/index.js`
- Create: `tests/layers/helpers/synthetic-face-topology.js`
- Test: `tests/layers/facial-mapping-topologies.test.js`

**Interfaces:**
- Consumes: `FACIAL_REGIONS`, `CONTOUR_RUNS`, `MIN_REGION_LANDMARKS` from Task 1.
- Produces:
  - `validateTopology(adapter)` → array of error strings, empty when valid. Returns *every* failure, never just the first — matching `verifyReceipt`.
  - `regionForIndex(adapter)` → `Map<number, regionId>`.
  - `MIN_REGION_LANDMARKS` = `3`.
  - Adapter shape: `{ topologyId: string, landmarkCount: number, regions: { [regionId]: number[] }, runs: { [runId]: number[] } }`. `regions` is a plain object rather than a Map so that a double assignment is *possible* and therefore worth validating.
  - Test helper `buildSyntheticTopology()` → a valid adapter over 72 landmarks, used by Tasks 3-6.

- [ ] **Step 1: Write the failing test**

Create `tests/layers/facial-mapping-topologies.test.js`:

```js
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
  topology.regions.cheek_malar = [0];
  const errors = validateTopology(topology);
  assert.ok(errors.some((e) => e.includes('cheek_malar')));
});

test('a missing region is rejected', () => {
  const topology = buildSyntheticTopology();
  delete topology.regions.nasion_bridge;
  assert.ok(validateTopology(topology).some((e) => e.includes('nasion_bridge')));
});

test('an out-of-range index is rejected', () => {
  const topology = buildSyntheticTopology();
  topology.regions.chin_mentum = [0, 1, 9999];
  assert.ok(validateTopology(topology).some((e) => e.includes('9999')));
});

test('one index claimed by two regions is rejected', () => {
  const topology = buildSyntheticTopology();
  const stolen = topology.regions.cheek_malar[0];
  topology.regions.chin_mentum = [...topology.regions.chin_mentum, stolen];
  assert.ok(validateTopology(topology).some((e) => e.includes(String(stolen))));
});

test('a run with fewer than two indices is rejected', () => {
  const topology = buildSyntheticTopology();
  topology.runs.jaw_contour = [0];
  assert.ok(validateTopology(topology).some((e) => e.includes('jaw_contour')));
});

test('every failure is reported, not just the first', () => {
  const topology = buildSyntheticTopology();
  topology.regions.cheek_malar = [0];
  topology.runs.lip_inner = [];
  assert.ok(validateTopology(topology).length >= 2);
});

test('regionForIndex maps each claimed index to its region', () => {
  const topology = buildSyntheticTopology();
  const map = regionForIndex(topology);
  for (const [id, indices] of Object.entries(topology.regions)) {
    for (const i of indices) assert.equal(map.get(i), id);
  }
});

test('the minimum is three landmarks, matching MIN_LANDMARKS', () => {
  assert.equal(MIN_REGION_LANDMARKS, 3);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/layers/facial-mapping-topologies.test.js`
Expected: FAIL — module not found

- [ ] **Step 3: Write the test helper**

Create `tests/layers/helpers/synthetic-face-topology.js`. It gives every region 4 contiguous indices and every run 4, which is deliberately more than the minimum so a test can shrink one without hitting two failures at once:

```js
const { FACIAL_REGIONS, CONTOUR_RUNS } = require(
  '../../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
);

const PER_REGION = 4;

// A topology with no anatomy in it. Regions get disjoint contiguous index
// blocks, and each run reuses the block of a region that names it. Tests that
// care about geometry build their own coordinates; this only supplies indices.
function buildSyntheticTopology() {
  const regions = {};
  FACIAL_REGIONS.forEach((region, n) => {
    regions[region.id] = Array.from({ length: PER_REGION }, (_, k) => n * PER_REGION + k);
  });

  const runs = {};
  for (const run of CONTOUR_RUNS) {
    const owner = FACIAL_REGIONS.find((r) => r.contourRuns.includes(run));
    runs[run] = [...regions[owner.id]];
  }

  return {
    topologyId: 'synthetic',
    landmarkCount: FACIAL_REGIONS.length * PER_REGION,
    regions,
    runs,
  };
}

module.exports = { buildSyntheticTopology, PER_REGION };
```

- [ ] **Step 4: Write the validator**

Create `runtime/topologies/index.js`:

```js
(function exposeFacialTopologies(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.FacialTopologies = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  const regionsModule =
    typeof require === 'function'
      ? require('../../regions')
      : (typeof globalThis !== 'undefined' ? globalThis : this).FacialRegions;

  const { FACIAL_REGIONS, CONTOUR_RUNS } = regionsModule;

  // A region needs enough points for a shape measure to mean anything. Matches
  // MIN_LANDMARKS in postprocess.js -- structural minimum, not a tuned value.
  const MIN_REGION_LANDMARKS = 3;

  // Returns every failure rather than the first, so one run surfaces all of
  // them. An empty array means valid.
  function validateTopology(adapter) {
    const errors = [];

    if (!adapter || typeof adapter !== 'object') return ['topology is not an object'];
    if (typeof adapter.topologyId !== 'string' || adapter.topologyId.length === 0) {
      errors.push('topologyId is missing');
    }
    if (!Number.isInteger(adapter.landmarkCount) || adapter.landmarkCount <= 0) {
      errors.push('landmarkCount must be a positive integer');
    }

    const regions = adapter.regions || {};
    const runs = adapter.runs || {};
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
        if (!Number.isInteger(index) || index < 0 || index >= adapter.landmarkCount) {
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
        if (!Number.isInteger(index) || index < 0 || index >= adapter.landmarkCount) {
          errors.push(`run ${run} has out-of-range index ${index}`);
        }
      }
    }

    return errors;
  }

  function regionForIndex(adapter) {
    const map = new Map();
    for (const [id, indices] of Object.entries(adapter?.regions || {})) {
      for (const index of indices) map.set(index, id);
    }
    return map;
  }

  return { validateTopology, regionForIndex, MIN_REGION_LANDMARKS };
});
```

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/layers/facial-mapping-topologies.test.js`
Expected: PASS, 9 tests

- [ ] **Step 6: Commit**

```bash
git add src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/topologies/index.js tests/layers/facial-mapping-topologies.test.js tests/layers/helpers/synthetic-face-topology.js
git commit -m "Add the topology adapter contract and its structural validation"
```

---

### Task 3: Region-aware contour continuity — the defect fix

**Files:**
- Modify: `src/layers/.../runtime/postprocess.js:191-206` (the spacing loop) and the entry signature at `:275`
- Test: `tests/layers/facial-mapping-postprocess.test.js`

**Interfaces:**
- Consumes: `buildSyntheticTopology()` from Task 2.
- Produces: `postprocessFacialMappingOutputs({ ..., topology })` — `topology` is optional. When absent, spacing walks raw index order exactly as today and a limitation records why.

**Why this is separable:** the contour metric is independent of the alignment change. A reviewer can accept this and reject Task 4.

- [ ] **Step 1: Write the failing test**

Append to `tests/layers/facial-mapping-postprocess.test.js`:

```js
const { buildSyntheticTopology, PER_REGION } = require('./helpers/synthetic-face-topology');

// A shape whose points sit on a line, evenly spaced, except for one large gap
// that we can place either inside a run or between two runs.
function spacedShape(count, gapAt, gapSize) {
  const points = [];
  let x = 0.1;
  for (let i = 0; i < count; i += 1) {
    points.push({ x, y: 0.5 });
    x += i === gapAt ? gapSize : 0.001;
  }
  return points;
}

test('a gap between two runs does not enter spacing variance', () => {
  const topology = buildSyntheticTopology();
  const n = topology.landmarkCount;
  // The boundary between region 0's block and region 1's block.
  const between = PER_REGION - 1;

  const flat = spacedShape(n, -1, 0);
  const gapped = spacedShape(n, between, 0.2);

  const run = (landmarks) =>
    postprocessFacialMappingOutputs({
      tracks: [track([landmarks, landmarks, landmarks])],
      frameFingerprint: FINGERPRINT,
      topology,
    });

  assert.equal(
    run(flat).metrics.contourContinuity,
    run(gapped).metrics.contourContinuity,
    'a gap across a run boundary must not change contour continuity'
  );
});

test('a gap inside a run does change spacing variance', () => {
  const topology = buildSyntheticTopology();
  const n = topology.landmarkCount;
  const within = 1; // inside region 0's block

  const run = (landmarks) =>
    postprocessFacialMappingOutputs({
      tracks: [track([landmarks, landmarks, landmarks])],
      frameFingerprint: FINGERPRINT,
      topology,
    });

  const flat = run(spacedShape(n, -1, 0)).metrics.contourContinuity;
  const gapped = run(spacedShape(n, within, 0.2)).metrics.contourContinuity;
  assert.ok(gapped < flat, 'a gap within a run must lower contour continuity');
});

test('without a topology, contour continuity says so in limitations', () => {
  const shape = spacedShape(24, -1, 0);
  const result = postprocessFacialMappingOutputs({
    tracks: [track([shape, shape])],
    frameFingerprint: FINGERPRINT,
  });
  assert.ok(
    result.limitations.some((l) => l.toLowerCase().includes('index order')),
    'must record that spacing was computed over raw index order'
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/layers/facial-mapping-postprocess.test.js`
Expected: FAIL — the between-runs gap changes continuity, because spacing currently walks raw index order

- [ ] **Step 3: Implement run-aware spacing**

In `postprocess.js`, replace the spacing block inside `summarizeTrack` (currently lines 191-206) with a call to a new helper, and add the helper above `summarizeTrack`:

```js
  // Spacing variance, accumulated only between landmarks that are actually
  // adjacent. Walking the landmark array in raw index order is wrong: in every
  // standard topology, consecutive indices are neighbours only *within* a
  // contour run. A jump from the end of the jaw to the start of a brow is a
  // large distance that means nothing, and folding it into the variance
  // dilutes the signal this metric exists to carry.
  function spacingCoefficient(shapes, runs) {
    let sum = 0;
    let squares = 0;
    let count = 0;

    for (const shape of shapes) {
      for (const indices of runs) {
        for (let i = 1; i < indices.length; i += 1) {
          const a = shape[indices[i - 1]];
          const b = shape[indices[i]];
          if (!a || !b) continue;
          const d = Math.hypot(b.x - a.x, b.y - a.y);
          sum += d;
          squares += d * d;
          count += 1;
        }
      }
    }

    if (count === 0) return 0;
    const mean = sum / count;
    const variance = Math.max(0, squares / count - mean * mean);
    return mean > 1e-9 ? Math.sqrt(variance) / mean : 0;
  }

  // Without a topology there is no way to know which landmarks are adjacent,
  // so the whole array is treated as one run -- reproducing the previous
  // behaviour exactly. The caller records a limitation saying so.
  function runsFor(topology, landmarkCount) {
    if (!topology || !topology.runs) {
      return [Array.from({ length: landmarkCount }, (_, i) => i)];
    }
    return Object.values(topology.runs);
  }
```

Then in `summarizeTrack`, replace the inline spacing loop with:

```js
    const spacingCv = spacingCoefficient(normalized, options.runs);
```

Thread `runs` through: in `postprocessFacialMappingOutputs`, before the `summarized` map, add

```js
    const landmarkCount = Math.max(
      0,
      ...tracks.map((t) => Math.max(0, ...(t?.frames || []).map((f) => f?.landmarks?.length || 0)))
    );
    const runs = runsFor(topology, landmarkCount);
```

and pass `{ residualScale, runs }` into `summarizeTrack`. Add `topology = null` to the destructured options.

- [ ] **Step 4: Add the limitation**

Where `limitations` is assembled in `postprocessFacialMappingOutputs`, add:

```js
    if (!topology) {
      limitations.push(
        'No landmark topology was supplied, so contour spacing was computed over raw index order and may include distances between landmarks that are not adjacent.'
      );
    }
```

- [ ] **Step 5: Run the full suite**

Run: `npm.cmd test`
Expected: PASS — the 3 new tests plus all 486 existing ones. If an existing contour test moved, the fallback path is wrong; it must reproduce old behaviour exactly.

- [ ] **Step 6: Commit**

```bash
git add src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/postprocess.js tests/layers/facial-mapping-postprocess.test.js
git commit -m "Measure contour spacing within runs instead of raw index order"
```

---

### Task 4: Rigid-set alignment and the abstention floor

**Files:**
- Modify: `src/layers/.../runtime/postprocess.js`
- Test: `tests/layers/facial-mapping-postprocess.test.js`

**Interfaces:**
- Consumes: `topology` from Task 3.
- Produces: `metrics.alignmentQuality` in `[0, 1]`. `centerAndScaleOn(points, indices)` returning all points normalised by the subset's centroid and scale, or `null`. Constants `MIN_ALIGNMENT_QUALITY = 0.5`, `RIGID_RESIDUAL_SCALE = 0.04`.

- [ ] **Step 1: Write the failing test**

```js
const {
  RIGIDITY_CLASS, FACIAL_REGIONS,
} = require('../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions');

// Places every landmark on a circle, then lets the caller jitter chosen indices.
function facePoints(topology, jitterIndices = [], amount = 0) {
  const n = topology.landmarkCount;
  return Array.from({ length: n }, (_, i) => {
    const angle = (i / n) * Math.PI * 2;
    const wobble = jitterIndices.includes(i) ? amount * ((i % 3) - 1) : 0;
    return {
      x: 0.5 + (0.1 + wobble) * Math.cos(angle),
      y: 0.5 + (0.1 + wobble) * Math.sin(angle),
    };
  });
}

function rigidIndices(topology) {
  return FACIAL_REGIONS
    .filter((r) => r.rigidity === RIGIDITY_CLASS.RIGID)
    .flatMap((r) => topology.regions[r.id]);
}

test('a stable rigid set yields high alignment quality', () => {
  const topology = buildSyntheticTopology();
  const shape = facePoints(topology);
  const result = postprocessFacialMappingOutputs({
    tracks: [track([shape, shape, shape])],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  assert.ok(result.metrics.alignmentQuality > 0.9, `got ${result.metrics.alignmentQuality}`);
});

test('an unstable rigid set abstains rather than reporting regions', () => {
  const topology = buildSyntheticTopology();
  const rigid = rigidIndices(topology);
  const frames = [
    facePoints(topology, rigid, 0),
    facePoints(topology, rigid, 0.06),
    facePoints(topology, rigid, -0.06),
  ];
  const result = postprocessFacialMappingOutputs({
    tracks: [track(frames)],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  assert.equal(result.status, 'insufficient');
  assert.equal(result.metrics.regions, undefined);
});

test('a rigid set below MIN_LANDMARKS abstains', () => {
  const topology = buildSyntheticTopology();
  topology.regions.nasion_bridge = [];
  topology.regions.orbital_rim = [topology.regions.orbital_rim[0]];
  const shape = facePoints(topology);
  const result = postprocessFacialMappingOutputs({
    tracks: [track([shape, shape, shape])],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  assert.equal(result.status, 'insufficient');
  assert.equal(result.metrics.regions, undefined);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/layers/facial-mapping-postprocess.test.js`
Expected: FAIL — `alignmentQuality` is undefined

- [ ] **Step 3: Implement subset alignment**

Add to `postprocess.js`, near `centerAndScale`:

```js
  // Provisional and uncalibrated. Bone should be roughly twice as stable as the
  // face average, so the rigid fit is scored on a tighter scale than the 0.08
  // default. Neither value has been validated against fixtures.
  const RIGID_RESIDUAL_SCALE = 0.04;
  const MIN_ALIGNMENT_QUALITY = 0.5;

  // Normalises every point using only the subset's centroid and scale. The
  // whole-face fit includes lips, brows and cheeks -- tissue that is supposed
  // to move -- so an ordinary expression drags the reference frame itself.
  // Anchoring on bone instead keeps the frame still while expression varies.
  function centerAndScaleOn(points, indices) {
    const subset = indices.map((i) => points[i]).filter(Boolean);
    if (subset.length < MIN_LANDMARKS) return null;

    let cx = 0;
    let cy = 0;
    for (const p of subset) {
      cx += p.x;
      cy += p.y;
    }
    cx /= subset.length;
    cy /= subset.length;

    let scale = 0;
    for (const p of subset) scale += Math.hypot(p.x - cx, p.y - cy);
    scale /= subset.length;
    if (!(scale > 1e-9)) return null;

    return points.map((p) => (p ? { x: (p.x - cx) / scale, y: (p.y - cy) / scale } : null));
  }

  function rigidIndicesFor(topology, regionsApi) {
    if (!topology) return null;
    const ids = regionsApi.FACIAL_REGIONS
      .filter((r) => r.rigidity === regionsApi.RIGIDITY_CLASS.RIGID)
      .flatMap((r) => topology.regions?.[r.id] || []);
    return ids.length >= MIN_LANDMARKS ? ids : null;
  }
```

Resolve the taxonomy at factory top, using the same dual-path shape as Task 2's `topologies/index.js`:

```js
  const regionsApi =
    typeof require === 'function'
      ? require('../regions')
      : (typeof globalThis !== 'undefined' ? globalThis : this).FacialRegions;
```

In `summarizeTrack`, when `options.rigidIndices` is present, normalise with `centerAndScaleOn(shape, options.rigidIndices)` instead of `centerAndScale(shape)`, then compute the rigid residual against the rigid subset only and return it as an extra scalar:

```js
      const rigidResidual = options.rigidIndices
        ? rmsDistance(
            options.rigidIndices.map((i) => aligned[aligned.length - 1][i]).filter(Boolean),
            options.rigidIndices.map((i) => mean[i]).filter(Boolean)
          )
        : null;
```

and in the returned `scalars`, add `alignment: rigidResidual === null ? null : consistencyFrom(rigidResidual, RIGID_RESIDUAL_SCALE)`, plus change `poseQuality` to use the rigid residual when available:

```js
        poseQuality: consistencyFrom(
          rigidResidual === null ? meanResidual : rigidResidual,
          options.residualScale * 2
        ),
```

- [ ] **Step 4: Wire the abstention**

In `postprocessFacialMappingOutputs`, after `summarized` is built and a topology was supplied:

```js
    const rigidIndices = rigidIndicesFor(topology, regionsApi);
    if (topology && !rigidIndices) {
      return insufficient({
        ...base,
        reason: 'The topology supplied fewer rigid landmarks than an alignment needs.',
      });
    }

    const alignmentQuality = mean(summarized.map((s) => s.scalars.alignment));
    if (rigidIndices && (alignmentQuality === null || alignmentQuality < MIN_ALIGNMENT_QUALITY)) {
      return insufficient({
        ...base,
        reason:
          'The rigid landmarks did not agree with themselves, so the reference frame is untrusted.',
      });
    }
```

Add `alignmentQuality: round(alignmentQuality)` to the returned `metrics` when `rigidIndices` is present.

- [ ] **Step 5: Run the full suite**

Run: `npm.cmd test`
Expected: PASS — new tests plus all existing. Existing tests supply no topology, so `rigidIndices` is null and every path stays as before.

- [ ] **Step 6: Commit**

```bash
git add -A src/ tests/
git commit -m "Align on the rigid landmark set and abstain when the anchor is untrusted"
```

---

### Task 5: Per-region trajectory smoothness

**Files:**
- Modify: `src/layers/.../runtime/postprocess.js`
- Test: `tests/layers/facial-mapping-postprocess.test.js`

**Interfaces:**
- Consumes: rigid-frame aligned shapes from Task 4.
- Produces: `metrics.regions` — a plain object of region id → number in `[0, 1]`. Constants `SHAPE_ROUGHNESS_SCALE = 0.5`, `MIN_REGION_MOTION = residualScale / 4`. Requires at least 3 frames for a second difference.

- [ ] **Step 1: Write the failing test**

```js
// Moves one region a lot but smoothly: a sine sweep, which has a bounded
// second derivative. This is what a talking mouth looks like.
function smoothMotion(topology, regionId, frames = 12, amplitude = 0.02) {
  const indices = new Set(topology.regions[regionId]);
  return Array.from({ length: frames }, (_, t) => {
    const phase = Math.sin((t / frames) * Math.PI * 2) * amplitude;
    return facePoints(topology).map((p, i) =>
      indices.has(i) ? { x: p.x + phase, y: p.y + phase } : p
    );
  });
}

// Moves one region the same distance but with alternating sign each frame,
// which is high jerk at comparable displacement.
function jerkyMotion(topology, regionId, frames = 12, amplitude = 0.02) {
  const indices = new Set(topology.regions[regionId]);
  return Array.from({ length: frames }, (_, t) => {
    const phase = (t % 2 === 0 ? 1 : -1) * amplitude;
    return facePoints(topology).map((p, i) =>
      indices.has(i) ? { x: p.x + phase, y: p.y + phase } : p
    );
  });
}

test('natural articulation does not read as anomalous', () => {
  const topology = buildSyntheticTopology();
  const result = postprocessFacialMappingOutputs({
    tracks: [track(smoothMotion(topology, 'lip_vermilion'))],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  assert.ok(
    result.metrics.regions.lip_vermilion > 0.7,
    `smooth motion scored ${result.metrics.regions.lip_vermilion}`
  );
});

test('a region-limited edit is localised to that region', () => {
  const topology = buildSyntheticTopology();
  const result = postprocessFacialMappingOutputs({
    tracks: [track(jerkyMotion(topology, 'lip_vermilion'))],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  const affected = result.metrics.regions.lip_vermilion;
  const others = Object.entries(result.metrics.regions)
    .filter(([id]) => id !== 'lip_vermilion')
    .map(([, v]) => v);
  assert.ok(
    others.every((v) => v > affected),
    `affected ${affected} was not below all of ${JSON.stringify(others)}`
  );
});

test('a static region is absent from the map, never zero', () => {
  const topology = buildSyntheticTopology();
  const shape = facePoints(topology);
  const result = postprocessFacialMappingOutputs({
    tracks: [track([shape, shape, shape, shape])],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  for (const region of FACIAL_REGIONS) {
    assert.ok(
      !(region.id in result.metrics.regions),
      `${region.id} was emitted for a completely static face`
    );
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/layers/facial-mapping-postprocess.test.js`
Expected: FAIL — `metrics.regions` is undefined

- [ ] **Step 3: Implement the roughness scalar**

Add to `postprocess.js`:

```js
  // Provisional. Raw displacement magnitude would be the obvious measure and is
  // wrong: a person talking moves their lips a great deal between frames, so a
  // magnitude-based scalar scores every speaking subject as inconsistent.
  //
  // What separates natural from generated motion is smoothness, not distance.
  // Muscle acting on tissue has inertia and damping, so natural trajectories
  // have small second derivatives relative to their first. Generation that
  // produces each frame independently has no such constraint.
  //
  // roughness = mean(|second difference|) / mean(|first difference|), which is
  // scale-free with respect to how far the region actually moved. If a region's
  // shape were resampled independently each frame, first differences would have
  // variance 2*sigma^2 and second differences 6*sigma^2, putting roughness at
  // sqrt(3) ~ 1.73. Smooth motion sits well below 1. A scale of 0.5 separates
  // the two regimes near the middle of the useful range.
  const SHAPE_ROUGHNESS_SCALE = 0.5;
  const MIN_REGION_FRAMES = 3;

  function centroidRelative(points) {
    let cx = 0;
    let cy = 0;
    for (const p of points) {
      cx += p.x;
      cy += p.y;
    }
    cx /= points.length;
    cy /= points.length;
    return points.map((p) => ({ x: p.x - cx, y: p.y - cy }));
  }

  function rmsOver(points, fn) {
    let sum = 0;
    for (let k = 0; k < points.length; k += 1) sum += fn(k);
    return Math.sqrt(sum / points.length);
  }

  // Returns null -- meaning "omit this region" -- rather than a value, whenever
  // the quantity cannot be measured. Absent must never arrive downstream as 0.
  function regionRoughnessConsistency(alignedShapes, indices, options) {
    if (alignedShapes.length < MIN_REGION_FRAMES) return null;

    const seq = [];
    for (const shape of alignedShapes) {
      const pts = indices.map((i) => shape[i]);
      if (pts.some((p) => !p)) return null;
      seq.push(centroidRelative(pts));
    }

    const d1 = [];
    for (let t = 1; t < seq.length; t += 1) {
      d1.push(
        rmsOver(seq[t], (k) => {
          const dx = seq[t][k].x - seq[t - 1][k].x;
          const dy = seq[t][k].y - seq[t - 1][k].y;
          return dx * dx + dy * dy;
        })
      );
    }

    const d2 = [];
    for (let t = 2; t < seq.length; t += 1) {
      d2.push(
        rmsOver(seq[t], (k) => {
          const ax = seq[t][k].x - 2 * seq[t - 1][k].x + seq[t - 2][k].x;
          const ay = seq[t][k].y - 2 * seq[t - 1][k].y + seq[t - 2][k].y;
          return ax * ax + ay * ay;
        })
      );
    }

    const meanD1 = mean(d1);
    const meanD2 = mean(d2);
    if (meanD1 === null || meanD2 === null) return null;
    // Static: the ratio has a near-zero denominator and means nothing. A frozen
    // region is a real signal, but it is a coupling question for 6F and 6G, not
    // a geometry-consistency question, so 6B stays inside its competence.
    if (meanD1 < options.minRegionMotion) return null;

    return consistencyFrom(meanD2 / meanD1, SHAPE_ROUGHNESS_SCALE);
  }
```

In `summarizeTrack`, after alignment, build the per-region map and return it alongside `scalars`:

```js
      const regions = {};
      if (options.topology) {
        for (const region of regionsApi.FACIAL_REGIONS) {
          const indices = options.topology.regions?.[region.id] || [];
          if (indices.length < MIN_LANDMARKS) continue;
          const value = regionRoughnessConsistency(aligned, indices, options);
          if (value !== null) regions[region.id] = round(value);
        }
      }
```

Pass `minRegionMotion: residualScale / 4` and `topology` through `options`. In `postprocessFacialMappingOutputs`, merge each track's region maps by taking the minimum per region (the worst-scoring face governs), and attach as `metrics.regions` only when a topology was supplied.

- [ ] **Step 4: Run the full suite**

Run: `npm.cmd test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add -A src/ tests/
git commit -m "Score each region by trajectory smoothness rather than displacement"
```

---

### Task 6: Articulated local alignment

**Files:**
- Modify: `src/layers/.../runtime/postprocess.js`
- Test: `tests/layers/facial-mapping-postprocess.test.js`

**Interfaces:**
- Consumes: `regionRoughnessConsistency` from Task 5.
- Produces: articulated regions scored after a second, region-local similarity fit.

- [ ] **Step 1: Write the failing test**

```js
// Translates the jaw block as a rigid body -- opening, not deforming. Its shape
// is unchanged, so an articulated region must not be penalised for it.
function jawOpening(topology, frames = 12, amplitude = 0.03) {
  const indices = new Set(topology.regions.mandible_jawline);
  return Array.from({ length: frames }, (_, t) => {
    const drop = Math.sin((t / frames) * Math.PI * 2) * amplitude;
    return facePoints(topology).map((p, i) =>
      indices.has(i) ? { x: p.x, y: p.y + drop } : p
    );
  });
}

test('jaw opening does not lower the mandible score', () => {
  const topology = buildSyntheticTopology();
  const result = postprocessFacialMappingOutputs({
    tracks: [track(jawOpening(topology))],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  const score = result.metrics.regions.mandible_jawline;
  assert.ok(score === undefined || score > 0.7, `jaw opening scored ${score}`);
});
```

- [ ] **Step 2: Run test to verify it fails or passes for the wrong reason**

Run: `node --test tests/layers/facial-mapping-postprocess.test.js`
Expected: may already pass, because centroid removal cancels pure translation. If so, extend the fixture to add rotation of the jaw block — that is what the local fit must remove and centroid removal cannot.

- [ ] **Step 3: Implement the local fit**

In the region loop, for regions whose `rigidity` is `ARTICULATED`, apply `rotateOnto` between consecutive frames of the region's own points before differencing:

```js
          const isArticulated = region.rigidity === regionsApi.RIGIDITY_CLASS.ARTICULATED;
          const value = regionRoughnessConsistency(aligned, indices, {
            ...options,
            locallyAligned: isArticulated,
          });
```

and inside `regionRoughnessConsistency`, when `options.locallyAligned` is set, rotate each frame onto the previous one after centroid removal:

```js
      if (options.locallyAligned) {
        for (let t = 1; t < seq.length; t += 1) {
          seq[t] = rotateOnto(seq[t], seq[t - 1]);
        }
      }
```

Add a comment recording why: bone shape is invariant, so only its pose may vary; removing pose leaves shape change, which is a far stronger anomaly for bone than for soft tissue.

- [ ] **Step 4: Run the full suite**

Run: `npm.cmd test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add -A src/ tests/
git commit -m "Give articulated regions their own local alignment so hinge motion is removed"
```

---

### Task 7: Validate the new fields at the boundary

**Files:**
- Modify: `src/layers/.../model-result.js` (`normalizeMetrics`, currently line 92)
- Test: `tests/layers/facial-mapping-consistency.test.js`

**Interfaces:**
- Consumes: `FACIAL_REGIONS` from Task 1.
- Produces: `normalizeFacialMappingModelResult` accepts `metrics.regions` and `metrics.alignmentQuality`.

- [ ] **Step 1: Write the failing test**

```js
const { FACIAL_REGIONS } = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
);

const metricsWith = (regions) =>
  normalizeFacialMappingModelResult({
    status: 'no_anomaly_detected',
    confidence: 0.5,
    metrics: { regions },
  }).metrics;

test('an unknown region id is dropped', () => {
  const out = metricsWith({ lip_vermilion: 0.8, not_a_region: 0.2 });
  assert.equal(out.regions.lip_vermilion, 0.8);
  assert.ok(!('not_a_region' in out.regions));
});

test('an out-of-range region value is clamped', () => {
  assert.equal(metricsWith({ lip_vermilion: 4 }).regions.lip_vermilion, 1);
  assert.equal(metricsWith({ lip_vermilion: -4 }).regions.lip_vermilion, 0);
});

test('a non-finite region value is dropped, never clamped to zero', () => {
  const out = metricsWith({ lip_vermilion: 'x', cheek_malar: null });
  assert.ok(!('lip_vermilion' in out.regions));
  assert.ok(!('cheek_malar' in out.regions));
});

test('the regions map is capped at the taxonomy size', () => {
  const oversized = {};
  for (let i = 0; i < 200; i += 1) oversized[`r${i}`] = 0.5;
  for (const r of FACIAL_REGIONS) oversized[r.id] = 0.5;
  assert.ok(Object.keys(metricsWith(oversized).regions).length <= FACIAL_REGIONS.length);
});

test('a non-object regions value becomes an empty map', () => {
  assert.deepEqual(metricsWith('nope').regions, {});
  assert.deepEqual(metricsWith(null).regions, {});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/layers/facial-mapping-consistency.test.js`
Expected: FAIL — `out.regions` is undefined

- [ ] **Step 3: Implement validation**

At the top of `model-result.js`:

```js
const { FACIAL_REGIONS } = require('./regions');

const VALID_REGION_IDS = new Set(FACIAL_REGIONS.map((region) => region.id));
```

Add to `normalizeMetrics`:

```js
// Untrusted input. A key not in the taxonomy is dropped rather than coerced,
// and a non-finite value drops its key rather than clamping to an endpoint --
// a measurement that could not be made must not arrive downstream as 0.
function normalizeRegions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

  const regions = {};
  for (const [id, raw] of Object.entries(value)) {
    if (!VALID_REGION_IDS.has(id)) continue;
    if (Object.keys(regions).length >= VALID_REGION_IDS.size) break;
    const number = Number(raw);
    if (raw === null || raw === '' || !Number.isFinite(number)) continue;
    regions[id] = Math.max(0, Math.min(1, number));
  }
  return regions;
}
```

and in the returned object: `regions: normalizeRegions(metrics.regions),` plus `alignmentQuality: boundedNumber(metrics.alignmentQuality, 0, 1),`.

- [ ] **Step 4: Run the full suite**

Run: `npm.cmd test`
Expected: PASS

- [ ] **Step 5: Extend the privacy walk**

In `tests/layers/facial-mapping-postprocess.test.js`, confirm the existing walk descends into `metrics.regions`. Add:

```js
test('the privacy walk covers the regions map', () => {
  const topology = buildSyntheticTopology();
  const result = postprocessFacialMappingOutputs({
    tracks: [track(smoothMotion(topology, 'lip_vermilion'))],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  for (const value of Object.values(result.metrics.regions || {})) {
    assert.equal(typeof value, 'number', 'region values must be scalars, never objects');
  }
});
```

- [ ] **Step 6: Commit**

```bash
git add -A src/ tests/
git commit -m "Validate the region map and alignment quality at the sanitization boundary"
```

---

### Task 8: Derive and commit the mediapipe-468 index map

**Files:**
- Create: `src/layers/.../runtime/topologies/canonical/derive.js`
- Create: `src/layers/.../runtime/topologies/mediapipe-468.js`
- Test: `tests/layers/facial-mapping-topologies.test.js`

**Interfaces:**
- Consumes: `validateTopology` from Task 2; `canonical_face_model.obj` and `PROVENANCE.md`, both already committed.
- Produces: a `mediapipe-468` adapter matching the Task 2 shape.

**Read `PROVENANCE.md` first.** It records the coordinate frame — `+x` is the subject's left, `+y` up, `+z` forward — and the derivation rules. Do not re-derive the frame.

**Note on symmetry.** The spec says `validateTopology` asserts bilateral symmetry. That is not possible: the adapter carries no coordinates. Symmetry is checked here in the derivation test, where the canonical model is available. Correct the spec sentence while doing this task.

- [ ] **Step 1: Write the failing test**

```js
const mediapipe468 = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/topologies/mediapipe-468'
);
const fs = require('node:fs');
const path = require('node:path');

const OBJ = path.join(
  __dirname,
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/topologies/canonical/canonical_face_model.obj'
);

function canonicalVertices() {
  return fs.readFileSync(OBJ, 'utf8').split(/\r?\n/)
    .filter((l) => l.startsWith('v '))
    .map((l) => { const [, x, y, z] = l.split(/\s+/); return { x: +x, y: +y, z: +z }; });
}

test('the derived map is structurally valid', () => {
  assert.deepEqual(validateTopology(mediapipe468), []);
});

test('the canonical model still matches its recorded shape', () => {
  const V = canonicalVertices();
  assert.equal(V.length, 468);
  assert.equal(mediapipe468.landmarkCount, 468);
});

test('every bilateral region derives symmetrically', () => {
  const V = canonicalVertices();
  for (const region of FACIAL_REGIONS) {
    if (!region.bilateral) continue;
    const indices = mediapipe468.regions[region.id];
    const left = indices.filter((i) => V[i].x > 0.35).length;
    const right = indices.filter((i) => V[i].x < -0.35).length;
    assert.equal(left, right, `${region.id} is skewed: ${left} left, ${right} right`);
  }
});

test('no region claims an implausible share of the mesh', () => {
  // nasal_ala claimed 86 of 468 in the first derivation, which is the whole
  // lower nose rather than the wings. Any region over 12% is capturing more
  // structure than its name says.
  for (const [id, indices] of Object.entries(mediapipe468.regions)) {
    assert.ok(indices.length / 468 < 0.12, `${id} claims ${indices.length} of 468`);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/layers/facial-mapping-topologies.test.js`
Expected: FAIL — `mediapipe-468` not found

- [ ] **Step 3: Write the derivation script**

Create `canonical/derive.js`. It reads the OBJ, applies the geometric rules, prints per-region counts and symmetry, and writes `mediapipe-468.js`. Transcribe the published contour edge lists into the script as literals — they are small, stable, and needed only here, which is why the npm package is not a dependency.

Assign in priority order with an exclusive claim, published contours first, then derived regions. Use the frame from `PROVENANCE.md`.

- [ ] **Step 4: Tune `nasal_ala` and `orbital_rim`**

The first derivation gives `nasal_ala` 86 vertices and `orbital_rim` 58. Tighten the bounds until each is anatomically plausible and the 12% test passes, or rename the region to the wider structure it genuinely captures. **Do not** simply relax the test — it exists to force this decision.

- [ ] **Step 5: Generate and verify**

```bash
node "src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/topologies/canonical/derive.js"
npm.cmd test
```
Expected: all regions symmetric, `validateTopology` clean, full suite green.

- [ ] **Step 6: Commit**

```bash
git add -A src/ tests/ docs/
git commit -m "Derive the mediapipe-468 region map from the canonical face model"
```

---

## Self-Review

**Spec coverage.** `regions.js` → Task 1. Topology adapter and `validateTopology` → Task 2. Contour runs → Task 3. Rigid alignment, `alignmentQuality`, abstention, under-population → Task 4. Per-region roughness, static abstention, absent-is-not-zero → Task 5. Articulated local alignment → Task 6. `model-result.js` validation and the privacy walk → Task 7. `mediapipe-468` and the `nasal_ala` tuning → Task 8. `poseQuality` re-derivation → Task 4 Step 3.

**Deliberately not covered, matching the spec's non-goals:** 6F and 6G are untouched, no wrinkle or texture regions, no `region-store.js` change, no Layer 10 change, and the 6D envelope stays a binary whole-provider gate.

**Two spec corrections found while planning, both recorded in the tasks rather than left implicit:**

1. The spec says `validateTopology` asserts bilateral symmetry. It cannot — the adapter carries no coordinates. Symmetry moves to the derivation test in Task 8, which has the canonical model.
2. The spec does not say how the topology reaches `postprocess.js`. No postprocess module currently requires a sibling, and these files load by script tag as well as by `require`, so the topology is **injected as an option** with an unchanged fallback when absent. This is what keeps all 486 existing tests green.

**Type consistency.** `topology.regions` and `topology.runs` are plain objects of arrays throughout — `regions` deliberately not a Map so double assignment is detectable. `validateTopology` returns an array of strings everywhere, empty meaning valid. `metrics.regions` is a plain object of id → number in every task. `regionRoughnessConsistency` returns `number | null`, where `null` always means omit.
