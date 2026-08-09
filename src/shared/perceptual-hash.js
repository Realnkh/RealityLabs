// Comparison primitives for the perceptual frame hash.
//
// The hash is *computed* in the renderer, because that is where the pixels are
// and where they stay (`desktop/app/frame-hash.js`). It is *compared* here,
// because the pipeline needs to reason about distance and a layer must never
// import from the desktop shell.
//
// The two sides share only a constant — 64 bits, 16 hex characters — and
// `tests/shared/perceptual-hash.test.js` asserts they still agree on it.

const HASH_BITS = 64;
const HASH_LENGTH = HASH_BITS / 4;
const HASH_PATTERN = /^[0-9a-f]{16}$/;

const POPCOUNT_NIBBLE = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

function isHash(value) {
  return typeof value === 'string' && HASH_PATTERN.test(value);
}

// Returns null rather than a number when the inputs are not comparable, so a
// caller can never mistake "could not compare" for "identical".
function hammingDistance(left, right) {
  if (!isHash(left) || !isHash(right)) return null;

  let distance = 0;
  for (let index = 0; index < left.length; index++) {
    const a = Number.parseInt(left[index], 16);
    const b = Number.parseInt(right[index], 16);
    distance += POPCOUNT_NIBBLE[a ^ b];
  }
  return distance;
}

module.exports = {
  HASH_BITS,
  HASH_LENGTH,
  hammingDistance,
  isHash,
};
