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

async function evaluate({ observation }) {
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
