const test = require('node:test');
const assert = require('node:assert/strict');

const {
  blockiness,
  laplacianVariance,
  clippedFractions,
  smoothingSignature,
  regionStats,
} = require('../../src/passive-authenticity/frame-stats');

// Deterministic pseudo-random noise (a linear congruential generator), so
// every test run sees byte-identical frames. Determinism is a spec constraint.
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

// Vertical stripes: hard edges every `period` columns, alternating dark/light.
function stripes(width, height, { period = 32, low = 30, high = 220, noise = 0, seed = 7 } = {}) {
  const rand = makeNoise(seed);
  return frame(width, height, (x) => {
    const base = Math.floor(x / period) % 2 === 0 ? low : high;
    return base + (noise ? (rand() * 2 - 1) * noise : 0);
  });
}

function boxBlur(source, radius) {
  const { width, height, luma } = source;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const sx = x + dx;
          const sy = y + dy;
          if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;
          sum += luma[sy * width + sx];
          count += 1;
        }
      }
      out[y * width + x] = Math.round(sum / count);
    }
  }
  return { width, height, luma: out };
}

test('blockiness sees an 8x8 grid and ignores smooth or noisy frames', () => {
  // Constant 8x8 blocks with random per-block levels: every step sits exactly
  // on the grid.
  const rand = makeNoise(3);
  const levels = new Map();
  const blocky = frame(96, 96, (x, y) => {
    const key = `${Math.floor(x / 8)},${Math.floor(y / 8)}`;
    if (!levels.has(key)) levels.set(key, 60 + Math.floor(rand() * 140));
    return levels.get(key);
  });
  assert.ok(blockiness(blocky) > 3, `expected strong grid, got ${blockiness(blocky)}`);

  // Smooth diagonal ramp: gradient energy everywhere, none grid-aligned.
  const ramp = frame(96, 96, (x, y) => (x + y) / 192 * 255);
  assert.ok(Math.abs(blockiness(ramp) - 1) < 0.2, `ramp should be ~1, got ${blockiness(ramp)}`);

  // Pure noise: steps everywhere, no grid preference.
  const noisy = frame(96, 96, () => 128 + (makeNoise(11)() * 2 - 1) * 0);
  const noiseRand = makeNoise(11);
  const noisy2 = frame(96, 96, () => 100 + noiseRand() * 55);
  assert.ok(Math.abs(blockiness(noisy2) - 1) < 0.2, `noise should be ~1, got ${blockiness(noisy2)}`);
  assert.equal(blockiness(noisy), 1, 'flat frame carries no block evidence');
});

test('laplacian variance ranks sharp above blurred', () => {
  const sharp = stripes(96, 96, { noise: 12 });
  const blurred = boxBlur(sharp, 3);

  const sharpVar = laplacianVariance(sharp);
  const blurredVar = laplacianVariance(blurred);

  assert.ok(sharpVar > blurredVar * 4, `sharp ${sharpVar} should dwarf blurred ${blurredVar}`);
});

test('clipped fractions count only pinned pixels', () => {
  const half = frame(32, 32, (x) => (x < 16 ? 0 : 128));
  const clipped = clippedFractions(half);

  assert.ok(Math.abs(clipped.low - 0.5) < 0.01);
  assert.equal(clipped.high, 0);
});

// The core discrimination the gate depends on. Three frames with identical
// geometry, differing only in what happened to noise and edges:
//   natural   : noise everywhere, sharp edges
//   filtered  : noise stripped from flats, edges kept sharp  <-- signature
//   blurred   : noise stripped AND edges softened
test('smoothing signature separates filtered from natural and from blurred', () => {
  const width = 128;
  const height = 96;

  const natural = stripes(width, height, { noise: 12, seed: 21 });

  // Edge-preserving smoothing, idealized: flats become exactly constant,
  // pixels within 2 of a stripe boundary keep their noisy values.
  const rand = makeNoise(21);
  const filtered = frame(width, height, (x) => {
    const base = Math.floor(x / 32) % 2 === 0 ? 30 : 220;
    const positionInStripe = x % 32;
    const nearEdge = positionInStripe <= 1 || positionInStripe >= 30;
    return base + (nearEdge ? (rand() * 2 - 1) * 12 : 0);
  });

  const blurred = boxBlur(natural, 5);

  const naturalSig = smoothingSignature(natural);
  const filteredSig = smoothingSignature(filtered);
  const blurredSig = smoothingSignature(blurred);

  // Natural: flats keep a real noise floor.
  assert.ok(
    naturalSig.noiseFloorFlat > 3,
    `natural flats should stay noisy, got ${naturalSig.noiseFloorFlat}`
  );
  // Filtered: flats near-silent, edges still sharp.
  assert.ok(
    filteredSig.noiseFloorFlat < 0.3,
    `filtered flats should be near-silent, got ${filteredSig.noiseFloorFlat}`
  );
  assert.ok(
    filteredSig.edgeSharpness > 40,
    `filtered edges should stay sharp, got ${filteredSig.edgeSharpness}`
  );
  // Blurred: edges collapse -- that is what distinguishes blur from filtering.
  assert.ok(
    blurredSig.edgeSharpness < filteredSig.edgeSharpness / 2,
    `blur should soften edges: ${blurredSig.edgeSharpness} vs filtered ${filteredSig.edgeSharpness}`
  );
});

test('region stats compare a rectangle against everything outside it', () => {
  // Noisy background, dead-flat centre patch: the "face worse than its own
  // background" pattern.
  const rand = makeNoise(5);
  const width = 96;
  const height = 96;
  const source = frame(width, height, (x, y) => {
    const insideFace = x >= 32 && x < 64 && y >= 32 && y < 64;
    return insideFace ? 128 : 100 + rand() * 55;
  });
  const box = { x: 32 / 96, y: 32 / 96, width: 32 / 96, height: 32 / 96 };

  const face = regionStats(source, box);
  const background = regionStats(source, box, { outside: true });

  assert.ok(face.pixelCount > 0 && background.pixelCount > 0);
  assert.ok(
    face.noiseRms < background.noiseRms / 5,
    `flat face ${face.noiseRms} should be far quieter than noisy bg ${background.noiseRms}`
  );
});

test('malformed frames are rejected loudly', () => {
  assert.throws(() => blockiness({ width: 4, height: 4, luma: new Uint8Array(16) }), /at least 8/);
  assert.throws(
    () => laplacianVariance({ width: 16, height: 16, luma: new Uint8Array(10) }),
    /does not match/
  );
});
