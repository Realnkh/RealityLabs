// Locates the subject within a group of frames that differ only in lighting.
//
// The uncropped Yale B distribution does not ship face landmarks, and framing
// is not consistent between subjects: measuring the variance centroid over ten
// subjects gave a mean of (0.48, 0.62) with standard deviation (0.11, 0.13),
// and yaleB11 sits at (0.18, 0.39). A single hard-coded box would therefore
// miss some subjects entirely, so the region is derived per subject and pose.
//
// The signal used is inter-frame variance: the dome light sweeps across the
// subject, so pixels on the subject change far more than static background.

const DEFAULTS = Object.freeze({
  percentile: 0.95,
  spread: 0.1,
  minSize: 0.08,
  padding: 0.02,
  // Below this peak variance the frames are effectively identical. Without the
  // floor, a threshold of zero admits every pixel and the detector reports the
  // whole frame as the subject instead of admitting it found nothing.
  minPeakVariance: 1,
});

function pixelVariance(frames) {
  const { width, height } = frames[0];
  const count = frames.length;
  const sum = new Float64Array(width * height);
  const sumSquares = new Float64Array(width * height);

  for (const frame of frames) {
    if (frame.width !== width || frame.height !== height) {
      throw new Error('All frames must share one size to detect a region');
    }
    for (let i = 0; i < sum.length; i += 1) {
      const value = frame.pixels[i];
      sum[i] += value;
      sumSquares[i] += value * value;
    }
  }

  const variance = new Float64Array(width * height);
  for (let i = 0; i < variance.length; i += 1) {
    const mean = sum[i] / count;
    variance[i] = Math.max(0, sumSquares[i] / count - mean * mean);
  }
  return { variance, width, height };
}

function quantile(sortedValues, fraction) {
  if (sortedValues.length === 0) return 0;
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.floor(sortedValues.length * fraction))
  );
  return sortedValues[index];
}

// `options.precomputed` accepts a pixelVariance() result so a caller that also
// needs the variance for segmentation does not pay for it twice. Computing it
// is the most expensive step in the export, and it was previously run once here
// and once again by the caller.
function detectSubjectRegion(frames, options = {}) {
  const precomputed = options.precomputed;
  if (!precomputed && (!Array.isArray(frames) || frames.length < 2)) {
    throw new Error('Region detection needs at least two frames');
  }
  const config = { ...DEFAULTS, ...options };
  const { variance, width, height } = precomputed ?? pixelVariance(frames);

  let peak = 0;
  for (let i = 0; i < variance.length; i += 1) {
    if (variance[i] > peak) peak = variance[i];
  }
  if (peak < config.minPeakVariance) return null;

  const threshold = quantile(Float64Array.from(variance).sort(), config.percentile);
  const xs = [];
  const ys = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (variance[y * width + x] >= threshold) {
        xs.push(x);
        ys.push(y);
      }
    }
  }

  if (xs.length === 0) return null;

  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);

  // Robust extent: trim the tails so a few stray bright pixels at the frame
  // edge cannot stretch the box across the whole image.
  const left = quantile(xs, config.spread) / width;
  const right = quantile(xs, 1 - config.spread) / width;
  const top = quantile(ys, config.spread) / height;
  const bottom = quantile(ys, 1 - config.spread) / height;

  let x = Math.max(0, left - config.padding);
  let y = Math.max(0, top - config.padding);
  let w = Math.min(1 - x, right - left + config.padding * 2);
  let h = Math.min(1 - y, bottom - top + config.padding * 2);

  if (w < config.minSize) {
    const centre = x + w / 2;
    w = config.minSize;
    x = Math.min(Math.max(0, centre - w / 2), 1 - w);
  }
  if (h < config.minSize) {
    const centre = y + h / 2;
    h = config.minSize;
    y = Math.min(Math.max(0, centre - h / 2), 1 - h);
  }

  return {
    x: Number(x.toFixed(4)),
    y: Number(y.toFixed(4)),
    width: Number(w.toFixed(4)),
    height: Number(h.toFixed(4)),
  };
}

module.exports = { detectSubjectRegion, pixelVariance, DEFAULTS };
