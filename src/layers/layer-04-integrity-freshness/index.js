const { CLAIMS, createEvidence } = require('../../contracts');
const { hammingDistance, isHash } = require('../../shared/perceptual-hash');

// Layer 4 asks whether the observed content is the expected content. What it can
// actually answer depends entirely on what the observation holds.
//
// A screen frame supports only continuity between samples, which is behavioural
// and weak. Exact bytes support a cryptographic comparison, which is decisive
// within its scope — but only when there is a reference to compare against.
// Without one there is nothing to test, and that is `insufficient`, not a pass.

const DIGEST_LIMITATIONS = Object.freeze([
  'A digest comparison establishes only that these bytes are or are not identical to the supplied reference.',
  'It says nothing about whether the reference itself is trustworthy, current, or authoritative.',
  'Identical bytes do not establish provenance, authorship, or that the depicted content is accurate.',
]);

const CONTAINER_LIMITATIONS = Object.freeze([
  'A file name is a claim about a file, not a property of it; agreement between name and container is trivially arranged.',
  'This test compares the declared extension with the sniffed container only. It does not parse or validate the container internals.',
]);

// Thresholds over a 64-bit difference hash. These are the forensic decision, so
// they live here rather than in the renderer that produces the hash. They are
// uncalibrated against a labelled corpus, and the evidence says so.
const PERCEPTUAL_STABLE_MAX = 4;
const PERCEPTUAL_CHANGED_MIN = 12;
const RECURRENCE_MAX = 2;
const MIN_RECURRENCE_HISTORY = 3;

const CONTINUITY_LIMITATIONS = Object.freeze([
  'Visual continuity between samples does not establish source-file integrity; the underlying asset is never seen on this path.',
  'Ordinary screen activity produces change, and a static window produces stability. Neither is evidence of tampering.',
  'The comparison thresholds are uncalibrated and were not fitted to a labelled corpus.',
  'Sampling is periodic, so anything that appeared and disappeared between two samples was never observed.',
]);

// Recurrence is recorded as an observed fact, not promoted to its own claim.
//
// A frame that reappears after the content moved on is the model's replay
// indicator, but only when the source is known to be live media. On a general
// desktop observation it is overwhelmingly ordinary — switching tabs and back,
// a looping video, a UI returning to the same state — and this layer cannot
// establish that the source is live. Raising suspicion on it would manufacture
// a signal the observation does not support, so it stays in the details for a
// consumer that knows what it is watching.
function scanRecurrence(currentHash, history) {
  if (history.length < MIN_RECURRENCE_HISTORY) {
    return { tested: false, detected: false, gapSamples: null };
  }

  for (let index = 1; index < history.length; index++) {
    const distance = hammingDistance(currentHash, history[index]);
    if (distance === null || distance > RECURRENCE_MAX) continue;

    // Only a return *after* the content materially moved on is interesting; a
    // run of near-identical samples is just a still screen.
    const intervened = history.slice(0, index).some((hash) => {
      const gap = hammingDistance(currentHash, hash);
      return gap !== null && gap >= PERCEPTUAL_CHANGED_MIN;
    });
    if (intervened) {
      return { tested: true, detected: true, gapSamples: index };
    }
  }

  return { tested: true, detected: false, gapSamples: null };
}

function continuityClassification(distance) {
  if (distance <= PERCEPTUAL_STABLE_MAX) {
    return 'no_change_between_samples';
  }
  if (distance >= PERCEPTUAL_CHANGED_MIN) {
    return 'content_changed_between_samples';
  }
  return 'minor_variation_between_samples';
}

function frameContinuity({ observation, normalized }) {
  const currentHash = normalized.perceptualHash;
  const history = (normalized.recentPerceptualHashes || []).filter(isHash);
  const previousHash = history[0] || null;

  const base = {
    observationId: observation.observationId,
    layer: 4,
    claim: CLAIMS.INTEGRITY,
    method: 'perceptual_frame_continuity',
    scope: 'Continuity between local screen-frame samples',
    timestamp: observation.observedAt,
    freshnessMs: 10_000,
    independenceGroup: 'frame_continuity',
  };

  // The test could not run. This is `insufficient`, and must not read as a
  // sample that was compared and found unchanged.
  if (!isHash(currentHash)) {
    return createEvidence({
      ...base,
      result: 'perceptual_hash_unavailable',
      evidenceClass: 'insufficient',
      confidence: null,
      limitations: [
        ...CONTINUITY_LIMITATIONS,
        'No usable perceptual hash was produced for this frame, so no comparison was performed.',
      ],
      details: { historyDepth: history.length },
    });
  }

  if (!previousHash) {
    return createEvidence({
      ...base,
      result: 'baseline_established',
      evidenceClass: 'insufficient',
      confidence: null,
      limitations: [
        ...CONTINUITY_LIMITATIONS,
        'This is the first sample of the session, so there was nothing to compare it against.',
      ],
      details: { historyDepth: 0, perceptualHash: currentHash },
    });
  }

  const distance = hammingDistance(currentHash, previousHash);
  if (distance === null) {
    return createEvidence({
      ...base,
      result: 'perceptual_comparison_failed',
      evidenceClass: 'insufficient',
      confidence: null,
      limitations: [
        ...CONTINUITY_LIMITATIONS,
        'The stored hash was not comparable with this frame, so no comparison was performed.',
      ],
      details: { historyDepth: history.length },
    });
  }

  const recurrence = scanRecurrence(currentHash, history);

  // The test ran and found no sign of substitution between samples. That is a
  // negative result for the tested signal, which is a different fact from not
  // having tested — and it never supports an integrity claim.
  return createEvidence({
    ...base,
    result: continuityClassification(distance),
    evidenceClass: 'probabilistic_negative',
    confidence: null,
    limitations: [
      ...CONTINUITY_LIMITATIONS,
      ...(recurrence.detected
        ? [
            'An earlier sample recurred after the content changed. On a general screen this is ordinary — a returning window or a looping video — and it is recorded rather than treated as a replay signal.',
          ]
        : []),
    ],
    details: {
      perceptualHash: currentHash,
      previousPerceptualHash: previousHash,
      hammingDistance: distance,
      stableThreshold: PERCEPTUAL_STABLE_MAX,
      changedThreshold: PERCEPTUAL_CHANGED_MIN,
      historyDepth: history.length,
      exactDigestChanged:
        Boolean(normalized.previousFingerprint) &&
        normalized.previousFingerprint !== normalized.fingerprint,
      recurrenceTested: recurrence.tested,
      recurrenceDetected: recurrence.detected,
      recurrenceGapSamples: recurrence.gapSamples,
    },
  });
}

function digestEvidence({ observation, asset }) {
  const base = {
    observationId: observation.observationId,
    layer: 4,
    claim: CLAIMS.INTEGRITY,
    method: 'content_digest_comparison',
    assuranceLevel: 'A1',
    scope: `Exact bytes of ${observation.sourceName}`,
    timestamp: observation.observedAt,
    independenceGroup: 'content_digest',
    details: {
      digestAlgorithm: asset.digestAlgorithm,
      byteLength: asset.byteLength,
      referenceSupplied: Boolean(asset.expectedDigest),
    },
  };

  if (!asset.expectedDigest) {
    return createEvidence({
      ...base,
      result: 'no_reference_digest_supplied',
      evidenceClass: 'insufficient',
      confidence: null,
      limitations: [
        'No reference digest was supplied, so there was nothing to compare these bytes against.',
        'The absence of a reference is not evidence that the content is unchanged.',
      ],
    });
  }

  // A cryptographic comparison is decisive within its scope, in both
  // directions: equal bytes support the claim, unequal bytes reject it.
  const matches = asset.digest === asset.expectedDigest;
  return createEvidence({
    ...base,
    result: matches ? 'digest_matches_reference' : 'digest_differs_from_reference',
    evidenceClass: matches ? 'determinate_positive' : 'determinate_negative',
    confidence: 1,
    limitations: [...DIGEST_LIMITATIONS],
    details: { ...base.details, matchesReference: matches },
  });
}

function containerEvidence({ observation, asset }) {
  const base = {
    observationId: observation.observationId,
    layer: 4,
    claim: CLAIMS.INTEGRITY,
    method: 'container_declaration_consistency',
    assuranceLevel: 'A1',
    scope: `Container header of ${observation.sourceName}`,
    timestamp: observation.observedAt,
    independenceGroup: 'container_structure',
    details: {
      container: asset.container,
      declaredExtension: asset.declaredExtension,
      declaredContainer: asset.declaredContainer,
    },
  };

  // Neither side of the comparison is known, so the test did not run. This is
  // the `insufficient` case and must not read as agreement.
  if (asset.containerMatchesExtension === null) {
    return createEvidence({
      ...base,
      result: 'container_consistency_not_testable',
      evidenceClass: 'insufficient',
      confidence: null,
      limitations: [
        ...CONTAINER_LIMITATIONS,
        asset.container
          ? 'The file name carries no extension this adapter recognises, so there was no declaration to compare against.'
          : 'The container format was not recognised from the bytes, so there was nothing to compare the declaration against.',
      ],
    });
  }

  if (asset.containerMatchesExtension === false) {
    return createEvidence({
      ...base,
      result: 'container_contradicts_declared_extension',
      evidenceClass: 'determinate_negative',
      confidence: 1,
      limitations: [
        ...CONTAINER_LIMITATIONS,
        'A mismatch has ordinary explanations — a renamed file, a wrong export, a saved-as — and is not by itself evidence of deception.',
      ],
    });
  }

  // Agreement is deliberately NOT `determinate_positive`. The narrow claim holds,
  // but promoting it would let "a .jpg really is a JPEG" carry an integrity
  // claim to `supported`, which is exactly the promotion invariant 2 forbids.
  // The test ran and found nothing, so it is a negative result, not a pass.
  return createEvidence({
    ...base,
    result: 'no_container_contradiction_detected',
    evidenceClass: 'probabilistic_negative',
    confidence: null,
    limitations: [
      ...CONTAINER_LIMITATIONS,
      'Agreement between the extension and the container is a very weak signal and does not support an integrity claim.',
    ],
  });
}

async function evaluate({ observation, normalized }) {
  if (normalized.modality !== 'file_asset' || !normalized.asset) {
    return frameContinuity({ observation, normalized });
  }

  const asset = normalized.asset;
  return [
    digestEvidence({ observation, asset }),
    containerEvidence({ observation, asset }),
  ];
}

module.exports = { evaluate };
