const { CLAIMS, createEvidence } = require('../../contracts');
const { parseSourceLabel } = require('./source-label');

const LABEL_LIMITATIONS = Object.freeze([
  'Window and screen labels are set by the displaying application and are not authenticated.',
  'A parsed platform, browser, or handle is a claim about presentation, not a verified publisher or person.',
  'A browser, credential, or platform adapter is required for verified source identity.',
]);

function resultFor(parsed) {
  if (parsed.captureScope === 'entire_screen') {
    return 'entire_screen_no_single_source_claim';
  }
  const parsedAnything =
    parsed.claimedBrowser ||
    parsed.claimedPlatform ||
    parsed.claimedHandles.length > 0;
  return parsedAnything ? 'window_label_claim_parsed' : 'window_label_unrecognized';
}

// A window title and a file name are both labels the system was handed. Neither
// is an authenticated publisher, signer, or person, and this layer must not let
// either read as one.
//
// The parser below reads window titles — browser, platform, handles, confusable
// characters. A file name carries none of that structure, so the file path
// returns the simpler record rather than running a parser built for another
// kind of input.
async function evaluate({ observation, normalized }) {
  if (normalized?.modality === 'file_asset') {
    return createEvidence({
      observationId: observation.observationId,
      layer: 5,
      claim: CLAIMS.SOURCE_IDENTITY,
      method: 'file_name_label',
      result: 'file_name_only',
      evidenceClass: 'insufficient',
      confidence: null,
      assuranceLevel: 'A1',
      scope: observation.sourceName,
      timestamp: observation.observedAt,
      limitations: [
        'A file name is chosen by whoever last saved the file and identifies nobody.',
        'Signer identity requires the provenance and credential path in Layer 3, which has no validator connected.',
      ],
    });
  }

  const parsed = parseSourceLabel({
    id: observation.sourceId,
    name: observation.sourceName,
  });

  const evidence = [
    createEvidence({
      observationId: observation.observationId,
      layer: 5,
      claim: CLAIMS.SOURCE_IDENTITY,
      method: 'capture_source_label_analysis',
      result: resultFor(parsed),
      evidenceClass: 'insufficient',
      confidence: null,
      scope: `Capture source label: ${parsed.cleanedLabel || 'unknown'}`,
      timestamp: observation.observedAt,
      freshnessMs: 10_000,
      independenceGroup: 'capture_source_label',
      limitations:
        parsed.captureScope === 'entire_screen'
          ? [
              'An entire-screen capture may contain many applications; no single source is claimed.',
              ...LABEL_LIMITATIONS,
            ]
          : [...LABEL_LIMITATIONS],
      details: {
        captureScope: parsed.captureScope,
        claimedBrowser: parsed.claimedBrowser,
        claimedPlatform: parsed.claimedPlatform,
        claimedPageTitle: parsed.claimedPageTitle,
        claimedHandles: parsed.claimedHandles,
        zeroWidthCharactersRemoved: parsed.zeroWidthCharactersRemoved,
        lookalikeFindingCount: parsed.lookalikeFindings.length,
      },
    }),
  ];

  if (parsed.lookalikeFindings.length > 0) {
    evidence.push(
      createEvidence({
        observationId: observation.observationId,
        layer: 5,
        claim: CLAIMS.SOURCE_IDENTITY,
        method: 'source_label_confusable_heuristic',
        result: 'confusable_brand_label_detected',
        evidenceClass: 'probabilistic_positive',
        confidence: 0.6,
        scope: `Capture source label: ${parsed.cleanedLabel}`,
        timestamp: observation.observedAt,
        freshnessMs: 10_000,
        independenceGroup: 'capture_source_label',
        limitations: [
          'Confusable characters can appear in legitimate localized titles.',
          'This heuristic inspects only the window label, not page content or the actual site.',
          ...LABEL_LIMITATIONS,
        ],
        details: {
          findings: parsed.lookalikeFindings,
        },
      })
    );
  }

  return evidence;
}

module.exports = { evaluate };
