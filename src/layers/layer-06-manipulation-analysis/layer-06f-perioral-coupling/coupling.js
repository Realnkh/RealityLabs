// Coupling measurement for Layer 6F.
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
// So every measurement here keys on corner elevation, never on opening.
// Confusing the two would make this layer fire on ordinary speech, which is
// exactly the failure mode that destroys specificity.
//
// The generic statistics live in src/shared/series-statistics.js; only the
// anatomical meaning belongs here. No landmark coordinates reach this module --
// every series is a displacement already derived inside the renderer.

const {
  standardDeviation,
  correlationAtLag,
  bestLag,
  excursion,
} = require('../../../shared/series-statistics');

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

  const zygomatic = bestLag(cornerElevation, cheekElevation, maxLag);
  const nasolabial = nasolabialDepth
    ? bestLag(cornerElevation, nasolabialDepth, maxLag)
    : { lag: null, r: null };

  return {
    frameCount: cornerElevation.length,
    // How much the corners actually moved. Below the provider's floor there is
    // no zygomaticus activity to check and the layer abstains.
    cornerExcursion: excursion(cornerElevation),
    cornerVariability: standardDeviation(cornerElevation),
    // A cheek that does not move at all while the corners do is the signature
    // of a region-limited edit: the mouth was regenerated, the cheeks are
    // untouched source pixels.
    cheekVariability: standardDeviation(cheekElevation),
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

module.exports = { measureCoupling };
