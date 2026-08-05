// Derives a subject silhouette from inter-lighting variance.
//
// The Layer 6A trainer relights *inside* the mask and uses the feathered mask
// as its localization target. A bounding-box mask therefore teaches the model
// that manipulated regions are axis-aligned rectangles -- a shortcut that
// scores well in training and fails on real face-shaped edits. The pipeline's
// own MODEL_DEVELOPMENT.md asks for a person mask, white for the subject and
// black for the environment, not a box.
//
// Yale B gives an unusually clean segmentation cue for free: the dome light
// sweeps across the subject while the room behind stays put, so per-pixel
// variance across lighting conditions separates subject from background without
// any learned model. The steps below turn that into a silhouette:
// threshold, open to despeckle, keep the largest connected region, fill holes.

const DEFAULTS = Object.freeze({
  percentile: 0.82,
  openRadius: 2,
  minCoverage: 0.02,
  maxCoverage: 0.72,
});

function quantile(values, fraction) {
  const sorted = Float64Array.from(values).sort();
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor(sorted.length * fraction))
  );
  return sorted[index];
}

function threshold(variance, level) {
  const mask = new Uint8Array(variance.length);
  for (let i = 0; i < variance.length; i += 1) {
    mask[i] = variance[i] >= level ? 1 : 0;
  }
  return mask;
}

// Separable square structuring element: erosion is a min filter, dilation a max
// filter. Opening (erode then dilate) removes speckle without shrinking a solid
// region back down.
function morph(mask, width, height, radius, mode) {
  if (radius <= 0) return mask;
  const pick = mode === 'erode' ? Math.min : Math.max;
  const seed = mode === 'erode' ? 1 : 0;

  const horizontal = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let value = seed;
      for (let d = -radius; d <= radius; d += 1) {
        const sx = x + d;
        if (sx < 0 || sx >= width) continue;
        value = pick(value, mask[y * width + sx]);
      }
      horizontal[y * width + x] = value;
    }
  }

  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let value = seed;
      for (let d = -radius; d <= radius; d += 1) {
        const sy = y + d;
        if (sy < 0 || sy >= height) continue;
        value = pick(value, horizontal[sy * width + x]);
      }
      out[y * width + x] = value;
    }
  }
  return out;
}

function open(mask, width, height, radius) {
  return morph(morph(mask, width, height, radius, 'erode'), width, height, radius, 'dilate');
}

// Iterative flood fill; recursion would overflow on a 640x480 region.
function floodFrom(mask, width, height, seeds, matches) {
  const seen = new Uint8Array(mask.length);
  const queue = Array.from(seeds);
  for (const seed of queue) seen[seed] = 1;

  let cursor = 0;
  while (cursor < queue.length) {
    const index = queue[cursor];
    cursor += 1;
    const x = index % width;
    const y = (index - x) / width;

    if (x > 0) push(index - 1);
    if (x + 1 < width) push(index + 1);
    if (y > 0) push(index - width);
    if (y + 1 < height) push(index + width);
  }

  function push(next) {
    if (seen[next]) return;
    if (mask[next] !== matches) return;
    seen[next] = 1;
    queue.push(next);
  }

  return seen;
}

function largestComponent(mask, width, height) {
  const seen = new Uint8Array(mask.length);
  let best = null;
  let bestSize = 0;

  for (let start = 0; start < mask.length; start += 1) {
    if (mask[start] !== 1 || seen[start]) continue;

    const queue = [start];
    seen[start] = 1;
    const members = [];
    let cursor = 0;

    while (cursor < queue.length) {
      const index = queue[cursor];
      cursor += 1;
      members.push(index);
      const x = index % width;
      const y = (index - x) / width;

      const neighbours = [];
      if (x > 0) neighbours.push(index - 1);
      if (x + 1 < width) neighbours.push(index + 1);
      if (y > 0) neighbours.push(index - width);
      if (y + 1 < height) neighbours.push(index + width);
      for (const n of neighbours) {
        if (!seen[n] && mask[n] === 1) {
          seen[n] = 1;
          queue.push(n);
        }
      }
    }

    if (members.length > bestSize) {
      bestSize = members.length;
      best = members;
    }
  }

  const out = new Uint8Array(mask.length);
  if (best) for (const index of best) out[index] = 1;
  return out;
}

// Background is whatever the border reaches. Anything else that is unset is an
// interior hole -- a dark eye socket or a shadowed collar -- and belongs to the
// subject.
function fillHoles(mask, width, height) {
  const seeds = [];
  for (let x = 0; x < width; x += 1) {
    if (mask[x] === 0) seeds.push(x);
    const bottom = (height - 1) * width + x;
    if (mask[bottom] === 0) seeds.push(bottom);
  }
  for (let y = 0; y < height; y += 1) {
    const left = y * width;
    if (mask[left] === 0) seeds.push(left);
    const right = y * width + width - 1;
    if (mask[right] === 0) seeds.push(right);
  }

  const outside = floodFrom(mask, width, height, seeds, 0);
  const out = Uint8Array.from(mask);
  for (let i = 0; i < out.length; i += 1) {
    if (out[i] === 0 && !outside[i]) out[i] = 1;
  }
  return out;
}

function coverageOf(mask) {
  let count = 0;
  for (let i = 0; i < mask.length; i += 1) count += mask[i];
  return count / mask.length;
}

// Returns 0/255 bytes ready for a greyscale PNG, or null when the silhouette is
// implausible. Rejecting is deliberate: a mask covering almost nothing or
// almost everything gives the trainer no usable subject/context contrast, and
// validate_manifest.py refuses a mask that is all one value.
function segmentSubject(variance, width, height, options = {}) {
  const config = { ...DEFAULTS, ...options };
  if (variance.length !== width * height) {
    throw new Error(`Variance size ${variance.length} does not match ${width}x${height}`);
  }

  const level = quantile(variance, config.percentile);
  if (!(level > 0)) return null;

  let mask = threshold(variance, level);
  mask = open(mask, width, height, config.openRadius);
  mask = largestComponent(mask, width, height);
  mask = fillHoles(mask, width, height);

  const coverage = coverageOf(mask);
  if (coverage < config.minCoverage || coverage > config.maxCoverage) return null;

  const pixels = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) pixels[i] = mask[i] ? 255 : 0;
  return { pixels, coverage };
}

// How far the silhouette departs from its own bounding box. 1.0 means the mask
// fills the box exactly -- i.e. it is a rectangle, which is the shape this
// module exists to avoid.
function boxFillRatio(pixels, width, height) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels[y * width + x] < 128) continue;
      count += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (count === 0 || maxX < minX) return null;
  const boxArea = (maxX - minX + 1) * (maxY - minY + 1);
  return count / boxArea;
}

module.exports = {
  segmentSubject,
  boxFillRatio,
  coverageOf,
  open,
  fillHoles,
  largestComponent,
  DEFAULTS,
};
