// Measures how much a single metadata feature gives away the label.
//
// A corpus can be perfectly balanced and still be trivially solvable: if the
// pasted region's absolute light direction predicts the label, a model never
// has to compare the region against its surroundings, which is the entire
// reasoning the corpus exists to teach. Reporting that number alongside the
// data means the weakness travels with the corpus instead of being discovered
// after a model has been trained and trusted.
//
// The score is the accuracy of the best possible lookup table from the feature
// to the label: 50 percent means the feature says nothing about the label, and
// 100 percent means it fully determines it.

function featureLeakage(samples, featureOf) {
  if (!Array.isArray(samples) || samples.length === 0) return null;

  const counts = new Map();
  for (const sample of samples) {
    const key = String(featureOf(sample));
    if (!counts.has(key)) counts.set(key, new Map());
    const byLabel = counts.get(key);
    byLabel.set(sample.label, (byLabel.get(sample.label) ?? 0) + 1);
  }

  let correct = 0;
  for (const byLabel of counts.values()) {
    correct += Math.max(...byLabel.values());
  }

  return {
    accuracy: Number(((correct / samples.length) * 100).toFixed(1)),
    distinctValues: counts.size,
  };
}

function lightingKey(side) {
  return (sample) =>
    `${sample[side]?.lighting?.azimuthDeg},${sample[side]?.lighting?.elevationDeg}`;
}

function summarizeLeakage(samples) {
  return {
    note:
      '50 = the feature reveals nothing about the label, 100 = it fully '
      + 'determines the label. Donor leakage above chance is inherent to Yale '
      + "B's light rig; see README.",
    baseLighting: featureLeakage(samples, lightingKey('base')),
    donorLighting: featureLeakage(samples, lightingKey('donor')),
    subjectId: featureLeakage(samples, (s) => s.subjectId),
    pose: featureLeakage(samples, (s) => s.pose),
  };
}

module.exports = { featureLeakage, summarizeLeakage, lightingKey };
