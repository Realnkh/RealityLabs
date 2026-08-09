const { CLAIMS, createEvidence } = require('../../contracts');

// Both paths currently return `insufficient`, but for different reasons, and the
// difference matters. On the screen path provenance is *unreachable*: rendered
// pixels do not carry a manifest, and no validator could change that. On the
// file path the bytes are present and a manifest could be recovered from them —
// provenance is reachable, there is simply no validator connected yet.
//
// Recording that as the same "not available" would hide the one place where
// connecting a C2PA validator would actually produce evidence.

async function evaluate({ observation, normalized }) {
  if (normalized.modality === 'file_asset') {
    return createEvidence({
      observationId: observation.observationId,
      layer: 3,
      claim: CLAIMS.PROVENANCE,
      method: 'asset_provenance_probe',
      result: 'validator_not_connected',
      evidenceClass: 'insufficient',
      confidence: null,
      assuranceLevel: 'A1',
      scope: `Exact bytes of ${observation.sourceName}`,
      timestamp: observation.observedAt,
      limitations: [
        'The asset bytes are available to this session, so a manifest could be recovered, but no C2PA validator, trust list, or revocation provider is connected.',
        'No conclusion about the presence or absence of content credentials should be drawn from this record.',
      ],
      details: {
        container: normalized.asset.container,
        bytesAvailable: true,
        manifestInspected: false,
      },
    });
  }

  return createEvidence({
    observationId: observation.observationId,
    layer: 3,
    claim: CLAIMS.PROVENANCE,
    method: 'screen_capture_provenance_probe',
    result: 'not_available_from_rendered_pixels',
    evidenceClass: 'insufficient',
    confidence: null,
    scope: 'Current rendered screen frame',
    limitations: [
      'Screen capture does not expose the source asset or its C2PA manifest.',
      'A browser or file adapter is required for provenance verification.',
    ],
    details: {
      bytesAvailable: false,
      manifestInspected: false,
    },
  });
}

module.exports = { evaluate };
