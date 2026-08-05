// The confounder gate: decides which columns are admissible for a clip,
// BEFORE any layer looks for a signal.
//
// It produces no anomaly score. It answers a prior question: can this
// column's layers measure anything trustworthy on this footage at all? A very
// large share of authentic social video runs a beauty or AR filter, and those
// filters destroy exactly the statistics the artifacts and composite columns
// depend on, in ways that mimic generation artifacts. Filtered authentic
// video is almost certainly the largest false-positive source in this
// problem, ahead of any actual attack -- which makes this the
// highest-leverage component for the 99.5% specificity target.
//
// Asymmetry worth stating: the gate's two failure directions cost differently.
//   - Falsely declaring "filter" on clean video excludes two columns: the
//     system loses some sensitivity. Cheap.
//   - MISSING a filter lets artifacts/composite run on filtered video and
//     flag it: a false accusation. Expensive.
// So the gate is deliberately liberal about declaring filters. How liberal is
// a calibration question that only the fixture set can answer -- see
// THRESHOLDS below.
//
// Per the client/server split, this component runs client-side: it is cheap
// triage, and nothing in it carries security value an attacker could not
// derive themselves.

const { COLUMN, COLUMN_NAMES } = require('./columns');
const { createTrustVector, EXCLUSION } = require('./trust-vector');
const {
  blockiness,
  laplacianVariance,
  clippedFractions,
  smoothingSignature,
  regionStats,
} = require('./frame-stats');

// EVERY VALUE BELOW IS PROVISIONAL AND UNVALIDATED.
//
// The mechanisms are tested against constructed frames whose properties are
// known by construction; these numbers sit between those extremes. What no
// synthetic test can supply is the distribution of real filtered and real
// unfiltered social video -- that is what the fixture set exists to measure
// (authentic_filtered/ for missed filters, authentic/ for false filter
// calls). Until the gate has been run against those fixtures, treat every
// admissibility decision as mechanically sound but uncalibrated. The trust
// vector says so on every clip: quality.thresholdsValidated === false.
const THRESHOLDS = Object.freeze({
  // Below this, compression has destroyed the fine statistics the artifacts
  // and composite columns read.
  minBitrateKbps: 350,
  // Shortest side of the face box, in pixels. Below this, face-dependent
  // texture and geometry measurements are noise.
  minFacePx: 64,
  // Smoothing signature: flat-region noise floor below this...
  smoothingNoiseFloorMax: 0.8,
  // ...while edges stay at least this sharp. Both together are the filter
  // signature; genuine blur fails the edge condition.
  smoothingEdgeMin: 25,
  // Geometric warp: how far outside the provisional human band a ratio must
  // sit, as a fraction of the band edge.
  warpMargin: 0.15,
  // Provisional human bands for landmark ratios, from rough facial
  // anthropometry (eye width ~28-32mm, interpupillary ~60-66mm, jaw width
  // ~100-120mm). Wide on purpose; pose changes these projections.
  eyeWidthOverInterocular: Object.freeze({ low: 0.4, high: 0.55 }),
  jawWidthOverInterocular: Object.freeze({ low: 1.4, high: 2.1 }),
  // Face measurably worse than its own background by more than this factor
  // suggests targeted evidence destruction (encoders normally favour faces).
  targetedDegradationRatio: 0.5,
  // Frames with mean luma outside this range are fades or black frames and
  // are skipped.
  usableLumaMin: 8,
  usableLumaMax: 247,
  // How many frames the gate samples, evenly spaced.
  sampleFrames: 9,
});

function median(values) {
  const usable = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (usable.length === 0) return null;
  return usable[Math.floor(usable.length / 2)];
}

function meanLuma(frame) {
  let sum = 0;
  for (let i = 0; i < frame.luma.length; i += 1) sum += frame.luma[i];
  return sum / frame.luma.length;
}

function sampleFrames(frames, limit) {
  if (!Array.isArray(frames) || frames.length === 0) return [];
  if (frames.length <= limit) return frames.slice();
  const step = frames.length / limit;
  const picked = [];
  for (let n = 0; n < limit; n += 1) {
    picked.push(frames[Math.floor(n * step)]);
  }
  return picked;
}

// The face box, if landmark data is available: bounding box of the points
// plus a margin. Landmarks arrive as normalized {x, y} in 0..1, either as an
// array of points or as a semantic map like { leftEyeOuter: {x, y}, ... }.
function faceBoxFromLandmarks(landmarks, margin = 0.15) {
  const points = Array.isArray(landmarks)
    ? landmarks
    : Object.values(landmarks ?? {});
  if (points.length === 0) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const p of points) {
    if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!(maxX > minX) || !(maxY > minY)) return null;

  const mx = (maxX - minX) * margin;
  const my = (maxY - minY) * margin;
  const x = Math.max(0, minX - mx);
  const y = Math.max(0, minY - my);
  return {
    x,
    y,
    width: Math.min(1 - x, maxX - minX + 2 * mx),
    height: Math.min(1 - y, maxY - minY + 2 * my),
  };
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Geometric warp check: are landmark ratios displaced in the specific
// directions beauty filters push -- enlarged eyes, narrowed jaw? Needs a
// semantic landmark frame: { leftEyeOuter, leftEyeInner, rightEyeInner,
// rightEyeOuter, jawLeft, jawRight }, each normalized {x, y}. Returns null
// when the points are missing.
function warpDisplacement(landmarkFrame, thresholds) {
  const need = [
    'leftEyeOuter',
    'leftEyeInner',
    'rightEyeInner',
    'rightEyeOuter',
    'jawLeft',
    'jawRight',
  ];
  if (!landmarkFrame) return null;
  for (const key of need) {
    const p = landmarkFrame[key];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  }

  const leftCentre = {
    x: (landmarkFrame.leftEyeOuter.x + landmarkFrame.leftEyeInner.x) / 2,
    y: (landmarkFrame.leftEyeOuter.y + landmarkFrame.leftEyeInner.y) / 2,
  };
  const rightCentre = {
    x: (landmarkFrame.rightEyeOuter.x + landmarkFrame.rightEyeInner.x) / 2,
    y: (landmarkFrame.rightEyeOuter.y + landmarkFrame.rightEyeInner.y) / 2,
  };
  const interocular = distance(leftCentre, rightCentre);
  if (!(interocular > 1e-6)) return null;

  const eyeWidth =
    (distance(landmarkFrame.leftEyeOuter, landmarkFrame.leftEyeInner) +
      distance(landmarkFrame.rightEyeOuter, landmarkFrame.rightEyeInner)) /
    2;
  const jawWidth = distance(landmarkFrame.jawLeft, landmarkFrame.jawRight);

  const eyeRatio = eyeWidth / interocular;
  const jawRatio = jawWidth / interocular;
  const eyeBand = thresholds.eyeWidthOverInterocular;
  const jawBand = thresholds.jawWidthOverInterocular;

  return {
    eyeRatio,
    jawRatio,
    // Filters enlarge eyes (ratio pushed up) and narrow jaws (pushed down).
    // Only strong displacement past the provisional band counts, and only in
    // the direction filters actually push.
    eyesEnlarged: eyeRatio > eyeBand.high * (1 + thresholds.warpMargin),
    jawNarrowed: jawRatio < jawBand.low * (1 - thresholds.warpMargin),
  };
}

// The gate itself. Returns a TrustVector; throws only on malformed input.
function runConfounderGate(clip, options = {}) {
  const thresholds = { ...THRESHOLDS, ...(options.thresholds ?? {}) };

  const admissible = {};
  const reasons = {};
  for (const name of COLUMN_NAMES) admissible[name] = true;

  const excludeColumns = (columns, reason) => {
    for (const column of columns) {
      admissible[column] = false;
      // A column can be excluded for more than one reason; keep them all.
      reasons[column] = reasons[column] ? `${reasons[column]}; ${reason}` : reason;
    }
  };

  // ---- Rules that need only metadata -------------------------------------
  if (!clip.hasAudio) {
    excludeColumns([COLUMN.AUDIOVISUAL], EXCLUSION.NO_AUDIO);
  }
  if (clip.bitrateKbps < thresholds.minBitrateKbps) {
    excludeColumns([COLUMN.ARTIFACTS, COLUMN.COMPOSITE], EXCLUSION.BITRATE);
  }

  // ---- Pixel measurements -------------------------------------------------
  const allFrames = sampleFrames(clip.frames ?? [], thresholds.sampleFrames);
  const usableFrames = allFrames.filter((frame) => {
    const mean = meanLuma(frame);
    return mean >= thresholds.usableLumaMin && mean <= thresholds.usableLumaMax;
  });

  const quality = {
    bitrateKbps: clip.bitrateKbps,
    resolution: clip.resolution,
    framesSampled: allFrames.length,
    framesUsable: usableFrames.length,
    thresholdsValidated: false,
  };

  let filterDetected = null;

  if (usableFrames.length < 3) {
    // Without pixels the gate cannot certify that no filter is present, and a
    // missed filter is the expensive failure direction. Exclude the fragile
    // columns rather than assume the footage is clean.
    excludeColumns(
      [COLUMN.ARTIFACTS, COLUMN.COMPOSITE],
      'pixel_checks_unavailable_cannot_certify_columns_safe'
    );
    quality.pixelChecks = 'unavailable';
    return createTrustVector({ admissible, reasons, filterDetected, quality });
  }

  const perFrame = usableFrames.map((frame) => ({
    blockiness: blockiness(frame),
    blurVariance: laplacianVariance(frame),
    clipped: clippedFractions(frame),
    smoothing: smoothingSignature(frame),
  }));

  quality.blockiness = median(perFrame.map((f) => f.blockiness));
  quality.blurVariance = median(perFrame.map((f) => f.blurVariance));
  quality.clippedLowFraction = median(perFrame.map((f) => f.clipped.low));
  quality.clippedHighFraction = median(perFrame.map((f) => f.clipped.high));
  quality.smoothingSignature = {
    noiseFloorFlat: median(perFrame.map((f) => f.smoothing.noiseFloorFlat)),
    edgeSharpness: median(perFrame.map((f) => f.smoothing.edgeSharpness)),
  };

  // ---- Filter detection: edge-preserving smoothing -----------------------
  const smoothingDetected =
    quality.smoothingSignature.noiseFloorFlat < thresholds.smoothingNoiseFloorMax &&
    quality.smoothingSignature.edgeSharpness > thresholds.smoothingEdgeMin;

  // ---- Filter detection: geometric warp (needs landmarks) ----------------
  const landmarkFrames = Array.isArray(clip.landmarkSeries) ? clip.landmarkSeries : [];
  const warps = landmarkFrames
    .map((frame) => warpDisplacement(frame.points ?? frame, thresholds))
    .filter(Boolean);

  let warpDetected = false;
  if (warps.length > 0) {
    // Median across frames: a filter warps persistently, expressions do not.
    const eyeRatio = median(warps.map((w) => w.eyeRatio));
    const jawRatio = median(warps.map((w) => w.jawRatio));
    quality.warpDisplacement = { eyeRatio, jawRatio, framesMeasured: warps.length };
    warpDetected =
      eyeRatio > thresholds.eyeWidthOverInterocular.high * (1 + thresholds.warpMargin) ||
      jawRatio < thresholds.jawWidthOverInterocular.low * (1 - thresholds.warpMargin);
  } else {
    quality.warpDisplacement = null;
  }

  if (smoothingDetected && warpDetected) filterDetected = 'smoothing_and_warp';
  else if (smoothingDetected) filterDetected = 'edge_preserving_smoothing';
  else if (warpDetected) filterDetected = 'geometric_warp';

  if (filterDetected) {
    // Filters destroy texture and geometry statistics, but audio and
    // long-horizon behaviour remain measurable.
    excludeColumns([COLUMN.ARTIFACTS, COLUMN.COMPOSITE], EXCLUSION.FILTER);
  }

  // ---- Face size and face-vs-background quality --------------------------
  const faceBoxes = landmarkFrames
    .map((frame) => faceBoxFromLandmarks(frame.points ?? null))
    .filter(Boolean);

  if (faceBoxes.length > 0) {
    const box = faceBoxes[Math.floor(faceBoxes.length / 2)];
    const facePx = Math.min(
      box.width * clip.resolution.width,
      box.height * clip.resolution.height
    );
    quality.facePx = Math.round(facePx);

    if (facePx < thresholds.minFacePx) {
      excludeColumns([COLUMN.ARTIFACTS, COLUMN.TEMPORAL], EXCLUSION.FACE_TOO_SMALL);
    }

    // Targeted degradation: is the face measurably worse than its own
    // background? Encoders normally allocate MORE bits to faces; the inverse
    // suggests deliberate evidence destruction. That is itself a weak
    // positive signal, so it is surfaced for the composite column to read
    // rather than used as a reason to abstain.
    const middle = usableFrames[Math.floor(usableFrames.length / 2)];
    const face = regionStats(middle, box);
    const background = regionStats(middle, box, { outside: true });
    if (face.pixelCount > 0 && background.pixelCount > 0 && background.noiseRms > 1e-6) {
      const ratio = face.noiseRms / background.noiseRms;
      quality.faceVsBgQualityDelta = {
        faceNoiseRms: face.noiseRms,
        backgroundNoiseRms: background.noiseRms,
        faceBlurVariance: face.laplacianVar,
        backgroundBlurVariance: background.laplacianVar,
        // Below 1: the face carries less texture than its background.
        ratio,
        targetedDegradationSuspected: ratio < thresholds.targetedDegradationRatio,
      };
    }
  } else {
    quality.facePx = null;
    quality.faceVsBgQualityDelta = null;
    // No face-size rule without a face box: layers that need a face abstain
    // individually, which is the honest outcome for a scene without one.
  }

  return createTrustVector({ admissible, reasons, filterDetected, quality });
}

// Loud startup failure beats a permanent silent misconfiguration.
function selfCheck() {
  const t = THRESHOLDS;
  if (!(t.smoothingNoiseFloorMax > 0) || !(t.smoothingEdgeMin > 0)) {
    throw new Error('confounder_gate smoothing thresholds are malformed');
  }
  if (!(t.eyeWidthOverInterocular.low < t.eyeWidthOverInterocular.high)) {
    throw new Error('confounder_gate eye band is malformed');
  }
  if (!(t.jawWidthOverInterocular.low < t.jawWidthOverInterocular.high)) {
    throw new Error('confounder_gate jaw band is malformed');
  }
  if (!(t.sampleFrames >= 3)) {
    throw new Error('confounder_gate must sample at least 3 frames');
  }
}

module.exports = {
  runConfounderGate,
  warpDisplacement,
  faceBoxFromLandmarks,
  selfCheck,
  GATE_THRESHOLDS: THRESHOLDS,
};
