// Generic statistics over short numeric series.
//
// Non-domain utilities only: nothing here knows what a face, a muscle, or a
// claim is. Providers that measure whether two anatomical quantities move
// together import these primitives and supply the meaning themselves, so the
// same correlation code does not get written twice with two sets of bugs.

// Sample standard deviation. Returns 0 for a constant or single-sample series.
function standardDeviation(series) {
  if (series.length < 2) return 0;
  const mean = series.reduce((sum, value) => sum + value, 0) / series.length;
  const variance =
    series.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    (series.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

// Pearson correlation: +1 the two series rise and fall together, 0 unrelated,
// -1 exact opposites.
//
// Returns null when either series is constant. A constant has no direction to
// agree with, so "no correlation" would be a false statement about it -- the
// honest answer is that the question does not apply, and callers routinely need
// to treat that case differently from a genuine zero.
function correlation(a, b) {
  if (a.length !== b.length || a.length < 3) return null;

  const meanA = a.reduce((sum, value) => sum + value, 0) / a.length;
  const meanB = b.reduce((sum, value) => sum + value, 0) / b.length;

  let covariance = 0;
  let varianceA = 0;
  let varianceB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    covariance += da * db;
    varianceA += da * da;
    varianceB += db * db;
  }

  if (varianceA <= 1e-12 || varianceB <= 1e-12) return null;
  return Math.min(1, Math.max(-1, covariance / Math.sqrt(varianceA * varianceB)));
}

// Correlates `a` against `b` shifted by `lag` samples. Positive lag means b
// trails a.
function correlationAtLag(a, b, lag) {
  if (lag === 0) return correlation(a, b);
  const length = a.length - Math.abs(lag);
  if (length < 3) return null;

  const slicedA = lag > 0 ? a.slice(0, length) : a.slice(-lag, -lag + length);
  const slicedB = lag > 0 ? b.slice(lag, lag + length) : b.slice(0, length);
  return correlation(slicedA, slicedB);
}

// The lag at which two series agree best, searched over +/- maxLag.
function bestLag(a, b, maxLag = 4) {
  let best = { lag: 0, r: null };
  for (let lag = -maxLag; lag <= maxLag; lag += 1) {
    const r = correlationAtLag(a, b, lag);
    if (r === null) continue;
    if (best.r === null || r > best.r) best = { lag, r };
  }
  return best;
}

// Peak-to-trough range.
function excursion(series) {
  if (series.length === 0) return 0;
  return Math.max(...series) - Math.min(...series);
}

// Converts a physiological tolerance expressed in milliseconds into whole
// frames.
//
// Coupling tolerances are physical: one muscle contraction drives two tissues
// simultaneously, so any measured delay should be near zero *in time*. A
// threshold written in frames silently means different things at 24, 30, and 60
// fps, so callers state milliseconds and convert here. Falls back to
// `defaultFrames` when the frame rate is unknown, and the caller is expected to
// record that the tolerance was assumed.
function framesForMilliseconds(milliseconds, frameRate, defaultFrames = 2) {
  if (!Number.isFinite(frameRate) || frameRate <= 0) return defaultFrames;
  return Math.max(1, Math.round((milliseconds / 1000) * frameRate));
}

module.exports = {
  standardDeviation,
  correlation,
  correlationAtLag,
  bestLag,
  excursion,
  framesForMilliseconds,
};
