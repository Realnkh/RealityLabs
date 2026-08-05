const test = require('node:test');
const assert = require('node:assert/strict');

const {
  segmentSubject,
  boxFillRatio,
  coverageOf,
  open,
  fillHoles,
  largestComponent,
} = require('../../datasets/lighting-people/segment');

const W = 40;
const H = 40;

// A disc has a bounding-box fill of about pi/4, so it is a convenient stand-in
// for "clearly not a rectangle".
function discVariance({ cx = 20, cy = 20, r = 10, inside = 100, outside = 1 } = {}) {
  const variance = new Float64Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      variance[y * W + x] = Math.hypot(x - cx, y - cy) <= r ? inside : outside;
    }
  }
  return variance;
}

test('segments a round subject and does not return a rectangle', () => {
  const result = segmentSubject(discVariance(), W, H);

  assert.ok(result, 'expected a silhouette');
  const fill = boxFillRatio(result.pixels, W, H);
  assert.ok(fill < 0.9, `a disc should not fill its box, got ${fill}`);
  assert.ok(fill > 0.5, `a disc should fill most of its box, got ${fill}`);

  // Corners are outside the disc and must be background.
  assert.equal(result.pixels[0], 0);
  assert.equal(result.pixels[W - 1], 0);
});

test('a box mask scores a box fill of 1', () => {
  const pixels = new Uint8Array(W * H);
  for (let y = 8; y < 24; y += 1) pixels.fill(255, y * W + 6, y * W + 22);

  assert.equal(boxFillRatio(pixels, W, H), 1);
  assert.equal(boxFillRatio(new Uint8Array(W * H), W, H), null);
});

test('output is strictly two-valued so the manifest validator is satisfied', () => {
  const result = segmentSubject(discVariance(), W, H);
  const values = new Set(result.pixels);

  assert.deepEqual([...values].sort((a, b) => a - b), [0, 255]);
  assert.ok(values.has(255), 'must contain subject pixels');
  assert.ok(values.has(0), 'must contain surrounding context');
});

test('speckle is removed by the opening step', () => {
  const variance = discVariance();
  // Scatter isolated high-variance pixels far from the subject.
  for (const index of [0, 5, W * 3 + 2, W * 38 + 37, W * 39 + 1]) variance[index] = 100;

  const result = segmentSubject(variance, W, H);

  assert.equal(result.pixels[0], 0, 'isolated speckle must not survive');
  assert.equal(result.pixels[W * 39 + 1], 0);
});

test('only the largest connected region is kept', () => {
  const mask = new Uint8Array(W * H);
  // Big blob.
  for (let y = 10; y < 25; y += 1) mask.fill(1, y * W + 10, y * W + 25);
  // Small distant blob.
  for (let y = 33; y < 36; y += 1) mask.fill(1, y * W + 33, y * W + 36);

  const kept = largestComponent(mask, W, H);

  assert.equal(kept[12 * W + 12], 1, 'large region kept');
  assert.equal(kept[34 * W + 34], 0, 'small region dropped');
});

test('interior holes are filled but background is not', () => {
  const mask = new Uint8Array(W * H);
  for (let y = 10; y < 30; y += 1) mask.fill(1, y * W + 10, y * W + 30);
  // Punch a hole, as a dark eye socket or shadowed collar would.
  for (let y = 18; y < 22; y += 1) mask.fill(0, y * W + 18, y * W + 22);

  const filled = fillHoles(mask, W, H);

  assert.equal(filled[20 * W + 20], 1, 'interior hole should fill');
  assert.equal(filled[0], 0, 'background must stay background');
  assert.equal(filled[H * W - 1], 0);
});

test('implausible coverage is rejected rather than exported', () => {
  // Nothing varies: no threshold above zero exists.
  const flat = new Float64Array(W * H);
  assert.equal(segmentSubject(flat, W, H), null);

  // Subject fills nearly the whole frame, leaving no context to compare against.
  const everything = discVariance({ r: 40 });
  assert.equal(segmentSubject(everything, W, H), null);

  // Subject is a speck.
  const speck = discVariance({ r: 1 });
  assert.equal(segmentSubject(speck, W, H), null);
});

test('coverage is reported as a fraction of the frame', () => {
  const result = segmentSubject(discVariance({ r: 10 }), W, H);
  const expected = (Math.PI * 100) / (W * H);

  assert.ok(
    Math.abs(result.coverage - expected) < 0.03,
    `coverage ${result.coverage} should be near ${expected}`
  );
  assert.equal(coverageOf(Uint8Array.from([1, 1, 0, 0])), 0.5);
});

test('segmenting rejects a variance buffer of the wrong size', () => {
  assert.throws(
    () => segmentSubject(new Float64Array(10), W, H),
    /does not match/
  );
});

test('opening is idempotent on a solid region', () => {
  const mask = new Uint8Array(W * H);
  for (let y = 10; y < 30; y += 1) mask.fill(1, y * W + 10, y * W + 30);

  const once = open(mask, W, H, 2);
  const twice = open(once, W, H, 2);

  assert.deepEqual([...once], [...twice]);
  assert.equal(once[20 * W + 20], 1, 'interior survives opening');
});
