const { CLAIMS, createEvidence } = require('../../contracts');

async function evaluate({ observation, normalized }) {
  const hasPrevious = Boolean(normalized.previousFingerprint);
  const visualChange =
    hasPrevious &&
    normalized.previousFingerprint !== normalized.fingerprint;

  return createEvidence({
    observationId: observation.observationId,
    layer: 4,
    claim: CLAIMS.INTEGRITY,
    method: 'frame_freshness_and_continuity',
    result: hasPrevious
      ? visualChange
        ? 'visual_change_observed'
        : 'sample_stable'
      : 'baseline_established',
    evidenceClass: 'insufficient',
    confidence: null,
    scope: 'Continuity between local screen-frame samples',
    timestamp: observation.observedAt,
    freshnessMs: 10_000,
    limitations: [
      'Visual continuity does not prove source-file integrity.',
      'Changes may be ordinary screen activity.',
      'Identical samples do not rule out replay.',
    ],
    details: {
      visualChange,
      baselineAvailable: hasPrevious,
    },
  });
}

module.exports = { evaluate };

