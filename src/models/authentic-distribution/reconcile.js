// Phase 2 of the advisor protocol: the round where the two sides talk.
//
// Phase 1 is silence. The specialists evaluate the observation and the advisor
// evaluates it, neither seeing the other. That independence is the point — an
// advisor that ran first would anchor the specialists, and one that ran second
// with their output in hand would be agreeing with them rather than checking
// them.
//
// Phase 2 compares the two and reports where they *disagree*. It does not
// average them, does not adjust their confidences, and cannot raise a flag: it
// emits findings that Layer 10 records alongside the evidence, in the same way
// the `context` column speaks without counting toward the two columns a flag
// requires.
//
// The asymmetry is deliberate and is the whole safety argument. The advisor may
// move a claim toward "we do not know" — by marking a silence uninformative, or
// a flag unsupported — and may never move one toward "something is wrong". A
// one-class model's positives are unusual *authentic* content, so a version of
// this that could flag would fire hardest on rare cameras, rare conditions and
// rare people.
//
// This module imports nothing. It is a pure function over two plain objects.

// What each provider actually reads, in the advisor's feature vocabulary.
//
// This is a declaration, not a measurement, and it is the input that decides
// whether agreement counts. If the advisor is far from the training
// distribution *because of blockiness*, and 6E flagged *because blockiness
// broke the band it reads*, that is one observation wearing two hats. Layer 10
// counts distinct `independenceGroup` values, so saying so here is what stops
// it being counted twice.
//
// 6C reads none of these: it is a learned appearance model, so it has no
// capture-statistic overlap with the advisor by construction. Agreement between
// 6C and the advisor is therefore genuine independent support — which is the
// same reason 6A and 6C are the strongest pair in the council.
const PROVIDER_SENSITIVITIES = Object.freeze({
  'layer-06a': Object.freeze([
    'luma_mean',
    'luma_std',
    'luma_skew',
    'highlight_clip',
    'shadow_clip',
    'saturation_mean',
    'saturation_std',
  ]),
  'layer-06b': Object.freeze(['sharpness', 'megapixels']),
  'layer-06c': Object.freeze([]),
  'layer-06d': Object.freeze([
    'blockiness',
    'noise_fine',
    'noise_coarse',
    'noise_ratio',
    'highfreq_ratio',
    'spectral_slope',
    'sharpness',
    'chroma_bandwidth',
  ]),
  'layer-06e': Object.freeze([
    'blockiness',
    'noise_fine',
    'noise_coarse',
    'noise_ratio',
    'highfreq_ratio',
    'spectral_slope',
  ]),
  'layer-06f': Object.freeze(['sharpness', 'megapixels']),
  'layer-06g': Object.freeze(['sharpness', 'megapixels']),
});

const CONSISTENCY = Object.freeze({
  CONCORDANT: 'concordant',
  UNSCOPED_SILENCE: 'unscoped_silence',
  ATYPICAL_FLAG: 'atypical_flag',
  SHARED_CAUSE: 'shared_cause',
  INDEPENDENT_SUPPORT: 'independent_support',
});

// A driver has to carry real weight before it can explain away an agreement.
const DRIVER_SHARE_FLOOR = 0.15;

function normalizeAdvisor(advisor) {
  if (!advisor || typeof advisor !== 'object') return null;

  const distance = Number(advisor.distance);
  const threshold = Number(advisor.threshold);
  if (!Number.isFinite(distance) || !Number.isFinite(threshold)) return null;

  const drivers = (Array.isArray(advisor.drivers) ? advisor.drivers : [])
    .map((driver) => ({
      feature: typeof driver?.feature === 'string' ? driver.feature : null,
      share: Number(driver?.share),
    }))
    .filter((driver) => driver.feature && Number.isFinite(driver.share))
    .sort((left, right) => right.share - left.share);

  return {
    distance,
    threshold,
    outOfDistribution: distance > threshold,
    drivers,
    // Carried through so a finding built on an unvalidated threshold says so.
    thresholdsValidated: advisor.thresholdsValidated === true,
  };
}

function flagged(record) {
  return record.evidenceClass === 'probabilistic_positive';
}

// A negative and an abstention are different states, but for this comparison
// they share the property that matters: the provider is not reporting a finding,
// and the advisor is entitled to ask whether that silence means anything.
function silent(record) {
  return (
    record.evidenceClass === 'probabilistic_negative' ||
    record.evidenceClass === 'insufficient'
  );
}

function sharedDrivers(advisor, providerKey, sensitivities) {
  const reads = sensitivities[providerKey];
  if (!Array.isArray(reads) || reads.length === 0) return [];
  return advisor.drivers.filter(
    (driver) =>
      driver.share >= DRIVER_SHARE_FLOOR && reads.includes(driver.feature)
  );
}

function providerKeyFor(record) {
  return typeof record.layer === 'string' ? record.layer : record.method;
}

/**
 * Compare the advisor's independent view with the specialists' records.
 *
 * @param {object} advisor  { distance, threshold, drivers: [{feature, share}], thresholdsValidated }
 * @param {Array}  evidence Evidence records from phase 1.
 * @param {object} options  { sensitivities } to override the declared map.
 * @returns {{findings: Array, limitations: Array, sharedCauseGroups: Array}}
 */
function reconcile(advisor, evidence, options = {}) {
  const normalized = normalizeAdvisor(advisor);
  const records = Array.isArray(evidence) ? evidence : [];
  const sensitivities = options.sensitivities || PROVIDER_SENSITIVITIES;

  if (!normalized) {
    return {
      findings: [],
      limitations: [
        'The distribution advisor did not return a usable result, so no consistency check was performed.',
      ],
      sharedCauseGroups: [],
    };
  }

  const findings = [];
  const limitations = [];
  const sharedCauseGroups = [];

  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const providerKey = providerKeyFor(record);
    const overlap = sharedDrivers(normalized, providerKey, sensitivities);

    if (flagged(record)) {
      if (!normalized.outOfDistribution) {
        // The specificity-protecting direction: a finding on an input that is
        // statistically ordinary at the capture level deserves more scrutiny,
        // not less.
        findings.push({
          type: CONSISTENCY.ATYPICAL_FLAG,
          provider: providerKey,
          detail:
            'Reported a finding on content whose capture statistics are ordinary for the training distribution. Nothing about this input is unusual at the level the advisor measures.',
          advisorDistance: normalized.distance,
        });
        continue;
      }

      if (overlap.length > 0) {
        // Agreement, but for the same reason. Not two voices.
        findings.push({
          type: CONSISTENCY.SHARED_CAUSE,
          provider: providerKey,
          detail: `Both this provider and the advisor respond to ${overlap
            .map((driver) => driver.feature)
            .join(', ')}. The agreement is one observation, not two.`,
          drivers: overlap,
        });
        sharedCauseGroups.push({
          provider: providerKey,
          features: overlap.map((driver) => driver.feature),
        });
        continue;
      }

      findings.push({
        type: CONSISTENCY.INDEPENDENT_SUPPORT,
        provider: providerKey,
        detail:
          'The advisor finds this input atypical for reasons unrelated to what this provider measures.',
        drivers: normalized.drivers.slice(0, 3),
      });
      continue;
    }

    if (silent(record) && normalized.outOfDistribution) {
      // The dangerous quiet case. A negative here may mean "nothing found" or
      // "nothing findable"; the advisor cannot tell you which, only that the
      // question is open.
      findings.push({
        type: CONSISTENCY.UNSCOPED_SILENCE,
        provider: providerKey,
        detail:
          'Reported no finding on content outside the distribution its training corpus covers. This silence is not evidence of absence.',
        advisorDistance: normalized.distance,
      });
      continue;
    }

    findings.push({ type: CONSISTENCY.CONCORDANT, provider: providerKey });
  }

  const unscoped = findings.filter(
    (finding) => finding.type === CONSISTENCY.UNSCOPED_SILENCE
  );
  if (unscoped.length > 0) {
    limitations.push(
      `${unscoped.length} provider${unscoped.length === 1 ? '' : 's'} reported no finding on content outside the distribution their corpora cover; those negatives do not narrow the question.`
    );
  }

  const atypical = findings.filter(
    (finding) => finding.type === CONSISTENCY.ATYPICAL_FLAG
  );
  if (atypical.length > 0) {
    limitations.push(
      `${atypical.length} finding${atypical.length === 1 ? '' : 's'} were reported on content the advisor considers statistically ordinary.`
    );
  }

  if (sharedCauseGroups.length > 0) {
    limitations.push(
      `${sharedCauseGroups.length} provider${sharedCauseGroups.length === 1 ? '' : 's'} agree with the advisor through a shared cause and must not be counted as independent sources.`
    );
  }

  if (!normalized.thresholdsValidated) {
    limitations.push(
      "The advisor's distribution threshold is unvalidated, so these consistency findings are indicative rather than measured."
    );
  }

  return { findings, limitations, sharedCauseGroups };
}

module.exports = {
  CONSISTENCY,
  DRIVER_SHARE_FLOOR,
  PROVIDER_SENSITIVITIES,
  reconcile,
};
