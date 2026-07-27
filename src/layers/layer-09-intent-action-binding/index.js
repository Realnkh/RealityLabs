const { CLAIMS, createEvidence } = require('../../contracts');

async function evaluate({ observation, policy }) {
  return createEvidence({
    observationId: observation.observationId,
    layer: 9,
    claim: CLAIMS.INTENT_CONSENT,
    method: 'action_binding_policy_router',
    result: policy.invokeActionBinding ? 'not_implemented' : 'not_requested',
    evidenceClass: policy.invokeActionBinding
      ? 'insufficient'
      : 'out_of_scope',
    confidence: null,
    scope: 'Current validation session',
    limitations: [
      'No external action or transaction digest is bound in monitor mode.',
    ],
  });
}

module.exports = { evaluate };

