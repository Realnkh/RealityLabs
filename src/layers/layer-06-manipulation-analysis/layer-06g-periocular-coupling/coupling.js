// Coupling measurement for Layer 6G.
//
// "Periocular" means around the eye. "Frontalis" is the sheet of muscle across
// the forehead. "Orbicularis oculi" is the ring of muscle around the eye
// socket.
//
// The physical claim
// ------------------
// Frontalis is the only muscle that raises the eyebrows, and it does so by
// pulling the brow skin up against the fixed anchor of the scalp. That pull is
// what corrugates the forehead: raising the brows and wrinkling the forehead
// are the same contraction seen in two places. Brows that rise while the
// forehead stays smooth are not something the anatomy permits.
//
// Second, independent channel: blinking. The palpebral part of orbicularis
// oculi is driven bilaterally from one brainstem command, so both eyelids close
// together within a few tens of milliseconds. Independent left and right lids
// are not a thing a face does either, and this is a timing measurement rather
// than a displacement correlation, so it fails for different reasons.
//
// The distinction that keeps this honest
// --------------------------------------
// Brow motion has two sources and only one of them corrugates the forehead.
// Frontalis RAISES the brows and wrinkles the forehead. Corrugator supercilii
// and the other brow depressors pull the brows DOWN and TOGETHER, furrowing
// vertically between them while the horizontal forehead lines stay flat or
// smooth out. A frown therefore lowers the brows with an uncreased forehead,
// which is perfectly normal.
//
// So the coupling is tested on brow ELEVATION only, and lowering excursions are
// measured and reported but excluded from the correlation. Treating a frown as
// decoupling would flag ordinary concentration as manipulation.

const {
  standardDeviation,
  correlationAtLag,
  bestLag,
  excursion,
} = require('../../../shared/series-statistics');

// Splits a signed brow-displacement series into the elevation-only component.
// Values below the resting baseline are depressor activity, which does not
// corrugate the forehead; they are clamped to the baseline rather than dropped,
// so the series stays sample-aligned with the forehead measurement.
function elevationComponent(browDisplacement, baseline = 0) {
  return browDisplacement.map((value) => Math.max(baseline, value));
}

// Fraction of samples in which the brows are actively raised. Used to decide
// whether there was any frontalis activity to test at all.
function raisedFraction(browDisplacement, baseline, minRaise) {
  if (browDisplacement.length === 0) return 0;
  const raised = browDisplacement.filter(
    (value) => value - baseline >= minRaise
  ).length;
  return raised / browDisplacement.length;
}

// Blink synchrony.
//
// `leftAperture` and `rightAperture` are eyelid openings per frame, normalized
// so 1 is fully open and 0 fully closed. Closures are detected as runs below a
// threshold; a bilateral command should open and close both lids together.
function blinkSynchrony({ leftAperture, rightAperture, closedBelow = 0.3 }) {
  if (!leftAperture || !rightAperture) return null;
  if (leftAperture.length !== rightAperture.length) return null;

  const closures = (series) => {
    const events = [];
    let start = null;
    for (let i = 0; i < series.length; i += 1) {
      const closed = series[i] < closedBelow;
      if (closed && start === null) start = i;
      if (!closed && start !== null) {
        events.push({ start, end: i - 1, mid: (start + i - 1) / 2 });
        start = null;
      }
    }
    if (start !== null) {
      events.push({ start, end: series.length - 1, mid: (start + series.length - 1) / 2 });
    }
    return events;
  };

  const left = closures(leftAperture);
  const right = closures(rightAperture);

  // Pair each left closure with the nearest right closure.
  const offsets = [];
  for (const l of left) {
    let nearest = null;
    for (const r of right) {
      const delta = Math.abs(l.mid - r.mid);
      if (nearest === null || delta < nearest) nearest = delta;
    }
    if (nearest !== null) offsets.push(nearest);
  }

  return {
    leftBlinkCount: left.length,
    rightBlinkCount: right.length,
    // A lid that blinks while the other does not is the strongest form of
    // desynchrony, and counting alone would miss it.
    blinkCountMismatch: Math.abs(left.length - right.length),
    // Mean offset in frames between paired closures.
    meanOffsetFrames:
      offsets.length > 0
        ? offsets.reduce((sum, value) => sum + value, 0) / offsets.length
        : null,
    maxOffsetFrames: offsets.length > 0 ? Math.max(...offsets) : null,
    pairedBlinks: offsets.length,
    // Correlation of the two aperture traces, which catches slow drift the
    // event pairing would miss.
    apertureCorrelation: correlationAtLag(leftAperture, rightAperture, 0),
  };
}

function measureCoupling({
  browElevation,
  foreheadFurrow,
  leftAperture = null,
  rightAperture = null,
  browBaseline = 0,
  minRaise = 0.005,
  maxLag = 4,
}) {
  if (browElevation.length !== foreheadFurrow.length) {
    throw new Error('Brow and forehead series must have the same length');
  }

  // Elevation-only, because depressors lower the brows without corrugating.
  const raised = elevationComponent(browElevation, browBaseline);
  const frontalis = bestLag(raised, foreheadFurrow, maxLag);

  return {
    frameCount: browElevation.length,
    // Total signed travel, for context.
    browExcursion: excursion(browElevation),
    // Travel in the raising direction only. Below the provider's floor there
    // is no frontalis activity to test.
    browRaiseExcursion: excursion(raised),
    raisedFraction: raisedFraction(browElevation, browBaseline, minRaise),
    browVariability: standardDeviation(browElevation),
    // A forehead that never moves while the brows rise is the signature of a
    // swap whose mask stopped at the eyebrows.
    foreheadVariability: standardDeviation(foreheadFurrow),
    frontalisCorrelation: correlationAtLag(raised, foreheadFurrow, 0),
    frontalisBestLag: frontalis.lag,
    frontalisBestCorrelation: frontalis.r,
    blink: blinkSynchrony({ leftAperture, rightAperture }),
  };
}

module.exports = {
  measureCoupling,
  blinkSynchrony,
  elevationComponent,
  raisedFraction,
};
