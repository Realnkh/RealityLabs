(function exposeFrameHash(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.FrameHash = Object.freeze(api);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  // A perceptual hash of the sampled frame.
  //
  // Layer 4 previously compared exact SHA-256 digests of the luma raster, which
  // is the wrong instrument for a screen: a blinking cursor, a ticking clock, or
  // an antialiasing difference all produce a different digest, so "changed" and
  // "unchanged" carried far less information than they appeared to.
  //
  // A difference hash compares adjacent cells rather than absolute values, so it
  // survives small rendering noise while still separating materially different
  // content. It is a sensor reading only — the thresholds and the classification
  // live in Layer 4, because deciding what a distance means is forensic logic.

  // 9 samples per row gives 8 comparisons, so 8 rows produce exactly 64 bits.
  // Comparison lives in `src/shared/perceptual-hash.js`; the two sides share
  // only this width, and a test asserts they still agree on it.
  const HASH_COLUMNS = 9;
  const HASH_ROWS = 8;
  const HASH_BITS = (HASH_COLUMNS - 1) * HASH_ROWS;
  const HASH_LENGTH = HASH_BITS / 4;

  // Box-average into a fixed grid so the hash does not change with the analysis
  // raster size.
  function downsample(luminance, width, height) {
    const totals = new Float64Array(HASH_COLUMNS * HASH_ROWS);
    const counts = new Uint32Array(HASH_COLUMNS * HASH_ROWS);

    for (let y = 0; y < height; y++) {
      const row = Math.min(HASH_ROWS - 1, Math.floor((y * HASH_ROWS) / height));
      for (let x = 0; x < width; x++) {
        const column = Math.min(
          HASH_COLUMNS - 1,
          Math.floor((x * HASH_COLUMNS) / width)
        );
        const cell = row * HASH_COLUMNS + column;
        totals[cell] += luminance[y * width + x];
        counts[cell]++;
      }
    }

    for (let cell = 0; cell < totals.length; cell++) {
      totals[cell] /= Math.max(1, counts[cell]);
    }
    return totals;
  }

  function perceptualHash({ luminance, width, height }) {
    if (
      !luminance ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      luminance.length !== width * height ||
      width < HASH_COLUMNS ||
      height < HASH_ROWS
    ) {
      return null;
    }

    const cells = downsample(luminance, width, height);
    let hex = '';
    let nibble = 0;
    let filled = 0;

    for (let row = 0; row < HASH_ROWS; row++) {
      for (let column = 0; column < HASH_COLUMNS - 1; column++) {
        const index = row * HASH_COLUMNS + column;
        nibble = (nibble << 1) | (cells[index] > cells[index + 1] ? 1 : 0);
        filled++;
        if (filled === 4) {
          hex += nibble.toString(16);
          nibble = 0;
          filled = 0;
        }
      }
    }

    return hex;
  }

  return {
    HASH_BITS,
    HASH_LENGTH,
    perceptualHash,
  };
});
