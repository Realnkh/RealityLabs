const { CLAIMS, createEvidence } = require('../../contracts');

async function evaluate({ observation }) {
  return createEvidence({
    observationId: observation.observationId,
    layer: 7,
    claim: CLAIMS.CONTEXT,
    method: 'context_provider_probe',
    result: 'context_provider_not_connected',
    evidenceClass: 'insufficient',
    confidence: null,
    scope: observation.sourceName,
    limitations: [
      'No OCR, entity extraction, reverse search, or corroboration provider is connected.',
    ],
  });
}

module.exports = { evaluate };

