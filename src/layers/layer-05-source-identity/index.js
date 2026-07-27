const { CLAIMS, createEvidence } = require('../../contracts');

async function evaluate({ observation }) {
  return createEvidence({
    observationId: observation.observationId,
    layer: 5,
    claim: CLAIMS.SOURCE_IDENTITY,
    method: 'capture_source_label',
    result: 'display_label_only',
    evidenceClass: 'insufficient',
    confidence: null,
    scope: observation.sourceName,
    limitations: [
      'A window or screen label is not an authenticated publisher or person.',
      'A browser, credential, or platform adapter is required.',
    ],
  });
}

module.exports = { evaluate };

