// Interpretable pixel statistics for the confounder gate.
//
// Every function here computes a named physical or statistical quantity from a
// grayscale frame. None of them outputs "fakeness"; the gate combines them
// into admissibility decisions, and the raw numbers travel as evidence so a
// decision can always be audited.
//
// A frame is { width, height, luma: Uint8Array } -- one brightness byte
// (0-255) per pixel, row by row. "Luma" is the brightness channel of video,
// with colour removed.

function assertFrame(frame) {
  if (
    !frame ||
    !Number.isInteger(frame.width) ||
    !Number.isInteger(frame.height) ||
    frame.width < 8 ||
    frame.height < 8
  ) {
    throw new Error('frame must have integer width/height of at least 8');
  }
  if (!frame.luma || frame.luma.length !== frame.width * frame.height) {
    throw new Error(
      `frame.luma length ${frame.luma?.length} does not match ${frame.width}x${frame.height}`
    );
  }
}

// A percentile is the value below which a given fraction of the data falls:
// percentile(values, 0.5) is the median. Input must already be sorted.
function percentileSorted(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor(sorted.length * fraction))
  );
  return sorted[index];
}

// Blockiness: how much stronger luminance steps are at 8-pixel grid lines than
// elsewhere. Video codecs compress in 8x8 blocks; heavy compression leaves
// visible seams exactly on that grid. A ratio near 1 means no block structure,
// well above 1 means the grid is visible.
function blockiness(frame, blockSize = 8) {
  assertFrame(frame);
  const { width, height, luma } = frame;

  let boundarySum = 0;
  let boundaryCount = 0;
  let interiorSum = 0;
  let interiorCount = 0;

  // Vertical seams: compare each column to its left neighbour.
  for (let x = 1; x < width; x += 1) {
    const isBoundary = x % blockSize === 0;
    let sum = 0;
    for (let y = 0; y < height; y += 1) {
      sum += Math.abs(luma[y * width + x] - luma[y * width + x - 1]);
    }
    if (isBoundary) {
      boundarySum += sum;
      boundaryCount += height;
    } else {
      interiorSum += sum;
      interiorCount += height;
    }
  }
  // Horizontal seams: compare each row to the row above.
  for (let y = 1; y < height; y += 1) {
    const isBoundary = y % blockSize === 0;
    let sum = 0;
    for (let x = 0; x < width; x += 1) {
      sum += Math.abs(luma[y * width + x] - luma[(y - 1) * width + x]);
    }
    if (isBoundary) {
      boundarySum += sum;
      boundaryCount += width;
    } else {
      interiorSum += sum;
      interiorCount += width;
    }
  }

  const boundaryMean = boundaryCount ? boundarySum / boundaryCount : 0;
  const interiorMean = interiorCount ? interiorSum / interiorCount : 0;
  // A perfectly flat frame has no steps anywhere: no evidence of blocks. But a
  // frame whose ONLY steps sit on the grid is extreme blockiness, not
  // flatness, so the guard must require both sides to be silent -- an earlier
  // version returned "no evidence" for perfectly clean block grids.
  if (boundaryMean < 1e-9 && interiorMean < 1e-9) return 1;
  return boundaryMean / Math.max(interiorMean, 0.01);
}

// Sharpness via the Laplacian. The Laplacian of a pixel is (4x itself minus
// its four neighbours): zero on smooth areas, large on fine detail. The
// variance (spread) of that value over the frame is a standard focus measure:
// blurry frames score low, sharp or noisy frames score high.
function laplacianVariance(frame) {
  assertFrame(frame);
  const { width, height, luma } = frame;

  let sum = 0;
  let sumSquares = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const lap =
        4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - width] - luma[i + width];
      sum += lap;
      sumSquares += lap * lap;
      count += 1;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  return sumSquares / count - mean * mean;
}

// Exposure clipping: the fraction of pixels pinned at pure black or pure
// white. Clipped regions carry no texture, so statistics measured there are
// meaningless and are excluded from the other checks.
function clippedFractions(frame, lowMax = 2, highMin = 253) {
  assertFrame(frame);
  const { luma } = frame;
  let low = 0;
  let high = 0;
  for (let i = 0; i < luma.length; i += 1) {
    if (luma[i] <= lowMax) low += 1;
    else if (luma[i] >= highMin) high += 1;
  }
  return { low: low / luma.length, high: high / luma.length };
}

// Gradient magnitude per interior pixel: how quickly brightness changes there,
// computed from central differences (right minus left, down minus up, halved).
// Large values are edges; near-zero values are flat areas.
function gradientMagnitudes(frame) {
  assertFrame(frame);
  const { width, height, luma } = frame;
  const mags = new Float64Array((width - 2) * (height - 2));

  let out = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const gx = (luma[i + 1] - luma[i - 1]) / 2;
      const gy = (luma[i + width] - luma[i - width]) / 2;
      mags[out] = Math.hypot(gx, gy);
      out += 1;
    }
  }
  return mags;
}

// The edge-preserving smoothing signature -- the core beauty-filter detector.
//
// Beauty filters smooth skin while deliberately keeping edges sharp
// (a "bilateral"-style filter: blur, but never across an edge). That produces
// a combination nature does not: flat regions with almost no noise, next to
// edges at full sharpness.
//
//   - real camera footage: sensor noise everywhere, so flat regions keep a
//     noise floor;
//   - natural blur (defocus, motion): suppresses noise AND softens edges;
//   - edge-preserving smoothing: suppresses noise, keeps edges. <-- signature
//
// Measured as: the noise level in flat regions (root-mean-square of what
// remains after subtracting each pixel's 3x3 local average -- the "residual"),
// against the mean gradient on strong edges.
function smoothingSignature(frame) {
  assertFrame(frame);
  const { width, height, luma } = frame;

  const mags = gradientMagnitudes(frame);
  const sorted = Float64Array.from(mags).sort();
  const flatCeiling = percentileSorted(sorted, 0.5);
  const edgeFloor = Math.max(percentileSorted(sorted, 0.95), 4);

  let edgeSum = 0;
  let edgeCount = 0;
  let residualSquares = 0;
  let flatCount = 0;

  let index = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const mag = mags[index];
      index += 1;

      if (mag >= edgeFloor) {
        edgeSum += mag;
        edgeCount += 1;
        continue;
      }
      // Flat pixel: low gradient, and not clipped (clipped areas are flat for
      // the wrong reason).
      if (mag <= flatCeiling && luma[i] > 8 && luma[i] < 247) {
        let localSum = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            localSum += luma[i + dy * width + dx];
          }
        }
        const residual = luma[i] - localSum / 9;
        residualSquares += residual * residual;
        flatCount += 1;
      }
    }
  }

  return {
    // Noise floor in flat regions, in brightness units. Real sensors leave
    // roughly 1-6 here even after compression; edge-preserving smoothing
    // pushes it toward 0.
    noiseFloorFlat: flatCount ? Math.sqrt(residualSquares / flatCount) : 0,
    // Mean gradient on the strongest edges. Stays high under smoothing,
    // collapses under genuine blur.
    edgeSharpness: edgeCount ? edgeSum / edgeCount : 0,
    flatPixelCount: flatCount,
    edgePixelCount: edgeCount,
  };
}

// Statistics for one rectangular region (or everything outside it), used to
// compare the face against the background. rect is in normalized 0..1
// coordinates. Natural encoders usually give faces MORE bits, not fewer; a
// face measurably worse than its own background suggests deliberate evidence
// destruction.
function regionStats(frame, rect, { outside = false } = {}) {
  assertFrame(frame);
  const { width, height, luma } = frame;
  const x0 = Math.max(1, Math.round(rect.x * width));
  const y0 = Math.max(1, Math.round(rect.y * height));
  const x1 = Math.min(width - 1, Math.round((rect.x + rect.width) * width));
  const y1 = Math.min(height - 1, Math.round((rect.y + rect.height) * height));

  let lapSum = 0;
  let lapSquares = 0;
  let residualSquares = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const inside = x >= x0 && x < x1 && y >= y0 && y < y1;
      if (inside === outside) continue;

      const i = y * width + x;
      const lap =
        4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - width] - luma[i + width];
      lapSum += lap;
      lapSquares += lap * lap;

      let localSum = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          localSum += luma[i + dy * width + dx];
        }
      }
      const residual = luma[i] - localSum / 9;
      residualSquares += residual * residual;
      count += 1;
    }
  }

  if (count === 0) return { laplacianVar: 0, noiseRms: 0, pixelCount: 0 };
  const lapMean = lapSum / count;
  return {
    laplacianVar: lapSquares / count - lapMean * lapMean,
    noiseRms: Math.sqrt(residualSquares / count),
    pixelCount: count,
  };
}

module.exports = {
  blockiness,
  laplacianVariance,
  clippedFractions,
  gradientMagnitudes,
  smoothingSignature,
  regionStats,
  percentileSorted,
};
