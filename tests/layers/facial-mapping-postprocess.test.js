const test = require('node:test');
const assert = require('node:assert/strict');

const {
  postprocessFacialMappingOutputs,
  centerAndScale,
  alignedResidual,
  consistencyFrom,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/runtime/postprocess'
);
const {
  normalizeFacialMappingModelResult,
} = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/model-result'
);

const FINGERPRINT = 'f'.repeat(64);

// A ring of points standing in for a face outline. Rotating, scaling, and
// translating it must not register as a geometry change.
function ring(count, radius = 0.1, cx = 0.5, cy = 0.5, rotation = 0) {
  return Array.from({ length: count }, (_, i) => {
    const angle = rotation + (i / count) * Math.PI * 2;
    return { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) };
  });
}

function track(frames, overrides = {}) {
  return {
    faceTrackId: 'face-1',
    expectedFrameCount: frames.length,
    frames: frames.map((landmarks) => ({
      landmarks,
      visibleFraction: 0.95,
      detectionConfidence: 0.9,
    })),
    ...overrides,
  };
}

function run(tracks, options = {}) {
  return postprocessFacialMappingOutputs({
    tracks,
    frameFingerprint: FINGERPRINT,
    sampledAt: 1_784_832_000_000,
    ...options,
  });
}

// Landmark coordinates and any mean face shape are biometric. The module exists
// to reduce them to scalars, so this walks the whole output and fails on
// anything coordinate-shaped that is not one of the four declared bounds keys.
test('output carries no raw landmark coordinates anywhere', () => {
  const frames = Array.from({ length: 8 }, (_, i) => ring(24, 0.1, 0.5, 0.5, i * 0.02));
  const result = run([track(frames)]);

  const BOUNDS_KEYS = new Set(['x', 'y', 'width', 'height']);
  const offenders = [];

  function walk(node, path) {
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`));
      return;
    }
    if (!node || typeof node !== 'object') return;

    const keys = Object.keys(node);
    const looksLikePoint =
      keys.includes('x') && keys.includes('y') && !keys.includes('width');
    if (looksLikePoint) offenders.push(path);

    const strayCoordKeys = keys.filter(
      (k) => /^(landmarks?|points?|coords?|shape|template|embedding|descriptor)$/i.test(k)
    );
    for (const k of strayCoordKeys) offenders.push(`${path}.${k}`);

    for (const key of keys) {
      if (BOUNDS_KEYS.has(key) && keys.length === 4) continue;
      walk(node[key], `${path}.${key}`);
    }
  }

  walk(result, 'result');
  assert.deepEqual(offenders, [], `landmark-shaped data escaped at: ${offenders}`);

  // The declared bounds are still present, so the walk was not vacuous.
  assert.ok(result.faces.length > 0);
  assert.ok(Number.isFinite(result.faces[0].bounds.x));
});

test('rigid motion is not reported as a geometry anomaly', () => {
  // Same shape, rotated and moved and scaled every frame.
  const frames = Array.from({ length: 10 }, (_, i) =>
    ring(24, 0.08 + i * 0.004, 0.4 + i * 0.01, 0.45 + i * 0.005, i * 0.15)
  );

  const result = run([track(frames)]);

  assert.equal(result.status, 'no_anomaly_detected');
  assert.ok(
    result.metrics.landmarkTopologyConsistency > 0.9,
    `topology should stay high under rigid motion, got ${result.metrics.landmarkTopologyConsistency}`
  );
});

test('a mid-sequence geometry break is detected', () => {
  const stable = Array.from({ length: 6 }, () => ring(24));
  // Half the ring collapses inward: topology changes, not just pose.
  const broken = Array.from({ length: 6 }, () =>
    ring(24).map((point, i) =>
      i % 2 === 0 ? point : { x: 0.5 + (point.x - 0.5) * 0.3, y: 0.5 + (point.y - 0.5) * 0.3 }
    )
  );

  const result = run([track([...stable, ...broken])]);

  assert.equal(result.status, 'anomaly_detected');
  assert.ok(result.confidence > 0);
  assert.ok(
    result.metrics.landmarkTopologyConsistency < 0.9,
    `expected reduced topology consistency, got ${result.metrics.landmarkTopologyConsistency}`
  );
});

test('too few frames or landmarks yields insufficient, never a verdict', () => {
  const oneFrame = run([track([ring(24)])]);
  assert.equal(oneFrame.status, 'insufficient');
  assert.equal(oneFrame.confidence, null);

  const twoPoints = run([track([ring(2), ring(2)])]);
  assert.equal(twoPoints.status, 'insufficient');
  assert.equal(twoPoints.confidence, null);

  const none = run([]);
  assert.equal(none.status, 'insufficient');
  assert.equal(none.confidence, null);
});

test('heavy occlusion or a broken track yields insufficient', () => {
  const frames = Array.from({ length: 8 }, () => ring(24));
  const occluded = run([
    {
      faceTrackId: 'face-1',
      expectedFrameCount: 40, // tracked in only 8 of 40 frames
      frames: frames.map((landmarks) => ({
        landmarks,
        visibleFraction: 0.15,
        detectionConfidence: 0.4,
      })),
    },
  ]);

  assert.equal(occluded.status, 'insufficient');
  assert.equal(occluded.confidence, null);
  // Metrics still travel so a reviewer can see why it was withheld.
  assert.ok(Number.isFinite(occluded.metrics.evidenceSufficiency));
  assert.ok(occluded.faces.length > 0);
});

test('degenerate coincident landmarks do not divide by zero', () => {
  const flat = Array.from({ length: 6 }, () =>
    Array.from({ length: 12 }, () => ({ x: 0.5, y: 0.5 }))
  );

  const result = run([track(flat)]);

  assert.equal(result.status, 'insufficient');
  assert.equal(result.confidence, null);
  for (const value of Object.values(result.metrics)) {
    assert.ok(value === null || Number.isFinite(value), `metric was ${value}`);
  }
});

test('the result survives the provider normalizer unchanged in shape', () => {
  const frames = Array.from({ length: 8 }, (_, i) => ring(24, 0.1, 0.5, 0.5, i * 0.02));
  const raw = run([track(frames)], { sequenceFingerprint: 's'.repeat(64) });

  const normalized = normalizeFacialMappingModelResult(raw);

  assert.equal(normalized.status, raw.status);
  assert.equal(normalized.frameFingerprint, FINGERPRINT);
  assert.equal(normalized.confidence, raw.confidence);
  assert.equal(normalized.faces.length, raw.faces.length);
  assert.ok(normalized.metrics.landmarkTopologyConsistency >= 0);
  assert.ok(normalized.metrics.landmarkTopologyConsistency <= 1);
});

test('every emitted metric and confidence sits within [0, 1]', () => {
  const cases = [
    Array.from({ length: 10 }, (_, i) => ring(24, 0.1, 0.5, 0.5, i * 0.3)),
    Array.from({ length: 10 }, (_, i) => ring(24, 0.05 + i * 0.02)),
    [...Array.from({ length: 5 }, () => ring(16)), ...Array.from({ length: 5 }, () => ring(16, 0.3))],
  ];

  for (const frames of cases) {
    const result = run([track(frames)]);
    if (result.confidence !== null) {
      assert.ok(result.confidence >= 0 && result.confidence <= 1);
    }
    for (const [key, value] of Object.entries(result.metrics)) {
      if (value === null) continue;
      assert.ok(value >= 0 && value <= 1, `${key} out of range: ${value}`);
    }
  }
});

test('bounds stay inside the frame', () => {
  // Landmarks pushed past the edges must still yield in-frame bounds.
  const frames = Array.from({ length: 6 }, () =>
    ring(20, 0.9, 0.5, 0.5).map((p) => ({ x: p.x, y: p.y }))
  );

  const result = run([track(frames)]);
  for (const face of result.faces) {
    if (!face.bounds) continue;
    assert.ok(face.bounds.x >= 0 && face.bounds.y >= 0);
    assert.ok(face.bounds.x + face.bounds.width <= 1.0001);
    assert.ok(face.bounds.y + face.bounds.height <= 1.0001);
  }
});

test('geometry helpers behave', () => {
  assert.equal(centerAndScale([{ x: 1, y: 1 }, { x: 1, y: 1 }]), null);

  const a = ring(12);
  const b = ring(12, 0.1, 0.5, 0.5, 0.9);
  const residual = alignedResidual(centerAndScale(a), centerAndScale(b));
  assert.ok(residual < 1e-6, `rotation should align away, residual ${residual}`);

  assert.equal(consistencyFrom(0, 0.08), 1);
  assert.ok(consistencyFrom(0.08, 0.08) - 0.5 < 1e-9);
  assert.equal(consistencyFrom(Number.NaN, 0.08), null);
});

const {
  buildSyntheticTopology,
  facePoints,
  framesWithUnstableAnchor,
  movingFrames,
  hingeFrames,
} = require('./helpers/synthetic-face-topology');
const { FACIAL_REGIONS } = require(
  '../../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/regions'
);

// A ring carrying every landmark, with one enlarged angular gap. Points sit on
// a circle so the shape has real 2D extent and the Procrustes fit stays well
// conditioned; a collinear shape would degenerate.
//
// `gapAfter` is an array position. Everything past it rotates further round the
// ring, which widens exactly one adjacent-landmark spacing and leaves the rest
// untouched.
function ringWithGap(count, gapAfter, gapAngle) {
  return Array.from({ length: count }, (_, i) => {
    const extra = gapAfter >= 0 && i > gapAfter ? gapAngle : 0;
    const angle = (i / count) * Math.PI * 2 + extra;
    return { x: 0.5 + 0.15 * Math.cos(angle), y: 0.5 + 0.15 * Math.sin(angle) };
  });
}

function contourOf(landmarks, topology) {
  return postprocessFacialMappingOutputs({
    tracks: [track([landmarks, landmarks, landmarks])],
    frameFingerprint: FINGERPRINT,
    topology,
  }).metrics.contourContinuity;
}

// In the synthetic topology, brow_left ends at index 32 and brow_right starts
// at 33. They are adjacent in array order and in different runs, which is
// precisely the case the old index-order walk got wrong.
const ACROSS_RUN_BOUNDARY = 32;
const WITHIN_A_RUN = 0; // inside nose_bridge, indices 0..5

test('a gap between two runs does not enter spacing variance', () => {
  const topology = buildSyntheticTopology();
  const n = topology.landmarkCount;

  const flat = contourOf(ringWithGap(n, -1, 0), topology);
  const gapped = contourOf(ringWithGap(n, ACROSS_RUN_BOUNDARY, 0.5), topology);

  assert.equal(
    gapped,
    flat,
    'a gap across a run boundary must not change contour continuity'
  );
});

test('a gap inside a run does change spacing variance', () => {
  const topology = buildSyntheticTopology();
  const n = topology.landmarkCount;

  const flat = contourOf(ringWithGap(n, -1, 0), topology);
  const gapped = contourOf(ringWithGap(n, WITHIN_A_RUN, 0.5), topology);

  assert.ok(gapped < flat, `a gap within a run must lower continuity: ${gapped} vs ${flat}`);
});

test('without a topology, contour continuity says it used raw index order', () => {
  const shape = ringWithGap(24, -1, 0);
  const result = postprocessFacialMappingOutputs({
    tracks: [track([shape, shape])],
    frameFingerprint: FINGERPRINT,
  });
  assert.ok(
    result.limitations.some((limitation) => limitation.toLowerCase().includes('index order')),
    `expected an index-order limitation, got ${JSON.stringify(result.limitations)}`
  );
});

test('a stable rigid set yields high alignment quality', () => {
  const topology = buildSyntheticTopology();
  const shape = facePoints(topology);
  const result = postprocessFacialMappingOutputs({
    tracks: [track([shape, shape, shape])],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  assert.ok(
    result.metrics.alignmentQuality > 0.9,
    `stable anchor scored ${result.metrics.alignmentQuality}`
  );
});

// The failure this guards: if the anchor is untrusted and we measure anyway,
// every region reads as displaced relative to a frame that moved underneath it.
// Twelve false anomalies is a far worse answer than saying nothing.
test('an unstable rigid set abstains rather than reporting regions', () => {
  const topology = buildSyntheticTopology();
  const result = postprocessFacialMappingOutputs({
    tracks: [track(framesWithUnstableAnchor(topology))],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  assert.equal(result.status, 'insufficient');
  assert.equal(result.metrics.regions, undefined);
  assert.equal(result.confidence, null);
});

test('a rigid set below MIN_LANDMARKS abstains', () => {
  const topology = buildSyntheticTopology();
  const shape = facePoints(topology);
  topology.regions.nasion_bridge = [];
  topology.regions.orbital_rim = [topology.regions.orbital_rim[0]];

  const result = postprocessFacialMappingOutputs({
    tracks: [track([shape, shape, shape])],
    frameFingerprint: FINGERPRINT,
    topology,
  });
  assert.equal(result.status, 'insufficient');
  assert.equal(result.metrics.regions, undefined);
});

// poseQuality claims to say how well pose was compensated. That is a statement
// about the anchor, not about how much the subject's expression varied, so it
// must follow the rigid fit rather than the whole-face one.
test('poseQuality follows the rigid fit, not overall expression', () => {
  const topology = buildSyntheticTopology();

  const expressive = Array.from({ length: 4 }, (_, frame) =>
    facePoints(topology, { perturb: 'lip_vermilion', amount: 0.012, frame })
  );
  // Small enough that the anchor still clears MIN_ALIGNMENT_QUALITY. A larger
  // wobble abstains outright, which is correct behaviour but leaves no
  // poseQuality to compare -- that path is covered by the abstention test above.
  const shakyAnchor = framesWithUnstableAnchor(topology, 4, 0.002);

  const poseOf = (frames) =>
    postprocessFacialMappingOutputs({
      tracks: [track(frames)],
      frameFingerprint: FINGERPRINT,
      topology,
    }).metrics.poseCompensationQuality;

  assert.ok(poseOf(expressive) > 0.9, `expression lowered poseQuality to ${poseOf(expressive)}`);
  assert.ok(
    poseOf(shakyAnchor) < poseOf(expressive),
    `a shaky anchor must lower poseQuality: ${poseOf(shakyAnchor)} vs ${poseOf(expressive)}`
  );
});

const regionsOf = (frames, topology) =>
  postprocessFacialMappingOutputs({
    tracks: [track(frames)],
    frameFingerprint: FINGERPRINT,
    topology,
  }).metrics.regions;

// The regression guard for the whole magnitude-versus-smoothness decision. A
// displacement-based scalar would score every speaking subject as inconsistent,
// because a talking mouth moves a great deal between frames. If anyone reverts
// the scalar to a magnitude, this fails.
//
// The claim is the separation, not an absolute score. At a 20-frame period the
// roughness ratio puts smooth motion near 0.61 and sign-alternating motion near
// 0.20; the absolute numbers move with the uncalibrated scale constant, the
// ordering does not.
test('smooth motion scores far above jerky motion at the same amplitude', () => {
  const topology = buildSyntheticTopology();

  const smooth = regionsOf(movingFrames(topology), topology).lip_vermilion;
  const jerky = regionsOf(
    movingFrames(topology, { jerkyRegion: 'lip_vermilion', smoothAmount: 0 }),
    topology
  ).lip_vermilion;

  assert.ok(smooth > 0.5, `smooth motion scored ${smooth}`);
  assert.ok(jerky < 0.35, `jerky motion scored ${jerky}`);
  assert.ok(smooth > jerky * 2, `expected clear separation, got ${smooth} vs ${jerky}`);
});

test('a region-limited edit is localised to that region', () => {
  const topology = buildSyntheticTopology();
  const regions = regionsOf(movingFrames(topology, { jerkyRegion: 'lip_vermilion' }), topology);

  const affected = regions.lip_vermilion;
  const others = Object.entries(regions)
    .filter(([id]) => id !== 'lip_vermilion')
    .map(([, value]) => value);

  assert.ok(others.length > 0, 'other regions must be measured, not absent');
  assert.ok(
    others.every((value) => value > affected),
    `affected ${affected} was not below every other region: ${JSON.stringify(regions)}`
  );
});

// Absent must never arrive downstream as 0 or 1: both read as a measurement. A
// frozen region is a real signal, but it is a coupling question for 6F and 6G,
// not a geometry-consistency question.
test('a completely static face reports no regions at all', () => {
  const topology = buildSyntheticTopology();
  const shape = facePoints(topology);
  const regions = regionsOf([shape, shape, shape, shape], topology);

  for (const region of FACIAL_REGIONS) {
    assert.ok(
      !(region.id in regions),
      `${region.id} was emitted for a completely static face`
    );
  }
});

// Bone shape is invariant; only its pose may vary. Fitting that pose away is
// not cosmetic -- a large smooth rotation inflates the first-difference term
// and dilutes any genuine shape change underneath it. Removing the hinge lets
// that change dominate the ratio and be seen.
//
// Both regions get identical treatment here. The only difference is that
// mandible_jawline is ARTICULATED and so gets the local fit.
test('local alignment reveals shape change a hinge would otherwise mask', () => {
  const topology = buildSyntheticTopology();
  const regions = regionsOf(
    hingeFrames(topology, ['mandible_jawline', 'cheek_malar']),
    topology
  );

  assert.ok(
    regions.mandible_jawline < regions.cheek_malar,
    `articulated ${regions.mandible_jawline} should be more sensitive than deformable ${regions.cheek_malar}`
  );
});

// A jaw that simply opens is doing what jaws do. It must not be scored as an
// anomaly for it.
test('a pure hinge does not make the jaw look anomalous', () => {
  const topology = buildSyntheticTopology();
  const regions = regionsOf(
    hingeFrames(topology, ['mandible_jawline'], { jitter: 0 }),
    topology
  );

  const score = regions.mandible_jawline;
  assert.ok(
    score === undefined || score > 0.5,
    `pure hinge motion scored ${score}; opening a jaw is not an anomaly`
  );
});

// The walk above runs without a topology, so metrics.regions does not exist
// there and the guarantee would go untested on the new surface. This repeats it
// on a result that actually carries a populated map.
test('the regions map carries scalars only, never coordinates', () => {
  const topology = buildSyntheticTopology();
  const result = postprocessFacialMappingOutputs({
    tracks: [track(movingFrames(topology, { jerkyRegion: 'lip_vermilion' }))],
    frameFingerprint: FINGERPRINT,
    topology,
  });

  const entries = Object.entries(result.metrics.regions);
  // Not vacuous: there is something to inspect.
  assert.ok(entries.length > 0, 'expected a populated regions map');

  for (const [id, value] of entries) {
    assert.equal(typeof value, 'number', `${id} must be a scalar, got ${typeof value}`);
    assert.ok(Number.isFinite(value), `${id} must be finite`);
    assert.ok(value >= 0 && value <= 1, `${id} must sit in [0, 1], got ${value}`);
  }

  assert.equal(typeof result.metrics.alignmentQuality, 'number');
});

test('region scalars are absent entirely when no topology is supplied', () => {
  const shape = facePoints(buildSyntheticTopology());
  const result = postprocessFacialMappingOutputs({
    tracks: [track([shape, shape, shape])],
    frameFingerprint: FINGERPRINT,
  });
  assert.equal(result.metrics.regions, undefined);
  assert.equal(result.metrics.alignmentQuality, undefined);
});
