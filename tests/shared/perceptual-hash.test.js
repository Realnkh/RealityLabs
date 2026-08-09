const test = require('node:test');
const assert = require('node:assert/strict');

const {
  HASH_LENGTH,
  hammingDistance,
  isHash,
} = require('../../src/shared/perceptual-hash');
const frameHash = require('../../desktop/app/frame-hash');

function raster(width, height, fill) {
  const luminance = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      luminance[y * width + x] = fill(x, y);
    }
  }
  return { luminance, width, height };
}

// The renderer computes the hash and the pipeline compares it. They share only
// this width, so it is pinned here rather than trusted.
test('the renderer and the pipeline agree on the hash width', () => {
  assert.equal(frameHash.HASH_LENGTH, HASH_LENGTH);
  assert.equal(frameHash.HASH_BITS, 64);
});

test('a hash is 16 lowercase hex characters', () => {
  const hash = frameHash.perceptualHash(
    raster(160, 90, (x, y) => (x * 3 + y * 7) % 256)
  );

  assert.equal(hash.length, HASH_LENGTH);
  assert.ok(isHash(hash));
});

test('the same raster always hashes the same', () => {
  const build = () => raster(160, 90, (x, y) => (x * 5 + y * 11) % 256);

  assert.equal(
    frameHash.perceptualHash(build()),
    frameHash.perceptualHash(build())
  );
});

// The point of the change: an exact digest moves on any pixel edit, a
// perceptual hash does not.
test('small additive noise does not move the hash', () => {
  const clean = frameHash.perceptualHash(
    raster(160, 90, (x, y) => (x * 3 + y * 7) % 256)
  );
  const noisy = frameHash.perceptualHash(
    raster(160, 90, (x, y) => ((x * 3 + y * 7) % 256) + ((x + y) % 2))
  );

  const distance = hammingDistance(clean, noisy);
  assert.ok(distance <= 4, `expected a small distance, got ${distance}`);
});

test('materially different content moves the hash a long way', () => {
  const gradient = frameHash.perceptualHash(
    raster(160, 90, (x) => Math.min(255, x * 2))
  );
  const inverted = frameHash.perceptualHash(
    raster(160, 90, (x) => Math.max(0, 255 - x * 2))
  );

  const distance = hammingDistance(gradient, inverted);
  assert.ok(distance >= 12, `expected a large distance, got ${distance}`);
});

test('the hash does not depend on the raster size', () => {
  const small = frameHash.perceptualHash(
    raster(160, 90, (x, y) => ((x / 160) * 200 + (y / 90) * 50) | 0)
  );
  const large = frameHash.perceptualHash(
    raster(320, 180, (x, y) => ((x / 320) * 200 + (y / 180) * 50) | 0)
  );

  const distance = hammingDistance(small, large);
  assert.ok(distance <= 4, `expected size independence, got ${distance}`);
});

test('an unusable raster produces no hash rather than a wrong one', () => {
  assert.equal(frameHash.perceptualHash({ luminance: null, width: 0, height: 0 }), null);
  assert.equal(
    frameHash.perceptualHash(raster(4, 4, () => 100)),
    null,
    'a raster smaller than the hash grid cannot be hashed'
  );
  assert.equal(
    frameHash.perceptualHash({
      luminance: new Uint8Array(10),
      width: 160,
      height: 90,
    }),
    null,
    'a length mismatch is rejected'
  );
});

// "Could not compare" must never read as "identical".
test('an incomparable pair returns null, not zero', () => {
  assert.equal(hammingDistance('a'.repeat(16), null), null);
  assert.equal(hammingDistance('a'.repeat(16), 'a'.repeat(15)), null);
  assert.equal(hammingDistance('zzzzzzzzzzzzzzzz', 'a'.repeat(16)), null);
  assert.equal(hammingDistance('a'.repeat(16), 'a'.repeat(16)), 0);
});

test('distance counts differing bits', () => {
  assert.equal(hammingDistance('0000000000000000', '0000000000000001'), 1);
  assert.equal(hammingDistance('0000000000000000', '000000000000000f'), 4);
  assert.equal(hammingDistance('0000000000000000', 'ffffffffffffffff'), 64);
});

test('isHash rejects anything that is not a 16-char lowercase hex string', () => {
  assert.equal(isHash('a'.repeat(16)), true);
  assert.equal(isHash('A'.repeat(16)), false);
  assert.equal(isHash('a'.repeat(15)), false);
  assert.equal(isHash(''), false);
  assert.equal(isHash(null), false);
});
