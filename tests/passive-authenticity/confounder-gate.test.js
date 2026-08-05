const test = require('node:test');
const assert = require('node:assert/strict');

const {
  runConfounderGate,
  warpDisplacement,
  faceBoxFromLandmarks,
  selfCheck,
  GATE_THRESHOLDS,
} = require('../../src/passive-authenticity/confounder-gate');
const { createClip, createLayerResult, COLUMN, fuse, VERDICT } = require('../../src/passive-authenticity');

function makeNoise(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

function frame(width, height, fill) {
  const luma = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      luma[y * width + x] = Math.max(0, Math.min(255, Math.round(fill(x, y))));
    }
  }
  return { width, height, luma };
}

// Natural-looking frames: stripes with sensor-like noise everywhere.
function naturalFrames(count = 5, seed = 9) {
  return Array.from({ length: count }, (_, n) => {
    const rand = makeNoise(seed + n);
    return frame(128, 96, (x) => {
      const base = Math.floor(x / 32) % 2 === 0 ? 40 : 210;
      return base + (rand() * 2 - 1) * 12;
    });
  });
}

// Beauty-filter-like frames: flats silent, edges kept noisy-sharp.
function filteredFrames(count = 5, seed = 9) {
  return Array.from({ length: count }, (_, n) => {
    const rand = makeNoise(seed + n);
    return frame(128, 96, (x) => {
      const base = Math.floor(x / 32) % 2 === 0 ? 40 : 210;
      const positionInStripe = x % 32;
      const nearEdge = positionInStripe <= 1 || positionInStripe >= 30;
      return base + (nearEdge ? (rand() * 2 - 1) * 12 : 0);
    });
  });
}

function clip(overrides = {}) {
  return createClip({
    clipId: 'gate-test',
    durationS: 30,
    bitrateKbps: 2000,
    resolution: { width: 1280, height: 720 },
    hasAudio: true,
    frames: naturalFrames(),
    ...overrides,
  });
}

// Semantic landmarks with anatomically ordinary ratios.
function normalLandmarks() {
  return {
    points: {
      leftEyeOuter: { x: 0.35, y: 0.4 },
      leftEyeInner: { x: 0.44, y: 0.4 },
      rightEyeInner: { x: 0.56, y: 0.4 },
      rightEyeOuter: { x: 0.65, y: 0.4 },
      jawLeft: { x: 0.3, y: 0.62 },
      jawRight: { x: 0.7, y: 0.62 },
      chin: { x: 0.5, y: 0.78 },
    },
  };
}

// Eye enlargement + jaw narrowing, the directions filters push.
function warpedLandmarks() {
  return {
    points: {
      leftEyeOuter: { x: 0.3, y: 0.4 },
      leftEyeInner: { x: 0.445, y: 0.4 },
      rightEyeInner: { x: 0.555, y: 0.4 },
      rightEyeOuter: { x: 0.7, y: 0.4 },
      jawLeft: { x: 0.41, y: 0.62 },
      jawRight: { x: 0.59, y: 0.62 },
      chin: { x: 0.5, y: 0.78 },
    },
  };
}

test('gate self-check passes with shipped thresholds', () => {
  assert.doesNotThrow(() => selfCheck());
});

test('every trust vector says its thresholds are unvalidated', () => {
  const trust = runConfounderGate(clip());
  assert.equal(trust.quality.thresholdsValidated, false);
});

test('clean natural footage leaves every column admissible', () => {
  const trust = runConfounderGate(clip());

  for (const column of Object.values(COLUMN)) {
    assert.equal(trust.isAdmissible(column), true, `${column} should be admissible`);
  }
  assert.equal(trust.filterDetected, null);
  assert.ok(trust.quality.smoothingSignature.noiseFloorFlat > GATE_THRESHOLDS.smoothingNoiseFloorMax);
});

test('an edge-preserving filter excludes artifacts and composite, keeps temporal and audiovisual', () => {
  const trust = runConfounderGate(clip({ frames: filteredFrames() }));

  assert.equal(trust.filterDetected, 'edge_preserving_smoothing');
  assert.equal(trust.isAdmissible(COLUMN.ARTIFACTS), false);
  assert.equal(trust.isAdmissible(COLUMN.COMPOSITE), false);
  assert.equal(trust.isAdmissible(COLUMN.TEMPORAL), true);
  assert.equal(trust.isAdmissible(COLUMN.AUDIOVISUAL), true);
  assert.match(trust.reasons.artifacts, /filter/);
});

test('geometric warp alone is detected from landmark ratios', () => {
  const trust = runConfounderGate(
    clip({ landmarkSeries: Array.from({ length: 5 }, warpedLandmarks) })
  );

  assert.equal(trust.filterDetected, 'geometric_warp');
  assert.equal(trust.isAdmissible(COLUMN.ARTIFACTS), false);
  assert.equal(trust.isAdmissible(COLUMN.COMPOSITE), false);
});

test('ordinary landmark ratios do not read as a warp', () => {
  const trust = runConfounderGate(
    clip({ landmarkSeries: Array.from({ length: 5 }, normalLandmarks) })
  );

  assert.equal(trust.filterDetected, null);
  const w = trust.quality.warpDisplacement;
  assert.ok(w.eyeRatio > 0.3 && w.eyeRatio < 0.6, `eyeRatio ${w.eyeRatio}`);
});

test('low bitrate excludes artifacts and composite', () => {
  const trust = runConfounderGate(clip({ bitrateKbps: 200 }));

  assert.equal(trust.isAdmissible(COLUMN.ARTIFACTS), false);
  assert.equal(trust.isAdmissible(COLUMN.COMPOSITE), false);
  assert.equal(trust.isAdmissible(COLUMN.TEMPORAL), true);
});

test('a clip with no audio loses only the audiovisual column', () => {
  const trust = runConfounderGate(clip({ hasAudio: false }));

  assert.equal(trust.isAdmissible(COLUMN.AUDIOVISUAL), false);
  assert.equal(trust.isAdmissible(COLUMN.COMPOSITE), true);
});

test('a tiny face excludes artifacts and temporal', () => {
  // Landmarks spanning ~4% of the frame: face ~50px on a 1280-wide clip.
  const tiny = {
    points: {
      leftEyeOuter: { x: 0.48, y: 0.48 },
      leftEyeInner: { x: 0.49, y: 0.48 },
      rightEyeInner: { x: 0.51, y: 0.48 },
      rightEyeOuter: { x: 0.52, y: 0.48 },
      jawLeft: { x: 0.475, y: 0.51 },
      jawRight: { x: 0.525, y: 0.51 },
    },
  };
  const trust = runConfounderGate(
    clip({ landmarkSeries: Array.from({ length: 5 }, () => tiny) })
  );

  assert.ok(trust.quality.facePx < GATE_THRESHOLDS.minFacePx);
  assert.equal(trust.isAdmissible(COLUMN.ARTIFACTS), false);
  assert.equal(trust.isAdmissible(COLUMN.TEMPORAL), false);
  assert.equal(trust.isAdmissible(COLUMN.COMPOSITE), true);
});

test('missing pixel data excludes the fragile columns rather than assuming clean', () => {
  const trust = runConfounderGate(clip({ frames: null }));

  assert.equal(trust.isAdmissible(COLUMN.ARTIFACTS), false);
  assert.equal(trust.isAdmissible(COLUMN.COMPOSITE), false);
  assert.match(trust.reasons.artifacts, /cannot_certify/);
  // Metadata-only rules still apply normally.
  assert.equal(trust.isAdmissible(COLUMN.AUDIOVISUAL), true);
});

test('near-black frames are skipped as unusable', () => {
  const black = Array.from({ length: 5 }, () => frame(128, 96, () => 2));
  const trust = runConfounderGate(clip({ frames: black }));

  assert.equal(trust.quality.framesUsable, 0);
  assert.equal(trust.isAdmissible(COLUMN.ARTIFACTS), false);
});

test('a filtered low-bitrate clip records both exclusion reasons', () => {
  const trust = runConfounderGate(clip({ frames: filteredFrames(), bitrateKbps: 200 }));

  assert.match(trust.reasons.artifacts, /bitrate/);
  assert.match(trust.reasons.artifacts, /filter/);
});

test('targeted face degradation is surfaced as a signal, not an exclusion', () => {
  // Noisy background, dead-flat face box: the inverse of what encoders do.
  const rand = makeNoise(31);
  const degraded = Array.from({ length: 5 }, () =>
    frame(128, 96, (x, y) => {
      const insideFace = x >= 48 && x < 80 && y >= 28 && y < 68;
      return insideFace ? 128 : 100 + rand() * 55;
    })
  );
  const faceLandmarks = {
    points: {
      leftEyeOuter: { x: 0.42, y: 0.35 },
      leftEyeInner: { x: 0.47, y: 0.35 },
      rightEyeInner: { x: 0.53, y: 0.35 },
      rightEyeOuter: { x: 0.58, y: 0.35 },
      jawLeft: { x: 0.4, y: 0.6 },
      jawRight: { x: 0.6, y: 0.6 },
    },
  };

  const trust = runConfounderGate(
    clip({ frames: degraded, landmarkSeries: Array.from({ length: 5 }, () => faceLandmarks) })
  );

  const delta = trust.quality.faceVsBgQualityDelta;
  assert.ok(delta, 'delta should be measured');
  assert.equal(delta.targetedDegradationSuspected, true);
  assert.ok(delta.ratio < 0.5, `face/bg noise ratio ${delta.ratio}`);
});

test('warp measurement returns null without the needed points', () => {
  assert.equal(warpDisplacement(null, GATE_THRESHOLDS), null);
  assert.equal(warpDisplacement({ leftEyeOuter: { x: 0.3, y: 0.4 } }, GATE_THRESHOLDS), null);
});

test('face box derivation survives junk points', () => {
  assert.equal(faceBoxFromLandmarks([]), null);
  assert.equal(faceBoxFromLandmarks([{ x: NaN, y: 0.2 }]), null);

  const box = faceBoxFromLandmarks([
    { x: 0.4, y: 0.3 },
    { x: 0.6, y: 0.5 },
  ]);
  assert.ok(box.x < 0.4 && box.x + box.width > 0.6, 'margin should widen the box');
});

test('the gate is deterministic for identical input', () => {
  const a = runConfounderGate(clip({ frames: filteredFrames() }));
  const b = runConfounderGate(clip({ frames: filteredFrames() }));

  assert.deepEqual(a.admissible, b.admissible);
  assert.deepEqual(a.quality, b.quality);
});

test('end to end: a filter stops artifacts and composite results from reaching a verdict', () => {
  const trust = runConfounderGate(clip({ frames: filteredFrames() }));

  // Even hand-built anomalous results from the excluded columns cannot flag.
  const results = [
    createLayerResult({
      layerName: 'spectral_upsampling',
      column: COLUMN.ARTIFACTS,
      anomaly: 1,
      confidence: 1,
      evidence: {},
    }),
    createLayerResult({
      layerName: 'noise_coherence',
      column: COLUMN.COMPOSITE,
      anomaly: 1,
      confidence: 1,
      evidence: {},
    }),
    createLayerResult({
      layerName: 'region_inconsistency',
      column: COLUMN.COMPOSITE,
      anomaly: 1,
      confidence: 1,
      evidence: {},
    }),
  ];

  const fused = fuse({ results, trust });

  assert.equal(fused.verdict, VERDICT.NO_SIGNAL);
  assert.equal(fused.excludedResults.length, 3);
});
