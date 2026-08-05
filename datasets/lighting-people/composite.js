// Splices a region of one frame into another.
//
// Why both labels are spliced
// ---------------------------
// A composite whose positive class is "spliced" and whose negative class is
// "untouched original" teaches a model to find seams, not lighting. Such a
// model scores perfectly in evaluation and is worthless on real manipulated
// media, where the attacker blends well.
//
// So every sample this module produces is a genuine splice performed by the
// same code path with the same feathering. Positive and negative differ only
// in how far apart the two light sources were: a donor lit from nearly the same
// direction yields a lighting-consistent splice, a donor lit from far away
// yields an inconsistent one. Separation is reported in degrees so confidence
// can be calibrated against severity rather than against a bare boolean.

function toPixelRect(region, width, height) {
  const x = Math.round(region.x * width);
  const y = Math.round(region.y * height);
  const w = Math.round(region.width * width);
  const h = Math.round(region.height * height);

  if (w <= 0 || h <= 0) throw new Error('Composite region has no area');
  if (x < 0 || y < 0 || x + w > width || y + h > height) {
    throw new Error('Composite region falls outside the frame');
  }
  return { x, y, w, h };
}

// Linear ramp from 0 at the region border to 1 once `feather` pixels inside.
function edgeAlpha(dx, dy, w, h, feather) {
  if (feather <= 0) return 1;
  const distance = Math.min(dx, dy, w - 1 - dx, h - 1 - dy);
  if (distance >= feather) return 1;
  return (distance + 0.5) / feather;
}

function compositeRegion({ base, donor, region, feather = 0 }) {
  if (base.width !== donor.width || base.height !== donor.height) {
    throw new Error(
      `Frame size mismatch: base ${base.width}x${base.height}, donor ${donor.width}x${donor.height}`
    );
  }

  const { x, y, w, h } = toPixelRect(region, base.width, base.height);
  const out = Uint8Array.from(base.pixels);

  for (let row = 0; row < h; row += 1) {
    const offset = (y + row) * base.width;
    for (let col = 0; col < w; col += 1) {
      const index = offset + x + col;
      const alpha = edgeAlpha(col, row, w, h, feather);
      const blended = donor.pixels[index] * alpha + base.pixels[index] * (1 - alpha);
      out[index] = Math.round(blended);
    }
  }

  return { width: base.width, height: base.height, maxValue: base.maxValue, pixels: out };
}

// How much the splice actually changed, as a fraction of the region's pixels.
// A donor lit almost identically to the base can leave the region visually
// untouched; such a sample carries no learnable signal and is worth dropping.
function changedFraction(before, after, region) {
  const { x, y, w, h } = toPixelRect(region, before.width, before.height);
  let changed = 0;

  for (let row = 0; row < h; row += 1) {
    const offset = (y + row) * before.width;
    for (let col = 0; col < w; col += 1) {
      const index = offset + x + col;
      if (before.pixels[index] !== after.pixels[index]) changed += 1;
    }
  }

  return changed / (w * h);
}

module.exports = { compositeRegion, changedFraction, toPixelRect };
