const { CLAIMS, createEvidence } = require('../../contracts');

async function evaluate({ observation }) {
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
  });
}

module.exports = { evaluate };

