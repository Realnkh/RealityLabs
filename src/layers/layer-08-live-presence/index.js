const { CLAIMS, createEvidence } = require('../../contracts');

async function evaluate({ observation, policy }) {
  return createEvidence({
    observationId: observation.observationId,
    layer: 8,
    claim: CLAIMS.LIVE_PRESENCE,
    method: 'live_presence_policy_router',
    result: policy.invokeLivePresence ? 'not_implemented' : 'not_requested',
    evidenceClass: policy.invokeLivePresence
      ? 'insufficient'
      : 'out_of_scope',
    confidence: null,
    scope: 'Current validation session',
    limitations: [
      'Generic screen capture is not trusted sensor capture.',
      'No liveness challenge was requested.',
    ],
  });
}

module.exports = { evaluate };

