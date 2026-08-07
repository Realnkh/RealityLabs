// Coupling statistics for Layer 6F.
//
// "Perioral" simply means "around the mouth".
//
// The physical claim
// ------------------
// The face is skin over muscle over bone, not a set of independent surfaces.
// Zygomaticus major runs from the cheekbone down to the modiolus -- the dense
// knot of muscle fibres at the corner of the mouth -- so when it contracts to
// raise a mouth corner it necessarily drags the cheek tissue along its length
// and deepens the nasolabial fold (the crease from nose to mouth corner).
// Raising a mouth corner without moving the cheek is not a thing a face can do.
//
// The distinction that keeps this honest
// --------------------------------------
// Mouth OPENING is not mouth-corner ELEVATION. Opening the jaw for a vowel is
// driven by the mandible and the muscles that depress it; it does not require
// zygomaticus and therefore does not require cheek displacement. Someone
// talking in a flat tone opens and closes their mouth constantly with almost
// still cheeks, and that is perfectly normal.
//
// So every measurement here keys on corner elevation and lateral retraction,
// never on opening. Confusing the two would make this layer fire on ordinary
// speech, which is exactly the failure mode that destroys specificity.
//
// All functions are pure and operate on short numeric series -- one value per
// analysed frame, already derived inside the renderer. No landmark coordinates
// reach this module.

// Sample standard deviation. Returns 0 for a constant series.
function standardDeviation(series) {
  if (series.length < 2) return 0;
  const mean = series.reduce((sum, value) => sum + value, 0) / series.length;
  const variance =
    series.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    (series.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

// Pearson correlation: +1 the two series rise and fall together, 0 unrelated,
// -1 exact opposites. Returns null when either series is flat, because a
// constant has no direction to agree with -- that is a distinct finding, not a
// correlation of zero.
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
  const r = covariance / Math.sqrt(varianceA * varianceB);
  return Math.min(1, Math.max(-1, r));
}

// Shifts `b` by `lag` frames relative to `a` and correlates the overlap.
// A positive lag means b trails a.
function correlationAtLag(a, b, lag) {
  if (lag === 0) return correlation(a, b);
  const length = a.length - Math.abs(lag);
  if (length < 3) return null;

  const slicedA = lag > 0 ? a.slice(0, length) : a.slice(-lag, -lag + length);
  const slicedB = lag > 0 ? b.slice(lag, lag + length) : b.slice(0, length);
  return correlation(slicedA, slicedB);
}

// The lag at which two series agree best.
//
// One muscle contraction drives both the corner and the cheek, so genuine
// coupling peaks at zero lag. A mouth region regenerated from audio and
// composited onto untouched footage has no reason to align with whatever the
// original cheeks were doing, so its best agreement drifts off zero or never
// becomes strong at all.
function bestLag(a, b, maxLag = 4) {
  let best = { lag: 0, r: null };
  for (let lag = -maxLag; lag <= maxLag; lag += 1) {
    const r = correlationAtLag(a, b, lag);
    if (r === null) continue;
    if (best.r === null || r > best.r) best = { lag, r };
  }
  return best;
}

// Peak-to-trough range, used to ask whether the subject moved enough for the
// question to be answerable at all.
function excursion(series) {
  if (series.length === 0) return 0;
  return Math.max(...series) - Math.min(...series);
}

// The core measurement.
//
// Returns the coupling evidence, or a reason the question could not be asked.
// Deliberately reports rather than judges: thresholds live in the provider so
// this stays a measurement module.
function measureCoupling({
  cornerElevation,
  cheekElevation,
  nasolabialDepth = null,
  mouthOpening = null,
  maxLag = 4,
}) {
  const lengths = [cornerElevation.length, cheekElevation.length];
  if (nasolabialDepth) lengths.push(nasolabialDepth.length);
  if (mouthOpening) lengths.push(mouthOpening.length);
  if (new Set(lengths).size !== 1) {
    throw new Error('All coupling series must have the same length');
  }

  const cornerExcursion = excursion(cornerElevation);
  const cheekSd = standardDeviation(cheekElevation);
  const cornerSd = standardDeviation(cornerElevation);

  const zygomatic = bestLag(cornerElevation, cheekElevation, maxLag);
  const nasolabial = nasolabialDepth
    ? bestLag(cornerElevation, nasolabialDepth, maxLag)
    : { lag: null, r: null };

  return {
    frameCount: cornerElevation.length,
    // How much the corners actually moved. Below the provider's floor there is
    // no zygomaticus activity to check and the layer abstains.
    cornerExcursion,
    cornerVariability: cornerSd,
    // A cheek that does not move at all while the corners do is the signature
    // of a region-limited edit: the mouth was regenerated, the cheeks are
    // untouched source pixels.
    cheekVariability: cheekSd,
    // Correlation at zero lag is the physically meaningful one; the best-lag
    // pair says whether agreement exists at all and whether it is on time.
    zygomaticCorrelation: correlationAtLag(cornerElevation, cheekElevation, 0),
    zygomaticBestLag: zygomatic.lag,
    zygomaticBestCorrelation: zygomatic.r,
    nasolabialCorrelation: nasolabialDepth
      ? correlationAtLag(cornerElevation, nasolabialDepth, 0)
      : null,
    nasolabialBestLag: nasolabial.lag,
    // Reported for context only. Opening is jaw-driven and is NOT expected to
    // couple to the cheeks; it is measured so a reviewer can confirm the
    // subject was speaking rather than still.
    openingExcursion: mouthOpening ? excursion(mouthOpening) : null,
  };
}

module.exports = {
  standardDeviation,
  correlation,
  correlationAtLag,
  bestLag,
  excursion,
  measureCoupling,
};
